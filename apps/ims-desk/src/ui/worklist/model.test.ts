// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Unit tests for the worklist view-model helpers (S8 packet point 1) —
 * tab/chip membership and the selection id must be stable and correct
 * independent of the Playwright path, which only checks the rendered grid.
 */
import type { MatchResult, NormalizedDocument, PortalDocument } from "@/engine/types";
import { describe, expect, it } from "vitest";
import { booksSide, chipMatches, docTypeOf, imsSide, recordId, supplierOf, tabOf } from "./model";

function books(over: Partial<NormalizedDocument> = {}): NormalizedDocument {
  return {
    supplierGstin: "07AABCS1234F1ZT",
    supplierName: "Test Supplier",
    invoiceNo: "INV/1/26-27",
    invoiceNoNorm: "INV126227",
    docDate: "2026-08-10",
    docType: "b2b_invoice",
    books: [
      { rate: 18, taxableValue: 1000, igst: 180, cgst: 0, sgst: 0, cess: 0, placeOfSupply: "07" },
    ],
    ...over,
  };
}

function ims(over: Partial<PortalDocument> = {}): PortalDocument {
  return {
    supplierGstin: "07AABCS1234F1ZT",
    invoiceNo: "INV/1/26-27",
    invoiceNoNorm: "INV126227",
    docDate: "2026-08-10",
    docType: "b2b_invoice",
    ims: [
      { rate: 18, taxableValue: 1000, igst: 180, cgst: 0, sgst: 0, cess: 0, placeOfSupply: "07" },
    ],
    itcEligible: true,
    blockedUnder17_5: false,
    ...over,
  };
}

function result(over: Partial<MatchResult>): MatchResult {
  return { bucket: "matched", ruleTrace: "Rule trace: test.", ...over };
}

describe("tabOf", () => {
  it("routes a plain matched result to the Matched tab", () => {
    expect(tabOf(result({ bucket: "matched", books: books(), ims: ims() }))).toBe("matched");
  });

  it("excludes a saved-not-filed matched result from every tab", () => {
    expect(
      tabOf(result({ bucket: "matched", books: books(), ims: ims(), onChase: true })),
    ).toBeNull();
  });

  it("routes mismatched/head_mismatch/in_ims_only/cross_period to Mismatched", () => {
    for (const bucket of ["mismatched", "head_mismatch", "in_ims_only", "cross_period"] as const) {
      expect(tabOf(result({ bucket }))).toBe("mismatched");
    }
  });

  it("routes not_filed to Supplier not filed", () => {
    expect(tabOf(result({ bucket: "not_filed" }))).toBe("not_filed");
  });
});

describe("chipMatches", () => {
  it("in_ims_only chip matches only the in_ims_only bucket", () => {
    expect(chipMatches(result({ bucket: "in_ims_only" }), "in_ims_only")).toBe(true);
    expect(chipMatches(result({ bucket: "mismatched" }), "in_ims_only")).toBe(false);
  });

  it("credit_notes chip matches either side's docType", () => {
    const r = result({ bucket: "mismatched", books: books({ docType: "credit_note" }) });
    expect(chipMatches(r, "credit_notes")).toBe(true);
  });

  it("carried_from chip matches the engine's priorPeriod flag", () => {
    expect(chipMatches(result({ bucket: "cross_period", priorPeriod: true }), "carried_from")).toBe(
      true,
    );
    expect(chipMatches(result({ bucket: "mismatched" }), "carried_from")).toBe(false);
  });
});

describe("recordId", () => {
  it("is stable across two calls on the same result", () => {
    const r = result({ bucket: "matched", books: books(), ims: ims() });
    expect(recordId(r, 0)).toBe(recordId(r, 0));
  });

  it("differs for different documents", () => {
    const a = result({ bucket: "matched", books: books(), ims: ims() });
    const b = result({
      bucket: "matched",
      books: books({ invoiceNo: "INV/2/26-27", invoiceNoNorm: "INV226227" }),
      ims: ims({ invoiceNo: "INV/2/26-27", invoiceNoNorm: "INV226227" }),
    });
    expect(recordId(a, 0)).not.toBe(recordId(b, 1));
  });

  it("falls back to the index for a record with neither side (conflict-shaped edge case)", () => {
    expect(recordId(result({ bucket: "mismatched" }), 3)).toBe("row-3");
  });
});

describe("booksSide / imsSide", () => {
  it("sums a multi-rate document's lines and labels the rate Multi", () => {
    const doc = books({
      books: [
        { rate: 18, taxableValue: 1000, igst: 180, cgst: 0, sgst: 0, cess: 0, placeOfSupply: "07" },
        { rate: 5, taxableValue: 500, igst: 25, cgst: 0, sgst: 0, cess: 0, placeOfSupply: "07" },
      ],
    });
    const side = booksSide(result({ bucket: "matched", books: doc }));
    expect(side?.taxable).toBe(1500);
    expect(side?.igst).toBe(205);
    expect(side?.rateLabel).toBe("Multi");
  });

  it("returns null for the side a result has no document on", () => {
    expect(imsSide(result({ bucket: "not_filed", books: books() }))).toBeNull();
  });
});

describe("supplierOf", () => {
  it("names the books-side supplier when present", () => {
    expect(supplierOf(result({ bucket: "matched", books: books(), ims: ims() })).name).toBe(
      "Test Supplier",
    );
  });

  it("falls back to the GSTIN for an in-IMS-only result (PortalDocument carries no name)", () => {
    const { name, gstin } = supplierOf(result({ bucket: "in_ims_only", ims: ims() }));
    expect(name).toBe(gstin);
    expect(gstin).toBe("07AABCS1234F1ZT");
  });
});

describe("docTypeOf", () => {
  it("labels a credit note CN and a debit note DN", () => {
    expect(
      docTypeOf(result({ bucket: "mismatched", books: books({ docType: "credit_note" }) })).label,
    ).toBe("CN");
    expect(
      docTypeOf(result({ bucket: "mismatched", books: books({ docType: "debit_note" }) })).label,
    ).toBe("DN");
  });
});
