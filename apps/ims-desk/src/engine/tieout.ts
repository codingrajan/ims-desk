// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Tie-out calculator (04 §3: "full 4A ladder; rule-37A slot is an input,
 * never computed") — the GSTR-3B Table 4 panel of 05-export.html. Pure: the
 * reconciliation, each IMS document's kernel state, and the CA's rule-37A
 * figure in; every line of the ladder out. A display, not a filing.
 *
 * Readings taken here (S11 report):
 *   - 4A(1) import of goods: IGST + cess of the IMPG/IMPGSEZ records the
 *     portal file carries (excluded before matching).
 *   - 4A(2) import of services: no file this product reads carries it, so it
 *     is nil with count 0 — never estimated.
 *   - 4A(3) reverse charge: tax on the register's RCM rows (S11 added the
 *     optional `reverseCharge` mapping column); books are the only source.
 *   - 4A(4) ISD: tax on the portal's ISD records (excluded before matching).
 *   - 4A(5) all other ITC, "as per GSTR-2B after your IMS actions": every
 *     IMS-side document except rejected and pending ones — an undecided
 *     (`open`) record is deemed accepted at 2B generation, so it is in. A
 *     record not available as ITC (`itc_eligible` false) is out unless its
 *     unavailability is the s.17(5) block, which 4A includes and 4B(1)
 *     reverses. A record saved but not filed by the supplier (D-043) is not
 *     in 2B, so it is out — the conservative side of D-050.
 *   - 4B(1) (S11b, D-057): the register's own eligibility column
 *     (`itcBlocked17_5`, from the optional `itcEligibility` mapping) when it
 *     is mapped — the CA's judgement outranks the supplier's marker. A row
 *     with no register judgement (2B-only, or a register imported without
 *     the column) falls back to the portal's s.17(5) marker and is counted
 *     in `b1PortalFallback`. Unmapped everywhere, 4B(1) is the portal marker
 *     and `b1Source` says so. The amount reversed is the row's 4A(5) tax.
 *   - 4B(2): the CA's rule-37A entry (`tieout_inputs.rule37a_amount`);
 *     unentered counts as zero and is flagged as unentered.
 *   - Credit notes (and ISD credit notes) net negative on both sides, as
 *     GSTR-2B shows them.
 *   - The difference ladder reconciles books to 4A(5) per row, so its lines
 *     sum to the difference exactly by construction (a tested identity).
 */
import type { DocState } from "@/kernel/machine";
import type { DocType, NormalizedDocument, PortalDocument, Reconciliation, TaxLine } from "./types";

export interface TieoutInput {
  reconciliation: Reconciliation;
  /** Parallel to `reconciliation.results`: the IMS document's kernel state; null when the row has none. */
  imsStates: Array<DocState | null>;
  /** The CA-entered rule-37A / s.16(2)(c) reversal; null until entered. */
  rule37a: number | null;
}

export interface LadderLine {
  amount: number;
  count: number;
}

export type DiffKey =
  | "not_filed"
  | "rejected"
  | "pended"
  | "saved_not_filed"
  | "itc_not_available"
  | "value_differences"
  | "in_2b_not_in_books";

export interface DiffLine extends LadderLine {
  key: DiffKey;
}

export interface Tieout {
  a1: LadderLine;
  a2: LadderLine;
  a3: LadderLine;
  a4: LadderLine;
  a5: LadderLine;
  aTotal: number;
  b1: LadderLine;
  /** Where 4B(1) was read: the register's eligibility column when mapped, else the portal's s.17(5) marker. */
  b1Source: "register" | "portal";
  /** With the register as source: 4B(1) rows that had no register judgement and used the portal marker. */
  b1PortalFallback: number;
  b2: { amount: number; entered: boolean };
  c: number;
  /** ITC as per books: every register document on a worklist row, before the 4B reversals. */
  books: LadderLine;
  /** books − 4A(5). */
  difference: number;
  /** Always in this order; zero lines are kept so the ladder's shape is stable. */
  diffLines: DiffLine[];
  /** IMS documents in 4A(5) with no action yet (deemed accepted at 2B generation). */
  undecided: number;
}

const paise = (n: number) => Math.round(n * 100) / 100;

