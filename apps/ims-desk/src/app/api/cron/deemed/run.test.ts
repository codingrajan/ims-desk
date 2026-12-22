// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * S11: the deemed cron through the Store on a fake clock (QRMP-aware), and
 * the route's secret gate. Synthetic fixtures only (D-050).
 */
import { FIXTURE_FILES, SHAKTI, importPair, readFixture } from "@/store/fixtures.testkit";
import { memoryKV } from "@/store/kv";
import { LocalStore } from "@/store/local";
import type { Client } from "@/store/types";
import { afterEach, describe, expect, it } from "vitest";
import { GET } from "./route";
import { runDeemedCron } from "./run";

const actor = { kind: "authenticated" as const, id: "t", name: "t" };
const shakti: Client = {
  id: SHAKTI.clientId,
  firmId: "f",
  name: "Shakti",
  gstin: "07AABCS1234F1ZT",
  qrmp: false,
  stateCode: "07",
};

async function seeded(portal: string) {
  const store = new LocalStore(memoryKV(), { tenantId: SHAKTI.clientId, actor });
  await importPair(store, readFixture(FIXTURE_FILES.tally), readFixture(portal));
  return store;
}

const run = (store: LocalStore, now: string, client: Client = shakti) =>
  runDeemedCron({
    now: new Date(now),
    clients: [client],
    periodsFor: () => [SHAKTI.periodId],
    storeFor: () => store,
  });

describe("runDeemedCron (fake clock)", () => {
  it("nothing is deemed before 14 Sep IST; open filed IMS rows are deemed on it; a rerun deems none", async () => {
    const store = await seeded(FIXTURE_FILES.gstr2b);
    const early = await run(store, "2026-09-13T09:30:00Z");
    expect(early.deemed).toBe(0);
    expect(early.notDue).toBeGreaterThan(0);

    const due = await run(store, "2026-09-14T09:30:00Z");
    expect(due.deemed).toBeGreaterThan(0);
    expect(due.deemed).toBe(early.notDue);
    expect(due.refused).toBe(0);

    const again = await run(store, "2026-09-15T09:30:00Z");
    expect(again.deemed).toBe(0);

    const docs = await store.listPeriodDocuments(SHAKTI.clientId, SHAKTI.periodId);
    expect(docs.filter((d) => d.side === "books").every((d) => d.doc.state === "open")).toBe(true);
  });

  it("a decided row is left alone", async () => {
    const store = await seeded(FIXTURE_FILES.gstr2b);
    const docs = await store.listPeriodDocuments(SHAKTI.clientId, SHAKTI.periodId);
    const target = docs.find((d) => d.side === "ims" && d.doc.classification === "matchable");
    if (!target) throw new Error("fixture has no matchable IMS row");
    await store.applyAction(target.doc.id, { action: "reject", reason: "wrong rate" });
    await run(store, "2026-09-14T09:30:00Z");
    expect((await store.getDocument(target.doc.id))?.state).toBe("rejected");
  });

  it("the IMS-dashboard import (filing status unknown → in-IMS-unfiled, D-050) is never deemed", async () => {
    const store = await seeded(FIXTURE_FILES.imsDashboard);
    const r = await run(store, "2026-09-14T09:30:00Z");
    expect(r.deemed).toBe(0);
  });

  it("QRMP: an Aug period waits for the quarter's 14 Oct", async () => {
    const store = await seeded(FIXTURE_FILES.gstr2b);
    const qrmp = { ...shakti, qrmp: true };
    expect((await run(store, "2026-09-14T09:30:00Z", qrmp)).deemed).toBe(0);
    expect((await run(store, "2026-10-14T09:30:00Z", qrmp)).deemed).toBeGreaterThan(0);
  });
});

describe("GET /api/cron/deemed", () => {
  const saved = process.env.CRON_SECRET;
  afterEach(() => {
    if (saved === undefined) Reflect.deleteProperty(process.env, "CRON_SECRET");
    else process.env.CRON_SECRET = saved;
  });

  it("fails closed without CRON_SECRET, refuses a wrong bearer, runs with the right one", async () => {
    Reflect.deleteProperty(process.env, "CRON_SECRET");
    expect((await GET(new Request("http://x/api/cron/deemed"))).status).toBe(401);
    process.env.CRON_SECRET = "s3cret";
    const wrong = new Request("http://x/api/cron/deemed", {
      headers: { authorization: "Bearer no" },
    });
    expect((await GET(wrong)).status).toBe(401);
    const right = new Request("http://x/api/cron/deemed", {
      headers: { authorization: "Bearer s3cret" },
    });
    const res = await GET(right);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, deemed: 0 });
  });
});
