// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * D-032: a document is a header + rate-wise lines per side.
 *
 * - normalize.ts `groupRegisterLines`: register rows sharing (GSTIN, invoice
 *   no, FY, doc type) aggregate into one document's lines; byte-identical
 *   duplicates are idempotent; conflicting same-invoice rows land in the
 *   validation report as errors (the importer's silent "kept the later row"
 *   rule is dead).
 * - match.ts `compareLines`: header totals AND per-rate line comparison, so a
 *   rate-split mismatch whose header totals agree is still caught.
 */
import { describe, expect, it } from "vitest";
import { compareLines } from "./match";
import { groupRegisterLines } from "./normalize";
import type { RegisterLine, TaxLine } from "./types";

function line(rate: number | null, taxableValue: number, tax: Partial<TaxLine> = {}): TaxLine {
  return {
    rate,
    taxableValue,
    igst: 0,
    cgst: 0,
    sgst: 0,
    cess: 0,
    placeOfSupply: "07",
    ...tax,
  };
}

function registerLine(
  rowIndex: number,
  overrides: Partial<RegisterLine>,
  l: TaxLine,
): RegisterLine {
  return {
    rowIndex,
    supplierGstin: "27AAFFB2290H1ZK",
    supplierName: "Bharat Rubber Works",
    invoiceNo: "INV/0001/26-27",
    invoiceNoNorm: "INV/0001/26-27",
    docDate: "2026-08-10",
    docType: "b2b_invoice",
    ...overrides,
    line: l,
  };
}

describe("groupRegisterLines (D-032)", () => {
  it("aggregates two rows at different rates into one document with two lines", () => {
    const { documents, issues } = groupRegisterLines([
      registerLine(0, {}, line(5, 120000, { igst: 6000 })),
      registerLine(1, {}, line(18, 45000, { igst: 8100 })),
    ]);
    expect(issues).toEqual([]);
    expect(documents).toHaveLength(1);
    expect(documents[0].invoiceNo).toBe("INV/0001/26-27");
    expect(documents[0].books.map((l) => [l.rate, l.taxableValue, l.igst])).toEqual([
      [5, 120000, 6000],
      [18, 45000, 8100],
    ]);
  });

  it("keeps different invoices, suppliers, doc types and FYs as separate documents", () => {
    const { documents, issues } = groupRegisterLines([
      registerLine(0, {}, line(18, 1000, { igst: 180 })),
      registerLine(
        1,
        { invoiceNo: "INV/0002", invoiceNoNorm: "INV/0002" },
        line(18, 1000, { igst: 180 }),
      ),
      registerLine(2, { supplierGstin: "08AAFFV3345K1ZV" }, line(18, 1000, { igst: 180 })),
      registerLine(3, { docType: "debit_note" }, line(18, 1000, { igst: 180 })),
      // same invoice number, previous financial year (Apr-Mar): a different document
      registerLine(4, { docDate: "2026-03-10" }, line(18, 1000, { igst: 180 })),
    ]);
    expect(issues).toEqual([]);
    expect(documents).toHaveLength(5);
  });

  it("treats a byte-identical duplicate row as idempotent (one line, no issue)", () => {
    const { documents, issues } = groupRegisterLines([
      registerLine(0, {}, line(12, 38900, { igst: 4668 })),
      registerLine(1, {}, line(12, 38900, { igst: 4668 })),
    ]);
    expect(issues).toEqual([]);
    expect(documents).toHaveLength(1);
    expect(documents[0].books).toHaveLength(1);
  });

  it("reports conflicting same-rate rows as errors and withholds the document", () => {
    const { documents, issues } = groupRegisterLines([
      registerLine(0, {}, line(18, 52000, { igst: 9360 })),
      registerLine(
        1,
        { invoiceNo: "INV/0009", invoiceNoNorm: "INV/0009" },
        line(5, 100, { igst: 5 }),
      ),
      registerLine(2, {}, line(18, 25000, { igst: 4500 })),
    ]);
    expect(documents.map((d) => d.invoiceNo)).toEqual(["INV/0009"]);
    expect(issues.map((i) => i.rowIndex)).toEqual([0, 2]);
    for (const issue of issues) {
      expect(issue.field).toBe("invoiceNo");
      expect(issue.message).toMatch(/conflicting duplicate/);
    }
  });

  it("reports rows of one invoice with different dates as conflicting", () => {
    const { documents, issues } = groupRegisterLines([
      registerLine(0, {}, line(5, 1000, { igst: 50 })),
      registerLine(1, { docDate: "2026-08-11" }, line(18, 1000, { igst: 180 })),
    ]);
    expect(documents).toEqual([]);
    expect(issues.map((i) => i.rowIndex)).toEqual([0, 1]);
  });
});

