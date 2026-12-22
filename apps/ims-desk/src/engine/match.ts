// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Matcher — keys + tolerances + rule-trace strings.
 * 04-architecture.md §3: "matcher (keys + tolerances + rule-trace strings)".
 *
 * Binding rules this encodes (01-prd.md §2 F2 + round-2 amendments, D-028,
 * D-032, D-043):
 * - Keys: GSTIN + normalised invoice number + FY. The number is normalised
 *   here, from each record's own `invoiceNo`, so both sides share one rule.
 * - Tolerance: amount ±₹1, on header totals AND per rate (D-032).
 * - Excluded by rule before matching (RCM, imports, ISD) — never a bucket.
 *   Exempt rows are matched like any row, but an exempt books row with no
 *   IMS record is never routed to not-filed (it is excluded from chasing).
 * - A GSTIN that fails its check digit is never a match: when the two
 *   GSTINs share their first fourteen characters, the pair is shown as one
 *   not-a-match row naming the corrupt registration (D-028, Nandivara).
 * - Conflicting duplicates on one key are never resolved by picking one;
 *   identical duplicates are idempotent.
 * - in-IMS-unfiled records match on figures but stay chase-listed (D-043).
 * - Every result carries a rule-trace string (trace.ts).
 */

import { assignBucket } from "./buckets";
import { classify, imsFilingGuard, staysOnChase } from "./classify";
import { computeCheckDigit, validateGstin } from "./gstin";
import { normalizeInvoiceNumber } from "./normalize";
import {
  type TraceSegment,
  buildRuleTrace,
  explainAmountDifference,
  explainHeadMismatch,
  formatInr,
} from "./trace";
import type {
  DocType,
  DocumentHeader,
  ExcludedRecord,
  LineComparison,
  MatchResult,
  NormalizedDocument,
  PortalDocument,
  RateLineComparison,
  Reconciliation,
  TaxLine,
} from "./types";

export interface MatchOptions {
  /** Rupee tolerance for amount comparison. PRD default: 1. */
  amountToleranceRupees: number;
  /**
   * The tax period under reconciliation, "YYYY-MM". An IMS record dated
   * before it whose figures agree is a cross-period arrival. Absent: no
   * record is treated as cross-period.
   */
  taxPeriod?: string;
  /**
   * Register rows withheld by `groupRegisterLines` as conflicting duplicates
   * (D-032). An IMS record on one of their keys is not "in IMS only".
   */
  withheld?: Array<Pick<DocumentHeader, "supplierGstin" | "invoiceNo" | "docDate">>;
}

export const DEFAULT_MATCH_OPTIONS: MatchOptions = {
  amountToleranceRupees: 1,
};

/**
 * Match books rows against portal rows. Runs client-side, before ingest
 * (04 §5: "buckets/traces computed client-side, persisted with the rows").
 * Records excluded before matching are dropped here; `reconcile` returns them.
 */
export function matchDocuments(
  books: NormalizedDocument[],
  ims: PortalDocument[],
  options: MatchOptions = DEFAULT_MATCH_OPTIONS,
): MatchResult[] {
  return reconcile(books, ims, options).results;
}

// ---------------------------------------------------------------------------
// Keys
// ---------------------------------------------------------------------------

