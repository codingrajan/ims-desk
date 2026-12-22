// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * S11: the offline-JSON serializer. Synthetic fixtures only (D-050) — the
 * golden below pins THIS build's provisional file for the fixture month; it
 * is a regression hash, not a captured Offline Tool file (none exists).
 */
import { writeFileSync } from "node:fs";
import { FIXTURE_FILES, SHAKTI, importPair, readFixture } from "@/store/fixtures.testkit";
import { memoryKV } from "@/store/kv";
import { LocalStore } from "@/store/local";
import { buildExportFromStore } from "@/ui/export/model";
import { tabOf } from "@/ui/worklist/model";
import { describe, expect, it } from "vitest";
import {
  type ExportRow,
  SCHEMA_STATUS,
  SCHEMA_STATUS_TEXT,
  buildOfflineExport,
  exportContentHash,
  returnPeriod,
} from "./serialize";
import { CORE_LOOP_REJECT_INVOICE, GOLDEN_EXPORT_SHA256 } from "./serialize.golden";
import type { PortalDocument } from "./types";

const doc = (over: Partial<PortalDocument>): PortalDocument => ({
  supplierGstin: "08AAFFV3345K1ZV",
  invoiceNo: "INV/1765/26-27",
  invoiceNoNorm: "INV176526",
  docDate: "2026-08-18",
  docType: "b2b_invoice",
  ims: [
    {
      rate: 5,
      taxableValue: 176000,
      igst: 0,
      cgst: 4400,
      sgst: 4400,
      cess: 0,
      placeOfSupply: "07",
    },
  ],
  itcEligible: true,
  blockedUnder17_5: false,
  source: "gstr2b",
  section: "b2b",
  ...over,
});

const GSTIN = "07AABCS1234F1ZT";
const build = (rows: ExportRow[]) =>
  buildOfflineExport({ gstin: GSTIN, taxPeriod: "2026-08", rows });

describe("buildOfflineExport — the provisional, UNVERIFIED schema (D-050)", () => {
  it("declares SCHEMA_STATUS = 'UNVERIFIED' and embeds the label as top-level _schema_status", () => {
    expect(SCHEMA_STATUS).toBe("UNVERIFIED");
    const file = JSON.parse(build([{ doc: doc({}), state: "accepted" }]).json);
    expect(Object.keys(file)[0]).toBe("_schema_status");
    expect(file._schema_status).toBe(SCHEMA_STATUS_TEXT);
    expect(SCHEMA_STATUS_TEXT).toBe(
      "UNVERIFIED — not yet round-tripped through the GSTN IMS Offline Tool",
    );
  });

  it("invents no field: every key is a fixture key, except _schema_status and action", () => {
    const fixtureKeys = new Set<string>();
    for (const path of [FIXTURE_FILES.imsDashboard, FIXTURE_FILES.gstr2b]) {
      for (const m of readFixture(path).matchAll(/"([A-Za-z_0-9]+)":/g)) fixtureKeys.add(m[1]);
    }
    const out = build([
      { doc: doc({}), state: "accepted" },
      {
        doc: doc({ docType: "credit_note", section: "cdnr", invoiceNo: "CN/1" }),
        state: "rejected",
      },
      { doc: doc({ docType: "eco_document", section: "eco", invoiceNo: "E/1" }), state: "pending" },
    ]).json;
    const used = new Set([...out.matchAll(/"([A-Za-z_0-9]+)":/g)].map((m) => m[1]));
    const extra = [...used].filter((k) => !fixtureKeys.has(k)).sort();
    expect(extra).toEqual(["_schema_status", "action"]);
  });

  it("writes the fixtures' own shapes: dd-mm-yyyy dates, MMYYYY period, val = taxable + heads", () => {
    const file = JSON.parse(
      build([
        { doc: doc({}), state: "accepted" },
        {
          doc: doc({ docType: "credit_note", section: "cdnr", invoiceNo: "CN/0142/26-27" }),
          state: "rejected",
        },
      ]).json,
    );
    expect(file.return_period).toBe("082026");
    expect(file.records.b2b).toEqual([
      {
        ctin: "08AAFFV3345K1ZV",
        inum: "INV/1765/26-27",
        idt: "18-08-2026",
        val: 184800,
        action: "accept",
      },
    ]);
    expect(file.records.cdnr).toEqual([
      {
        ctin: "08AAFFV3345K1ZV",
        nt: [
          { ntnum: "CN/0142/26-27", ntdt: "18-08-2026", ntty: "C", val: 184800, action: "reject" },
        ],
      },
    ]);
    expect(returnPeriod("2026-12")).toBe("122026");
  });

  it("open and deemed documents are not in the file, and are counted as omitted", () => {
    const out = build([
      { doc: doc({ invoiceNo: "A" }), state: "open" },
      { doc: doc({ invoiceNo: "B" }), state: "deemed" },
      { doc: doc({ invoiceNo: "C" }), state: "pending" },
    ]);
    expect(out.omitted).toEqual({ open: 1, deemed: 1 });
    expect(out.counts).toMatchObject({ accept: 0, reject: 0, pend: 1, total: 1 });
    expect(JSON.parse(out.json).records.b2b.map((r: { inum: string }) => r.inum)).toEqual(["C"]);
  });

  it("imports and ISD records (excluded before matching) are never written", () => {
    const out = build([
      { doc: doc({ section: "impg", supplierGstin: null, invoiceNo: "BOE-1" }), state: "accepted" },
      {
        doc: doc({ section: "isd", docType: "isd_invoice", invoiceNo: "ISD-1" }),
        state: "accepted",
      },
    ]);
    expect(out.counts.total).toBe(0);
  });

  it("is deterministic: input order does not change a byte", async () => {
    const rows: ExportRow[] = [
      { doc: doc({ invoiceNo: "Z/9", supplierGstin: "27AAAAA0000A1Z5" }), state: "accepted" },
      { doc: doc({ invoiceNo: "A/1" }), state: "rejected" },
      {
        doc: doc({ docType: "debit_note", section: "cdnr", invoiceNo: "DN/2" }),
        state: "accepted",
      },
      {
        doc: doc({ docType: "credit_note", section: "cdnr", invoiceNo: "CN/1" }),
        state: "pending",
      },
    ];
    const a = build(rows);
    const b = build([...rows].reverse());
    expect(b.json).toBe(a.json);
    expect(await exportContentHash(b.json)).toBe(await exportContentHash(a.json));
    expect(a.counts.byDocType.debit_note).toEqual({ accept: 1, reject: 0, pend: 0 });
    expect(a.fileName).toBe("ims-actions-07AABCS1234F1ZT-082026.json");
  });
});

