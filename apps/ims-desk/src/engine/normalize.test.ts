// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * normalize.ts unit tests (S3 packet). Failing tests written first from the
 * three synthetic register fixtures' actual quirks (real CA file #1 absent
 * — D-050: synthetic only, stated per every test file's header here too).
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_MAPPINGS } from "@/ui/data/mapping-presets";
import Papa from "papaparse";
import { describe, expect, it } from "vitest";
import {
  type ColumnMapping,
  applyMapping,
  detectSourcePreset,
  inferDocType,
  mapRowsToRegisterLines,
  normalizeInvoiceNumber,
  validateRows,
} from "./normalize";
import type { RawRegisterRow } from "./types";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REGISTERS_DIR = join(__dirname, "../../../../fixtures/ims-desk/registers");

// ---------------------------------------------------------------------------
// normalizeInvoiceNumber
// ---------------------------------------------------------------------------

describe("normalizeInvoiceNumber (PRD F2 matching key)", () => {
  it("strips punctuation and case so equivalent forms compare equal", () => {
    expect(normalizeInvoiceNumber("INV-001/22-23")).toBe(normalizeInvoiceNumber("inv001/22-23"));
  });

  it("strips leading zeros inside each numeric run, not across the whole string", () => {
    expect(normalizeInvoiceNumber("INV-001/22-23")).toBe(normalizeInvoiceNumber("INV-1/22-23"));
    expect(normalizeInvoiceNumber("INV-001/22-23")).toBe("INV12223");
  });

  it("a run of all zeros collapses to a single zero, not an empty run", () => {
    expect(normalizeInvoiceNumber("PO-000")).toBe("PO0");
  });

  it("whitespace is a separator like any other punctuation", () => {
    expect(normalizeInvoiceNumber("INV 001")).toBe(normalizeInvoiceNumber("INV001"));
  });

  it("two register-fixture spellings of the same invoice normalize identically", () => {
    // GST-0764 (Tally/Busy/Zoho all use this exact spelling, see fixtures.test.ts).
    expect(normalizeInvoiceNumber("GST-0764")).toBe(normalizeInvoiceNumber("gst0764"));
  });
});

// ---------------------------------------------------------------------------
// detectSourcePreset — against the three fixture headers verbatim
// ---------------------------------------------------------------------------

function csvHeader(path: string): string[] {
  const firstLine = readFileSync(path, "utf8").split(/\r?\n/, 1)[0];
  return firstLine.split(",");
}

describe("detectSourcePreset (against the real fixture headers)", () => {
  it("detects tally", () => {
    expect(
      detectSourcePreset(
        csvHeader(join(REGISTERS_DIR, "shakti-purchase-register-aug2026-tally.csv")),
      ),
    ).toBe("tally");
  });

  it("detects busy", () => {
    expect(
      detectSourcePreset(
        csvHeader(join(REGISTERS_DIR, "shakti-purchase-register-aug2026-busy.csv")),
      ),
    ).toBe("busy");
  });

  it("detects zoho", () => {
    expect(
      detectSourcePreset(
        csvHeader(join(REGISTERS_DIR, "shakti-purchase-register-aug2026-zoho.csv")),
      ),
    ).toBe("zoho");
  });

  it("returns unknown for an unrecognized header set", () => {
    expect(detectSourcePreset(["Foo", "Bar"])).toBe("unknown");
  });
});

// ---------------------------------------------------------------------------
// applyMapping / mapRowsToRegisterLines / validateRows — a tiny synthetic
// Busy-shaped register exercising the fixture quirks directly (Indian
// grouped amounts, "%"-suffixed and bare rates, DD/MM/YYYY dates, a blank
// GSTIN for an import row).
// ---------------------------------------------------------------------------

