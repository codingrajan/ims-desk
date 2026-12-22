// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { describe, expect, it } from "vitest";
import {
  type ActionSubject,
  type DocState,
  type ImsAction,
  type VersionRow,
  deem,
  supersede,
  transition,
} from "./machine";

function subject(over: Partial<ActionSubject> = {}): ActionSubject {
  return {
    id: "doc-1",
    docType: "b2b_invoice",
    state: "open",
    classification: "matchable",
    inImsUnfiled: false,
    currentVersionId: "ver-1",
    pendedInPriorPeriods: 0,
    ...over,
  };
}

describe("transition — the ims-desk override of the base machine (kernel §3)", () => {
  it.each<[ImsAction, DocState, string]>([
    ["accept", "accepted", "approve"],
    ["reject", "rejected", "reject"],
    ["pend", "pending", "return"],
  ])("open --%s--> %s, audited as kernel action %s", (action, to, auditAction) => {
    const r = transition(subject(), { action, reason: "supplier confirmed" });
    expect(r).toEqual({
      ok: true,
      from: "open",
      to,
      auditAction,
      versionId: "ver-1",
      reason: "supplier confirmed",
    });
  });

  it("pending is non-terminal: pending --accept--> accepted, --reject--> rejected", () => {
    const s = subject({ state: "pending" });
    expect(transition(s, { action: "accept" })).toMatchObject({ ok: true, to: "accepted" });
    expect(transition(s, { action: "reject", reason: "duplicate" })).toMatchObject({
      ok: true,
      to: "rejected",
    });
  });

  it("pending --pend--> is refused (already pending)", () => {
    const r = transition(subject({ state: "pending" }), { action: "pend", reason: "again" });
    expect(r).toMatchObject({ ok: false, code: "already_pending" });
  });

  it.each<DocState>(["accepted", "rejected", "deemed"])(
    "%s is decided: every action is refused — reopening needs a new version (D-031)",
    (state) => {
      for (const action of ["accept", "reject", "pend"] as const) {
        const r = transition(subject({ state }), { action, reason: "r" });
        expect(r).toMatchObject({ ok: false, code: "decided" });
      }
    },
  );

  it("reject requires a reason; blank and whitespace-only are refused", () => {
    for (const reason of [undefined, "", "   "]) {
      expect(transition(subject(), { action: "reject", reason })).toMatchObject({
        ok: false,
        code: "reason_required",
      });
    }
  });

  it("pend requires a reason (PRD F3: reason capture on reject/pend)", () => {
    expect(transition(subject(), { action: "pend" })).toMatchObject({
      ok: false,
      code: "reason_required",
    });
  });

  it("accept needs no reason and the reason is trimmed when given", () => {
    expect(transition(subject(), { action: "accept" })).toMatchObject({ ok: true, reason: null });
    expect(transition(subject(), { action: "reject", reason: "  dup  " })).toMatchObject({
      ok: true,
      reason: "dup",
    });
  });

  it.each(["excluded_rcm", "excluded_import", "excluded_isd"] as const)(
    "excluded rows (%s) are not actionable",
    (classification) => {
      for (const action of ["accept", "reject", "pend"] as const) {
        expect(transition(subject({ classification }), { action, reason: "r" })).toMatchObject({
          ok: false,
          code: "excluded",
        });
      }
    },
  );

  it("exempt rows are matched, never chased — and still actionable", () => {
    expect(transition(subject({ classification: "exempt" }), { action: "accept" })).toMatchObject({
      ok: true,
    });
  });

  it("in-IMS-unfiled is never bulk-acceptable (D-043) but a row-level accept is allowed", () => {
    const s = subject({ inImsUnfiled: true });
    expect(transition(s, { action: "accept", bulk: true })).toMatchObject({
      ok: false,
      code: "bulk_unfiled",
    });
    expect(transition(s, { action: "accept" })).toMatchObject({ ok: true });
    // bulk reject/pend of an unfiled row is not the D-043 hazard (no wrongly accepted credit)
    expect(transition(s, { action: "reject", reason: "r", bulk: true })).toMatchObject({
      ok: true,
    });
  });

  it("credit note: a first pend is allowed", () => {
    const s = subject({ docType: "credit_note" });
    expect(transition(s, { action: "pend", reason: "awaiting debit" })).toMatchObject({ ok: true });
  });

  it("credit note: a pend into a second tax period is refused", () => {
    const s = subject({ docType: "credit_note", pendedInPriorPeriods: 1 });
    expect(transition(s, { action: "pend", reason: "still waiting" })).toMatchObject({
      ok: false,
      code: "cn_pend_limit",
    });
    // accept / reject of the same carried credit note remain open
    expect(transition(s, { action: "accept" })).toMatchObject({ ok: true });
  });

  it("the one-period limit is credit-note specific: a carried invoice may pend again", () => {
    const s = subject({ docType: "b2b_invoice", pendedInPriorPeriods: 3 });
    expect(transition(s, { action: "pend", reason: "r" })).toMatchObject({ ok: true });
  });

  it("an unknown action is refused", () => {
    // biome-ignore lint/suspicious/noExplicitAny: deliberately outside the type
    const r = transition(subject(), { action: "approve" as any });
    expect(r).toMatchObject({ ok: false, code: "unknown_action" });
  });
});

