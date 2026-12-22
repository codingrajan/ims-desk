// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Pure parse core for the worker parse seam (D-043, role 4; S3 packet):
 * the `papaparse` side of 04-architecture.md §3's engine boundary
 * ("CSV/XLSX readers via papaparse/xlsx in the worker shell, not in engine
 * core"). No DOM/worker globals here — this half is directly unit-testable;
 * `parse.worker.ts` wraps it in the postMessage protocol.
 *
 * XLSX (SheetJS): left a stated TODO per the packet's fallback clause
 * ("prefer papaparse only... leave XLSX a TODO if the install is not
 * clean") — this session only wired CSV.
 */
import Papa from "papaparse";
import {
  type ColumnMapping,
  type ValidationIssue,
  groupRegisterLines,
  mapRowsToRegisterLines,
  validateRows,
} from "../engine/normalize";
import type { NormalizedDocument, RawRegisterRow } from "../engine/types";

export interface ParseRequest {
  text: string;
  mapping: ColumnMapping;
}

export interface ParseResult {
  documents: NormalizedDocument[];
  issues: ValidationIssue[];
  rowCount: number;
}

/** Parse CSV text into header-mapped raw rows (papaparse, header row required). */
export function parseCsvText(text: string): RawRegisterRow[] {
  const parsed = Papa.parse<RawRegisterRow>(text, {
    header: true,
    skipEmptyLines: true,
  });
  return parsed.data;
}

/**
 * Parse + validate + map a CSV file's text in one pass.
 *
 * `onProgress` fires once per row, in row order, with a 1-based
 * rows-parsed count against the total — the row-counter progress sequence
 * the worker shell relays to the UI (S3 packet point 3).
 *
 * The result's `issues` is `validateRows`'s row-level report (bad dates,
 * malformed GSTINs, missing invoice numbers, bad amounts) PLUS
 * `groupRegisterLines`'s D-032 conflicting-duplicate report, sorted by row —
 * `applyMapping` alone would silently drop the second set, which is exactly
 * the "a file the engine rejects" case the packet's contract test targets.
 */
export function parseAndValidate(
  request: ParseRequest,
  onProgress?: (rowsParsed: number, rowsTotal: number) => void,
): ParseResult {
  const rows = parseCsvText(request.text);
  const rowsTotal = rows.length;
  rows.forEach((_row, i) => onProgress?.(i + 1, rowsTotal));

  const rowIssues = validateRows(rows, request.mapping);
  const registerLines = mapRowsToRegisterLines(rows, request.mapping);
  const { documents, issues: groupIssues } = groupRegisterLines(registerLines);

  const issues = [...rowIssues, ...groupIssues].sort((a, b) => a.rowIndex - b.rowIndex);

  return { documents, issues, rowCount: rowsTotal };
}
