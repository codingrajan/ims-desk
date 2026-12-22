// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Register normalizer — mapping application, per-source presets.
 * 04-architecture.md §3: "register normalizer (mapping application, per-source presets)".
 *
 * `groupRegisterLines` is D-032's aggregation of rate-wise register rows
 * into documents, which replaces the old "duplicate invoice number within
 * FY -> kept the later row" rule that silently dropped tax lines.
 *
 * S3 (packet): `normalizeInvoiceNumber`, `detectSourcePreset`, `applyMapping`,
 * `validateRows`, `inferDocType` are real as of this session — built and
 * tested against `fixtures/ims-desk/registers/*` (Tally/Busy/Zoho synthetic
 * presets; real CA file #1 was absent, D-050 — every test here is labelled
 * synthetic-only per that ruling).
 */

import { validateGstin } from "./gstin";
import type { DocType, NormalizedDocument, RawRegisterRow, RegisterLine, TaxLine } from "./types";

export type SourcePreset = "tally" | "busy" | "zoho" | "unknown";

/** The column-mapping wizard's saved shape (D-008: persisted per client). */
export interface ColumnMapping {
  supplierGstin: string;
  supplierName: string;
  invoiceNo: string;
  docDate: string;
  docType?: string;
  taxableValue: string;
  igst: string;
  cgst: string;
  sgst: string;
  cess: string;
  rate: string;
  placeOfSupply: string;
  /**
   * S11 (additive, optional): the register's reverse-charge flag column.
   * RCM rows are excluded before matching and are GSTR-3B 4A(3)'s source,
   * which only books carry. Unmapped = no row is RCM (pre-S11 behaviour).
   */
  reverseCharge?: string;
  /**
   * S11b (additive, optional): the register's ITC-eligibility column. Mapped,
   * every document carries `itcBlocked17_5` and GSTR-3B 4B(1) is read from it;
   * unmapped, the key is absent and 4B(1) falls back to the portal's s.17(5)
   * marker, labelled as such (D-057).
   */
  itcEligibility?: string;
}

/** A reverse-charge cell that says yes: "Yes"/"Y"/"True"/"1", any case. */
function isYes(raw: string): boolean {
  return ["yes", "y", "true", "1"].includes(raw.trim().toLowerCase());
}

/**
 * An eligibility cell that says the credit is not claimable: "Blocked u/s
 * 17(5)", "Blocked", "Ineligible", "Not Eligible". GSTR-3B 4B(1) covers
 * s.17(5) and rules 38/42/43 alike, so an ineligible credit is reversed
 * there too. "Eligible", "Not Applicable", blank, "Inputs" are not blocked.
 */
function isBlocked(raw: string): boolean {
  return /17\s*\(\s*5\s*\)|blocked|ineligible|not\s+eligible/i.test(raw);
}

function cellToString(v: string | number | undefined): string {
  if (v === undefined || v === null) return "";
  return typeof v === "number" ? String(v) : v;
}

/**
 * Strip leading zeros/case/punctuation variants from an invoice number so
 * "INV-001/22-23" and "inv001/22-23" compare equal (PRD F2 matching key).
 *
 * Reading of "leading zeros inside numeric runs" (S3 packet): a run is a
 * maximal digit sequence, with a letter/digit transition ALSO a boundary
 * (not only punctuation) — "INV-001/22-23" and "INV001/22-23" both split
 * into runs "INV", "001", "22", "23", so a register that drops the
 * separator between the alpha prefix and the serial still normalizes the
 * same as one that keeps it. Every run of letters is kept verbatim
 * (case-folded); every run of digits has its leading zeros stripped
 * (an all-zero run collapses to a single "0"); every punctuation/space
 * separator is dropped. "INV-001/22-23" and "inv001/22-23" both normalize
 * to "INV12223".
 */
export function normalizeInvoiceNumber(raw: string): string {
  const upper = raw.trim().toUpperCase();
  const tokens = upper.match(/[A-Z]+|[0-9]+/g) ?? [];
  return tokens
    .map((tok) => (/^[0-9]+$/.test(tok) ? String(Number.parseInt(tok, 10)) : tok))
    .join("");
}

/** Header names distinctive enough to identify a source preset unambiguously. */
const PRESET_SIGNATURES: Array<[SourcePreset, string[]]> = [
  ["zoho", ["Vendor GSTIN", "Bill No."]],
  ["tally", ["GST No.", "Voucher No."]],
  ["busy", ["GSTIN", "Doc No."]],
];