describe("deem — the statutory clock (kernel §3, actor system:deemed)", () => {
  it("open and pending are deemed accepted", () => {
    for (const state of ["open", "pending"] as const) {
      expect(deem(subject({ state }))).toMatchObject({
        ok: true,
        from: state,
        to: "deemed",
        auditAction: "deem",
      });
    }
  });

  it("decided rows are untouched by the clock", () => {
    for (const state of ["accepted", "rejected", "deemed"] as const) {
      expect(deem(subject({ state }))).toMatchObject({ ok: false, code: "decided" });
    }
  });

  it("excluded rows are not deemed", () => {
    expect(deem(subject({ classification: "excluded_rcm" }))).toMatchObject({
      ok: false,
      code: "excluded",
    });
  });
});

describe("supersede — version supersession writer (D-031)", () => {
  const v1: VersionRow = {
    id: "ver-1",
    documentId: "doc-1",
    seq: 1,
    supersedesVersionId: null,
    sourceBatchId: "batch-1",
    contentHash: "aaa",
  };

  it("an unchanged re-import is idempotent: no new version", () => {
    const r = supersede(
      { state: "accepted", current: v1 },
      {
        id: "ver-2",
        contentHash: "aaa",
        sourceBatchId: "batch-2",
      },
    );
    expect(r).toEqual({ changed: false });
  });

  it("a changed re-import of a decided doc mints v2 pointing at v1 and reopens", () => {
    const frozen = Object.freeze({ ...v1 });
    const r = supersede(
      { state: "accepted", current: frozen },
      {
        id: "ver-2",
        contentHash: "bbb",
        sourceBatchId: "batch-2",
      },
    );
    expect(r).toEqual({
      changed: true,
      version: {
        id: "ver-2",
        documentId: "doc-1",
        seq: 2,
        supersedesVersionId: "ver-1",
        sourceBatchId: "batch-2",
        contentHash: "bbb",
      },
      from: "accepted",
      to: "open",
      auditAction: "ims:supersede",
    });
    // the decided version is never mutated
    expect(frozen).toEqual(v1);
  });

  it.each<DocState>(["open", "pending", "rejected", "deemed"])(
    "a changed re-import from %s also reopens to open on the new version",
    (state) => {
      const r = supersede(
        { state, current: v1 },
        {
          id: "ver-2",
          contentHash: "ccc",
          sourceBatchId: null,
        },
      );
      expect(r).toMatchObject({ changed: true, from: state, to: "open" });
    },
  );
});
