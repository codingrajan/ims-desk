// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Synthetic 500-record dataset for the S8 Playwright timing harness (packet
 * point 3: "a 500-record generated dataset: filter/sort change -> painted
 * grid < 100 ms"). Pure, browser-safe, no fixtures/fs — every `MatchResult`
 * is a hand-built, already-bucketed record (never routed through the real
 * matcher — that behaviour is S5's, proven on real fixtures elsewhere) so
 * this module's only job is exercising the grid's own render path at scale.
 */
import type {
  Bucket,
  MatchResult,
  NormalizedDocument,
  PortalDocument,
  TaxLine,
} from "@/engine/types";

function line(taxable: number, rate: number): TaxLine {
  const tax = Math.round(((taxable * rate) / 100) * 100) / 100;
  return { rate, taxableValue: taxable, igst: tax, cgst: 0, sgst: 0, cess: 0, placeOfSupply: "07" };
}

const BUCKETS: Bucket[] = ["matched", "mismatched", "head_mismatch", "cross_period", "in_ims_only"];

export function buildSyntheticReconciliation(count: number): MatchResult[] {
  const results: MatchResult[] = [];
  for (let i = 0; i < count; i++) {
    const bucket = BUCKETS[i % BUCKETS.length];
    const taxable = 10_000 + ((i * 137) % 90_000);
    const rate = [5, 12, 18, 28][i % 4];
    const gstin = `07AAAAA${String(1000 + i).padStart(4, "0")}A1Z${i % 10}`;
    const invoiceNo = `INV/${String(i).padStart(4, "0")}/26-27`;
    const books: NormalizedDocument = {
      supplierGstin: gstin,
      supplierName: `Synthetic Supplier ${i}`,
      invoiceNo,
      invoiceNoNorm: `INV${i}2627`,
      docDate: "2026-08-10",
      docType: "b2b_invoice",
      books: [line(taxable, rate)],
    };
    const imsTaxable = bucket === "mismatched" ? taxable + 500 : taxable;
    const ims: PortalDocument = {
      supplierGstin: gstin,
      invoiceNo,
      invoiceNoNorm: `INV${i}2627`,
      docDate: "2026-08-10",
      docType: "b2b_invoice",
      ims: [line(imsTaxable, rate)],
      itcEligible: true,
      blockedUnder17_5: false,
    };
    const hasBooks = bucket !== "in_ims_only";
    const hasIms = true;
    results.push({
      bucket,
      ruleTrace: `Rule trace: synthetic record ${i} for the 500-record timing harness (S8 packet point 3).`,
      books: hasBooks ? books : undefined,
      ims: hasIms ? ims : undefined,
      delta: { taxable: imsTaxable - (hasBooks ? taxable : 0), tax: 0 },
      fy: "2026-27",
      priorPeriod: bucket === "cross_period",
      onChase: bucket === "not_filed",
    });
  }
  return results;
}
