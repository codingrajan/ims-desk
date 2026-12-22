// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * S17: `listPeriodHistory` (the period timeline's rows) and `deleteFirm`
 * (05 §3 — the local twin of 0005's `delete_firm`: admin-only, confirmed by
 * the firm's exact name, the deletion log written first and surviving).
 * No network: fetch throws for the whole file.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FIXTURE_FILES, SHAKTI, importPair, readFixture } from "./fixtures.testkit";
import { type EnumerableKV, memoryKV } from "./kv";
import { DELETION_LOG_KEY, LocalStore } from "./local";

const actor = { kind: "authenticated" as const, id: "u-asha", name: "Asha Mehra" };

beforeEach(() => {
  vi.stubGlobal("fetch", () => {
    throw new Error("no network in tests");
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("LocalStore.listPeriodHistory", () => {
  let store: LocalStore;

  beforeEach(async () => {
    store = new LocalStore(memoryKV(), { tenantId: SHAKTI.clientId, actor });
    await importPair(
      store,
      readFixture(FIXTURE_FILES.tally),
      readFixture(FIXTURE_FILES.imsDashboard),
    );
  });

  it("starts with the two imports, oldest first", async () => {
    const h = await store.listPeriodHistory(SHAKTI.clientId, SHAKTI.periodId);
    expect(h.map((e) => e.kind)).toEqual(["import", "import"]);
    expect(h.map((e) => (e.kind === "import" ? e.batch.kind : null))).toEqual(["register", "ims"]);
  });

  it("an accept then a reject appear after the imports, with doc, actor and reason", async () => {
    const wl = await store.getWorklist(SHAKTI.clientId, SHAKTI.periodId);
    const ids = wl.docIds.map((d) => d.books).filter((d): d is string => d !== null);
    const [a, b] = ids;
    expect(await store.applyAction(a, { action: "accept" })).toMatchObject({ ok: true });
    expect(
      await store.applyAction(b, { action: "reject", reason: "duplicate bill" }),
    ).toMatchObject({ ok: true });

    const h = await store.listPeriodHistory(SHAKTI.clientId, SHAKTI.periodId);
    const events = h.filter((e) => e.kind === "event");
    expect(events).toHaveLength(2);
    // Same-millisecond events have no order of their own; find each by subject.
    const first = events.find((e) => e.kind === "event" && e.event.subject_id === a);
    const second = events.find((e) => e.kind === "event" && e.event.subject_id === b);
    if (first?.kind !== "event" || second?.kind !== "event") throw new Error("missing event");
    expect(first.event).toMatchObject({
      subject_id: a,
      action: "approve",
      actor_name: "Asha Mehra",
    });
    expect(second.event).toMatchObject({
      subject_id: b,
      action: "reject",
      reason: "duplicate bill",
    });
    expect(second.document?.invoiceNo).toBeTruthy();
    expect(second.document?.supplierName).toBeTruthy();
    // ordered by time: every entry at or after the one before it
    const times = h.map((e) => Date.parse(e.at));
    expect([...times].sort((x, y) => x - y)).toEqual(times);
  });

  it("another period, or another client, has no history", async () => {
    expect(await store.listPeriodHistory(SHAKTI.clientId, "2026-07")).toEqual([]);
    expect(await store.listPeriodHistory("vasant", SHAKTI.periodId)).toEqual([]);
  });

  it("a recorded export appears in the period's history (S24b)", async () => {
    const r = await store.recordExport({
      clientId: SHAKTI.clientId,
      periodId: SHAKTI.periodId,
      kind: "offline_json",
      actionCounts: { accept: 1, reject: 0, pend: 0, total: 1 },
      contentHash: "a".repeat(64),
    });
    expect(r.ok).toBe(true);

    const h = await store.listPeriodHistory(SHAKTI.clientId, SHAKTI.periodId);
    const exportEntry = h.find((e) => e.kind === "event" && e.event.action === "export");
    if (exportEntry?.kind !== "event") throw new Error("export event missing from history");
    expect(exportEntry.event).toMatchObject({ action: "export", to_state: "exported" });

    // Another client/period's history does not pick it up.
    expect(await store.listPeriodHistory("vasant", SHAKTI.periodId)).toEqual([]);
  });
});

describe("LocalStore.deleteFirm", () => {
  let kv: EnumerableKV;
  let docsKv: EnumerableKV;
  let store: LocalStore;
  const ASHA = { name: "Asha Mehra", email: "asha@mehra.invalid" };
  const RAVI = { name: "Ravi Kumar", email: "ravi@mehra.invalid" };

  beforeEach(async () => {
    kv = memoryKV();
    docsKv = memoryKV();
    store = new LocalStore(kv, { tenantId: "local", actor });
    const f = await store.createFirm({ firmName: "Mehra & Associates", gstin: null, you: ASHA });
    if (!f.ok) throw new Error(f.message);
    const c = await store.createClient({
      name: "Shakti",
      gstin: null,
      qrmp: false,
      stateCode: null,
    });
    if (!c.ok) throw new Error(c.message);
    await store.ensurePeriod(c.value.id, "2026-08");
    const docs = new LocalStore(docsKv, { tenantId: SHAKTI.clientId, actor });
    await importPair(docs, readFixture(FIXTURE_FILES.tally), readFixture(FIXTURE_FILES.gstr2b));
  });

  it("staff cannot delete the firm; nothing changes", async () => {
    const inv = await store.inviteMember(RAVI.email, "staff");
    if (!inv.ok) throw new Error(inv.message);
    await store.acceptInvite(inv.value.token, RAVI);
    const keysBefore = await kv.keys();
    expect(await store.deleteFirm("Mehra & Associates")).toMatchObject({
      ok: false,
      code: "forbidden",
    });
    expect(await kv.keys()).toEqual(keysBefore);
    expect(await kv.get(DELETION_LOG_KEY)).toBeUndefined();
  });

  it("a wrong confirmation is refused; nothing changes", async () => {
    const keysBefore = await kv.keys();
    expect(await store.deleteFirm("mehra & associates")).toMatchObject({
      ok: false,
      code: "refused",
    });
    expect(await kv.keys()).toEqual(keysBefore);
  });

  it("the admin's confirmed delete leaves only the deletion log, in every KV it is given", async () => {
    expect((await docsKv.keys()).length).toBeGreaterThan(0);
    const r = await store.deleteFirm("Mehra & Associates", [docsKv]);
    expect(r).toMatchObject({ ok: true });

    expect(await kv.keys()).toEqual([DELETION_LOG_KEY]);
    expect(await docsKv.keys()).toEqual([]);
    const log = await kv.get<Array<Record<string, unknown>>>(DELETION_LOG_KEY);
    expect(log).toHaveLength(1);
    expect(log?.[0]).toMatchObject({
      firmNameWas: "Mehra & Associates",
      requestedBy: ASHA.email,
      scope: "firm:admin",
      rowCounts: { members: 1, invites: 0, clients: 1, periods: 1 },
    });
    expect(await store.currentSession()).toBeNull();
  });

  it("the deletion log survives a second firm's deletion (append-only)", async () => {
    await store.deleteFirm("Mehra & Associates");
    const again = await store.createFirm({ firmName: "Second", gstin: null, you: ASHA });
    if (!again.ok) throw new Error(again.message);
    await store.deleteFirm("Second");
    const log = await kv.get<Array<{ firmNameWas: string }>>(DELETION_LOG_KEY);
    expect(log?.map((l) => l.firmNameWas)).toEqual(["Mehra & Associates", "Second"]);
  });
});