/**
 * The M1 exit path's decisions, made through the Store exactly as the
 * worklist makes them (e2e/core-loop.spec.ts does the same in a browser):
 * import Tally + GSTR-2B, bulk-accept every row on the Matched tab, reject
 * CN/0142/26-27 with a reason. The export's sha256 is pinned here and
 * asserted equal to the downloaded file's in the e2e.
 */

describe("golden hash over the fixture month (Shakti · Aug 2026)", () => {
  it("the store-path export of the M1 core loop hashes to the golden", async () => {
    const store = new LocalStore(memoryKV(), {
      tenantId: SHAKTI.clientId,
      actor: { kind: "authenticated", id: "golden", name: "golden" },
    });
    await importPair(store, readFixture(FIXTURE_FILES.tally), readFixture(FIXTURE_FILES.gstr2b));
    const wl = await store.getWorklist(SHAKTI.clientId, SHAKTI.periodId);

    const results = wl.reconciliation.results;
    for (const [i, r] of results.entries()) {
      const id = wl.docIds[i].ims;
      if (id && tabOf(r) === "matched")
        await store.applyAction(id, { action: "accept", bulk: true });
    }
    const target = results.findIndex(
      (r) => tabOf(r) === "mismatched" && r.ims?.invoiceNo === CORE_LOOP_REJECT_INVOICE,
    );
    expect(target).toBeGreaterThan(-1);
    const rej = await store.applyAction(wl.docIds[target].ims as string, {
      action: "reject",
      reason: "Value differs from our books; supplier to issue a revised note.",
    });
    expect(rej.ok).toBe(true);

    const { file } = await buildExportFromStore({
      worklist: wl,
      getDocument: (id) => store.getDocument(id),
      gstin: GSTIN,
      taxPeriod: SHAKTI.periodId,
    });
    // Evidence only: `IMS_GOLDEN_OUT=<path>` writes the golden file out for review.
    if (process.env.IMS_GOLDEN_OUT) writeFileSync(process.env.IMS_GOLDEN_OUT, file.json);
    expect(file.counts.reject).toBe(1);
    expect(file.counts.accept).toBeGreaterThan(0);
    expect(await exportContentHash(file.json)).toBe(GOLDEN_EXPORT_SHA256);
  });
});
