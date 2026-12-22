// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Shared domain types for the engine/ modules.
 *
 * This file is not one of the seven module names fixed by
 * docs/ims-desk/04-architecture.md §3 (normalize.ts, gstin.ts, portal.ts,
 * classify.ts, match.ts, buckets.ts, trace.ts) — it exists only to give
 * those stubs real, shared signatures instead of seven copies of the same
 * shapes. No behaviour lives here.
 */

/** Document types are first-class per 01-prd.md §2 F2. */
export type DocType =
  | "b2b_invoice"
  | "debit_note"
  | "credit_note"
  | "isd_invoice"
  | "isd_credit_note"
  | "eco_document";

/**
 * One rate-wise tax line on one side (books or IMS) of a document — 04 §4
 * `document_lines`, D-032: one line per rate per side, typed numerics.
 * `rate` is null for an exempt/nil books-side entry that carries no rate.
 */
export interface TaxLine {
  rate: number | null;
  taxableValue: number;
  igst: number;
  cgst: number;
  sgst: number;
  cess: number;
  placeOfSupply: string;
}

/** A raw row as read from a CSV/XLSX purchase register, before mapping. */
export type RawRegisterRow = Record<string, string | number | undefined>;

/** Document header fields shared by a register row and a normalized document. */
export interface DocumentHeader {
  supplierGstin: string | null; // null for imports/BoE rows (no supplier GSTIN)
  supplierName: string;
  invoiceNo: string;
  invoiceNoNorm: string;
  docDate: string; // ISO 8601 date
  docType: DocType;
  /** Reverse-charge (RCM) flag from the register — excluded before matching (PRD F2). Absent = not RCM. */
  reverseCharge?: boolean;
  /**
   * S11b: the register's own ITC-eligibility judgement — true when the mapped
   * eligibility column marks the credit blocked (s.17(5) / ineligible), the
   * GSTR-3B 4B(1) source (PRD Table-4 amendment, D-057). Present (true or
   * false) only when that column is mapped; absent = not mapped.
   */
  itcBlocked17_5?: boolean;
}

/**
 * One purchase-register row after the column-mapping wizard has been
 * applied: a header plus exactly one rate-wise line. Rows sharing
 * (GSTIN, invoice no, FY, doc type) aggregate into one NormalizedDocument
 * (D-032, normalize.ts `groupRegisterLines`).
 */
export interface RegisterLine extends DocumentHeader {
  rowIndex: number;
  line: TaxLine;
}

/** A books-side document: header + its rate-wise lines (D-032). */
export interface NormalizedDocument extends DocumentHeader {
  books: TaxLine[];
}

/** Portal schema kind — IMS dashboard (pre-14th) vs generated GSTR-2B (D-021 date-aware slot). */
export type PortalSchemaKind = "ims_dashboard" | "gstr2b";

/** The portal JSON section a record was read from (D-032 normalizer, S4). */
export type PortalSection = "b2b" | "cdnr" | "eco" | "impg" | "impgsez" | "isd";

/**
 * Supplier filing status of a portal record, read through one seam
 * (classify.ts `filingStatus`, D-050). `unknown` until a real IMS-dashboard
 * download shows the field.
 */
export type FilingStatus = "filed" | "unfiled" | "unknown";

/** One row from the portal JSON, normalized to the engine's shape. */
export interface PortalDocument {
  supplierGstin: string | null;
  invoiceNo: string;
  invoiceNoNorm: string;
  docDate: string;
  docType: DocType;
  /** Rate-wise lines as filed (the portal's `itms[]`), one per rate (D-032). */
  ims: TaxLine[];
  /** 2B availability flag. */
  itcEligible: boolean;
  /** s.17(5) blocked marker. */
  blockedUnder17_5: boolean;
  /** Which download the record came from; absent is treated as the IMS dashboard (filing status unknown). */
  source?: PortalSchemaKind;
  /** Which section of that download. */
  section?: PortalSection;
}

/** Classification per PRD F2 — excluded-by-rule before matching, or matchable. */
export type Classification =
  | "excluded_rcm"
  | "excluded_import"
  | "excluded_isd"
  | "exempt"
  | "matchable";

/** Buckets per PRD F2 / D-006 / D-021. */
export type Bucket =
  | "matched"
  | "mismatched"
  | "head_mismatch"
  | "not_filed"
  | "in_ims_only"
  | "cross_period";

export interface MatchResult {
  bucket: Bucket;
  ruleTrace: string;
  books?: NormalizedDocument;
  ims?: PortalDocument;
  /** Header totals + per-rate comparison (D-032); absent when one side is missing. */
  lines?: LineComparison;
  /** ims − books header totals (the grid's Δ column); a missing side counts as zero. */
  delta?: { taxable: number; tax: number };
  /** Financial year of the matching key, e.g. "2026-27". */
  fy?: string;
  /** The IMS record is dated before the tax period under reconciliation (cross-period arrival). */
  priorPeriod?: boolean;
  /** D-043 filing guard of the IMS side; absent when there is no IMS side. */
  imsFiling?: "filed" | "in_ims_unfiled";
  /** On the supplier chase list: not-filed, or an in-IMS-unfiled record that is not exempt. */
  onChase?: boolean;
  /**
   * The key failed although number and FY agree: the two GSTINs share their
   * first fourteen characters and one fails the check digit (D-028) — a
   * corrupt registration number, not a different taxpayer. Never a match.
   */
  keyFailure?: "gstin_check_digit";
  /** Every record sharing this key when a side holds conflicting duplicates — never resolved by picking one. */
  conflicts?: { books: NormalizedDocument[]; ims: PortalDocument[] };
  /** The register's rows for this key were withheld as a conflicting duplicate (D-032). */
  booksWithheld?: boolean;
}

/** Why a record never reaches a bucket: excluded by rule before matching, or exempt and unreported. */
export type ExclusionReason =
  | "excluded_rcm"
  | "excluded_import"
  | "excluded_isd"
  | "exempt_unreported";

export interface ExcludedRecord {
  reason: ExclusionReason;
  side: "books" | "ims";
  record: NormalizedDocument | PortalDocument;
}

/** The matcher's whole output: every input record lands in exactly one result or one exclusion. */
export interface Reconciliation {
  results: MatchResult[];
  excluded: ExcludedRecord[];
}

/** One rate's comparison: the books and IMS line at that rate (either may be absent). */
export interface RateLineComparison {
  rate: number | null;
  books: TaxLine | null;
  ims: TaxLine | null;
  /** ims − books, taxable value. */
  taxableDelta: number;
  /** ims − books, total tax (igst + cgst + sgst + cess). */
  taxDelta: number;
  /** taxable and total tax both within tolerance. */
  amountsAgree: boolean;
  /** each head (igst, cgst, sgst, cess) within tolerance. */
  headsAgree: boolean;
}

export interface LineComparison {
  headerTaxableDelta: number;
  headerTaxDelta: number;
  /** header taxable and total tax within tolerance. */
  headerAgrees: boolean;
  /** Sorted by rate, null (no rate) first. */
  perRate: RateLineComparison[];
  /** every rate's amounts and heads within tolerance. */
  linesAgree: boolean;
  /** header agrees but the per-rate distribution does not — invisible to header-only matching. */
  rateSplitMismatch: boolean;
  /** every rate's amounts agree but some head differs (IGST vs CGST+SGST). */
  headMismatch: boolean;
}