/** Detect Tally/Busy/Zoho from a register's header row, for preset suggestion. */
export function detectSourcePreset(headers: string[]): SourcePreset {
  const set = new Set(headers.map((h) => h.trim()));
  for (const [preset, required] of PRESET_SIGNATURES) {
    if (required.every((h) => set.has(h))) return preset;
  }
  return "unknown";
}

/** DD-MM-YY / DD/MM/YYYY / DD-MM-YYYY -> ISO yyyy-mm-dd. Throws on anything else. */
function parseFlexibleDateToIso(raw: string): string {
  const s = raw.trim();
  const parts = s.split(/[-/]/);
  if (parts.length !== 3) {
    throw new Error(`unrecognized date format: '${raw}'`);
  }
  const [d, m, yRaw] = parts;
  if (!/^\d{1,2}$/.test(d) || !/^\d{1,2}$/.test(m) || !/^\d{2}$|^\d{4}$/.test(yRaw)) {
    throw new Error(`unrecognized date format: '${raw}'`);
  }
  const dayNum = Number.parseInt(d, 10);
  const monthNum = Number.parseInt(m, 10);
  if (dayNum < 1 || dayNum > 31 || monthNum < 1 || monthNum > 12) {
    throw new Error(`unrecognized date format: '${raw}'`);
  }
  const y = yRaw.length === 2 ? `20${yRaw}` : yRaw;
  const day = d.padStart(2, "0");
  const month = m.padStart(2, "0");
  return `${y}-${month}-${day}`;
}

/**
 * "" -> 0; "8,370" / "1,76,000" (Indian grouping) -> numeric, rounded to the
 * nearest paisa (2 decimals) so accumulated float drift never survives a
 * parse (S3 packet: "amounts to paise-exact decimals — integer paise").
 */
function parseAmountField(raw: string): number {
  const s = raw.trim();
  if (s === "") return 0;
  const cleaned = s.replace(/,/g, "");
  const n = Number.parseFloat(cleaned);
  if (Number.isNaN(n)) {
    throw new Error(`invalid amount: '${raw}'`);
  }
  return Math.round(n * 100) / 100;
}

/** "18" / "18%" / "0.18" / "" -> 18 / 18 / 18 / null. */
function parseRateField(raw: string): number | null {
  const s = raw.trim();
  if (s === "") return null;
  if (s.endsWith("%")) return Number.parseFloat(s.slice(0, -1));
  const n = Number.parseFloat(s);
  if (Number.isNaN(n)) throw new Error(`invalid rate: '${raw}'`);
  return n < 1 ? Math.round(n * 100 * 1000) / 1000 : n;
}

/** Infer a document type from register data where the column doesn't state one. */
export function inferDocType(row: RawRegisterRow, mapping: ColumnMapping): DocType {
  const column = mapping.docType;
  const raw = column ? cellToString(row[column]) : "";
  const lower = raw.toLowerCase();
  if (lower.includes("isd")) {
    return lower.includes("credit") ? "isd_credit_note" : "isd_invoice";
  }
  if (lower.includes("credit")) return "credit_note";
  if (lower.includes("debit")) return "debit_note";
  if (lower.includes("eco")) return "eco_document";
  return "b2b_invoice";
}

/** Map one raw row to a RegisterLine via `mapping`, GSTIN via gstin.ts (normalize only — validity is validateRows's job). */
function mapRowToRegisterLine(
  row: RawRegisterRow,
  rowIndex: number,
  mapping: ColumnMapping,
): RegisterLine {
  const gstinRaw = cellToString(row[mapping.supplierGstin]).trim();
  const invoiceNo = cellToString(row[mapping.invoiceNo]).trim();
  const rcm = mapping.reverseCharge ? isYes(cellToString(row[mapping.reverseCharge])) : false;
  return {
    ...(rcm ? { reverseCharge: true } : {}),
    ...(mapping.itcEligibility
      ? { itcBlocked17_5: isBlocked(cellToString(row[mapping.itcEligibility])) }
      : {}),
    rowIndex,
    supplierGstin: gstinRaw === "" ? null : gstinRaw.toUpperCase(),
    supplierName: cellToString(row[mapping.supplierName]).trim(),
    invoiceNo,
    invoiceNoNorm: normalizeInvoiceNumber(invoiceNo),
    docDate: parseFlexibleDateToIso(cellToString(row[mapping.docDate])),
    docType: inferDocType(row, mapping),
    line: {
      rate: parseRateField(cellToString(row[mapping.rate])),
      taxableValue: parseAmountField(cellToString(row[mapping.taxableValue])),
      igst: parseAmountField(cellToString(row[mapping.igst])),
      cgst: parseAmountField(cellToString(row[mapping.cgst])),
      sgst: parseAmountField(cellToString(row[mapping.sgst])),
      cess: parseAmountField(cellToString(row[mapping.cess])),
      placeOfSupply: cellToString(row[mapping.placeOfSupply]).trim(),
    },
  };
}

