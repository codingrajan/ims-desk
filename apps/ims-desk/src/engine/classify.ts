// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Classifier — doc type, RCM/import/ISD exclusion, exempt match-but-never-chase,
 * and the IMS filing-status guard.
 * 04-architecture.md §3: "classifier (doc type, RCM/import/ISD exclusion,
 * exempt match-but-never-chase; IMS filing-status guard (D-043))".
 *
 * Binding rules this encodes (01-prd.md §2 F2, round-2 amendments, D-043, D-050):
 * - RCM, imports (IMPG/IMPGSEZ, no supplier GSTIN) and ISD are excluded-by-rule
 *   BEFORE matching.
 * - Exempt/nil rows are still matched like any row (supplier-side misreporting
 *   is a real catch) but never routed to the not-filed/chase bucket.
 * - Filing status is read through ONE seam, `filingStatus`. No IMS-dashboard
 *   field has been observed (D-050), so every IMS-dashboard record is
 *   `unknown`, and `unknown` is treated as `in-IMS-unfiled`: matched for
 *   figures, never bulk-acceptable, kept on the chase list. The 2B lists only
 *   filed records, so a 2B record is `filed`. The real field is a one-function
 *   change here.
 */

import type {
  Classification,
  DocType,
  FilingStatus,
  NormalizedDocument,
  PortalDocument,
  TaxLine,
} from "./types";

/** A books-side document or a portal record — each side is classified as it stands. */
export type ClassifiableRecord = NormalizedDocument | PortalDocument;

function linesOf(record: ClassifiableRecord): TaxLine[] {
  return "books" in record ? record.books : record.ims;
}

/** Every line carries no rate (or 0%) and no tax. */
function isExemptOrNil(lines: TaxLine[]): boolean {
  return (
    lines.length > 0 &&
    lines.every(
      (l) =>
        (l.rate === null || l.rate === 0) &&
        l.igst === 0 &&
        l.cgst === 0 &&
        l.sgst === 0 &&
        l.cess === 0,
    )
  );
}

export function classify(record: ClassifiableRecord): Classification {
  const section = "section" in record ? record.section : undefined;
  if (section === "impg" || section === "impgsez" || record.supplierGstin === null) {
    return "excluded_import";
  }
  if (
    section === "isd" ||
    record.docType === "isd_invoice" ||
    record.docType === "isd_credit_note"
  ) {
    return "excluded_isd";
  }
  if ("reverseCharge" in record && record.reverseCharge === true) return "excluded_rcm";
  if (isExemptOrNil(linesOf(record))) return "exempt";
  return "matchable";
}

/** True for classifications excluded from the not-filed/chase bucket entirely. */
export function isExcludedFromChase(classification: Classification): boolean {
  return classification !== "matchable";
}

/**
 * THE filing-status seam (D-050). A record with no `source` is treated as
 * coming from the IMS dashboard.
 */
export function filingStatus(record: PortalDocument): FilingStatus {
  return record.source === "gstr2b" ? "filed" : "unknown";
}

/** D-043: `unfiled` and `unknown` both read as `in-IMS-unfiled`. */
export function imsFilingGuard(record: PortalDocument): "filed" | "in_ims_unfiled" {
  return filingStatus(record) === "filed" ? "filed" : "in_ims_unfiled";
}

/** An in-IMS-unfiled record is never bulk-acceptable. Other gates are the action gater's. */
export function isBulkAcceptable(record: PortalDocument): boolean {
  return imsFilingGuard(record) === "filed";
}

/**
 * An in-IMS-unfiled record stays on the chase list ("saved, not filed — chase
 * for filing by the 11th") unless its classification keeps it off chase
 * entirely (exempt: match-but-never-chase; excluded rows are not matched).
 */
export function staysOnChase(record: PortalDocument): boolean {
  return imsFilingGuard(record) === "in_ims_unfiled" && !isExcludedFromChase(classify(record));
}

/**
 * Law (D-028, Oct-2025 IMS enhancement): a credit note may be kept pending
 * for one tax period; the UI states the limit on the row. Other doc types'
 * pend rules belong to the action gater, not here.
 */
export function pendLimitTaxPeriods(docType: DocType): number | null {
  return docType === "credit_note" ? 1 : null;
}
