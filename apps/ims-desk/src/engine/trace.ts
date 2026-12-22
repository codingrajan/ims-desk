// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Rule-trace string builder — the explainability layer used by match.ts and
 * buckets.ts so every assignment is reproducible and explained in-UI
 * (01-prd.md §2 F2 acceptance criterion).
 *
 * Kept as its own module (04-architecture.md §3 names it alongside the
 * matcher) so the trace-string format is defined in exactly one place.
 *
 * The register is the worklist mockup's (design/ims-desk/mockups/02-worklist.html):
 * a label ("Rule trace", "Head mismatch", "In IMS only", …) then clauses —
 * "books 84,200.00 against IMS 84,200.40" — with Indian digit grouping and
 * paise shown only where a figure carries them.
 */

export interface TraceSegment {
  /** e.g. "label", "key", "amount", "rate", "gstin" */
  field: string;
  detail: string;
}

function hasPaise(n: number): boolean {
  return Math.round(Math.abs(n) * 100) % 100 !== 0;
}

/**
 * Indian digit grouping: the last three digits, then pairs — 176000 →
 * "1,76,000". Paise print when the figure carries them, or when `paise` is
 * set (so two compared figures read alike: 84,200.00 against 84,200.40).
 */
export function formatInr(n: number, opts: { paise?: boolean } = {}): string {
  const negative = n < 0;
  const paise = opts.paise === true || hasPaise(n);
  const [whole, fraction] = Math.abs(n)
    .toFixed(paise ? 2 : 0)
    .split(".");
  const last3 = whole.slice(-3);
  const rest = whole.slice(0, -3);
  const grouped = rest === "" ? last3 : `${rest.replace(/\B(?=(\d{2})+(?!\d))/g, ",")},${last3}`;
  return `${negative ? "-" : ""}${grouped}${fraction !== undefined ? `.${fraction}` : ""}`;
}

/** The grid's signed Δ (ims − books): "+8,000", "−1,200" (U+2212), "0". */
export function formatDelta(n: number): string {
  if (n === 0) return "0";
  return `${n > 0 ? "+" : "−"}${formatInr(Math.abs(n))}`;
}

/** "books 84,200.00 against IMS 84,200.40" — paise on both when either carries them. */
export function explainAmountDifference(booksValue: number, imsValue: number): string {
  const paise = hasPaise(booksValue) || hasPaise(imsValue);
  return `books ${formatInr(booksValue, { paise })} against IMS ${formatInr(imsValue, { paise })}`;
}

function heads(igst: number, cgst: number, sgst: number): string {
  const parts: string[] = [];
  if (igst !== 0) parts.push(`IGST ${formatInr(igst)}`);
  if (cgst !== 0) parts.push(`CGST ${formatInr(cgst)}`);
  if (sgst !== 0) parts.push(`SGST ${formatInr(sgst)}`);
  return parts.length > 0 ? parts.join(" + ") : "no tax";
}

/** "Books charge IGST 8,800; IMS reports CGST 4,400 + SGST 4,400". */
export function explainHeadMismatch(
  booksIgst: number,
  booksCgst: number,
  booksSgst: number,
  imsIgst: number,
  imsCgst: number,
  imsSgst: number,
): string {
  return `Books charge ${heads(booksIgst, booksCgst, booksSgst)}; IMS reports ${heads(imsIgst, imsCgst, imsSgst)}`;
}

/**
 * Join trace segments into the single rule-trace string stored on a
 * document row: "<label>: <clause>; <clause>." A trace with no clause is
 * refused — every assignment is explained.
 */
export function buildRuleTrace(segments: TraceSegment[]): string {
  const label = segments.find((s) => s.field === "label");
  const clauses = segments.filter((s) => s.field !== "label").map((s) => s.detail);
  if (clauses.length === 0) throw new Error("a rule trace needs at least one clause");
  const body = `${clauses.join("; ")}.`;
  return label ? `${label.detail}: ${body}` : body;
}
