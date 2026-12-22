// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * The matcher's edge-case suite (S5, PRD F2 acceptance: ≥30 named cases,
 * incl. every D-032 multi-rate / conflicting-duplicate case).
 *
 * SYNTHETIC ONLY. Real CA files #2–3 are absent (D-050): the inline cases are
 * built here, and the fixture block reads fixtures/ims-desk (synthetic, see
 * its README) through the real normalizer and portal parser. The last block
 * reproduces every worklist row drawn in design/ims-desk/mockups/02-worklist.html
 * from those fixtures — supplier, document, bucket, Δ and trace — parsing the
 * mockup itself, so a drawn row the engine cannot produce turns this red.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseCsvText } from "../worker/parse-core";
import { summarizeBuckets, summarizeWorklist } from "./buckets";
import { DEFAULT_MATCH_OPTIONS, type MatchOptions, matchDocuments, reconcile } from "./match";
import { type ColumnMapping, groupRegisterLines, mapRowsToRegisterLines } from "./normalize";
import { normalizeInvoiceNumber } from "./normalize";
import { parsePortalJson } from "./portal";
import { explainAmountDifference, formatDelta } from "./trace";
import type {
  MatchResult,
  NormalizedDocument,
  PortalDocument,
  Reconciliation,
  TaxLine,
} from "./types";

// ---------------------------------------------------------------------------
// Inline builders
// ---------------------------------------------------------------------------

const G = "27AAFFB2290H1ZK"; // valid (fixture GSTIN)
const G2 = "24AAOFO9987T1ZP"; // valid, a different taxpayer
const OPTS: MatchOptions = { amountToleranceRupees: 1, taxPeriod: "2026-08" };

function ln(rate: number | null, taxable: number, heads: Partial<TaxLine> = {}): TaxLine {
  return {
    rate,
    taxableValue: taxable,
    igst: 0,
    cgst: 0,
    sgst: 0,
    cess: 0,
    placeOfSupply: "07",
    ...heads,
  };
}

/** Inter-state line: IGST at the rate, whole rupees. */
function ig(rate: number, taxable: number): TaxLine {
  return ln(rate, taxable, { igst: Math.round((taxable * rate) / 100) });
}

/** Intra-state line: CGST + SGST halves. */
function cs(rate: number, taxable: number): TaxLine {
  const half = Math.round((taxable * rate) / 200);
  return ln(rate, taxable, { cgst: half, sgst: half });
}

function bk(
  no: string,
  lines: TaxLine[],
  over: Partial<NormalizedDocument> = {},
): NormalizedDocument {
  return {
    supplierGstin: G,
    supplierName: "Synthetic Supplier",
    invoiceNo: no,
    invoiceNoNorm: no,
    docDate: "2026-08-10",
    docType: "b2b_invoice",
    books: lines,
    ...over,
  };
}

function im(no: string, lines: TaxLine[], over: Partial<PortalDocument> = {}): PortalDocument {
  return {
    supplierGstin: G,
    invoiceNo: no,
    invoiceNoNorm: no,
    docDate: "2026-08-10",
    docType: "b2b_invoice",
    ims: lines,
    itcEligible: true,
    blockedUnder17_5: false,
    source: "gstr2b",
    section: "b2b",
    ...over,
  };
}

function one(books: NormalizedDocument[], ims: PortalDocument[], o = OPTS): MatchResult {
  const results = matchDocuments(books, ims, o);
  expect(results).toHaveLength(1);
  return results[0];
}

// ---------------------------------------------------------------------------
// Keys: GSTIN + normalised number + FY
// ---------------------------------------------------------------------------

