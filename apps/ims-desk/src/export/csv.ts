// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * The one CSV sanitizer (05-security-privacy.md §8, packet S17 step 1): every
 * exported cell starting with `=`, `+`, `-`, `@`, tab or CR is prefixed with
 * `'` before it is written, so a spreadsheet opens it as text, never as a
 * formula. Every CSV the app produces goes through `toCsv` — chase, audit,
 * anything later — so there is one control, not one per screen.
 *
 * One exemption (D-056): a cell that is wholly a plain decimal number
 * (`-5`, `-84200.40`) is written as-is. It cannot carry a formula, and a CA's
 * negative credit-note amounts must stay numbers in the spreadsheet. `-5+1`,
 * `-1e3`, `-5,000` and anything else starting with a trigger are still quoted.
 *
 * After sanitizing, cells are RFC 4180-quoted (comma, quote, CR or LF →
 * wrapped in `"`, inner quotes doubled); rows end in CRLF.
 */

export const CSV_FORMULA_TRIGGERS: ReadonlySet<string> = new Set(["=", "+", "-", "@", "\t", "\r"]);

const PLAIN_DECIMAL = /^-?\d+(\.\d+)?$/;

export type CsvCell = string | number | null | undefined;

export function sanitizeCell(value: CsvCell): string {
  const s = value === null || value === undefined ? "" : String(value);
  if (PLAIN_DECIMAL.test(s)) return s;
  return s.length > 0 && CSV_FORMULA_TRIGGERS.has(s[0] as string) ? `'${s}` : s;
}

function quote(s: string): string {
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(rows: ReadonlyArray<ReadonlyArray<CsvCell>>): string {
  return rows.map((row) => `${row.map((c) => quote(sanitizeCell(c))).join(",")}\r\n`).join("");
}
