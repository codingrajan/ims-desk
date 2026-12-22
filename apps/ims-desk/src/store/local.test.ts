// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { verifyChain } from "@/kernel/audit";
import type { VersionRow } from "@/kernel/machine";
import { beforeEach, describe, expect, it } from "vitest";
import { memoryKV } from "./kv";
import { LocalStore } from "./local";
import type { StoredDocument } from "./types";

const TENANT = "00000000-0000-4000-8000-00000000000a";
const OTHER = "00000000-0000-4000-8000-00000000000b";
const actor = { kind: "authenticated" as const, id: "u-a", name: "a@firm.invalid" };

function doc(id: string, over: Partial<StoredDocument> = {}): StoredDocument {
  return {
    id,
    tenantId: TENANT,
    periodId: "p-2026-08",
    docType: "b2b_invoice",
    classification: "matchable",
    inImsUnfiled: false,
    state: "open",
    stateMeta: {},
    carriedFrom: null,
    currentVersionId: `${id}-v1`,
    ...over,
  };
}

function v1(docId: string, contentHash = "h1"): VersionRow {
  return {
    id: `${docId}-v1`,
    documentId: docId,
    seq: 1,
    supersedesVersionId: null,
    sourceBatchId: "batch-1",
    contentHash,
  };
}

let store: LocalStore;

beforeEach(async () => {
  store = new LocalStore(memoryKV(), { tenantId: TENANT, actor });
  for (const id of ["d1", "d2", "d3"]) await store.putDocument(doc(id), v1(id));
});

describe("LocalStore.applyAction — runs machine.ts and seals the audit chain", () => {
  it("accept moves state and appends one sealed event", async () => {
    const r = await store.applyAction("d1", { action: "accept" });
    expect(r).toMatchObject({ ok: true, state: "accepted" });
    expect((await store.getDocument("d1"))?.state).toBe("accepted");
    const events = await store.listAuditEvents("d1");
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      tenant_id: TENANT,
      subject_id: "d1",
      version_id: "d1-v1",
      seq: 1,
      action: "approve",
      from_state: "open",
      to_state: "accepted",
      actor_kind: "authenticated",
      actor_id: "u-a",
      actor_name: "a@firm.invalid",
      prev_hash: "genesis",
    });
    expect(events[0].this_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("a machine refusal changes nothing and writes no event", async () => {
    const r = await store.applyAction("d1", { action: "reject", reason: " " });
    expect(r).toMatchObject({ ok: false, code: "reason_required" });
    expect((await store.getDocument("d1"))?.state).toBe("open");
    expect(await store.listAuditEvents("d1")).toHaveLength(0);
  });

  it("another tenant's document is not found, and untouched", async () => {
    await store.putDocument(doc("dB", { tenantId: OTHER }), v1("dB"));
    const r = await store.applyAction("dB", { action: "accept" });
    expect(r).toMatchObject({ ok: false, code: "not_found" });
    expect(await store.getDocument("dB")).toBeNull();
  });

  it("the bulk gate holds for in-IMS-unfiled rows", async () => {
    await store.putDocument(doc("du", { inImsUnfiled: true }), v1("du"));
    expect(await store.applyAction("du", { action: "accept", bulk: true })).toMatchObject({
      ok: false,
      code: "bulk_unfiled",
    });
  });

  it("a credit note pended last period cannot be pended again after carry-over", async () => {
    await store.putDocument(
      doc("cn7", { docType: "credit_note", periodId: "p-2026-07" }),
      v1("cn7"),
    );
    expect(await store.applyAction("cn7", { action: "pend", reason: "awaiting" })).toMatchObject({
      ok: true,
    });
    await store.putDocument(doc("cn8", { docType: "credit_note", carriedFrom: "cn7" }), v1("cn8"));
    expect(await store.applyAction("cn8", { action: "pend", reason: "still" })).toMatchObject({
      ok: false,
      code: "cn_pend_limit",
    });
    expect(await store.applyAction("cn8", { action: "accept" })).toMatchObject({ ok: true });
  });

  it("concurrent actions serialise: the chain stays contiguous and verifies", async () => {
    await Promise.all([
      store.applyAction("d2", { action: "pend", reason: "r" }),
      store.applyAction("d3", { action: "pend", reason: "r" }),
    ]);
    await Promise.all([
      store.applyAction("d2", { action: "accept" }),
      store.applyAction("d3", { action: "reject", reason: "dup" }),
      store.applyAction("d1", { action: "accept" }),
    ]);
    const all = [
      ...(await store.listAuditEvents("d1")),
      ...(await store.listAuditEvents("d2")),
      ...(await store.listAuditEvents("d3")),
    ];
    expect(all.map((e) => `${e.subject_id}:${e.seq}`).sort()).toEqual([
      "d1:1",
      "d2:1",
      "d2:2",
      "d3:1",
      "d3:2",
    ]);
    expect(await verifyChain(all)).toEqual({ ok: true, subjects: 3, events: 5 });
  });

  it("a tampered stored event fails verification", async () => {
    await store.applyAction("d1", { action: "pend", reason: "awaiting" });
    await store.applyAction("d1", { action: "accept" });
    const events = await store.listAuditEvents("d1");
    events[0] = { ...events[0], reason: "rewritten" };
    expect(await verifyChain(events)).toMatchObject({ ok: false, problem: "hash_mismatch" });
  });
});

describe("LocalStore.ingestVersion — supersession (D-031)", () => {
  it("an unchanged re-import is idempotent", async () => {
    expect(
      await store.ingestVersion("d1", { contentHash: "h1", sourceBatchId: "batch-2" }),
    ).toEqual({ changed: false });
    expect(await store.listVersions("d1")).toHaveLength(1);
  });

  it("a changed re-import of a decided doc mints v2, reopens, and leaves v1 intact", async () => {
    await store.applyAction("d1", { action: "accept" });
    const before = await store.listVersions("d1");
    const r = await store.ingestVersion("d1", { contentHash: "h2", sourceBatchId: "batch-2" });
    expect(r).toMatchObject({ changed: true, from: "accepted", to: "open" });

    const versions = await store.listVersions("d1");
    expect(versions).toHaveLength(2);
    expect(versions[0]).toEqual(before[0]);
    expect(versions[1]).toMatchObject({ seq: 2, supersedesVersionId: "d1-v1", contentHash: "h2" });

    const d = await store.getDocument("d1");
    expect(d).toMatchObject({ state: "open", currentVersionId: versions[1].id });

    const events = await store.listAuditEvents("d1");
    expect(events.map((e) => [e.action, e.version_id])).toEqual([
      ["approve", "d1-v1"],
      ["ims:supersede", versions[1].id],
    ]);
    expect(events[1].meta).toEqual({ supersedes_version_id: "d1-v1" });
    expect(await verifyChain(events)).toMatchObject({ ok: true });

    // the new version is actionable; the decided one stays decided in the log
    expect(await store.applyAction("d1", { action: "reject", reason: "amended" })).toMatchObject({
      ok: true,
      state: "rejected",
    });
  });
});

describe("LocalStore persistence", () => {
  it("state survives a new store over the same KV", async () => {
    const kv = memoryKV();
    const a = new LocalStore(kv, { tenantId: TENANT, actor });
    await a.putDocument(doc("d9"), v1("d9"));
    await a.applyAction("d9", { action: "accept" });
    const b = new LocalStore(kv, { tenantId: TENANT, actor });
    expect((await b.getDocument("d9"))?.state).toBe("accepted");
    expect(await b.listAuditEvents("d9")).toHaveLength(1);
  });
});
