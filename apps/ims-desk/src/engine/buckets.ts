// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Bucket assigner — matched / mismatched incl. head-mismatch / not-filed /
 * in-IMS-only / cross-period — and the counts the worklist's tabs, filter
 * chips and rule bar show (design/ims-desk/mockups/02-worklist.html).
 * 04-architecture.md §3: "bucket assigner (matched / mismatched incl.
 * head-mismatch / not-filed / in-IMS-only / cross-period)".
 *
 * Binding rules (01-prd.md §2 F2 + round-2 amendments / D-006 / D-021 / D-043):
 * - head-mismatch (IGST vs CGST+SGST) is its own named sub-bucket of mismatched.
 * - cross-period arrival (supplier reported this period's invoice in a later
 *   GSTR-1) is never routed to not-filed/chase.
 * - an exempt books row is never routed to not-filed.
 * - buckets are mutually exclusive by construction: one function, one answer.
 * - in-IMS-unfiled matches sit outside the three tabs ("saved, not filed").
 */

import { classify } from "./classify";
import type { Bucket, MatchResult, Reconciliation } from "./types";

/**
 * The one bucket rule. Figures agree = every rate's amounts and heads AND the
 * header totals within tolerance (match.ts `compareLines`).
 */
export function assignBucket(matchResult: Omit<MatchResult, "bucket">): Bucket {
  const { books, ims, lines } = matchResult;
  if (matchResult.conflicts || matchResult.keyFailure || matchResult.booksWithheld) {
    return "mismatched";
  }
  if (books && !ims) {
    if (classify(books) === "exempt") {
      throw new Error(
        "an exempt books document with no IMS record is excluded from chasing, never not_filed",
      );
    }
    return "not_filed";
  }
  if (ims && !books) return "in_ims_only";
  if (!books || !ims || !lines) throw new Error("a match result needs a books or an IMS side");
  if (books.docType !== ims.docType) return "mismatched";
  if (lines.linesAgree && lines.headerAgrees) {
    return matchResult.priorPeriod ? "cross_period" : "matched";
  }
  if (lines.headMismatch && lines.headerAgrees) return "head_mismatch";
  return "mismatched";
}

/** Control-total summary used by the dashboard and chase screen (F4, F6). */
export function summarizeBuckets(results: MatchResult[]): Record<Bucket, number> {
  const counts: Record<Bucket, number> = {
    matched: 0,
    mismatched: 0,
    head_mismatch: 0,
    not_filed: 0,
    in_ims_only: 0,
    cross_period: 0,
  };
  for (const r of results) counts[r.bucket] += 1;
  return counts;
}

export interface WorklistCounts {
  /** The three tabs. Mismatched carries head-mismatch, in-IMS-only and cross-period (its filter chips). */
  tabs: { matched: number; mismatched: number; notFiled: number };
  chips: { inImsOnly: number; headMismatch: number; crossPeriod: number; creditNotes: number };
  rulebar: {
    /** Books-side documents excluded by rule before matching. */
    excluded: { total: number; rcm: number; import: number; isd: number };
    /** Books-side documents that go to matching (matchable + exempt). */
    toMatching: number;
    /** Books-exempt documents matched against an IMS record ("matched, never chased"). */
    exemptMatched: number;
    /** Books-exempt documents the supplier did not report — never not-filed. */
    exemptUnreported: number;
    /** Matched on figures, IMS record saved but not filed (D-043) — outside the tabs, on the chase list. */
    savedNotFiled: number;
    /** Matched clean with a non-zero difference inside the tolerance; the largest by amount. */
    tolerance: { count: number; largest: MatchResult | null };
  };
  /** Results on the supplier chase list. */
  onChase: number;
}

const MISMATCHED_TAB: ReadonlySet<Bucket> = new Set([
  "mismatched",
  "head_mismatch",
  "in_ims_only",
  "cross_period",
]);

function toleranceSize(r: MatchResult): number {
  return Math.max(Math.abs(r.delta?.taxable ?? 0), Math.abs(r.delta?.tax ?? 0));
}

export function summarizeWorklist(rec: Reconciliation): WorklistCounts {
  const { results, excluded } = rec;
  const savedNotFiled = (r: MatchResult) => r.bucket === "matched" && r.onChase === true;
  const tolerance = results.filter(
    (r) =>
      r.bucket === "matched" &&
      (r.lines?.perRate.some((p) => p.taxableDelta !== 0 || p.taxDelta !== 0) ?? false),
  );
  const largest = tolerance.reduce<MatchResult | null>(
    (best, r) => (best === null || toleranceSize(r) > toleranceSize(best) ? r : best),
    null,
  );
  const booksExcluded = excluded.filter((e) => e.side === "books");
  const count = (reason: string) => booksExcluded.filter((e) => e.reason === reason).length;
  const booksInResults = results.reduce(
    (n, r) => n + (r.conflicts ? r.conflicts.books.length : r.books ? 1 : 0),
    0,
  );

  return {
    tabs: {
      matched: results.filter((r) => r.bucket === "matched" && !savedNotFiled(r)).length,
      mismatched: results.filter((r) => MISMATCHED_TAB.has(r.bucket)).length,
      notFiled: results.filter((r) => r.bucket === "not_filed").length,
    },
    chips: {
      inImsOnly: results.filter((r) => r.bucket === "in_ims_only").length,
      headMismatch: results.filter((r) => r.bucket === "head_mismatch").length,
      crossPeriod: results.filter((r) => r.bucket === "cross_period").length,
      creditNotes: results.filter(
        (r) => MISMATCHED_TAB.has(r.bucket) && (r.books ?? r.ims)?.docType === "credit_note",
      ).length,
    },
    rulebar: {
      excluded: {
        total: count("excluded_rcm") + count("excluded_import") + count("excluded_isd"),
        rcm: count("excluded_rcm"),
        import: count("excluded_import"),
        isd: count("excluded_isd"),
      },
      toMatching: booksInResults + count("exempt_unreported"),
      exemptMatched: results.filter((r) => r.books && r.ims && classify(r.books) === "exempt")
        .length,
      exemptUnreported: count("exempt_unreported"),
      savedNotFiled: results.filter(savedNotFiled).length,
      tolerance: { count: tolerance.length, largest },
    },
    onChase: results.filter((r) => r.onChase).length,
  };
}