const BUSY_MAPPING: ColumnMapping = {
  supplierGstin: "GSTIN",
  supplierName: "Supplier",
  invoiceNo: "Doc No.",
  docDate: "Doc Date",
  docType: "Doc Type",
  taxableValue: "Taxable Value",
  igst: "IGST",
  cgst: "CGST",
  sgst: "SGST",
  cess: "Cess",
  rate: "Tax Rate",
  placeOfSupply: "Place Of Supply",
};

function busyRow(overrides: Partial<Record<string, string>>): RawRegisterRow {
  return {
    GSTIN: "08AAFFV3345K1ZV",
    Supplier: "Varnika Cotton Mills",
    "Doc No.": "INV/1765/26-27",
    "Doc Date": "18/08/2026",
    "Doc Type": "Purchase",
    "Taxable Value": "176000",
    IGST: "8800",
    CGST: "",
    SGST: "",
    Cess: "",
    "Tax Rate": "5%",
    "Place Of Supply": "07",
    ...overrides,
  };
}

describe("applyMapping (real register fixture quirks)", () => {
  it("maps a single row to one document with one line, GSTIN normalized", () => {
    const docs = applyMapping([busyRow({ GSTIN: " 08aaffv3345k1zv " })], BUSY_MAPPING);
    expect(docs).toHaveLength(1);
    expect(docs[0].supplierGstin).toBe("08AAFFV3345K1ZV");
    expect(docs[0].invoiceNo).toBe("INV/1765/26-27");
    expect(docs[0].docDate).toBe("2026-08-18");
    expect(docs[0].docType).toBe("b2b_invoice");
    expect(docs[0].books).toEqual([
      {
        rate: 5,
        taxableValue: 176000,
        igst: 8800,
        cgst: 0,
        sgst: 0,
        cess: 0,
        placeOfSupply: "07",
      },
    ]);
  });

  it("a blank GSTIN column becomes null (import/BoE row), never an empty string", () => {
    const docs = applyMapping(
      [busyRow({ GSTIN: "", "Doc No.": "BOE-IMP-000456", "Doc Type": "Purchase (Import)" })],
      BUSY_MAPPING,
    );
    expect(docs[0].supplierGstin).toBeNull();
  });

  it("Indian-grouped amounts and bare/percent rates parse identically", () => {
    const percentRow = busyRow({ "Tax Rate": "18%", "Taxable Value": "1,76,000", IGST: "31,680" });
    const bareRow = busyRow({ "Tax Rate": "0.18", "Taxable Value": "176000", IGST: "31680" });
    const [pDoc] = applyMapping([percentRow], BUSY_MAPPING);
    const [bDoc] = applyMapping([bareRow], BUSY_MAPPING);
    expect(pDoc.books[0].rate).toBe(18);
    expect(bDoc.books[0].rate).toBe(18);
    expect(pDoc.books[0].taxableValue).toBe(176000);
    expect(pDoc.books[0].igst).toBe(31680);
  });

  it("credit note / debit note / ISD / ECO doc types are inferred from the mapped column", () => {
    const cn = applyMapping(
      [busyRow({ "Doc Type": "Credit Note", "Doc No.": "CN/1" })],
      BUSY_MAPPING,
    );
    const dn = applyMapping(
      [busyRow({ "Doc Type": "Debit Note", "Doc No.": "DN/1" })],
      BUSY_MAPPING,
    );
    const isd = applyMapping(
      [busyRow({ "Doc Type": "ISD Credit", "Doc No.": "ISD/1" })],
      BUSY_MAPPING,
    );
    const eco = applyMapping(
      [busyRow({ "Doc Type": "Purchase (ECO)", "Doc No.": "ECO/1" })],
      BUSY_MAPPING,
    );
    expect(cn[0].docType).toBe("credit_note");
    expect(dn[0].docType).toBe("debit_note");
    expect(isd[0].docType).toBe("isd_credit_note");
    expect(eco[0].docType).toBe("eco_document");
  });

  it("a conflicting duplicate pair is withheld from applyMapping's result (D-032, via groupRegisterLines)", () => {
    const rows = [
      busyRow({ "Doc No.": "DUP/1", "Taxable Value": "1000", IGST: "180" }),
      busyRow({ "Doc No.": "DUP/1", "Taxable Value": "2000", IGST: "360" }),
    ];
    const docs = applyMapping(rows, BUSY_MAPPING);
    expect(docs.find((d) => d.invoiceNo === "DUP/1")).toBeUndefined();
  });
});