/** Indian financial year (April–March) of an ISO date, e.g. "2026-08-10" → "2026-27". */
function financialYear(isoDate: string): string {
  const year = Number.parseInt(isoDate.slice(0, 4), 10);
  const month = Number.parseInt(isoDate.slice(5, 7), 10);
  const start = month >= 4 ? year : year - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, "0")}`;
}

function gstinOf(record: { supplierGstin: string | null }): string {
  return (record.supplierGstin ?? "").trim().toUpperCase();
}

interface Keyed<T> {
  record: T;
  gstin: string;
  number: string;
  fy: string;
  key: string;
}

function keyed<T extends { supplierGstin: string | null; invoiceNo: string; docDate: string }>(
  record: T,
): Keyed<T> {
  const gstin = gstinOf(record);
  const number = normalizeInvoiceNumber(record.invoiceNo);
  const fy = financialYear(record.docDate);
  return { record, gstin, number, fy, key: `${gstin}|${number}|${fy}` };
}

function groupByKey<T>(items: Keyed<T>[]): Map<string, Keyed<T>[]> {
  const groups = new Map<string, Keyed<T>[]>();
  for (const item of items) {
    const group = groups.get(item.key);
    if (group) group.push(item);
    else groups.set(item.key, [item]);
  }
  return groups;
}

function sameLines(a: TaxLine[], b: TaxLine[]): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** One record, or null when the group's records conflict. Identical duplicates collapse. */
function single<T extends { docType: DocType; docDate: string }>(
  group: Keyed<T>[],
  lines: (r: T) => TaxLine[],
): T | null {
  const first = group[0].record;
  const identical = group.every(
    (g) =>
      g.record.docType === first.docType &&
      g.record.docDate === first.docDate &&
      sameLines(lines(g.record), lines(first)),
  );
  return identical ? first : null;
}

// ---------------------------------------------------------------------------
// Trace clauses
// ---------------------------------------------------------------------------

const DOC_TYPE_LABEL: Record<DocType, string> = {
  b2b_invoice: "B2B invoice",
  debit_note: "debit note",
  credit_note: "credit note",
  isd_invoice: "ISD invoice",
  isd_credit_note: "ISD credit note",
  eco_document: "ECO document",
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function shortFy(fy: string): string {
  return `${fy.slice(2, 4)}-${fy.slice(5, 7)}`;
}

function keyClause(fy: string, lead = "Matched"): string {
  return `${lead} on GSTIN + normalised invoice number + FY ${shortFy(fy)}`;
}

function rateLabel(rate: number | null): string {
  return rate === null ? "exempt" : `${rate}%`;
}

function sumOf(lines: TaxLine[], pick: (l: TaxLine) => number): number {
  return Math.round(lines.reduce((acc, l) => acc + pick(l), 0) * 100) / 100;
}

const HEADS = [
  ["IGST", (l: TaxLine) => l.igst],
  ["CGST", (l: TaxLine) => l.cgst],
  ["SGST", (l: TaxLine) => l.sgst],
  ["Cess", (l: TaxLine) => l.cess],
] as const;

/** Heads whose header totals differ: "IGST 216" or "CGST 5,607 + SGST 5,607". */
function headDeltas(books: TaxLine[], ims: TaxLine[]): string[] {
  const out: string[] = [];
  for (const [name, pick] of HEADS) {
    const d = Math.round((sumOf(ims, pick) - sumOf(books, pick)) * 100) / 100;
    if (d !== 0) out.push(`${name} ${formatInr(Math.abs(d))}`);
  }
  return out;
}

/** Header figures that differ at all, each as "books X against IMS Y" (tolerance matches). */
function toleranceClauses(books: TaxLine[], ims: TaxLine[]): string[] {
  const out: string[] = [];
  const pairs: Array<[string, (l: TaxLine) => number]> = [
    ["taxable", (l) => l.taxableValue],
    ...HEADS.map(([n, p]) => [n, p] as [string, (l: TaxLine) => number]),
  ];
  for (const [name, pick] of pairs) {
    const b = sumOf(books, pick);
    const i = sumOf(ims, pick);
    if (b !== i) out.push(`${name} ${explainAmountDifference(b, i)}`);
  }
  return out;
}

function distinctRates(lines: TaxLine[]): Array<number | null> {
  return [...new Set(lines.map((l) => l.rate ?? null))];
}

/** Why the figures of a keyed pair disagree. */
function figureClauses(books: TaxLine[], ims: TaxLine[], c: LineComparison): string[] {
  const bRates = distinctRates(books);
  const iRates = distinctRates(ims);
  const multiRate = bRates.length > 1 || iRates.length > 1;

  if (!multiRate) {
    const rateDiffers = (bRates[0] ?? 0) !== (iRates[0] ?? 0);
    const heads = headDeltas(books, ims);
    const taxDelta = c.headerTaxDelta;
    if (rateDiffers && c.headerTaxableDelta === 0) {
      const so =
        heads.length === 1
          ? `so ${heads[0].replace(/ /, " differs ")}`
          : `so tax differs ${formatInr(Math.abs(taxDelta))} (${heads.join(" + ")})`;
      return [
        "taxable agrees",
        `the rate does not — books ${rateLabel(bRates[0] ?? null)}, IMS ${rateLabel(iRates[0] ?? null)}, ${so}`,
      ];
    }
    if (c.headerTaxableDelta !== 0) {
      const side = c.headerTaxableDelta < 0 ? "books" : "IMS";
      const lead = `taxable differs ${formatInr(Math.abs(c.headerTaxableDelta))} (${side} higher)`;
      const clause = heads.length > 0 ? `${lead}, ${heads.join(" + ")}` : lead;
      return rateDiffers
        ? [
            clause,
            `rate books ${rateLabel(bRates[0] ?? null)}, IMS ${rateLabel(iRates[0] ?? null)}`,
          ]
        : [clause];
    }
    return ["taxable agrees", `${heads.join(" + ")} differs`];
  }

  const perRate = c.perRate
    .filter((r) => !r.amountsAgree || !r.headsAgree)
    .map((r) => {
      const b = r.books ?? ({ taxableValue: 0 } as TaxLine);
      const i = r.ims ?? ({ taxableValue: 0 } as TaxLine);
      if (r.taxableDelta !== 0 || !r.books || !r.ims) {
        return `${rateLabel(r.rate)} ${explainAmountDifference(b.taxableValue, i.taxableValue)}`;
      }
      const bt = b.igst + b.cgst + b.sgst + b.cess;
      const it = i.igst + i.cgst + i.sgst + i.cess;
      return `${rateLabel(r.rate)} tax ${explainAmountDifference(bt, it)}`;
    });
  if (c.headerAgrees) {
    const taxable = sumOf(books, (l) => l.taxableValue);
    const tax = sumOf(books, (l) => l.igst + l.cgst + l.sgst + l.cess);
    return [
      `header totals agree (taxable ${formatInr(taxable)}, tax ${formatInr(tax)}) but the rate split does not`,
      ...perRate,
    ];
  }
  const side = c.headerTaxableDelta < 0 ? "books" : "IMS";
  const header =
    c.headerTaxableDelta !== 0
      ? `taxable differs ${formatInr(Math.abs(c.headerTaxableDelta))} (${side} higher)`
      : `tax differs ${formatInr(Math.abs(c.headerTaxDelta))}`;
  return [header, ...perRate];
}

function isExact(c: LineComparison): boolean {
  return (
    c.headerTaxableDelta === 0 &&
    c.headerTaxDelta === 0 &&
    c.perRate.every((r) => r.taxableDelta === 0 && r.taxDelta === 0)
  );
}

function periodLabel(taxPeriod: string): string {
  return `${MONTHS[Number.parseInt(taxPeriod.slice(5, 7), 10) - 1]} ${taxPeriod.slice(0, 4)}`;
}

function dateLabel(iso: string): string {
  return `${Number.parseInt(iso.slice(8, 10), 10)} ${MONTHS[Number.parseInt(iso.slice(5, 7), 10) - 1]} ${iso.slice(2, 4)}`;
}

/** The trace for a keyed pair, once its bucket is known. */
function pairTrace(
  books: NormalizedDocument,
  ims: PortalDocument,
  c: LineComparison,
  bucket: MatchResult["bucket"],
  fy: string,
  options: MatchOptions,
): string {
  const seg = (field: string, detail: string): TraceSegment => ({ field, detail });
  if (books.docType !== ims.docType) {
    const agree = c.linesAgree && c.headerAgrees;
    return buildRuleTrace([
      seg("label", "Rule trace"),
      seg("key", keyClause(fy)),
      seg(
        "doc_type",
        `doc type differs: books ${DOC_TYPE_LABEL[books.docType]}, IMS ${DOC_TYPE_LABEL[ims.docType]}`,
      ),
      ...(agree ? [] : figureClauses(books.books, ims.ims, c).map((d) => seg("amount", d))),
    ]);
  }
  if (bucket === "head_mismatch") {
    const h = (lines: TaxLine[], pick: (l: TaxLine) => number) => sumOf(lines, pick);
    return buildRuleTrace([
      seg("label", "Head mismatch"),
      seg(
        "heads",
        explainHeadMismatch(
          h(books.books, (l) => l.igst),
          h(books.books, (l) => l.cgst),
          h(books.books, (l) => l.sgst),
          h(ims.ims, (l) => l.igst),
          h(ims.ims, (l) => l.cgst),
          h(ims.ims, (l) => l.sgst),
        ),
      ),
      seg("heads", "tax total is equal, the head is not"),
    ]);
  }
  if (bucket === "matched" || bucket === "cross_period") {
    const bothExempt = classify(books) === "exempt" && classify(ims) === "exempt";
    const rates = distinctRates(books.books);
    const agreeClause = isExact(c)
      ? rates.length > 1
        ? `every figure agrees, rate by rate (${rates.map(rateLabel).join(", ")})`
        : "every figure agrees"
      : null;
    if (bucket === "cross_period") {
      return buildRuleTrace([
        seg("label", "Cross-period arrival"),
        seg(
          "period",
          `Invoice dated ${dateLabel(ims.docDate)} lands in the ${periodLabel(options.taxPeriod ?? "")} IMS`,
        ),
        seg("key", keyClause(fy, "matched")),
        seg("amount", agreeClause ?? "figures agree inside the ±₹1 rule"),
      ]);
    }
    if (bothExempt && agreeClause) {
      return buildRuleTrace([
        seg("label", "Matched, never chased"),
        seg("exempt", "Exempt on both sides"),
        seg("amount", "taxable agrees, no tax on either side"),
      ]);
    }
    if (agreeClause) {
      return buildRuleTrace([
        seg("label", "Rule trace"),
        seg("key", keyClause(fy)),
        seg("amount", agreeClause),
      ]);
    }
    return buildRuleTrace([
      seg("label", "Tolerance match"),
      seg("key", keyClause(fy)),
      ...toleranceClauses(books.books, ims.ims).map((d) => seg("amount", d)),
      seg("tolerance", "inside the ±₹1 rule"),
    ]);
  }
  return buildRuleTrace([
    seg("label", "Rule trace"),
    seg("key", keyClause(fy)),
    ...figureClauses(books.books, ims.ims, c).map((d) => seg("amount", d)),
  ]);
}

// ---------------------------------------------------------------------------
// Reconcile
// ---------------------------------------------------------------------------

function headerDelta(books: TaxLine[], ims: TaxLine[]): { taxable: number; tax: number } {
  const tax = (l: TaxLine) => l.igst + l.cgst + l.sgst + l.cess;
  return {
    taxable:
      Math.round((sumOf(ims, (l) => l.taxableValue) - sumOf(books, (l) => l.taxableValue)) * 100) /
      100,
    tax: Math.round((sumOf(ims, tax) - sumOf(books, tax)) * 100) / 100,
  };
}

function finish(
  partial: Omit<MatchResult, "bucket" | "ruleTrace" | "onChase">,
  trace: (b: MatchResult["bucket"]) => string,
): MatchResult {
  const bucket = assignBucket({ ...partial, ruleTrace: "" });
  const onChase =
    bucket === "not_filed" ||
    (partial.ims
      ? staysOnChase(partial.ims)
      : (partial.conflicts?.ims.some(staysOnChase) ?? false));
  return { ...partial, bucket, ruleTrace: trace(bucket), onChase };
}

/**
 * The whole matcher: excluded-by-rule records first, then keyed pairing,
 * then the check-digit near-key pairing, then one-sided records. Every
 * input record lands in exactly one result or one exclusion.
 */
export function reconcile(
  books: NormalizedDocument[],
  ims: PortalDocument[],
  options: MatchOptions = DEFAULT_MATCH_OPTIONS,
): Reconciliation {
  const excluded: ExcludedRecord[] = [];
  const exclude = <T extends NormalizedDocument | PortalDocument>(
    side: "books" | "ims",
    list: T[],
  ): T[] =>
    list.filter((record) => {
      const c = classify(record);
      if (c === "excluded_rcm" || c === "excluded_import" || c === "excluded_isd") {
        excluded.push({ reason: c, side, record });
        return false;
      }
      return true;
    });
  const bookSide = exclude("books", books).map(keyed);
  const imsSide = exclude("ims", ims).map(keyed);

  const booksByKey = groupByKey(bookSide);
  const imsByKey = groupByKey(imsSide);
  const withheld = new Set(
    (options.withheld ?? []).map((w) => keyed({ ...w, supplierGstin: w.supplierGstin }).key),
  );
  const booksGstinFy = new Set(bookSide.map((b) => `${b.gstin}|${b.fy}`));
  const usedIms = new Set<string>();
  const results: MatchResult[] = [];

  const pair = (
    b: NormalizedDocument,
    i: PortalDocument,
    fy: string,
    extra: Partial<MatchResult> = {},
  ) => {
    const lines = compareLines(b.books, i.ims, options);
    const priorPeriod =
      options.taxPeriod !== undefined && i.docDate.slice(0, 7) < options.taxPeriod;
    return finish(
      {
        books: b,
        ims: i,
        lines,
        delta: headerDelta(b.books, i.ims),
        fy,
        priorPeriod,
        imsFiling: imsFilingGuard(i),
        ...extra,
      },
      (bucket) => pairTrace(b, i, lines, bucket, fy, options),
    );
  };

  const conflictResult = (key: string, fy: string) => {
    const bGroup = (booksByKey.get(key) ?? []).map((k) => k.record);
    const iGroup = (imsByKey.get(key) ?? []).map((k) => k.record);
    const clauses: TraceSegment[] = [{ field: "label", detail: "Not matched" }];
    const bConflict =
      bGroup.length > 1 && single(booksByKey.get(key) ?? [], (r) => r.books) === null;
    const iConflict = iGroup.length > 1 && single(imsByKey.get(key) ?? [], (r) => r.ims) === null;
    if (bConflict) {
      clauses.push({
        field: "duplicate",
        detail: `${bGroup.length} books records share GSTIN + number + FY ${shortFy(fy)} with different figures`,
      });
    }
    if (iConflict) {
      clauses.push({
        field: "duplicate",
        detail: `${iGroup.length} IMS records share GSTIN + number + FY ${shortFy(fy)} with different figures`,
      });
    }
    clauses.push({
      field: "duplicate",
      detail: "conflicting duplicate, never resolved by picking one",
    });
    return finish({ fy, conflicts: { books: bGroup, ims: iGroup } }, () => buildRuleTrace(clauses));
  };

  // Keyed pairing, in books order; leftovers wait for the near-key pass.
  const leftoverBooks: Keyed<NormalizedDocument>[] = [];
  const emitted = new Set<string>();
  const slots: Array<MatchResult | Keyed<NormalizedDocument>> = [];
  for (const b of bookSide) {
    if (emitted.has(b.key)) continue;
    emitted.add(b.key);
    const bGroup = booksByKey.get(b.key) ?? [b];
    const iGroup = imsByKey.get(b.key) ?? [];
    const bOne = single(bGroup, (r) => r.books);
    const iOne = iGroup.length > 0 ? single(iGroup, (r) => r.ims) : null;
    if (bOne === null || (iGroup.length > 0 && iOne === null)) {
      if (iGroup.length > 0) usedIms.add(b.key);
      slots.push(conflictResult(b.key, b.fy));
      continue;
    }
    if (iOne) {
      usedIms.add(b.key);
      slots.push(pair(bOne, iOne, b.fy));
      continue;
    }
    const kept = { ...b, record: bOne };
    leftoverBooks.push(kept);
    slots.push(kept);
  }

  // Near-key pass: same number + FY, GSTINs identical in the first fourteen
  // characters, exactly one failing its check digit — one not-a-match row.
  const leftoverIms = imsSide.filter((i) => !usedIms.has(i.key));
  const nearKey = (k: { gstin: string; number: string; fy: string }) =>
    `${k.gstin.slice(0, 14)}|${k.number}|${k.fy}`;
  const paired = new Map<Keyed<NormalizedDocument>, Keyed<PortalDocument>>();
  for (const b of leftoverBooks) {
    if (b.gstin.length !== 15) continue;
    const bCands = leftoverBooks.filter((x) => nearKey(x) === nearKey(b));
    const iCands = leftoverIms.filter(
      (x) => x.gstin.length === 15 && x.gstin !== b.gstin && nearKey(x) === nearKey(b),
    );
    if (bCands.length !== 1 || iCands.length !== 1) continue;
    const bValid = validateGstin(b.gstin);
    const iValid = validateGstin(iCands[0].gstin);
    const oneFails =
      (bValid.valid && !iValid.valid && iValid.reason === "checksum_mismatch") ||
      (iValid.valid && !bValid.valid && bValid.reason === "checksum_mismatch");
    if (oneFails) paired.set(b, iCands[0]);
  }
  const pairedIms = new Set([...paired.values()]);

  for (const slot of slots) {
    if (!("record" in slot)) {
      results.push(slot);
      continue;
    }
    const b = slot;
    const partner = paired.get(b);
    if (partner) {
      const i = partner.record;
      const lines = compareLines(b.record.books, i.ims, options);
      const failing = validateGstin(b.gstin).valid ? "IMS" : "books";
      const failingGstin = failing === "IMS" ? partner.gstin : b.gstin;
      const agree = lines.linesAgree && lines.headerAgrees && b.record.docDate === i.docDate;
      results.push(
        finish(
          {
            books: b.record,
            ims: i,
            lines,
            delta: headerDelta(b.record.books, i.ims),
            fy: b.fy,
            imsFiling: imsFilingGuard(i),
            keyFailure: "gstin_check_digit",
          },
          () =>
            buildRuleTrace([
              { field: "label", detail: "Not matched" },
              {
                field: "gstin",
                detail: `${agree ? "Number, date and every tax figure agree" : "Number agrees"}, but the GSTIN does not: books ${b.gstin} · IMS ${partner.gstin}`,
              },
              {
                field: "gstin",
                detail: `the ${failing} GSTIN fails the check digit (it computes to ${computeCheckDigit(failingGstin.slice(0, 14))})`,
              },
              { field: "gstin", detail: "a corrupt registration number, not a different taxpayer" },
              ...(agree
                ? []
                : figureClauses(b.record.books, i.ims, lines).map((d) => ({
                    field: "amount",
                    detail: d,
                  }))),
            ]),
        ),
      );
      continue;
    }
    if (classify(b.record) === "exempt") {
      excluded.push({ reason: "exempt_unreported", side: "books", record: b.record });
      continue;
    }
    results.push(
      finish({ books: b.record, delta: headerDelta(b.record.books, []), fy: b.fy }, () =>
        buildRuleTrace([
          { field: "label", detail: "Supplier not filed" },
          { field: "key", detail: `No IMS record for GSTIN + number + FY ${shortFy(b.fy)}` },
          { field: "chase", detail: "chase the supplier" },
        ]),
      ),
    );
  }

  // IMS-only records, in portal order.
  const emittedIms = new Set<string>();
  for (const i of leftoverIms) {
    if (pairedIms.has(i) || emittedIms.has(i.key)) continue;
    emittedIms.add(i.key);
    const iGroup = imsByKey.get(i.key) ?? [i];
    const iOne = single(iGroup, (r) => r.ims);
    if (iOne === null) {
      results.push(conflictResult(i.key, i.fy));
      continue;
    }
    const base = {
      ims: iOne,
      delta: headerDelta([], iOne.ims),
      fy: i.fy,
      imsFiling: imsFilingGuard(iOne),
    };
    if (withheld.has(i.key)) {
      results.push(
        finish({ ...base, booksWithheld: true }, () =>
          buildRuleTrace([
            { field: "label", detail: "Not matched" },
            {
              field: "withheld",
              detail:
                "The register rows for this number conflict and are withheld (conflicting duplicate)",
            },
            { field: "withheld", detail: "resolve them in the validation report" },
          ]),
        ),
      );
      continue;
    }
    const gstinCheck = i.gstin.length === 15 && !validateGstin(i.gstin).valid;
    results.push(
      finish(base, () =>
        buildRuleTrace([
          { field: "label", detail: "In IMS only" },
          {
            field: "key",
            detail: booksGstinFy.has(`${i.gstin}|${i.fy}`)
              ? `No row in the purchase register for this number under this GSTIN for FY ${shortFy(i.fy)}`
              : `No row in the purchase register under this GSTIN for FY ${shortFy(i.fy)}`,
          },
          ...(gstinCheck
            ? [{ field: "gstin", detail: "the IMS GSTIN fails the check digit" }]
            : []),
        ]),
      ),
    );
  }

  return { results, excluded };
}

function totalTax(l: TaxLine): number {
  return l.igst + l.cgst + l.sgst + l.cess;
}

function sum(lines: TaxLine[], pick: (l: TaxLine) => number): number {
  return lines.reduce((acc, l) => acc + pick(l), 0);
}

/** Money deltas are rounded to paise so float noise never crosses a tolerance edge. */
function delta(ims: number, books: number): number {
  return Math.round((ims - books) * 100) / 100;
}

/**
 * Compare one document's books lines against its IMS lines: header totals
 * (taxable, total tax) and, pairing by rate, each rate's taxable, total tax
 * and heads. Each side carries one line per rate (D-032); a rate present on
 * one side only is compared against zero.
 */
export function compareLines(
  books: TaxLine[],
  ims: TaxLine[],
  options: MatchOptions = DEFAULT_MATCH_OPTIONS,
): LineComparison {
  const tol = options.amountToleranceRupees;
  const within = (d: number) => Math.abs(d) <= tol;

  // A books line with no rate (exempt) pairs with a 0% portal line (nil):
  // both carry no tax, so they are one rate for comparison (S5).
  const rateKey = (l: TaxLine) => l.rate ?? 0;
  const keys = [...new Set([...books, ...ims].map(rateKey))].sort((a, b) => a - b);

  const perRate: RateLineComparison[] = keys.map((key) => {
    const b = books.find((l) => rateKey(l) === key) ?? null;
    const i = ims.find((l) => rateKey(l) === key) ?? null;
    const rate = b ? b.rate : (i?.rate ?? null);
    const zero = { taxableValue: 0, igst: 0, cgst: 0, sgst: 0, cess: 0 };
    const bb = b ?? zero;
    const ii = i ?? zero;
    const taxableDelta = delta(ii.taxableValue, bb.taxableValue);
    const taxDelta = delta(
      ii.igst + ii.cgst + ii.sgst + ii.cess,
      bb.igst + bb.cgst + bb.sgst + bb.cess,
    );
    const headsAgree =
      within(delta(ii.igst, bb.igst)) &&
      within(delta(ii.cgst, bb.cgst)) &&
      within(delta(ii.sgst, bb.sgst)) &&
      within(delta(ii.cess, bb.cess));
    return {
      rate,
      books: b,
      ims: i,
      taxableDelta,
      taxDelta,
      amountsAgree: within(taxableDelta) && within(taxDelta),
      headsAgree,
    };
  });

  const headerTaxableDelta = delta(
    sum(ims, (l) => l.taxableValue),
    sum(books, (l) => l.taxableValue),
  );
  const headerTaxDelta = delta(sum(ims, totalTax), sum(books, totalTax));
  const headerAgrees = within(headerTaxableDelta) && within(headerTaxDelta);
  const amountsAgree = perRate.every((r) => r.amountsAgree);
  const headsAgree = perRate.every((r) => r.headsAgree);

  return {
    headerTaxableDelta,
    headerTaxDelta,
    headerAgrees,
    perRate,
    linesAgree: amountsAgree && headsAgree,
    rateSplitMismatch: headerAgrees && !amountsAgree,
    headMismatch: amountsAgree && !headsAgree,
  };
}