describe("compareLines (D-032 per-rate comparison)", () => {
  it("agrees on a two-rate document whose lines match rate by rate", () => {
    const books = [
      line(5, 120000, { cgst: 3000, sgst: 3000 }),
      line(18, 45000, { cgst: 4050, sgst: 4050 }),
    ];
    const ims = [
      line(18, 45000, { cgst: 4050, sgst: 4050 }),
      line(5, 120000, { cgst: 3000, sgst: 3000 }),
    ];
    const c = compareLines(books, ims);
    expect(c.headerAgrees).toBe(true);
    expect(c.linesAgree).toBe(true);
    expect(c.rateSplitMismatch).toBe(false);
    expect(c.headMismatch).toBe(false);
    expect(c.perRate.map((r) => r.rate)).toEqual([5, 18]);
  });

  it("flags a rate-split mismatch whose header totals agree exactly", () => {
    const books = [line(5, 33000, { igst: 1650 }), line(18, 7000, { igst: 1260 })];
    const ims = [line(5, 27000, { igst: 1350 }), line(12, 13000, { igst: 1560 })];
    const c = compareLines(books, ims);
    expect(c.headerTaxableDelta).toBe(0);
    expect(c.headerTaxDelta).toBe(0);
    expect(c.headerAgrees).toBe(true);
    expect(c.linesAgree).toBe(false);
    expect(c.rateSplitMismatch).toBe(true);
    expect(c.perRate.map((r) => [r.rate, r.taxableDelta, r.taxDelta, r.amountsAgree])).toEqual([
      [5, -6000, -300, false],
      [12, 13000, 1560, false],
      [18, -7000, -1260, false],
    ]);
    expect(c.perRate.find((r) => r.rate === 12)?.books).toBeNull();
    expect(c.perRate.find((r) => r.rate === 18)?.ims).toBeNull();
  });

  it("applies the ±₹1 tolerance per rate and on the header", () => {
    const books = [line(18, 1000, { igst: 180 })];
    const ims = [line(18, 1000.4, { igst: 180.6 })];
    const c = compareLines(books, ims);
    expect(c.headerAgrees).toBe(true);
    expect(c.linesAgree).toBe(true);

    const off = compareLines(books, [line(18, 1002, { igst: 180 })]);
    expect(off.headerAgrees).toBe(false);
    expect(off.linesAgree).toBe(false);
    expect(off.rateSplitMismatch).toBe(false);
  });

  it("reports a head mismatch (IGST vs CGST+SGST) as heads, not as a rate split", () => {
    const books = [line(5, 176000, { igst: 8800 })];
    const ims = [line(5, 176000, { cgst: 4400, sgst: 4400 })];
    const c = compareLines(books, ims);
    expect(c.headerAgrees).toBe(true);
    expect(c.rateSplitMismatch).toBe(false);
    expect(c.headMismatch).toBe(true);
    expect(c.linesAgree).toBe(false);
    expect(c.perRate[0].headsAgree).toBe(false);
  });

  it("pairs a books-side exempt line (rate null) against nothing when IMS carries 18%", () => {
    const c = compareLines([line(null, 62300)], [line(18, 62300, { cgst: 5607, sgst: 5607 })]);
    expect(c.perRate.map((r) => r.rate)).toEqual([null, 18]);
    expect(c.headerAgrees).toBe(false);
    expect(c.linesAgree).toBe(false);
  });
});
