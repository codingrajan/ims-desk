// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * S8b point 4: the store path (import through the UI's own ingest functions
 * into `LocalStore`, then `getWorklist`) equals the engine run directly on
 * the same fixture files; re-imports are version-aware (D-031).
 */
import { summarizeWorklist } from "@/engine/buckets";
import { reconcile } from "@/engine/match";
import { ingestRegister } from "@/ui/data/ingest";
import { describe, expect, it } from "vitest";
import { documentIdFor } from "./documents";
import {
  FIXTURE_FILES,
  SHAKTI,
  importPair,
  parsePortal,
  parseRegister,
  readFixture,
} from "./fixtures.testkit";
import { memoryKV } from "./kv";
import { LocalStore } from "./local";

const actor = { kind: "authenticated" as const, id: "u-a", name: "a@firm.invalid" };
const newStore = (tenantId = SHAKTI.clientId) => new LocalStore(memoryKV(), { tenantId, actor });

const register = readFixture(FIXTURE_FILES.tally);

describe.each([
  ["GSTR-2B", FIXTURE_FILES.gstr2b],
  ["IMS dashboard", FIXTURE_FILES.imsDashboard],
])("import through the store → getWorklist equals the engine run directly (%s)", (_, path) => {
  const portal = readFixture(path);

  it("same bucket counts, same results, and every row's doc ids + bucket", async () => {
    const books = parseRegister(register);
    const ims = parsePortal(portal).documents;
    const direct = reconcile(books, ims, { amountToleranceRupees: 1, taxPeriod: SHAKTI.periodId });

    const store = newStore();
    await importPair(store, register, portal);
    const wl = await store.getWorklist(SHAKTI.clientId, SHAKTI.periodId);

    expect(direct.results.length).toBeGreaterThan(0);
    expect(wl.summary).toEqual(summarizeWorklist(direct));
    expect(wl.reconciliation).toEqual(direct);
    expect(wl.hasRegister && wl.hasPortal).toBe(true);

    const expected = await Promise.all(
      direct.results.map(async (r) => ({
        bucket: r.bucket,
        books: r.books
          ? await documentIdFor(SHAKTI.clientId, SHAKTI.periodId, "books", r.books)
          : null,
        ims: r.ims ? await documentIdFor(SHAKTI.clientId, SHAKTI.periodId, "ims", r.ims) : null,
      })),
    );
    const actual = wl.reconciliation.results.map((r, i) => ({ bucket: r.bucket, ...wl.docIds[i] }));
    expect(actual).toEqual(expected);
    // Every paired row names both documents; no row is orphaned from the store.
    for (const [i, r] of wl.reconciliation.results.entries()) {
      expect(wl.docIds[i].books !== null).toBe(r.books !== undefined);
      expect(wl.docIds[i].ims !== null).toBe(r.ims !== undefined);
    }
  });
});

describe("re-import is version-aware (D-031)", () => {
  it("an unchanged file adds no version and no batch", async () => {
    const store = newStore();
    await importPair(store, register, readFixture(FIXTURE_FILES.gstr2b));
    const doc = parseRegister(register)[0];
    const id = await documentIdFor(SHAKTI.clientId, SHAKTI.periodId, "books", doc);
    expect(await store.listVersions(id)).toHaveLength(1);

    const again = await ingestRegister(
      SHAKTI.clientId,
      SHAKTI.periodId,
      register,
      parseRegister(register),
      store,
    );
    expect(again.duplicate).toBe(true);
    expect(await store.listVersions(id)).toHaveLength(1);
  });

  it("an unchanged document inside a changed file adds no version either", async () => {
    const store = newStore();
    await importPair(store, register, readFixture(FIXTURE_FILES.gstr2b));
    // Same rows, different bytes (a trailing newline): a new batch, no new versions.
    const r = await ingestRegister(
      SHAKTI.clientId,
      SHAKTI.periodId,
      `${register}\n`,
      parseRegister(register),
      store,
    );
    expect(r.duplicate).toBe(false);
    expect(r.documentsNew).toBe(0);
    expect(r.documentsChanged).toBe(0);
    expect(r.documentsUnchanged).toBe(r.documentsSeen);
  });

  it("a changed row adds a superseding version and the worklist reads the new figures", async () => {
    const store = newStore();
    await importPair(store, register, readFixture(FIXTURE_FILES.gstr2b));

    const changedText = register.replace(",184800,176000,8800,", ",184900,176100,8800,");
    expect(changedText).not.toBe(register);
    const changedDocs = parseRegister(changedText);
    const target = changedDocs.find((d) => d.invoiceNo === "INV/1765/26-27");
    if (!target) throw new Error("fixture row INV/1765/26-27 missing");
    const id = await documentIdFor(SHAKTI.clientId, SHAKTI.periodId, "books", target);

    const r = await ingestRegister(
      SHAKTI.clientId,
      SHAKTI.periodId,
      changedText,
      changedDocs,
      store,
    );
    expect(r.documentsChanged).toBe(1);
    expect(r.documentsNew).toBe(0);

    const versions = await store.listVersions(id);
    expect(versions).toHaveLength(2);
    expect(versions[1]).toMatchObject({ seq: 2, supersedesVersionId: versions[0].id });
    expect((await store.getDocument(id))?.currentVersionId).toBe(versions[1].id);
    expect((await store.listAuditEvents(id)).map((e) => e.action)).toEqual(["ims:supersede"]);

    const wl = await store.getWorklist(SHAKTI.clientId, SHAKTI.periodId);
    const row = wl.reconciliation.results.find((x, i) => wl.docIds[i].books === id);
    expect(row?.books?.books[0].taxableValue).toBe(176100);
    const direct = reconcile(
      changedDocs,
      parsePortal(readFixture(FIXTURE_FILES.gstr2b)).documents,
      {
        amountToleranceRupees: 1,
        taxPeriod: SHAKTI.periodId,
      },
    );
    expect(wl.reconciliation).toEqual(direct);
  });
});

describe("getWorklist scope", () => {
  it("is empty before any import, and another tenant's store never sees the rows", async () => {
    const kv = memoryKV();
    const mine = new LocalStore(kv, { tenantId: SHAKTI.clientId, actor });
    const empty = await mine.getWorklist(SHAKTI.clientId, SHAKTI.periodId);
    expect(empty.reconciliation.results).toEqual([]);
    expect(empty.hasRegister || empty.hasPortal).toBe(false);

    await importPair(mine, register, readFixture(FIXTURE_FILES.gstr2b));
    const other = new LocalStore(kv, { tenantId: "someone-else", actor });
    expect(
      (await other.getWorklist(SHAKTI.clientId, SHAKTI.periodId)).reconciliation.results,
    ).toEqual([]);
  });
});
