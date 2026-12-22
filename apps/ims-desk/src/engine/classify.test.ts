// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * SYNTHETIC ONLY. Books-side records are read from the Tally fixture with a
 * minimal test-local mapper (normalize.ts is S3's, not exercised here);
 * portal records come from fixtures/ims-desk/portal/* through portal.ts. No
 * real 2B / IMS-dashboard file has been read (D-050).
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  classify,
  filingStatus,
  imsFilingGuard,
  isBulkAcceptable,
  isExcludedFromChase,
  pendLimitTaxPeriods,
  staysOnChase,
} from "./classify";
import { parsePortalJson } from "./portal";
import type { Classification, DocType, NormalizedDocument, PortalDocument } from "./types";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURES = join(__dirname, "../../../../fixtures/ims-desk");
const opts = { normalizeInvoiceNo: (raw: string) => raw };
const ims = parsePortalJson(
  JSON.parse(
    readFileSync(join(FIXTURES, "portal/ims-dashboard-07AABCS1234F1ZT-082026.json"), "utf8"),
  ),
  opts,
).documents;
const g2b = parsePortalJson(
  JSON.parse(readFileSync(join(FIXTURES, "portal/gstr2b-07AABCS1234F1ZT-082026.json"), "utf8")),
  opts,
).documents;

// --- minimal Tally-row mapper (no quoted fields in this file) --------------
const VOUCHER_DOC_TYPE: Record<string, DocType> = {
  Purchase: "b2b_invoice",
  "Purchase (Import)": "b2b_invoice",
  "Purchase (ECO)": "eco_document",
  "Credit Note": "credit_note",
  "Debit Note": "debit_note",
  "ISD Credit": "isd_invoice",
};
function num(s: string): number {
  return s === "" ? 0 : Number(s);
}
function rate(s: string): number | null {
  if (s === "") return null;
  const n = Number(s.replace("%", ""));
  return n < 1 ? Math.round(n * 100) : n;
}
const [header, ...rows] = readFileSync(
  join(FIXTURES, "registers/shakti-purchase-register-aug2026-tally.csv"),
  "utf8",
)
  .trim()
  .split("\n")
  .map((l) => l.split(","));
const col = (name: string) => header.indexOf(name);
const books: NormalizedDocument[] = rows.map((r) => {
  const [dd, mm, yy] = r[col("Bill Dt.")].split(/[-/]/);
  return {
    supplierGstin: r[col("GST No.")] || null,
    supplierName: r[col("Party Name")],
    invoiceNo: r[col("Voucher No.")],
    invoiceNoNorm: r[col("Voucher No.")],
    docDate: `${yy.length === 2 ? `20${yy}` : yy}-${mm}-${dd}`,
    docType: VOUCHER_DOC_TYPE[r[col("Voucher Type")]],
    reverseCharge: r[col("Is Reverse Charge")] === "Yes",
    books: [
      {
        rate: rate(r[col("Rate")]),
        taxableValue: num(r[col("Taxable Amt")]),
        igst: num(r[col("IGST Amt")]),
        cgst: num(r[col("CGST Amt")]),
        sgst: num(r[col("SGST/UTGST Amt")]),
        cess: num(r[col("Cess Amt")]),
        placeOfSupply: r[col("Place of Supply")],
      },
    ],
  };
});

function one<T extends { invoiceNo: string }>(docs: T[], invoiceNo: string): T {
  const found = docs.filter((d) => d.invoiceNo === invoiceNo);
  expect(found).toHaveLength(1);
  return found[0];
}

describe("classify — books side (synthetic only)", () => {
  it("RCM rows: all four reverse-charge register rows are excluded_rcm", () => {
    const rcm = books.filter((d) => d.reverseCharge);
    expect(rcm.map((d) => d.invoiceNo)).toEqual(["ALC/0091", "SGT/0456", "OSS/0212", "RSE/0078"]);
    for (const d of rcm) expect(classify(d)).toBe("excluded_rcm");
    // The same rows with the flag off would be matched: the flag, not the numbers, excludes them.
    for (const d of rcm) expect(classify({ ...d, reverseCharge: false })).toBe("matchable");
  });

  it("one BoE (books): no supplier GSTIN ⇒ excluded_import", () => {
    expect(classify(one(books, "BOE-IMP-000456"))).toBe("excluded_import");
  });

  it("ISD credits are excluded_isd", () => {
    expect(classify(one(books, "ISD/AUG/0001"))).toBe("excluded_isd");
  });

  it("an exempt row (no rate, no tax) is exempt", () => {
    expect(classify(one(books, "PUR/E101"))).toBe("exempt");
  });

  it("two CNs classify matchable as credit notes", () => {
    for (const no of ["CN/0142/26-27", "CN/0088/26-27"]) {
      const cn = one(books, no);
      expect(cn.docType).toBe("credit_note");
      expect(classify(cn)).toBe("matchable");
    }
  });

  it("enumerated split of the 53 register rows", () => {
    const counts = books.reduce<Record<string, number>>((acc, d) => {
      const c = classify(d);
      acc[c] = (acc[c] ?? 0) + 1;
      return acc;
    }, {});
    // README class-coverage: RCM 4, IMPG 3, ISD 3, exempt 8 (6 filler + Ramesh's books-side entry + Ganesh Flour Mills, S5).
    expect(counts).toEqual({
      excluded_rcm: 4,
      excluded_import: 3,
      excluded_isd: 3,
      exempt: 8,
      matchable: 35,
    });
  });
});

describe("classify — portal side (synthetic only)", () => {
  it("one BoE (2B impg) is excluded_import", () => {
    expect(classify(one(g2b, "BOE-IMP-000456"))).toBe("excluded_import");
  });

  it("section decides import even if a SEZ record carried a GSTIN", () => {
    const boe = one(g2b, "BOE-IMP-000456");
    expect(classify({ ...boe, section: "impgsez", supplierGstin: "07AABCS1234F1ZT" })).toBe(
      "excluded_import",
    );
  });

  it("isd section is excluded_isd", () => {
    expect(classify(one(g2b, "ISD/AUG/0002"))).toBe("excluded_isd");
  });

  it("an exempt row (0% filed) is exempt on the portal side too", () => {
    expect(classify(one(ims, "PUR/E101"))).toBe("exempt");
  });

  it("Ramesh Traders: books exempt, portal 18% — each side is classified as filed", () => {
    expect(classify(one(books, "INV/0987/26-27"))).toBe("exempt");
    expect(classify(one(ims, "INV/0987/26-27"))).toBe("matchable");
  });

  it("two CNs are matchable credit notes", () => {
    for (const no of ["CN/0142/26-27", "CN/0088/26-27"]) {
      expect(one(ims, no).docType).toBe("credit_note");
      expect(classify(one(ims, no))).toBe("matchable");
    }
  });

  it("law (D-028): the coal row, 18% with no cess, is an ordinary matchable record", () => {
    expect(classify(one(g2b, "INV/0455/26-27"))).toBe("matchable");
  });
});

describe("isExcludedFromChase — exempt is match-but-never-chase (PRD Round-2)", () => {
  it("only matchable records can reach the chase list", () => {
    const all: Classification[] = [
      "excluded_rcm",
      "excluded_import",
      "excluded_isd",
      "exempt",
      "matchable",
    ];
    expect(all.filter((c) => !isExcludedFromChase(c))).toEqual(["matchable"]);
  });
});

describe("filing status — one seam (D-043, D-050; synthetic only)", () => {
  it("an unfiled IMS row: IMS-dashboard records read `unknown` ⇒ in-IMS-unfiled", () => {
    const d = one(ims, "INV/1765/26-27");
    expect(filingStatus(d)).toBe("unknown");
    expect(imsFilingGuard(d)).toBe("in_ims_unfiled");
    expect(isBulkAcceptable(d)).toBe(false);
    expect(staysOnChase(d)).toBe(true);
  });

  it("every IMS-dashboard record is unknown — no field is observed", () => {
    expect(ims.filter((d) => filingStatus(d) !== "unknown")).toEqual([]);
  });

  it("the same record in the 2B is filed, bulk-acceptable, off the chase list", () => {
    const d = one(g2b, "INV/1765/26-27");
    expect(filingStatus(d)).toBe("filed");
    expect(imsFilingGuard(d)).toBe("filed");
    expect(isBulkAcceptable(d)).toBe(true);
    expect(staysOnChase(d)).toBe(false);
  });

  it("a record with no source is treated as unknown (conservative)", () => {
    const { source: _s, ...bare } = one(g2b, "INV/1765/26-27");
    expect(filingStatus(bare as PortalDocument)).toBe("unknown");
    expect(isBulkAcceptable(bare as PortalDocument)).toBe(false);
  });

  it("unfiled exempt / excluded rows are still never bulk-acceptable but never chased", () => {
    for (const no of ["PUR/E101", "BOE-IMP-000456", "ISD/AUG/0001"]) {
      const d = one(ims, no);
      expect(imsFilingGuard(d)).toBe("in_ims_unfiled");
      expect(isBulkAcceptable(d)).toBe(false);
      expect(staysOnChase(d)).toBe(false);
    }
  });
});

describe("law facts (D-028)", () => {
  it("credit notes may be pended for one tax period; other types carry no limit here", () => {
    expect(pendLimitTaxPeriods("credit_note")).toBe(1);
    expect(pendLimitTaxPeriods("b2b_invoice")).toBeNull();
    expect(pendLimitTaxPeriods("debit_note")).toBeNull();
  });
});