describe("mapRowsToRegisterLines + validateRows (worker-seam building blocks)", () => {
  it("mapRowsToRegisterLines returns one RegisterLine per row, ungrouped", () => {
    const lines = mapRowsToRegisterLines(
      [busyRow({ "Doc No.": "A" }), busyRow({ "Doc No.": "A" })],
      BUSY_MAPPING,
    );
    expect(lines).toHaveLength(2);
    expect(lines[0].rowIndex).toBe(0);
    expect(lines[1].rowIndex).toBe(1);
  });

  it("flags a missing invoice number", () => {
    const issues = validateRows([busyRow({ "Doc No.": "" })], BUSY_MAPPING);
    expect(issues).toContainEqual(
      expect.objectContaining({ code: "missing_invoice_no", rowIndex: 0, field: "invoiceNo" }),
    );
  });

  it("flags an unparseable date, distinct from a missing one", () => {
    const issues = validateRows([busyRow({ "Doc Date": "not-a-date" })], BUSY_MAPPING);
    expect(issues).toContainEqual(
      expect.objectContaining({ code: "invalid_doc_date", rowIndex: 0 }),
    );

    const missing = validateRows([busyRow({ "Doc Date": "" })], BUSY_MAPPING);
    expect(missing).toContainEqual(
      expect.objectContaining({ code: "missing_doc_date", rowIndex: 0 }),
    );
  });

  it("does not flag an empty GSTIN (import/BoE rows are legitimate)", () => {
    const issues = validateRows([busyRow({ GSTIN: "" })], BUSY_MAPPING);
    expect(issues.find((i) => i.field === "supplierGstin")).toBeUndefined();
  });

  it("a malformed GSTIN and a checksum failure get distinct D-028 messages", () => {
    const malformed = validateRows([busyRow({ GSTIN: "NOT-A-GSTIN" })], BUSY_MAPPING);
    expect(malformed).toContainEqual(expect.objectContaining({ code: "gstin_malformed" }));

    // 36AAGFN2245M1ZZ: same fixture used in fixtures.test.ts as the
    // deliberate checksum-mismatch exception (correct check digit is "2").
    const checksumFail = validateRows([busyRow({ GSTIN: "36AAGFN2245M1ZZ" })], BUSY_MAPPING);
    expect(checksumFail).toContainEqual(
      expect.objectContaining({ code: "gstin_checksum_mismatch" }),
    );
    expect(checksumFail[0].message).toContain("check digit");
  });

  it("flags an unparseable taxable amount", () => {
    const issues = validateRows([busyRow({ "Taxable Value": "not-a-number" })], BUSY_MAPPING);
    expect(issues).toContainEqual(expect.objectContaining({ code: "invalid_amount", rowIndex: 0 }));
  });

  it("a clean row produces no issues", () => {
    expect(validateRows([busyRow({})], BUSY_MAPPING)).toEqual([]);
  });
});

describe("inferDocType", () => {
  it("defaults to b2b_invoice when no docType column is mapped", () => {
    const mapping: ColumnMapping = { ...BUSY_MAPPING, docType: undefined };
    expect(inferDocType(busyRow({ "Doc Type": "Credit Note" }), mapping)).toBe("b2b_invoice");
  });
});

// ---------------------------------------------------------------------------
// S11: the optional reverse-charge column (4A(3) is sourced from books)
// ---------------------------------------------------------------------------

