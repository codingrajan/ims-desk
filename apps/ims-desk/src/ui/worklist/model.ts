// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * View-model helpers over `engine/types.ts` `MatchResult` for the worklist
 * grid (S8 packet point 1). No engine behaviour lives here — bucket
 * assignment stays `buckets.ts`'s, rule-trace text stays `trace.ts`'s; this
 * module only picks stable ids, tab/chip membership and display figures out
 * of a `Reconciliation` that already carries them.
 */
import type { Bucket, MatchResult, TaxLine } from "@/engine/types";

export type TabKey = "matched" | "mismatched" | "not_filed";

/** Buckets shown under the Mismatched tab (`buckets.ts` `summarizeWorklist`'s MISMATCHED_TAB, duplicated
 * here rather than imported since it is a private const — see that file). */
export const MISMATCHED_BUCKETS: ReadonlySet<Bucket> = new Set([
  "mismatched",
  "head_mismatch",
  "in_ims_only",
  "cross_period",
]);

export function isSavedNotFiled(r: MatchResult): boolean {
  return r.bucket === "matched" && r.onChase === true;
}

export function tabOf(r: MatchResult): TabKey | null {
  if (r.bucket === "matched" && !isSavedNotFiled(r)) return "matched";
  if (MISMATCHED_BUCKETS.has(r.bucket)) return "mismatched";
  if (r.bucket === "not_filed") return "not_filed";
  return null; // saved-not-filed: outside the three tabs (rulebar drill only)
}

export type FilterChip =
  | "in_ims_only"
  | "head_mismatch"
  | "cross_period"
  | "credit_notes"
  | "carried_from";

export function chipMatches(r: MatchResult, chip: FilterChip): boolean {
  switch (chip) {
    case "in_ims_only":
      return r.bucket === "in_ims_only";
    case "head_mismatch":
      return r.bucket === "head_mismatch";
    case "cross_period":
      return r.bucket === "cross_period";
    case "carried_from":
      // No document-lineage `carriedFrom` concept reaches `MatchResult`
      // (that is the kernel/S6 `StoredDocument.carriedFrom`, off limits to
      // S8) — approximated by the engine's own cross-period-arrival flag,
      // the only carried-forward signal a `MatchResult` carries. Recorded
      // as a deviation in the session report.
      return r.priorPeriod === true;
    case "credit_notes":
      return (r.books ?? r.ims)?.docType === "credit_note";
    default:
      return false;
  }
}

/** A record's one stable id for selection — natural key, not array index, so it
 * survives sort/filter/window recycling (S8 packet point 2). */
export function recordId(r: MatchResult, fallbackIndex: number): string {
  const rec = r.books ?? r.ims ?? r.conflicts?.books[0] ?? r.conflicts?.ims[0];
  if (!rec) return `row-${fallbackIndex}`;
  return [rec.supplierGstin ?? "no-gstin", rec.invoiceNoNorm, r.fy ?? "", rec.docType].join("|");
}

export interface SideFigures {
  invoiceNo: string | null;
  date: string | null;
  taxable: number;
  igst: number;
  cgst: number;
  sgst: number;
  cess: number;
  rateLabel: string;
}

function sumLines(lines: TaxLine[]): Omit<SideFigures, "invoiceNo" | "date" | "rateLabel"> {
  const sum = (pick: (l: TaxLine) => number) =>
    Math.round(lines.reduce((acc, l) => acc + pick(l), 0) * 100) / 100;
  return {
    taxable: sum((l) => l.taxableValue),
    igst: sum((l) => l.igst),
    cgst: sum((l) => l.cgst),
    sgst: sum((l) => l.sgst),
    cess: sum((l) => l.cess),
  };
}

function rateLabelOf(lines: TaxLine[]): string {
  const rates = [...new Set(lines.map((l) => l.rate))];
  if (rates.length === 0) return "—";
  if (rates.length > 1) return "Multi";
  return rates[0] === null ? "Exempt" : `${rates[0]}%`;
}

export function booksSide(r: MatchResult): SideFigures | null {
  if (!r.books) return null;
  return {
    invoiceNo: r.books.invoiceNo,
    date: r.books.docDate,
    rateLabel: rateLabelOf(r.books.books),
    ...sumLines(r.books.books),
  };
}

export function imsSide(r: MatchResult): SideFigures | null {
  if (!r.ims) return null;
  return {
    invoiceNo: r.ims.invoiceNo,
    date: r.ims.docDate,
    rateLabel: rateLabelOf(r.ims.ims),
    ...sumLines(r.ims.ims),
  };
}

// `PortalDocument` carries no supplier name (only `supplierGstin`) — the
// portal JSON schema doesn't surface one (see `engine/types.ts`), so an
// IMS-only row falls back to the GSTIN alone.
export function supplierOf(r: MatchResult): { name: string; gstin: string } {
  const named = r.books ?? r.conflicts?.books[0];
  const anyRec = r.books ?? r.ims ?? r.conflicts?.books[0] ?? r.conflicts?.ims[0];
  const gstin = anyRec?.supplierGstin ?? "—";
  return { name: named?.supplierName ?? gstin, gstin };
}

const DOC_LABEL: Record<string, string> = {
  b2b_invoice: "B2B",
  debit_note: "DN",
  credit_note: "CN",
  isd_invoice: "ISD",
  isd_credit_note: "ISD CN",
  eco_document: "ECO",
};

export function docTypeOf(r: MatchResult): { docType: string; label: string } {
  const dt = r.books?.docType ?? r.ims?.docType ?? r.conflicts?.books[0]?.docType ?? "b2b_invoice";
  return { docType: dt, label: DOC_LABEL[dt] ?? dt };
}
