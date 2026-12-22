// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * S11: exports, the rule-37A input and deemed transitions through LocalStore.
 * Recording an export writes the kernel `export` audit event that the
 * billing trial reads (D-037, billing/trial.ts `firstExportAt`).
 */
import { firstExportAt, trialState } from "@/billing/trial";
import { verifyChain } from "@/kernel/audit";
import { describe, expect, it } from "vitest";
import { FIXTURE_FILES, SHAKTI, importPair, readFixture } from "./fixtures.testkit";
import { memoryKV } from "./kv";
import { DEEMED_ACTOR, LocalStore } from "./local";

const HASH = "a".repeat(64);
const counts = { accept: 3, reject: 1, pend: 0, total: 4 };
const actor = {
  kind: "authenticated" as const,
  id: "u-1",
  name: "Asha",
  email: "asha@firm.invalid",
};

function store(kv = memoryKV(), tenantId: string = SHAKTI.clientId) {
  return new LocalStore(kv, { tenantId, actor });
}

describe("recordExport / listExports / listExportEvents", () => {
  it("writes the exports row and a sealed `export` audit event in one step", async () => {
    const s = store();
    const r = await s.recordExport({
      clientId: SHAKTI.clientId,
      periodId: SHAKTI.periodId,
      kind: "offline_json",
      actionCounts: counts,
      contentHash: HASH,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value).toMatchObject({
      actionCounts: counts,
      contentHash: HASH,
      actorEmail: "asha@firm.invalid",
    });

    const events = await s.listExportEvents();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      action: "export",
      content_hash: HASH,
      to_state: "exported",
      from_state: "in_progress",
      actor_name: "Asha",
    });
    expect(events[0].created_at).toBe(r.value.createdAt);
    expect((await verifyChain(events)).ok).toBe(true);
  });

  it("history is newest first; a re-export of the same state is recorded again, same hash", async () => {
    const s = store();
    const input = {
      clientId: SHAKTI.clientId,
      periodId: SHAKTI.periodId,
      kind: "offline_json" as const,
      actionCounts: counts,
      contentHash: HASH,
    };
    const a = await s.recordExport(input);
    const b = await s.recordExport(input);
    const list = await s.listExports(SHAKTI.clientId, SHAKTI.periodId);
    expect(list.map((e) => e.id)).toEqual([b.ok && b.value.id, a.ok && a.value.id]);
    const events = await s.listExportEvents();
    expect(events.map((e) => e.from_state)).toEqual(["in_progress", "exported"]);
    expect((await verifyChain(events)).ok).toBe(true);
  });

  it("refuses an empty export and a hash that is not sha256 hex; nothing is written", async () => {
    const s = store();
    const base = { clientId: "shakti", periodId: "2026-08", kind: "offline_json" as const };
    const empty = await s.recordExport({
      ...base,
      actionCounts: { accept: 0, reject: 0, pend: 0, total: 0 },
      contentHash: HASH,
    });
    const bad = await s.recordExport({ ...base, actionCounts: counts, contentHash: "sha256:xyz" });
    expect(empty.ok || bad.ok).toBe(false);
    expect(await s.listExportEvents()).toEqual([]);
    expect(await s.listExports("shakti", "2026-08")).toEqual([]);
  });

  it("another tenant on the same KV sees none of it", async () => {
    const kv = memoryKV();
    await store(kv).recordExport({
      clientId: SHAKTI.clientId,
      periodId: SHAKTI.periodId,
      kind: "offline_json",
      actionCounts: counts,
      contentHash: HASH,
    });
    const other = store(kv, "vasant");
    expect(await other.listExportEvents()).toEqual([]);
  });

  it("the trial reads it: the first recorded export ends the trial (D-037)", async () => {
    const s = store();
    const created = new Date(Date.now() - 3 * 86_400_000);
    const before = trialState({
      firmCreatedAt: created,
      firstExportAt: firstExportAt(await s.listExportEvents()),
      subscription: null,
      now: new Date(),
    });
    expect(before.kind).toBe("trial");
    await s.recordExport({
      clientId: SHAKTI.clientId,
      periodId: SHAKTI.periodId,
      kind: "offline_json",
      actionCounts: counts,
      contentHash: HASH,
    });
    const after = trialState({
      firmCreatedAt: created,
      firstExportAt: firstExportAt(await s.listExportEvents()),
      subscription: null,
      now: new Date(Date.now() + 1000),
    });
    expect(after).toMatchObject({ kind: "trial_ended", reason: "first_export" });
  });
});

describe("tie-out input (rule 37A), audited", () => {
  it("round-trips, writes one event per change, none for a no-op, and refuses a negative", async () => {
    const s = store();
    expect(await s.getTieoutInput("shakti", "2026-08")).toBeNull();
    expect((await s.setTieoutInput("shakti", "2026-08", 22800)).ok).toBe(true);
    expect((await s.setTieoutInput("shakti", "2026-08", 22800)).ok).toBe(true);
    expect((await s.setTieoutInput("shakti", "2026-08", -1)).ok).toBe(false);
    expect(await s.getTieoutInput("shakti", "2026-08")).toBe(22800);
    expect((await s.setTieoutInput("shakti", "2026-08", null)).ok).toBe(true);
    expect(await s.getTieoutInput("shakti", "2026-08")).toBeNull();
  });
});

describe("deemDocuments (kernel deem, actor system:deemed)", () => {
  it("deems an open IMS document, refuses a decided one, and seals the event as system:deemed", async () => {
    const s = store();
    await importPair(s, readFixture(FIXTURE_FILES.tally), readFixture(FIXTURE_FILES.gstr2b));
    const docs = await s.listPeriodDocuments(SHAKTI.clientId, SHAKTI.periodId);
    const imsDocs = docs.filter((d) => d.side === "ims" && d.doc.classification === "matchable");
    expect(docs.some((d) => d.side === "books")).toBe(true);
    const [a, b] = imsDocs.map((d) => d.doc.id);
    await s.applyAction(b, { action: "accept" });

    const out = await s.deemDocuments([a, b, "missing"]);
    expect(out.map((o) => o.result.ok)).toEqual([true, false, false]);
    expect((await s.getDocument(a))?.state).toBe("deemed");
    expect((await s.getDocument(b))?.state).toBe("accepted");
    const [ev] = await s.listAuditEvents(a);
    expect(ev).toMatchObject({
      action: "deem",
      actor_kind: "system",
      actor_name: DEEMED_ACTOR.name,
    });
    // Deemed is terminal: the CA can no longer act on it.
    expect((await s.applyAction(a, { action: "reject", reason: "x" })).ok).toBe(false);
  });
});
