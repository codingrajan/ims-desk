// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Bucket assigner + the worklist's tab / filter-chip / rule-bar counts (S5).
 * SYNTHETIC ONLY (D-050): records are built inline.
 */
import { describe, expect, it } from "vitest";
import { assignBucket, summarizeBuckets, summarizeWorklist } from "./buckets";
import { compareLines, reconcile } from "./match";
import type { MatchResult, NormalizedDocument, PortalDocument, TaxLine } from "./types";

const GSTIN = "27AAFFB2290H1ZK";

function l(rate: number | null, taxable: number, igst = 0, cgst = 0, sgst = 0): TaxLine {
  return { rate, taxableValue: taxable, igst, cgst, sgst, cess: 0, placeOfSupply: "07" };
}

function b(
  no: string,
  lines: TaxLine[],
  over: Partial<NormalizedDocument> = {},
): NormalizedDocument {
  return {
    supplierGstin: GSTIN,
    supplierName: "Synthetic Supplier",
    invoiceNo: no,
    invoiceNoNorm: no,
    docDate: "2026-08-10",
    docType: "b2b_invoice",
    books: lines,
    ...over,
  };
}

function i(no: string, lines: TaxLine[], over: Partial<PortalDocument> = {}): PortalDocument {
  return {
    supplierGstin: GSTIN,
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

function partial(books: NormalizedDocument | undefined, ims: PortalDocument | undefined) {
  return {
    ruleTrace: "",
    books,
    ims,
    lines: books && ims ? compareLines(books.books, ims.ims) : undefined,
  } satisfies Omit<MatchResult, "bucket">;
}

describe("assignBucket", () => {
  const x = l(18, 1000, 180);
  it("both sides agree → matched", () => {
    expect(assignBucket(partial(b("A1", [x]), i("A1", [x])))).toBe("matched");
  });
  it("agree but dated before the period → cross_period", () => {
    expect(assignBucket({ ...partial(b("A1", [x]), i("A1", [x])), priorPeriod: true })).toBe(
      "cross_period",
    );
  });
  it("prior period but figures differ → mismatched, never cross_period", () => {
    expect(
      assignBucket({ ...partial(b("A1", [x]), i("A1", [l(18, 1200, 216)])), priorPeriod: true }),
    ).toBe("mismatched");
  });
  it("equal amounts, different heads → head_mismatch", () => {
    expect(assignBucket(partial(b("A1", [x]), i("A1", [l(18, 1000, 0, 90, 90)])))).toBe(
      "head_mismatch",
    );
  });
  it("books only → not_filed; IMS only → in_ims_only", () => {
    expect(assignBucket(partial(b("A1", [x]), undefined))).toBe("not_filed");
    expect(assignBucket(partial(undefined, i("A1", [x])))).toBe("in_ims_only");
  });
  it("an exempt books document with no IMS side is never routed to not_filed", () => {
    expect(() => assignBucket(partial(b("E1", [l(null, 5000)]), undefined))).toThrow(/exempt/);
  });
  it("a key failure, a conflict or a withheld books side is mismatched — never matched", () => {
    const p = partial(b("A1", [x]), i("A1", [x]));
    expect(assignBucket({ ...p, keyFailure: "gstin_check_digit" })).toBe("mismatched");
    expect(assignBucket({ ...p, conflicts: { books: [], ims: [] } })).toBe("mismatched");
    expect(assignBucket({ ...partial(undefined, i("A1", [x])), booksWithheld: true })).toBe(
      "mismatched",
    );
  });
  it("different doc types never match", () => {
    expect(
      assignBucket(partial(b("A1", [x]), i("A1", [x], { docType: "debit_note", section: "cdnr" }))),
    ).toBe("mismatched");
  });
});

describe("summarizeBuckets / summarizeWorklist", () => {
  const x = l(18, 1000, 180);
  const rec = reconcile(
    [
      b("M1", [x]),
      b("T1", [l(18, 84200, 15156)]),
      b("X1", [x]),
      b("H1", [x]),
      b("CN1", [x], { docType: "credit_note" }),
      b("NF1", [x]),
      b("P1", [x], { docDate: "2026-07-24" }),
      b("E1", [l(null, 5000)]),
      b("E2", [l(null, 7000)]),
      b("RCM1", [x], { reverseCharge: true }),
      b("BOE1", [x], { supplierGstin: null }),
      b("ISD1", [x], { docType: "isd_invoice" }),
      b("U1", [x]),
    ],
    [
      i("M1", [x]),
      i("T1", [l(18, 84200.4, 15156.07)]),
      i("X1", [l(18, 1500, 270)]),
      i("H1", [l(18, 1000, 0, 90, 90)]),
      i("CN1", [l(18, 900, 162)], { docType: "credit_note", section: "cdnr" }),
      i("P1", [x], { docDate: "2026-07-24" }),
      i("E1", [l(0, 5000)]),
      i("IO1", [x]),
      i("U1", [x], { source: "ims_dashboard" }),
    ],
    { amountToleranceRupees: 1, taxPeriod: "2026-08" },
  );

  it("counts every bucket, all six keys present", () => {
    expect(summarizeBuckets(rec.results)).toEqual({
      matched: 4, // M1, T1, E1, U1
      mismatched: 2, // X1, CN1
      head_mismatch: 1,
      not_filed: 1,
      in_ims_only: 1,
      cross_period: 1,
    });
  });

  it("tabs: Matched excludes saved-not-filed; Mismatched carries head/in-IMS-only/cross-period", () => {
    const w = summarizeWorklist(rec);
    expect(w.tabs).toEqual({ matched: 3, mismatched: 5, notFiled: 1 });
    expect(w.chips).toEqual({ inImsOnly: 1, headMismatch: 1, crossPeriod: 1, creditNotes: 1 });
  });

  it("rule bar: excluded by rule (books rows), to matching, exempt, saved-not-filed, tolerance", () => {
    const w = summarizeWorklist(rec);
    expect(w.rulebar.excluded).toEqual({ total: 3, rcm: 1, import: 1, isd: 1 });
    expect(w.rulebar.toMatching).toBe(10);
    expect(w.rulebar.exemptMatched).toBe(1);
    expect(w.rulebar.exemptUnreported).toBe(1);
    expect(w.rulebar.savedNotFiled).toBe(1);
    expect(w.rulebar.tolerance.count).toBe(1);
    expect(w.rulebar.tolerance.largest?.books?.invoiceNo).toBe("T1");
  });

  it("chase count: not-filed plus in-IMS-unfiled, never an exempt row", () => {
    expect(summarizeWorklist(rec).onChase).toBe(2); // NF1, U1
  });
});