describe("keys — GSTIN + normalised invoice number + FY", () => {
  it("01 exact match on one rate → matched, trace names the key", () => {
    const r = one([bk("INV/0101/26-27", [ig(18, 50000)])], [im("INV/0101/26-27", [ig(18, 50000)])]);
    expect(r.bucket).toBe("matched");
    expect(r.ruleTrace).toBe(
      "Rule trace: Matched on GSTIN + normalised invoice number + FY 26-27; every figure agrees.",
    );
    expect(r.delta).toEqual({ taxable: 0, tax: 0 });
    expect(r.fy).toBe("2026-27");
  });

  it("02 punctuation and case variants of one number match (INV-001/22-23 ≡ inv001/22-23)", () => {
    const r = one(
      [bk("INV-001/22-23", [ig(18, 1000)], { docDate: "2026-08-01" })],
      [im("inv001/22-23", [ig(18, 1000)], { docDate: "2026-08-01" })],
    );
    expect(r.bucket).toBe("matched");
  });

  it("03 leading zeros are stripped from the serial (INV/0045 ≡ INV/45)", () => {
    expect(one([bk("INV/0045", [ig(5, 2000)])], [im("INV/45", [ig(5, 2000)])]).bucket).toBe(
      "matched",
    );
  });

  it("04 the key uses the record's own number, not a stale invoiceNoNorm", () => {
    const r = one(
      [bk("GST-0764", [ig(18, 100)], { invoiceNoNorm: "stale" })],
      [im("GST/764", [ig(18, 100)], { invoiceNoNorm: "GST/764" })],
    );
    expect(r.bucket).toBe("matched");
  });

  it("05 GSTIN compared case- and space-insensitively", () => {
    const r = one(
      [bk("A-1", [ig(18, 100)], { supplierGstin: ` ${G.toLowerCase()} ` })],
      [im("A-1", [ig(18, 100)])],
    );
    expect(r.bucket).toBe("matched");
  });

  it("06 the same number in another FY is a different document (duplicate numbers across FYs)", () => {
    const res = matchDocuments(
      [bk("CN/0088", [ig(18, 1000)], { docDate: "2025-03-20" })],
      [im("CN/0088", [ig(18, 1000)], { docDate: "2026-08-12" })],
      OPTS,
    );
    expect(res.map((r) => [r.bucket, r.fy])).toEqual([
      ["not_filed", "2024-25"],
      ["in_ims_only", "2026-27"],
    ]);
  });

  it("07 two FYs of one number on both sides each pair with their own FY", () => {
    const res = matchDocuments(
      [
        bk("CN/0088", [ig(18, 1000)], { docDate: "2024-11-02" }),
        bk("CN/0088", [ig(18, 5000)], { docDate: "2026-08-12" }),
      ],
      [
        im("CN/0088", [ig(18, 5000)], { docDate: "2026-08-12" }),
        im("CN/0088", [ig(18, 1000)], { docDate: "2024-11-02" }),
      ],
      { amountToleranceRupees: 1 },
    );
    expect(res.map((r) => [r.fy, r.bucket])).toEqual([
      ["2024-25", "matched"],
      ["2026-27", "matched"],
    ]);
  });

  it("08 the same number under a different valid GSTIN is a different taxpayer — never paired", () => {
    const res = matchDocuments(
      [bk("X/1", [ig(18, 100)])],
      [im("X/1", [ig(18, 100)], { supplierGstin: G2 })],
      OPTS,
    );
    expect(res.map((r) => r.bucket)).toEqual(["not_filed", "in_ims_only"]);
    expect(res.every((r) => r.keyFailure === undefined)).toBe(true);
  });

  it("09 GSTIN check-digit failure (02-worklist.html, Nandivara): one row, not a match, corrupt registration", () => {
    const r = one(
      [bk("INV/0334/26-27", [ig(18, 218900)], { supplierGstin: "36AAGFN2245M1Z2" })],
      [im("INV/0334/26-27", [ig(18, 218900)], { supplierGstin: "36AAGFN2245M1ZZ" })],
    );
    expect(r.bucket).toBe("mismatched");
    expect(r.keyFailure).toBe("gstin_check_digit");
    expect(r.books && r.ims).toBeTruthy();
    expect(r.ruleTrace).toContain("Not matched: ");
    expect(r.ruleTrace).toContain("books 36AAGFN2245M1Z2 · IMS 36AAGFN2245M1ZZ");
    expect(r.ruleTrace).toContain("fails the check digit (it computes to 2)");
    expect(r.ruleTrace).toContain("not a different taxpayer");
  });

  it("10 the doc type is part of the comparison: an invoice never matches a debit note", () => {
    const r = one(
      [bk("N/5", [ig(18, 100)])],
      [im("N/5", [ig(18, 100)], { docType: "debit_note", section: "cdnr" })],
    );
    expect(r.bucket).toBe("mismatched");
    expect(r.ruleTrace).toContain("doc type differs: books B2B invoice, IMS debit note");
  });

  it("11 a credit note matches a credit note on its own key", () => {
    const r = one(
      [bk("CN/0201/26-27", [cs(18, 12000)], { docType: "credit_note" })],
      [im("CN/0201/26-27", [cs(18, 12000)], { docType: "credit_note", section: "cdnr" })],
    );
    expect(r.bucket).toBe("matched");
  });
});

// ---------------------------------------------------------------------------
// Tolerance ±₹1 — header totals AND per rate
// ---------------------------------------------------------------------------

