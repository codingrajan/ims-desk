// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * LocalStore's client + period half (S14, 04 §4). GSTIN validation reuses
 * the engine's checksum check (D-028); `deletePeriod` mirrors 0001's
 * `delete_period` RPC refusals (admin-only, double-confirmed, D-043).
 */
import { withCheckDigit } from "@/engine/gstin";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { memoryKV } from "./kv";
import type { KV } from "./kv";
import { LocalStore } from "./local";

const ctx = {
  tenantId: "local",
  actor: { kind: "authenticated" as const, id: null, name: "local profile" },
};
const ASHA = { name: "Asha Mehra", email: "asha@mehra.invalid" };
const RAVI = { name: "Ravi Kumar", email: "ravi@mehra.invalid" };

let kv: KV;
let store: LocalStore;

beforeEach(() => {
  vi.stubGlobal("fetch", () => {
    throw new Error("no network in tests");
  });
  kv = memoryKV();
  store = new LocalStore(kv, ctx);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const VALID_GSTIN = withCheckDigit("27", "AAVPT4521Q", "1");

describe("createClient", () => {
  it("refuses a blank name", async () => {
    const r = await store.createClient({ name: "  ", gstin: null, qrmp: false, stateCode: null });
    expect(r).toMatchObject({ ok: false, code: "refused" });
  });

  it("names the check-digit failure for an invalid GSTIN", async () => {
    const bad = VALID_GSTIN.slice(0, 14) + (VALID_GSTIN.at(-1) === "0" ? "1" : "0");
    const r = await store.createClient({
      name: "Vasant Traders",
      gstin: bad,
      qrmp: false,
      stateCode: null,
    });
    expect(r).toMatchObject({ ok: false, code: "refused" });
    if (!r.ok) expect(r.message).toContain("fails the GSTIN check digit");
  });

  it("normalizes a valid GSTIN and defaults the state code from its prefix", async () => {
    const r = await store.createClient({
      name: "Vasant Traders",
      gstin: ` ${VALID_GSTIN.toLowerCase()} `,
      qrmp: true,
      stateCode: null,
    });
    expect(r).toMatchObject({
      ok: true,
      value: { gstin: VALID_GSTIN, qrmp: true, stateCode: "27" },
    });
  });

  it("a client created before any firm exists carries the local placeholder firmId", async () => {
    const r = await store.createClient({
      name: "Ganpati",
      gstin: null,
      qrmp: false,
      stateCode: "24",
    });
    expect(r).toMatchObject({ ok: true, value: { firmId: "local" } });
  });
});

describe("updateClient", () => {
  it("refuses an unknown id", async () => {
    const r = await store.updateClient("nope", { name: "X" });
    expect(r).toMatchObject({ ok: false, code: "not_found" });
  });

  it("merges a partial patch onto the stored record", async () => {
    const created = await store.createClient({
      name: "Shakti",
      gstin: null,
      qrmp: false,
      stateCode: "07",
    });
    if (!created.ok) throw new Error(created.message);
    const r = await store.updateClient(created.value.id, { qrmp: true });
    expect(r).toMatchObject({ ok: true, value: { name: "Shakti", qrmp: true, stateCode: "07" } });
  });
});

describe("listClients", () => {
  it("lists every client this browser has created", async () => {
    await store.createClient({ name: "A", gstin: null, qrmp: false, stateCode: "07" });
    await store.createClient({ name: "B", gstin: null, qrmp: true, stateCode: "27" });
    const r = await store.listClients();
    expect(r).toMatchObject({ ok: true });
    if (r.ok) expect(r.value.map((c) => c.name)).toEqual(["A", "B"]);
  });
});

describe("periods", () => {
  async function client() {
    const r = await store.createClient({
      name: "Shakti",
      gstin: null,
      qrmp: false,
      stateCode: "07",
    });
    if (!r.ok) throw new Error(r.message);
    return r.value;
  }

  it("ensurePeriod is idempotent and mints not_started, cycle from the client's rhythm", async () => {
    const c = await client();
    const first = await store.ensurePeriod(c.id, "2026-08");
    const second = await store.ensurePeriod(c.id, "2026-08");
    expect(first).toMatchObject({
      ok: true,
      value: { taxPeriod: "2026-08", cycle: "monthly", status: "not_started" },
    });
    expect(second).toEqual(first);
    const listed = await store.listPeriods(c.id);
    expect(listed).toMatchObject({ ok: true, value: [{ taxPeriod: "2026-08" }] });
  });

  it("refuses a malformed tax period", async () => {
    const c = await client();
    const r = await store.ensurePeriod(c.id, "2026-13");
    expect(r).toMatchObject({ ok: false, code: "refused" });
  });

  it("refuses an unknown client", async () => {
    const r = await store.ensurePeriod("nope", "2026-08");
    expect(r).toMatchObject({ ok: false, code: "not_found" });
  });

  describe("deletePeriod (D-043: admin-only, audited, double-confirmed)", () => {
    async function adminStore() {
      const firmStore = new LocalStore(kv, ctx);
      const firm = await firmStore.createFirm({
        firmName: "Mehra & Associates",
        gstin: null,
        you: ASHA,
      });
      if (!firm.ok) throw new Error(firm.message);
      return firmStore;
    }

    it("refuses a signed-out / staff caller", async () => {
      const c = await client();
      const period = await store.ensurePeriod(c.id, "2026-08");
      if (!period.ok) throw new Error(period.message);
      const r = await store.deletePeriod(period.value.id, "2026-08");
      expect(r).toMatchObject({ ok: false, code: "forbidden" });

      const admin = await adminStore();
      const staffInvite = await admin.inviteMember(RAVI.email, "staff");
      if (!staffInvite.ok) throw new Error(staffInvite.message);
      await admin.acceptInvite(staffInvite.value.token, RAVI);
      const asStaff = await admin.deletePeriod(period.value.id, "2026-08");
      expect(asStaff).toMatchObject({ ok: false, code: "forbidden" });
    });

    it("refuses a mismatched confirmation and deletes + audits on a match", async () => {
      const admin = await adminStore();
      const created = await admin.createClient({
        name: "Shakti",
        gstin: null,
        qrmp: false,
        stateCode: "07",
      });
      if (!created.ok) throw new Error(created.message);
      const period = await admin.ensurePeriod(created.value.id, "2026-08");
      if (!period.ok) throw new Error(period.message);

      const mismatch = await admin.deletePeriod(period.value.id, "2026-09");
      expect(mismatch).toMatchObject({ ok: false, code: "refused" });

      const ok = await admin.deletePeriod(period.value.id, "2026-08");
      expect(ok).toMatchObject({ ok: true, value: null });

      const remaining = await admin.listPeriods(created.value.id);
      expect(remaining).toMatchObject({ ok: true, value: [] });

      // `listAuditEvents` is gated to document subjects (`getDocument`); a
      // period's audit chain is read straight off its own key, same as the
      // deleted period the SQL `delete_period` RPC seals into `audit_events`.
      const events = await kv.get(`audit:${period.value.id}`);
      expect(events).toMatchObject([{ action: "ims:period_deleted", to_state: "deleted" }]);
    });
  });
});
