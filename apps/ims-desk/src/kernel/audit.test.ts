// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { describe, expect, it } from "vitest";
import {
  type AuditEventRow,
  buildAuditEvent,
  canonicalString,
  inetText,
  jsonbText,
  sealEvent,
  verifyChain,
} from "./audit";

/**
 * Golden vector: these two rows were inserted into `audit_events` on the
 * migration-probe cluster and the hashes are what `audit_events_seal()`
 * wrote. supabase/tests/kernel.test.sql asserts the same two hashes, so the
 * SQL seal and this JS recomputation are pinned to one contract.
 */
const T = "00000000-0000-4000-8000-00000000f001";
const S = "00000000-0000-4000-8000-00000000d001";
const V = "00000000-0000-4000-8000-00000000b001";
const A = "00000000-0000-4000-8000-00000000a001";
const GOLDEN_1 = "206c9fa58518de84e0deedecacee8acb4bd6afb3ca7eb393533f4d89a3084f21";
const GOLDEN_2 = "4fcb773b1ea443849534a200a6a20f9b287789ca377ead59d13d78b5d78667e1";

function golden(): AuditEventRow[] {
  const base = {
    tenant_id: T,
    subject_id: S,
    version_id: V,
    actor_kind: "authenticated",
    actor_id: A,
    actor_name: "admin@probe.invalid",
    content_hash: null,
    created_at: "2026-09-21T00:00:00Z",
  } as const;
  return [
    {
      ...base,
      id: "e1",
      seq: 1,
      action: "return",
      from_state: "open",
      to_state: "pending",
      actor_email: "admin@probe.invalid",
      actor_ip: "10.0.0.1",
      actor_ua: "probe/1",
      reason: "awaiting debit note",
      meta: { b: 1, aa: "x" },
      prev_hash: "genesis",
      this_hash: GOLDEN_1,
    },
    {
      ...base,
      id: "e2",
      seq: 2,
      action: "approve",
      from_state: "pending",
      to_state: "accepted",
      actor_email: null,
      actor_ip: null,
      actor_ua: null,
      reason: null,
      meta: {},
      prev_hash: GOLDEN_1,
      this_hash: GOLDEN_2,
    },
  ];
}

describe("jsonbText — Postgres jsonb::text, byte for byte", () => {
  it("orders keys by length then bytes, with ', ' and ': ' separators", () => {
    // observed on the probe cluster:
    // '{"b":1,"aa":"x\"q\n","c":[1,{"z":null,"y":true}],"a":{}}'::jsonb::text
    expect(jsonbText({ b: 1, aa: 'x"q\n', c: [1, { z: null, y: true }], a: {} })).toBe(
      '{"a": {}, "b": 1, "c": [1, {"y": true, "z": null}], "aa": "x\\"q\\n\\u0001"}',
    );
  });

  it("empty containers", () => {
    expect(jsonbText({})).toBe("{}");
    expect(jsonbText([])).toBe("[]");
  });

  it("a JS number cannot carry numeric scale — 2.50 renders 2.5", () => {
    expect(jsonbText({ n: 2.5 })).toBe('{"n": 2.5}');
  });
});

describe("canonicalString — meta exported as raw jsonb text is used verbatim", () => {
  it("keeps numeric scale a JSON.parse would lose", () => {
    const [, e2] = golden();
    expect(canonicalString({ ...e2, meta: '{"n": 2.50}' })).toContain('|{"n": 2.50}|');
  });
});

describe("inetText — Postgres inet::text", () => {
  it("adds the host mask a bare address renders with", () => {
    expect(inetText("10.0.0.1")).toBe("10.0.0.1/32");
    expect(inetText("::1")).toBe("::1/128");
    expect(inetText("10.0.0.0/8")).toBe("10.0.0.0/8");
    expect(inetText(null)).toBe("");
  });
});

describe("the seal contract (canonical string + sha256)", () => {
  it("reproduces the Postgres seal on the golden vector", async () => {
    const [e1, e2] = golden();
    expect(await sealEvent(e1, null)).toMatchObject({
      seq: 1,
      prev_hash: "genesis",
      this_hash: GOLDEN_1,
    });
    expect(await sealEvent(e2, { seq: 1, this_hash: GOLDEN_1 })).toMatchObject({
      seq: 2,
      prev_hash: GOLDEN_1,
      this_hash: GOLDEN_2,
    });
  });

  it("canonical string is pipe-joined in the trigger's column order", () => {
    const [, e2] = golden();
    expect(canonicalString(e2)).toBe(
      [T, S, V, "2", "approve", "pending", "accepted", "authenticated", A]
        .concat(["admin@probe.invalid", "", "", "", "", "", "{}", GOLDEN_1])
        .join("|"),
    );
  });
});

describe("buildAuditEvent — client-side draft, never a hash", () => {
  it("snapshots the actor and carries no seq/prev_hash/this_hash", () => {
    const d = buildAuditEvent({
      tenantId: T,
      subjectId: S,
      versionId: V,
      action: "reject",
      fromState: "open",
      toState: "rejected",
      actor: { kind: "authenticated", id: A, name: "admin@probe.invalid" },
      reason: "duplicate",
    });
    expect(d).toEqual({
      tenant_id: T,
      subject_id: S,
      version_id: V,
      action: "reject",
      from_state: "open",
      to_state: "rejected",
      actor_kind: "authenticated",
      actor_id: A,
      actor_name: "admin@probe.invalid",
      actor_email: null,
      actor_ip: null,
      actor_ua: null,
      reason: "duplicate",
      content_hash: null,
      meta: {},
    });
    expect(d).not.toHaveProperty("this_hash");
  });
});

describe("verifyChain — recompute from exported rows", () => {
  it("a valid export verifies, in any row order", async () => {
    const rows = golden().reverse();
    expect(await verifyChain(rows)).toEqual({ ok: true, subjects: 1, events: 2 });
  });

  it("an edited field breaks the event's hash", async () => {
    const rows = golden();
    rows[0] = { ...rows[0], reason: "edited later" };
    expect(await verifyChain(rows)).toMatchObject({
      ok: false,
      subjectId: S,
      seq: 1,
      problem: "hash_mismatch",
    });
  });

  it("a deleted event breaks the chain", async () => {
    const rows = golden().slice(1);
    expect(await verifyChain(rows)).toMatchObject({ ok: false, seq: 2, problem: "seq_gap" });
  });

  it("a re-linked event (prev_hash rewritten) is caught", async () => {
    const rows = golden();
    rows[1] = { ...rows[1], prev_hash: "genesis" };
    expect(await verifyChain(rows)).toMatchObject({ ok: false, seq: 2, problem: "prev_mismatch" });
  });

  it("chains are per subject: two subjects verify independently", async () => {
    const other = (await sealEvent(
      { ...golden()[1], subject_id: "00000000-0000-4000-8000-00000000d002" },
      null,
    )) as AuditEventRow;
    expect(await verifyChain([...golden(), other])).toEqual({ ok: true, subjects: 2, events: 3 });
  });
});