describe("tolerance ±₹1 on header totals and per rate", () => {
  it("12 paise difference (Trimurti) matches clean; the trace reads books against IMS", () => {
    const r = one(
      [bk("INV/1120/26-27", [ln(18, 84200, { igst: 15156 })])],
      [im("INV/1120/26-27", [ln(18, 84200.4, { igst: 15156.07 })])],
    );
    expect(r.bucket).toBe("matched");
    expect(r.delta).toEqual({ taxable: 0.4, tax: 0.07 });
    expect(r.ruleTrace).toBe(
      "Tolerance match: Matched on GSTIN + normalised invoice number + FY 26-27; " +
        "taxable books 84,200.00 against IMS 84,200.40; IGST books 15,156.00 against IMS 15,156.07; " +
        "inside the ±₹1 rule.",
    );
  });

  it("13 exactly ₹1.00 is inside the rule", () => {
    expect(
      one([bk("T/1", [ln(18, 1000, { igst: 180 })])], [im("T/1", [ln(18, 1001, { igst: 180 })])])
        .bucket,
    ).toBe("matched");
  });

  it("14 ₹1.01 is outside the rule", () => {
    expect(
      one([bk("T/2", [ln(18, 1000, { igst: 180 })])], [im("T/2", [ln(18, 1001.01, { igst: 180 })])])
        .bucket,
    ).toBe("mismatched");
  });

  it("15 each rate inside ₹1 but the header outside → mismatched (tolerance applies to both)", () => {
    const r = one(
      [
        bk("T/3", [
          ln(5, 1000, { igst: 50 }),
          ln(12, 1000, { igst: 120 }),
          ln(18, 1000, { igst: 180 }),
        ]),
      ],
      [
        im("T/3", [
          ln(5, 1000.9, { igst: 50 }),
          ln(12, 1000.9, { igst: 120 }),
          ln(18, 1000.9, { igst: 180 }),
        ]),
      ],
    );
    expect(r.lines?.linesAgree).toBe(true);
    expect(r.lines?.headerAgrees).toBe(false);
    expect(r.bucket).toBe("mismatched");
  });

  it("16 a custom tolerance is honoured", () => {
    const r = one([bk("T/4", [ig(18, 1000)])], [im("T/4", [ln(18, 1004, { igst: 180 })])], {
      ...OPTS,
      amountToleranceRupees: 5,
    });
    expect(r.bucket).toBe("matched");
    expect(DEFAULT_MATCH_OPTIONS.amountToleranceRupees).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Figures: amounts, heads, rates
// ---------------------------------------------------------------------------

describe("figures — amounts, heads, rates", () => {
  it("17 head mismatch (Varnika): IGST booked, CGST+SGST filed, equal total → head_mismatch", () => {
    const r = one(
      [bk("INV/1765/26-27", [ln(5, 176000, { igst: 8800 })], { supplierGstin: "08AAFFV3345K1ZV" })],
      [
        im("INV/1765/26-27", [ln(5, 176000, { cgst: 4400, sgst: 4400 })], {
          supplierGstin: "08AAFFV3345K1ZV",
        }),
      ],
    );
    expect(r.bucket).toBe("head_mismatch");
    expect(r.delta).toEqual({ taxable: 0, tax: 0 });
    expect(r.ruleTrace).toBe(
      "Head mismatch: Books charge IGST 8,800; IMS reports CGST 4,400 + SGST 4,400; tax total is equal, the head is not.",
    );
  });

  it("18 different heads AND a different amount is mismatched, not head_mismatch", () => {
    const r = one(
      [bk("H/2", [ln(18, 1000, { igst: 180 })])],
      [im("H/2", [ln(18, 1100, { cgst: 99, sgst: 99 })])],
    );
    expect(r.bucket).toBe("mismatched");
  });

  it("19 taxable differs (Kwality CN): books higher, head delta named", () => {
    const r = one(
      [bk("CN/0142/26-27", [ln(18, 46500, { igst: 8370 })], { docType: "credit_note" })],
      [
        im("CN/0142/26-27", [ln(18, 45300, { igst: 8154 })], {
          docType: "credit_note",
          section: "cdnr",
        }),
      ],
    );
    expect(r.bucket).toBe("mismatched");
    expect(r.delta).toEqual({ taxable: -1200, tax: -216 });
    expect(r.ruleTrace).toBe(
      "Rule trace: Matched on GSTIN + normalised invoice number + FY 26-27; taxable differs 1,200 (books higher), IGST 216.",
    );
  });

  it("20 IMS higher (Ekta) reads IMS higher", () => {
    const r = one(
      [bk("INV/0456/26-27", [ig(18, 296000)])],
      [im("INV/0456/26-27", [ig(18, 304000)])],
    );
    expect(r.ruleTrace).toContain("taxable differs 8,000 (IMS higher), IGST 1,440");
  });

  it("21 same taxable, different rate (Kwality INV/0998): books 18%, IMS 5%", () => {
    const r = one([bk("INV/0998/26-27", [ig(18, 28600)])], [im("INV/0998/26-27", [ig(5, 28600)])]);
    expect(r.bucket).toBe("mismatched");
    expect(r.delta).toEqual({ taxable: 0, tax: -3718 });
    expect(r.ruleTrace).toBe(
      "Rule trace: Matched on GSTIN + normalised invoice number + FY 26-27; taxable agrees; the rate does not — books 18%, IMS 5%, so IGST differs 3,718.",
    );
  });

  it("22 booked exempt, filed at 18% intra-state (Ramesh): matched against IMS and mismatched", () => {
    const r = one(
      [bk("INV/0987/26-27", [ln(null, 62300)])],
      [im("INV/0987/26-27", [cs(18, 62300)])],
    );
    expect(r.bucket).toBe("mismatched");
    expect(r.delta).toEqual({ taxable: 0, tax: 11214 });
    expect(r.ruleTrace).toContain(
      "the rate does not — books exempt, IMS 18%, so tax differs 11,214 (CGST 5,607 + SGST 5,607)",
    );
  });

  it("23 exempt on both sides (Ganesh Flour Mills) → matched, never chased", () => {
    const r = one(
      [bk("GFM/0263/26-27", [ln(null, 48750)])],
      [im("GFM/0263/26-27", [ln(0, 48750)], { source: "ims_dashboard" })],
    );
    expect(r.bucket).toBe("matched");
    expect(r.onChase).toBe(false);
    expect(r.ruleTrace).toBe(
      "Matched, never chased: Exempt on both sides; taxable agrees, no tax on either side.",
    );
  });
});

// ---------------------------------------------------------------------------
// D-032 — multi-rate invoices, rate-split mismatches, duplicates
// ---------------------------------------------------------------------------

describe("D-032 — rate-wise lines on both sides", () => {
  it("24 two-rate invoice matched rate by rate (Sahyadri SPL/0311)", () => {
    const r = one(
      [bk("SPL/0311", [cs(5, 120000), cs(18, 45000)])],
      [im("SPL/0311", [cs(5, 120000), cs(18, 45000)])],
    );
    expect(r.bucket).toBe("matched");
    expect(r.lines?.perRate.map((p) => p.rate)).toEqual([5, 18]);
    expect(r.ruleTrace).toContain("every figure agrees, rate by rate (5%, 18%)");
  });

  it("25 line order does not matter", () => {
    expect(
      one([bk("S/2", [ig(5, 100), ig(18, 200)])], [im("S/2", [ig(18, 200), ig(5, 100)])]).bucket,
    ).toBe("matched");
  });

  it("26 rate-split mismatch (Konark KPC/0527): header agrees exactly, per-rate does not", () => {
    const r = one(
      [bk("KPC/0527", [ig(5, 33000), ig(18, 7000)])],
      [im("KPC/0527", [ig(5, 27000), ig(12, 13000)])],
    );
    expect(r.delta).toEqual({ taxable: 0, tax: 0 });
    expect(r.lines?.rateSplitMismatch).toBe(true);
    expect(r.bucket).toBe("mismatched");
    expect(r.ruleTrace).toBe(
      "Rule trace: Matched on GSTIN + normalised invoice number + FY 26-27; " +
        "header totals agree (taxable 40,000, tax 2,910) but the rate split does not; " +
        "5% books 33,000 against IMS 27,000; 12% books 0 against IMS 13,000; 18% books 7,000 against IMS 0.",
    );
  });

  it("27 a rate missing on the IMS side of a multi-rate invoice is a mismatch", () => {
    const r = one([bk("S/3", [ig(5, 1000), ig(18, 2000)])], [im("S/3", [ig(5, 1000)])]);
    expect(r.bucket).toBe("mismatched");
    expect(r.ruleTrace).toContain("18% books 2,000 against IMS 0");
  });

  it("28 multi-rate head mismatch: every rate's amount agrees, heads differ → head_mismatch", () => {
    const r = one(
      [bk("S/4", [ig(5, 1000), ig(18, 2000)])],
      [im("S/4", [cs(5, 1000), cs(18, 2000)])],
    );
    expect(r.bucket).toBe("head_mismatch");
  });

  it("29 conflicting IMS duplicates on one key: one not-a-match row, never resolved by picking one", () => {
    const a = im("D/1", [ig(18, 1000)]);
    const b = im("D/1", [ig(18, 1500)]);
    const r = one([bk("D/1", [ig(18, 1000)])], [a, b]);
    expect(r.bucket).toBe("mismatched");
    expect(r.conflicts?.ims).toEqual([a, b]);
    expect(r.conflicts?.books).toHaveLength(1);
    expect(r.books).toBeUndefined();
    expect(r.ims).toBeUndefined();
    expect(r.ruleTrace).toBe(
      "Not matched: 2 IMS records share GSTIN + number + FY 26-27 with different figures; conflicting duplicate, never resolved by picking one.",
    );
  });

  it("30 conflicting books documents on one key (invoice and debit note, same number)", () => {
    const r = one(
      [bk("D/2", [ig(18, 1000)]), bk("D/2", [ig(18, 300)], { docType: "debit_note" })],
      [im("D/2", [ig(18, 1000)])],
    );
    expect(r.bucket).toBe("mismatched");
    expect(r.conflicts?.books).toHaveLength(2);
    expect(r.ruleTrace).toContain("2 books records share GSTIN + number + FY 26-27");
  });

  it("31 identical IMS duplicates are idempotent → one match", () => {
    const r = one(
      [bk("D/3", [ig(12, 38900)])],
      [im("D/3", [ig(12, 38900)]), im("D/3", [ig(12, 38900)])],
    );
    expect(r.bucket).toBe("matched");
    expect(r.conflicts).toBeUndefined();
  });

  it("32 books withheld as a register conflicting duplicate (Malwa MIS/0640): IMS row is not in-IMS-only", () => {
    const r = one([], [im("MIS/0640", [ig(18, 52000)])], {
      ...OPTS,
      withheld: [{ supplierGstin: G, invoiceNo: "MIS/0640", docDate: "2026-08-25" }],
    });
    expect(r.bucket).toBe("mismatched");
    expect(r.booksWithheld).toBe(true);
    expect(r.ruleTrace).toContain("register rows for this number conflict and are withheld");
  });
});

// ---------------------------------------------------------------------------
// Periods, one-sided records, filing status, exclusions
// ---------------------------------------------------------------------------

describe("periods, one-sided records, filing status, exclusions", () => {
  it("33 cross-period arrival (Bharat): Jul-dated, every figure agrees → cross_period, not chased", () => {
    const r = one(
      [bk("INV/0620/26-27", [ig(18, 145000)], { docDate: "2026-07-24" })],
      [im("INV/0620/26-27", [ig(18, 145000)], { docDate: "2026-07-24" })],
    );
    expect(r.bucket).toBe("cross_period");
    expect(r.priorPeriod).toBe(true);
    expect(r.onChase).toBe(false);
    expect(r.ruleTrace).toBe(
      "Cross-period arrival: Invoice dated 24 Jul 26 lands in the Aug 2026 IMS; matched on GSTIN + normalised invoice number + FY 26-27; every figure agrees.",
    );
  });

  it("34 prior-period with different figures is mismatched (Kwality INV/0998 is Jul-dated)", () => {
    const r = one(
      [bk("P/2", [ig(18, 1000)], { docDate: "2026-07-29" })],
      [im("P/2", [ig(5, 1000)], { docDate: "2026-07-29" })],
    );
    expect(r.bucket).toBe("mismatched");
    expect(r.priorPeriod).toBe(true);
  });

  it("35 without a tax period nothing is cross-period", () => {
    const r = one(
      [bk("P/3", [ig(18, 1000)], { docDate: "2026-07-24" })],
      [im("P/3", [ig(18, 1000)], { docDate: "2026-07-24" })],
      {
        amountToleranceRupees: 1,
      },
    );
    expect(r.bucket).toBe("matched");
  });

  it("36 in books, not in IMS → not_filed and on the chase list", () => {
    const r = one([bk("VMI/0334", [ig(18, 84000)])], []);
    expect(r.bucket).toBe("not_filed");
    expect(r.onChase).toBe(true);
    expect(r.delta).toEqual({ taxable: -84000, tax: -15120 });
    expect(r.ruleTrace).toBe(
      "Supplier not filed: No IMS record for GSTIN + number + FY 26-27; chase the supplier.",
    );
  });

  it("37 an exempt books row the supplier did not report is never routed to not-filed", () => {
    const rec = reconcile([bk("PUR/E101", [ln(null, 42000)])], [], OPTS);
    expect(rec.results).toEqual([]);
    expect(rec.excluded.map((e) => [e.reason, e.side])).toEqual([["exempt_unreported", "books"]]);
  });

  it("38 in IMS, not in books (Ganesh Poly Bags) → in_ims_only, trace per the mockup", () => {
    const r = one([], [im("INV/0212/26-27", [ig(5, 39900)], { supplierGstin: "33AGZPG6612D1ZF" })]);
    expect(r.bucket).toBe("in_ims_only");
    expect(r.delta).toEqual({ taxable: 39900, tax: 1995 });
    expect(r.ruleTrace).toBe(
      "In IMS only: No row in the purchase register under this GSTIN for FY 26-27.",
    );
  });

  it("39 in IMS only while the supplier has other books rows names the number, not the GSTIN", () => {
    const res = matchDocuments(
      [bk("K/1", [ig(18, 10)])],
      [im("K/1", [ig(18, 10)]), im("K/2", [ig(18, 20)])],
      OPTS,
    );
    expect(res[1].ruleTrace).toBe(
      "In IMS only: No row in the purchase register for this number under this GSTIN for FY 26-27.",
    );
  });

  it("40 in-IMS-unfiled (IMS dashboard, D-043/D-050) matches on figures but stays chase-listed", () => {
    const r = one(
      [bk("U/1", [ig(18, 1000)])],
      [im("U/1", [ig(18, 1000)], { source: "ims_dashboard" })],
    );
    expect(r.bucket).toBe("matched");
    expect(r.imsFiling).toBe("in_ims_unfiled");
    expect(r.onChase).toBe(true);
  });

  it("41 a 2B record is filed and a match is not chased", () => {
    const r = one([bk("U/2", [ig(18, 1000)])], [im("U/2", [ig(18, 1000)])]);
    expect(r.imsFiling).toBe("filed");
    expect(r.onChase).toBe(false);
  });

  it("42 RCM, imports (BoE, no GSTIN) and ISD are excluded before matching on both sides", () => {
    const rec = reconcile(
      [
        bk("ALC/0091", [cs(18, 15000)], { reverseCharge: true }),
        bk("BOE-IMP-000456", [ig(18, 850000)], { supplierGstin: null }),
        bk("ISD/AUG/0001", [ig(18, 120000)], { docType: "isd_invoice" }),
      ],
      [
        im("BOE-IMP-000456", [ig(18, 850000)], { supplierGstin: null, section: "impg" }),
        im("ISD/AUG/0001", [ig(18, 120000)], { docType: "isd_invoice", section: "isd" }),
      ],
      OPTS,
    );
    expect(rec.results).toEqual([]);
    expect(rec.excluded.map((e) => [e.side, e.reason])).toEqual([
      ["books", "excluded_rcm"],
      ["books", "excluded_import"],
      ["books", "excluded_isd"],
      ["ims", "excluded_import"],
      ["ims", "excluded_isd"],
    ]);
  });
});

// ---------------------------------------------------------------------------
// Construction guarantees
// ---------------------------------------------------------------------------

function recordsOf(rec: Reconciliation): Array<NormalizedDocument | PortalDocument> {
  const out: Array<NormalizedDocument | PortalDocument> = [];
  for (const r of rec.results) {
    if (r.conflicts) out.push(...r.conflicts.books, ...r.conflicts.ims);
    else {
      if (r.books) out.push(r.books);
      if (r.ims) out.push(r.ims);
    }
  }
  for (const e of rec.excluded) out.push(e.record);
  return out;
}

describe("construction guarantees", () => {
  const books = [
    bk("A", [ig(18, 100)]),
    bk("B", [ig(18, 100)]),
    bk("C", [ln(null, 50)]),
    bk("D", [ig(18, 100)], { reverseCharge: true }),
    bk("E", [ig(18, 100)], { docDate: "2026-07-01" }),
  ];
  const ims = [
    im("A", [ig(18, 100)]),
    im("E", [ig(18, 100)], { docDate: "2026-07-01" }),
    im("F", [ig(5, 100)]),
  ];

  it("43 every input record lands in exactly one result or one exclusion", () => {
    const got = recordsOf(reconcile(books, ims, OPTS));
    expect(got).toHaveLength(books.length + ims.length);
    for (const rec of [...books, ...ims]) expect(got.filter((g) => g === rec)).toHaveLength(1);
  });

  it("44 deterministic and order-independent per key", () => {
    const a = reconcile(books, ims, OPTS);
    expect(reconcile(books, ims, OPTS)).toEqual(a);
    const flipped = reconcile([...books].reverse(), [...ims].reverse(), OPTS);
    const byKey = (r: Reconciliation) =>
      Object.fromEntries(r.results.map((x) => [(x.books ?? x.ims)?.invoiceNo, x.bucket]));
    expect(byKey(flipped)).toEqual(byKey(a));
  });
});

// ---------------------------------------------------------------------------
// The fixture set (synthetic) through the real normalizer and portal parser
// ---------------------------------------------------------------------------

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURES = join(__dirname, "../../../../fixtures/ims-desk");
const MOCKUP = join(__dirname, "../../../../design/ims-desk/mockups/02-worklist.html");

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

function loadFixtures(portalFile: string) {
  const raw = parseCsvText(
    readFileSync(join(FIXTURES, "registers/shakti-purchase-register-aug2026-busy.csv"), "utf8"),
  );
  const lines = mapRowsToRegisterLines(raw, BUSY_MAPPING);
  const grouped = groupRegisterLines(lines);
  // ColumnMapping carries no reverse-charge column yet (S3/S7); the flag is
  // read test-locally from the Busy preset's "RCM Applicable" column.
  const rcm = new Set(
    raw.filter((r) => r["RCM Applicable"] === "Yes").map((r) => `${r.GSTIN}|${r["Doc No."]}`),
  );
  const books = grouped.documents.map((d) =>
    rcm.has(`${d.supplierGstin}|${d.invoiceNo}`) ? { ...d, reverseCharge: true } : d,
  );
  const withheldRows = new Set(grouped.issues.map((i) => i.rowIndex));
  const withheld = lines.filter((l) => withheldRows.has(l.rowIndex));
  const ims = parsePortalJson(
    JSON.parse(readFileSync(join(FIXTURES, "portal", portalFile), "utf8")),
    {
      normalizeInvoiceNo: normalizeInvoiceNumber,
    },
  ).documents;
  return reconcile(books, ims, { amountToleranceRupees: 1, taxPeriod: "2026-08", withheld });
}

const g2b = loadFixtures("gstr2b-07AABCS1234F1ZT-082026.json");
const dash = loadFixtures("ims-dashboard-07AABCS1234F1ZT-082026.json");

function byDoc(rec: Reconciliation, invoiceNo: string): MatchResult {
  const found = rec.results.filter((r) =>
    [
      r.books?.invoiceNo,
      r.ims?.invoiceNo,
      ...(r.conflicts?.ims.map((x) => x.invoiceNo) ?? []),
    ].includes(invoiceNo),
  );
  expect(found, invoiceNo).toHaveLength(1);
  return found[0];
}

describe("fixture set (synthetic) — buckets enumerated", () => {
  it("45 bucket per document, GSTR-2B download (all filed)", () => {
    const list = g2b.results.map((r) => `${r.bucket} ${(r.books ?? r.ims)?.invoiceNo}`);
    expect(list).toEqual([
      "head_mismatch INV/1765/26-27",
      "mismatched CN/0142/26-27",
      "mismatched CN/0088/26-27",
      "mismatched INV/0334/26-27",
      "mismatched INV/0456/26-27",
      "cross_period INV/0620/26-27",
      "mismatched GST-0764",
      "mismatched INV/0998/26-27",
      "mismatched INV/0987/26-27",
      "matched PUR/E101",
      "matched PUR/E102",
      "matched PUR/E103",
      "matched PUR/E104",
      "matched PUR/E105",
      "matched PUR/E106",
      "matched DN/0044/26-27",
      "matched DN/0067/26-27",
      "matched CN/0201/26-27",
      "not_filed VMI/0334",
      "not_filed RKF/0087",
      "not_filed SPP/0456",
      "not_filed PET/0678",
      "not_filed GGC/0789",
      "matched RIW/0212/26-27",
      "matched ECO/0912",
      "matched LEC/0345",
      "matched SPL/0221",
      "matched ACI/0567",
      "matched NSC/0432",
      "matched ETC/0198",
      "matched PIG/0765",
      "matched SPL/0311",
      "mismatched KPC/0527",
      "matched TF/0218",
      "matched INV/1120/26-27",
      "matched DCP/0451/26-27",
      "matched GFM/0263/26-27",
      "mismatched DN/0031/26-27",
      "in_ims_only INV/0212/26-27",
      "in_ims_only INV/0455/26-27",
      "mismatched MIS/0640",
    ]);
    expect(summarizeBuckets(g2b.results)).toEqual({
      matched: 22,
      mismatched: 10,
      head_mismatch: 1,
      not_filed: 5,
      in_ims_only: 2,
      cross_period: 1,
    });
  });

  it("46 excluded by rule before matching: RCM 4, IMPG 3, ISD 3 on the books side", () => {
    expect(summarizeWorklist(g2b).rulebar.excluded).toEqual({
      total: 10,
      rcm: 4,
      import: 3,
      isd: 3,
    });
  });

  it("47 the D-032 fixture documents: two-rate matched, rate split caught, conflict withheld, identical idempotent", () => {
    expect(byDoc(g2b, "SPL/0311").bucket).toBe("matched");
    expect(byDoc(g2b, "KPC/0527").lines?.rateSplitMismatch).toBe(true);
    const malwa = byDoc(g2b, "MIS/0640");
    expect([malwa.bucket, malwa.booksWithheld]).toEqual(["mismatched", true]);
    expect(byDoc(g2b, "TF/0218").books?.books).toHaveLength(1);
  });

  it("48 the IMS-dashboard download: same buckets, every non-exempt record chase-listed (D-050 unknown ⇒ unfiled)", () => {
    expect(dash.results.map((r) => r.bucket)).toEqual(g2b.results.map((r) => r.bucket));
    expect(dash.results.every((r) => !r.ims || r.imsFiling === "in_ims_unfiled")).toBe(true);
    // Off the chase list with an IMS side: only the exempt-on-both-sides matches.
    expect(dash.results.filter((r) => r.ims && !r.onChase).map((r) => r.ims?.invoiceNo)).toEqual([
      "PUR/E101",
      "PUR/E102",
      "PUR/E103",
      "PUR/E104",
      "PUR/E105",
      "PUR/E106",
      "GFM/0263/26-27",
    ]);
    // Saved-not-filed matches leave the Matched tab: 22 matched − 7 exempt = 15 outside the tabs.
    expect(summarizeWorklist(g2b).tabs.matched).toBe(22);
    expect(summarizeWorklist(dash).tabs.matched).toBe(7);
    expect(summarizeWorklist(dash).rulebar.savedNotFiled).toBe(15);
  });
});

// ---------------------------------------------------------------------------
// Every worklist row drawn in 02-worklist.html, reproduced from the fixtures
// ---------------------------------------------------------------------------

function decode(html: string): string {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&mdash;/g, "—")
    .replace(/&minus;/g, "−")
    .replace(/&plusmn;/g, "±")
    .replace(/&#8377;/g, "₹")
    .replace(/&rarr;/g, "→")
    .replace(/&middot;/g, "·")
    .replace(/&amp;/g, "&")
    .replace(/&[a-z]+;|&#\d+;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Money / percent / count tokens, not digits inside GSTINs, doc numbers or "26-27". */
function figures(text: string): string[] {
  return (text.match(/(?<![\w/.\-])\d[\d,]*(?:\.\d+)?(?![\w/\-])/g) ?? []).map((t) =>
    t.replace(/,+$/, ""),
  );
}

interface DrawnRow {
  supplier: string;
  doc: string;
  d1: string;
  d2: string | null;
  label: string;
  trace: string;
  cells: string;
  /** The row's trace label shows kernel state (deemed, changed back), not the engine's rule. */
  kernelState: boolean;
}

const KERNEL_STATE =
  /<span class="k">System deemed<\/span>|<span class="marker changed">changed back<\/span>/;

function drawnRows(): DrawnRow[] {
  const html = readFileSync(MOCKUP, "utf8");
  const rows: DrawnRow[] = [];
  const labelOf = (block: string) =>
    decode(/<span class="k">([^<]+)<\/span>/.exec(block)?.[1] ?? "");
  const traceOf = (block: string) =>
    decode(/<div class="trace-txt">([\s\S]*?)<\/div>/.exec(block)?.[1] ?? "");
  for (const m of html.matchAll(/<tbody class="rec[^"]*">([\s\S]*?)<\/tbody>/g)) {
    const block = m[1];
    const vals = /<tr class="vals">([\s\S]*?)<\/tr>/.exec(block)?.[1];
    if (vals === undefined) continue; // the "… 229 more matched rows" filler, not a document
    const codes = [...vals.matchAll(/<td class="code blockstart">([^<]*)<\/td>/g)]
      .map((c) => decode(c[1]))
      .filter((c) => c !== "—");
    rows.push({
      supplier: decode(/class="supplier-name">([^<]+)</.exec(block)?.[1] ?? ""),
      doc: codes[0],
      d1: decode(/<span class="d1[^"]*">([^<]*)<\/span>/.exec(vals)?.[1] ?? ""),
      d2: /<span class="d2">([^<]*)<\/span>/.exec(vals)
        ? decode(/<span class="d2">([^<]*)<\/span>/.exec(vals)?.[1] ?? "")
        : null,
      label: labelOf(block),
      trace: traceOf(block),
      cells: decode(vals),
      kernelState: KERNEL_STATE.test(block),
    });
  }
  // The two card variants (accepted row, write-failed row): Books / IMS / Δ table rows.
  for (const m of html.matchAll(
    /<table class="ar-fig">([\s\S]*?)<\/table>([\s\S]*?)<div class="trace-right">/g,
  )) {
    const before = html.slice(0, m.index);
    const supplier = decode(
      before.slice(before.lastIndexOf('class="supplier-name">') + 22).split("<")[0],
    );
    const deltaRow = /<td class="k">&Delta;<\/td>([\s\S]*?)<\/tr>/.exec(m[1])?.[1] ?? "";
    const nums = [...deltaRow.matchAll(/<td class="num dim">([^<]*)<\/td>/g)].map((c) =>
      decode(c[1]),
    );
    rows.push({
      supplier,
      doc: decode(/<td class="code">([^<]+)<\/td>/.exec(m[1])?.[1] ?? ""),
      d1: nums[0],
      d2: nums[1] === "0" ? null : nums[1],
      label: labelOf(m[2]),
      trace: traceOf(m[2]),
      cells: decode(m[1]),
      kernelState: KERNEL_STATE.test(m[2]),
    });
  }
  return rows;
}

/** Expected bucket per drawn document. */
const DRAWN: Record<string, { bucket: MatchResult["bucket"]; keyFailure?: true }> = {
  "Varnika Cotton Mills · INV/1765/26-27": { bucket: "head_mismatch" },
  "Kwality Packaging Industries · CN/0142/26-27": { bucket: "mismatched" },
  "Deccan Chemicals Pvt Ltd · CN/0088/26-27": { bucket: "mismatched" },
  "Nandivara Steel Traders · INV/0334/26-27": { bucket: "mismatched", keyFailure: true },
  "Ekta Enterprises · INV/0456/26-27": { bucket: "mismatched" },
  "Bharat Rubber Works · INV/0620/26-27": { bucket: "cross_period" },
  "Om Sai Traders · GST-0764": { bucket: "mismatched" },
  "Kwality Packaging Industries · INV/0998/26-27": { bucket: "mismatched" },
  "Ganesh Poly Bags · INV/0212/26-27": { bucket: "in_ims_only" },
  "Ramesh Traders · INV/0987/26-27": { bucket: "mismatched" },
  "Suryoday Coal Depot · INV/0455/26-27": { bucket: "in_ims_only" },
  "Metro Auto Components Pvt Ltd · DN/0031/26-27": { bucket: "mismatched" },
  "Trimurti Polymers Pvt Ltd · INV/1120/26-27": { bucket: "matched" },
  "Deccan Chemicals Pvt Ltd · DCP/0451/26-27": { bucket: "matched" },
  "Ganesh Flour Mills · GFM/0263/26-27": { bucket: "matched" },
  "Rajdhani Interiors & Works · RIW/0212/26-27": { bucket: "matched" },
};

describe("every worklist row drawn in 02-worklist.html is reproducible from the fixtures", () => {
  const drawn = drawnRows();

  it("49 the mockup draws exactly the rows this test knows (17 drawings, 16 documents)", () => {
    expect(drawn).toHaveLength(17);
    expect(new Set(drawn.map((d) => `${d.supplier} · ${d.doc}`))).toEqual(
      new Set(Object.keys(DRAWN)),
    );
  });

  for (const [n, row] of drawn.entries()) {
    const key = `${row.supplier} · ${row.doc}`;
    it(`50.${n + 1} ${key}: supplier, doc, bucket, Δ and trace`, () => {
      const spec = DRAWN[key];
      const r = byDoc(g2b, row.doc);
      // supplier + document
      expect(r.books?.supplierName ?? row.supplier).toBe(row.supplier);
      expect((r.books ?? r.ims)?.invoiceNo).toBe(row.doc);
      // bucket
      expect(r.bucket).toBe(spec.bucket);
      if (spec.keyFailure) expect(r.keyFailure).toBe("gstin_check_digit");
      // Δ: taxable always; tax when the mockup draws it, else zero or IMS-only
      expect(formatDelta(r.delta?.taxable ?? Number.NaN)).toBe(row.d1);
      if (row.d2 !== null) expect(formatDelta(r.delta?.tax ?? Number.NaN)).toBe(row.d2);
      else expect(r.delta?.tax === 0 || r.bucket === "in_ims_only").toBe(true);
      // trace: the engine's label is the mockup's (unless the mockup shows kernel state),
      // and every figure the engine's trace quotes is on the mockup row
      const label = r.ruleTrace.slice(0, r.ruleTrace.indexOf(":"));
      if (!row.kernelState) expect(label).toBe(row.label);
      const onRow = new Set([...figures(row.trace), ...figures(row.cells)]);
      for (const f of figures(r.ruleTrace)) expect(onRow, `${f} in "${r.ruleTrace}"`).toContain(f);
    });
  }

  it("51 the rule bar's tolerance line is the engine's own sentence for Trimurti", () => {
    const html = decode(readFileSync(MOCKUP, "utf8"));
    const w = summarizeWorklist(g2b);
    const t = w.rulebar.tolerance.largest;
    expect(t?.books?.invoiceNo).toBe("INV/1120/26-27");
    const sentence = explainAmountDifference(
      t?.books?.books[0].taxableValue ?? 0,
      t?.ims?.ims[0].taxableValue ?? 0,
    );
    expect(sentence).toBe("books 84,200.00 against IMS 84,200.40");
    expect(html).toContain(sentence);
  });
});
