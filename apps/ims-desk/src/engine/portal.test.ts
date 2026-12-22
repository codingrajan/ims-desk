// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * SYNTHETIC ONLY. The real 2B / IMS-dashboard download has not been read
 * (D-050): these tests run against fixtures/ims-desk/portal/*, whose schema
 * is the documented best guess, and against inline GSTR-2A / unknown-version
 * payloads built here. When the real file lands, the fixtures change, not
 * these assertions.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  PortalRecordError,
  PortalSchemaMismatchError,
  UnknownPortalSchemaError,
  detectPortalSchema,
  parsePortalJson,
} from "./portal";
import type { PortalDocument } from "./types";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PORTAL_DIR = join(__dirname, "../../../../fixtures/ims-desk/portal");
const imsJson = JSON.parse(
  readFileSync(join(PORTAL_DIR, "ims-dashboard-07AABCS1234F1ZT-082026.json"), "utf8"),
);
const gstr2bJson = JSON.parse(
  readFileSync(join(PORTAL_DIR, "gstr2b-07AABCS1234F1ZT-082026.json"), "utf8"),
);

// normalize.ts `normalizeInvoiceNumber` is S3's; these tests pin the portal
// side's own behaviour with an identity key so they do not depend on it.
const opts = { normalizeInvoiceNo: (raw: string) => raw };
const ims = parsePortalJson(imsJson, opts);
const g2b = parsePortalJson(gstr2bJson, opts);

function byNo(docs: PortalDocument[], invoiceNo: string): PortalDocument {
  const found = docs.filter((d) => d.invoiceNo === invoiceNo);
  expect(found).toHaveLength(1);
  return found[0];
}

describe("detectPortalSchema (synthetic only)", () => {
  it("names the IMS dashboard and the GSTR-2B download by their discriminator", () => {
    expect(detectPortalSchema(imsJson)).toBe("ims_dashboard");
    expect(detectPortalSchema(gstr2bJson)).toBe("gstr2b");
  });

  it("rejects GSTR-2A naming what was expected and what was found (03-import.html §S2)", () => {
    const gstr2a = { schema: "gstr2a_v1", data: { gstin: "07AABCS1234F1ZT", fp: "082026" } };
    let err: unknown;
    try {
      parsePortalJson(gstr2a, opts);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(PortalSchemaMismatchError);
    const e = err as PortalSchemaMismatchError;
    expect(e.found).toBe("GSTR-2A");
    expect(e.expected).toEqual(["IMS dashboard JSON (schema v2.1)", "GSTR-2B JSON"]);
    expect(e.title).toBe("This looks like GSTR-2A");
    expect(e.message).toContain("Expected the IMS dashboard JSON (schema v2.1), or GSTR-2B JSON");
    expect(e.message).toContain("Nothing was imported");
    expect(() => detectPortalSchema(gstr2a)).toThrow(PortalSchemaMismatchError);
  });

  it("version guard: an unknown version of a known download names the version seen", () => {
    expect(() => parsePortalJson({ ...imsJson, schema: "ims_dashboard_v3.0" }, opts)).toThrow(
      new UnknownPortalSchemaError("ims_dashboard_v3.0"),
    );
    expect(() => parsePortalJson({ ...gstr2bJson, schema: "gstr2b_v2" }, opts)).toThrow(
      "unrecognised portal JSON schema version: gstr2b_v2",
    );
  });

  it("version guard: no discriminator at all is its own readable error", () => {
    expect(() => detectPortalSchema({ records: {} })).toThrow(
      "portal JSON has no schema-version field",
    );
    expect(() => detectPortalSchema("not json")).toThrow(UnknownPortalSchemaError);
  });
});

describe("parsePortalJson — header + rate-wise lines (D-032, synthetic only)", () => {
  it("reads every record of every section in both downloads", () => {
    // b2b 29, cdnr 6 notes, eco 1, impg 3, isd 3 — enumerated from the fixture files (S5 added the mockup rows).
    for (const r of [ims, g2b]) {
      expect(r.documents).toHaveLength(42);
      const bySection = r.documents.reduce<Record<string, number>>((acc, d) => {
        acc[d.section ?? "?"] = (acc[d.section ?? "?"] ?? 0) + 1;
        return acc;
      }, {});
      expect(bySection).toEqual({ b2b: 29, cdnr: 6, eco: 1, impg: 3, isd: 3 });
    }
    expect(ims.kind).toBe("ims_dashboard");
    expect(ims.schemaVersion).toBe("ims_dashboard_v2.1");
    expect(g2b.kind).toBe("gstr2b");
    expect(g2b.schemaVersion).toBe("gstr2b_v1");
    expect(ims.documents.every((d) => d.source === "ims_dashboard")).toBe(true);
    expect(g2b.documents.every((d) => d.source === "gstr2b")).toBe(true);
  });

  it("normalizes a b2b invoice: ISO date, typed line, flags", () => {
    const d = byNo(ims.documents, "INV/1765/26-27");
    expect(d).toMatchObject({
      supplierGstin: "08AAFFV3345K1ZV",
      invoiceNoNorm: "INV/1765/26-27",
      docDate: "2026-08-18",
      docType: "b2b_invoice",
      itcEligible: true,
      blockedUnder17_5: false,
      section: "b2b",
    });
    expect(d.ims).toEqual([
      {
        rate: 5,
        taxableValue: 176000,
        igst: 0,
        cgst: 4400,
        sgst: 4400,
        cess: 0,
        placeOfSupply: "07",
      },
    ]);
  });

  it("keeps a multi-rate record as one document with one line per rate", () => {
    const d = byNo(g2b.documents, "SPL/0311");
    expect(d.ims.map((l) => l.rate)).toEqual([5, 18]);
  });

  it("one BoE: impg reads boe_num/boe_date, no supplier GSTIN", () => {
    const boe = byNo(g2b.documents, "BOE-IMP-000456");
    expect(boe).toMatchObject({
      supplierGstin: null,
      docDate: "2026-08-04",
      docType: "b2b_invoice",
      section: "impg",
    });
    expect(boe.ims).toHaveLength(1);
    expect(boe.ims[0].rate).toBe(18);
  });

  it("impgsez is read like impg (no fixture carries one — inline)", () => {
    const r = parsePortalJson(
      {
        schema: "gstr2b_v1",
        data: {
          gstin: "07AABCS1234F1ZT",
          fp: "082026",
          docdata: {
            impgsez: [
              {
                boe_num: "BOE-SEZ-000001",
                boe_date: "05-08-2026",
                val: 118000,
                itms: [{ num: 1, itm_det: { txval: 100000, rt: 18, iamt: 18000 } }],
              },
            ],
          },
        },
      },
      opts,
    );
    expect(r.documents).toHaveLength(1);
    expect(r.documents[0]).toMatchObject({ section: "impgsez", supplierGstin: null });
    expect(r.documents[0].ims[0]).toMatchObject({ igst: 18000, cgst: 0, sgst: 0, cess: 0 });
  });

  it("two CNs: cdnr notes flatten to credit_note documents under the supplier's GSTIN", () => {
    const cn1 = byNo(ims.documents, "CN/0142/26-27");
    const cn2 = byNo(ims.documents, "CN/0088/26-27");
    expect(cn1).toMatchObject({
      supplierGstin: "06AAAFK7723N1Z3",
      docType: "credit_note",
      docDate: "2026-08-09",
      section: "cdnr",
    });
    expect(cn2).toMatchObject({ supplierGstin: "29AABCD5567P1ZX", docType: "credit_note" });
    expect(cn1.ims[0]).toMatchObject({ taxableValue: 45300, igst: 8154 });
    expect(byNo(ims.documents, "DN/0044/26-27").docType).toBe("debit_note");
  });

  it("eco and isd sections take their doc types", () => {
    expect(byNo(ims.documents, "ECO/0912").docType).toBe("eco_document");
    expect(byNo(ims.documents, "ISD/AUG/0001")).toMatchObject({
      docType: "isd_invoice",
      supplierGstin: "27AABCS1234F2ZQ",
      section: "isd",
    });
  });

  it("carries the s.17(5) blocked marker and the 2B availability flag", () => {
    expect(byNo(g2b.documents, "RIW/0212/26-27")).toMatchObject({
      itcEligible: false,
      blockedUnder17_5: true,
    });
  });

  it("law (D-028): coal at 18% carries no compensation cess", () => {
    const coal = byNo(g2b.documents, "INV/0455/26-27");
    expect(coal.ims).toHaveLength(1);
    expect(coal.ims[0].rate).toBe(18);
    expect(coal.ims[0].cess).toBe(0);
  });

  it("uses the supplied invoice-number key", () => {
    const r = parsePortalJson(imsJson, { normalizeInvoiceNo: (raw) => raw.toLowerCase() });
    expect(byNo(r.documents, "INV/1765/26-27").invoiceNoNorm).toBe("inv/1765/26-27");
  });

  it("rejects a record it cannot read, naming where", () => {
    const bad = structuredClone(imsJson);
    bad.records.b2b[0].idt = "2026-08-18";
    expect(() => parsePortalJson(bad, opts)).toThrow(PortalRecordError);
    expect(() => parsePortalJson(bad, opts)).toThrow("b2b[0]");
    const noItems = structuredClone(imsJson);
    noItems.records.cdnr[0].nt[0].itms = undefined;
    expect(() => parsePortalJson(noItems, opts)).toThrow("cdnr[0].nt[0]");
  });
});