/**
 * Map every raw row to a RegisterLine (one per row, ungrouped). Exported
 * separately from `applyMapping` so the worker parse seam can combine its
 * `groupRegisterLines` conflict issues with `validateRows`'s row-level
 * report in one pass, instead of `applyMapping` silently discarding them.
 *
 * A row whose mapped fields don't parse (bad date, bad amount — the same
 * checks `validateRows` already reports) is skipped rather than thrown: the
 * row-level report is `validateRows`'s job, and a caller mapping a whole
 * register can't let one malformed row abort every other row's mapping.
 */
export function mapRowsToRegisterLines(
  rows: RawRegisterRow[],
  mapping: ColumnMapping,
): RegisterLine[] {
  const lines: RegisterLine[] = [];
  rows.forEach((row, i) => {
    try {
      lines.push(mapRowToRegisterLine(row, i, mapping));
    } catch {
      // Malformed row (unparseable date/amount) — already surfaced by
      // validateRows; skipped here rather than crashing the mapper.
    }
  });
  return lines;
}

/**
 * Apply a saved/manual column mapping to raw register rows: map, then
 * aggregate via `groupRegisterLines` (D-032). Conflicting-duplicate rows AND
 * unparseable rows are withheld from the result exactly as
 * `mapRowsToRegisterLines`/`groupRegisterLines` document; a caller that also
 * needs those reported should call `validateRows` alongside (the worker seam
 * does, see `src/worker/parse-core.ts`).
 */
export function applyMapping(rows: RawRegisterRow[], mapping: ColumnMapping): NormalizedDocument[] {
  return groupRegisterLines(mapRowsToRegisterLines(rows, mapping)).documents;
}

/** Row-level validation report: bad dates, missing GSTINs, duplicates (PRD F1). */
export interface ValidationIssue {
  code: string;
  rowIndex: number;
  field: string;
  message: string;
}

/**
 * Row-level checks only: missing invoice number, unparseable/missing date,
 * a supplied GSTIN that fails structure or checksum (D-028: the message
 * distinguishes "fails the GSTIN check digit" from malformed), and an
 * unparseable taxable amount. An EMPTY GSTIN is not flagged — architecture
 * (`types.ts` `DocumentHeader.supplierGstin`) reserves null for import/BoE
 * rows, so absence is a valid state, not an error. Same-invoice duplicate
 * detection is deliberately left to `groupRegisterLines` (D-032 already
 * fully specifies idempotent-vs-conflicting duplicates there); repeating
 * that logic here on raw, unmapped rows would be a second, divergent rule.
 */
export function validateRows(rows: RawRegisterRow[], mapping: ColumnMapping): ValidationIssue[] {
  const issues: ValidationIssue[] = [];

  rows.forEach((row, rowIndex) => {
    const invoiceNo = cellToString(row[mapping.invoiceNo]).trim();
    if (invoiceNo === "") {
      issues.push({
        code: "missing_invoice_no",
        rowIndex,
        field: "invoiceNo",
        message: "invoice number is missing",
      });
    }

    const dateRaw = cellToString(row[mapping.docDate]).trim();
    if (dateRaw === "") {
      issues.push({
        code: "missing_doc_date",
        rowIndex,
        field: "docDate",
        message: "document date is missing",
      });
    } else {
      try {
        parseFlexibleDateToIso(dateRaw);
      } catch {
        issues.push({
          code: "invalid_doc_date",
          rowIndex,
          field: "docDate",
          message: `unrecognized date format: '${dateRaw}'`,
        });
      }
    }

    const gstinRaw = cellToString(row[mapping.supplierGstin]).trim();
    if (gstinRaw !== "") {
      const result = validateGstin(gstinRaw);
      if (!result.valid) {
        issues.push({
          code:
            result.reason === "checksum_mismatch" ? "gstin_checksum_mismatch" : "gstin_malformed",
          rowIndex,
          field: "supplierGstin",
          message:
            result.reason === "checksum_mismatch"
              ? `GSTIN '${gstinRaw}' fails the GSTIN check digit`
              : `GSTIN '${gstinRaw}' is malformed`,
        });
      }
    }

    const taxableRaw = cellToString(row[mapping.taxableValue]).trim();
    if (taxableRaw !== "") {
      try {
        parseAmountField(taxableRaw);
      } catch {
        issues.push({
          code: "invalid_amount",
          rowIndex,
          field: "taxableValue",
          message: `invalid amount: '${taxableRaw}'`,
        });
      }
    }
  });

  return issues;
}