describe("ColumnMapping.reverseCharge (S11, additive)", () => {
  const rcmRow = (rcm: string) => busyRow({ "RCM Applicable": rcm });

  it("a mapped Yes/Y/True/1 cell marks the document reverse-charge; No/blank leaves the key absent", () => {
    const withCol: ColumnMapping = { ...BUSY_MAPPING, reverseCharge: "RCM Applicable" };
    for (const yes of ["Yes", "yes", "Y", "TRUE", "1"]) {
      expect(applyMapping([rcmRow(yes)], withCol)[0].reverseCharge).toBe(true);
    }
    for (const no of ["No", "", "N", "0"]) {
      expect("reverseCharge" in applyMapping([rcmRow(no)], withCol)[0]).toBe(false);
    }
  });

  it("without the column mapped, no row is reverse-charge (the pre-S11 behaviour)", () => {
    expect("reverseCharge" in applyMapping([rcmRow("Yes")], BUSY_MAPPING)[0]).toBe(false);
  });

  it("the Busy fixture's own RCM column marks its RCM rows (>= 4, as fixtures.test.ts counts)", () => {
    const text = readFileSync(
      join(REGISTERS_DIR, "shakti-purchase-register-aug2026-busy.csv"),
      "utf8",
    );
    const rows = Papa.parse<RawRegisterRow>(text, { header: true, skipEmptyLines: true }).data;
    const docs = applyMapping(rows, { ...BUSY_MAPPING, reverseCharge: "RCM Applicable" });
    expect(docs.filter((d) => d.reverseCharge).length).toBeGreaterThanOrEqual(4);
  });
});

// ---------------------------------------------------------------------------
// S11b: the optional ITC-eligibility column (4B(1) is sourced from books, D-057)
// ---------------------------------------------------------------------------

describe("ColumnMapping.itcEligibility (S11b, additive)", () => {
  const eligRow = (v: string) => busyRow({ "ITC Status": v });
  const withCol: ColumnMapping = { ...BUSY_MAPPING, itcEligibility: "ITC Status" };

  it("a mapped blocked / s.17(5) / ineligible cell marks the document blocked", () => {
    for (const v of ["Blocked u/s 17(5)", "blocked", "Sec 17 (5)", "Ineligible", "Not Eligible"]) {
      expect(applyMapping([eligRow(v)], withCol)[0].itcBlocked17_5).toBe(true);
    }
  });

  it("a mapped eligible / not-applicable / blank cell carries the key as false (the column is mapped)", () => {
    for (const v of ["Eligible", "Not Applicable", "", "Inputs"]) {
      expect(applyMapping([eligRow(v)], withCol)[0].itcBlocked17_5).toBe(false);
    }
  });

  it("without the column mapped, the key is absent (the tie-out falls back to the portal)", () => {
    const doc = applyMapping([eligRow("Blocked u/s 17(5)")], BUSY_MAPPING)[0];
    expect("itcBlocked17_5" in doc).toBe(false);
  });

  it("a multi-rate document with one blocked row is blocked as a whole (the conservative side)", () => {
    const a = eligRow("Eligible");
    const b = { ...eligRow("Blocked u/s 17(5)"), "Tax Rate": "18%", IGST: "31680" };
    const docs = applyMapping([a, b], withCol);
    expect(docs).toHaveLength(1);
    expect(docs[0].itcBlocked17_5).toBe(true);
  });

  it("the three fixture presets map their own eligibility column: exactly one blocked row each", () => {
    for (const preset of ["busy", "tally", "zoho"] as const) {
      const text = readFileSync(
        join(REGISTERS_DIR, `shakti-purchase-register-aug2026-${preset}.csv`),
        "utf8",
      );
      const rows = Papa.parse<RawRegisterRow>(text, { header: true, skipEmptyLines: true }).data;
      const docs = applyMapping(rows, DEFAULT_MAPPINGS[preset]);
      expect(docs.filter((d) => d.itcBlocked17_5 === true).map((d) => d.invoiceNo)).toEqual([
        "RIW/0212/26-27",
      ]);
      expect(docs.every((d) => typeof d.itcBlocked17_5 === "boolean")).toBe(true);
    }
  });
});