const NEGATIVE: ReadonlySet<DocType> = new Set(["credit_note", "isd_credit_note"]);

/** Total tax (every head) over a document's lines, negative for a credit note. */
export function signedTax(docType: DocType, lines: TaxLine[]): number {
  const t = lines.reduce((s, l) => s + l.igst + l.cgst + l.sgst + l.cess, 0);
  return paise(NEGATIVE.has(docType) ? -t : t);
}

function taxOf(r: NormalizedDocument | PortalDocument): number {
  return signedTax(r.docType, "books" in r ? r.books : r.ims);
}

const add = (l: LadderLine, amount: number) => {
  l.amount = paise(l.amount + amount);
  l.count++;
};
const zero = (): LadderLine => ({ amount: 0, count: 0 });

const DIFF_ORDER: DiffKey[] = [
  "not_filed",
  "rejected",
  "pended",
  "saved_not_filed",
  "itc_not_available",
  "value_differences",
  "in_2b_not_in_books",
];

export function computeTieout(input: TieoutInput): Tieout {
  const { reconciliation, imsStates, rule37a } = input;
  const a1 = zero();
  const a2 = zero();
  const a3 = zero();
  const a4 = zero();
  const a5 = zero();
  const b1 = zero();
  const books = zero();
  const diff = Object.fromEntries(DIFF_ORDER.map((k) => [k, zero()])) as Record<
    DiffKey,
    LadderLine
  >;
  let undecided = 0;
  let b1PortalFallback = 0;

  const booksDocs = [
    ...reconciliation.results.map((r) => r.books),
    ...reconciliation.excluded.filter((x) => x.side === "books").map((x) => x.record),
  ] as Array<NormalizedDocument | undefined>;
  const fromRegister = booksDocs.some((d) => d?.itcBlocked17_5 !== undefined);

  for (const x of reconciliation.excluded) {
    if (x.reason === "excluded_import" && x.side === "ims") {
      const lines = (x.record as PortalDocument).ims;
      add(a1, paise(lines.reduce((s, l) => s + l.igst + l.cess, 0)));
    } else if (x.reason === "excluded_rcm" && x.side === "books") {
      add(a3, taxOf(x.record));
    } else if (x.reason === "excluded_isd" && x.side === "ims") {
      add(a4, taxOf(x.record));
    }
  }

  reconciliation.results.forEach((r, i) => {
    const bTax = r.books ? taxOf(r.books) : 0;
    if (r.books) add(books, bTax);

    if (!r.ims) {
      if (r.books) add(diff.not_filed, bTax);
      return;
    }
    const state = imsStates[i] ?? "open";
    const iTax = taxOf(r.ims);
    const available = r.ims.itcEligible || r.ims.blockedUnder17_5;

    if (state === "rejected") return add(diff.rejected, bTax);
    if (state === "pending") return add(diff.pended, bTax);
    if (r.imsFiling === "in_ims_unfiled") return add(diff.saved_not_filed, bTax);
    if (!available) return add(diff.itc_not_available, bTax);

    add(a5, iTax);
    if (state === "open") undecided++;
    const judged = fromRegister ? r.books?.itcBlocked17_5 : undefined;
    const blocked = judged ?? r.ims.blockedUnder17_5;
    if (blocked) {
      add(b1, iTax);
      if (fromRegister && judged === undefined) b1PortalFallback++;
    }
    if (!r.books) return add(diff.in_2b_not_in_books, -iTax);
    const c = paise(bTax - iTax);
    if (c !== 0) add(diff.value_differences, c);
  });

  const aTotal = paise(a1.amount + a2.amount + a3.amount + a4.amount + a5.amount);
  const b2 = { amount: rule37a ?? 0, entered: rule37a !== null };
  return {
    a1,
    a2,
    a3,
    a4,
    a5,
    aTotal,
    b1,
    b1Source: fromRegister ? "register" : "portal",
    b1PortalFallback,
    b2,
    c: paise(aTotal - b1.amount - b2.amount),
    books,
    difference: paise(books.amount - a5.amount),
    diffLines: DIFF_ORDER.map((key) => ({ key, ...diff[key] })),
    undecided,
  };
}