/** Indian financial year (April–March) of an ISO date, e.g. "2026-08-10" -> "2026-27". */
function financialYear(isoDate: string): string {
  const year = Number.parseInt(isoDate.slice(0, 4), 10);
  const month = Number.parseInt(isoDate.slice(5, 7), 10);
  const start = month >= 4 ? year : year - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, "0")}`;
}

function sameLine(a: TaxLine, b: TaxLine): boolean {
  return (
    a.rate === b.rate &&
    a.taxableValue === b.taxableValue &&
    a.igst === b.igst &&
    a.cgst === b.cgst &&
    a.sgst === b.sgst &&
    a.cess === b.cess &&
    a.placeOfSupply === b.placeOfSupply
  );
}

export interface GroupedRegister {
  documents: NormalizedDocument[];
  issues: ValidationIssue[];
}

/**
 * Aggregate mapped register rows into documents (D-032). Rows sharing
 * (GSTIN, normalised invoice no, FY, doc type) become one document whose
 * books side is one line per rate, in first-seen order. A row identical to
 * one already seen is idempotent. Rows of one document that disagree — two
 * different lines at the same rate, or different dates — are conflicting
 * duplicates: every row of that document is reported as an error and the
 * document is withheld, never resolved by picking one.
 */
export function groupRegisterLines(rows: RegisterLine[]): GroupedRegister {
  const groups = new Map<string, RegisterLine[]>();
  for (const row of rows) {
    const key = [
      row.supplierGstin ?? "",
      row.invoiceNoNorm,
      financialYear(row.docDate),
      row.docType,
    ].join("|");
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }

  const documents: NormalizedDocument[] = [];
  const issues: ValidationIssue[] = [];

  for (const group of groups.values()) {
    const first = group[0];
    const lines: TaxLine[] = [];
    let conflict: string | null = null;
    for (const row of group) {
      if (row.docDate !== first.docDate) {
        conflict = `dates ${first.docDate} and ${row.docDate}`;
        break;
      }
      const atRate = lines.find((l) => l.rate === row.line.rate);
      if (!atRate) {
        lines.push(row.line);
      } else if (!sameLine(atRate, row.line)) {
        conflict = `two different lines at rate ${row.line.rate ?? "none"}`;
        break;
      }
    }

    if (conflict) {
      for (const row of group) {
        issues.push({
          code: "conflicting_duplicate",
          rowIndex: row.rowIndex,
          field: "invoiceNo",
          message: `conflicting duplicate: ${first.invoiceNo} (${first.supplierGstin ?? "no GSTIN"}) has ${conflict}`,
        });
      }
      continue;
    }

    documents.push({
      supplierGstin: first.supplierGstin,
      supplierName: first.supplierName,
      invoiceNo: first.invoiceNo,
      invoiceNoNorm: first.invoiceNoNorm,
      docDate: first.docDate,
      docType: first.docType,
      // Key present only when true, so a non-RCM document's content hash is unchanged.
      ...(group.some((r) => r.reverseCharge) ? { reverseCharge: true } : {}),
      // Present only when the eligibility column was mapped; one blocked row
      // blocks the document (the conservative side for a multi-rate invoice).
      ...(group.some((r) => r.itcBlocked17_5 !== undefined)
        ? { itcBlocked17_5: group.some((r) => r.itcBlocked17_5 === true) }
        : {}),
      books: lines,
    });
  }

  issues.sort((a, b) => a.rowIndex - b.rowIndex);
  return { documents, issues };
}
