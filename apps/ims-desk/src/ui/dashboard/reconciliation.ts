// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Dashboard (F6) and chase (F4) figures over one client-period's
 * `Store.getWorklist` output (S8b, D-055) — the same stored rows the
 * worklist reads, recomputed through the unmodified engine. Pure: the
 * screens load the worklist in the browser and hand it here; nothing in this
 * module reads the fixture files.
 */
import { summarizeWorklist } from "@/engine/buckets";
import type { MatchResult, Reconciliation } from "@/engine/types";
import type { Worklist } from "@/store/documents";

export interface ClientDashboardState {
  clientId: string;
  status: "not_started" | "in_progress" | "exported" | "done";
  bucketCounts?: { matched: number; mismatched: number; notFiled: number };
  itcUnactioned?: number;
}

/**
 * The dashboard tile state for one client, driven by the bucket output of its
 * stored worklist. Nothing imported yet reads as not started.
 */
export function getClientDashboardState(
  clientId: string,
  worklist: Worklist | null,
): ClientDashboardState {
  if (!worklist || (!worklist.hasRegister && !worklist.hasPortal)) {
    return { clientId, status: "not_started" };
  }
  const rec = worklist.reconciliation;
  const summary = summarizeWorklist(rec);
  return {
    clientId,
    status: summary.tabs.mismatched + summary.tabs.notFiled === 0 ? "done" : "in_progress",
    bucketCounts: {
      matched: summary.tabs.matched,
      mismatched: summary.tabs.mismatched,
      notFiled: summary.tabs.notFiled,
    },
    itcUnactioned: chaseTotals(rec).itc,
  };
}

export interface SupplierChaseCard {
  supplierGstin: string;
  supplierName: string;
  invoiceCount: number;
  invoiceValue: number;
  taxableValue: number;
  itcAtStake: number;
  firstDate: string;
  lastDate: string;
  results: MatchResult[];
}

function headerValue(r: MatchResult): { taxable: number; tax: number; date: string } {
  const books = r.books;
  if (books) {
    const taxable = books.books.reduce((s, l) => s + l.taxableValue, 0);
    const tax = books.books.reduce((s, l) => s + l.igst + l.cgst + l.sgst + l.cess, 0);
    return { taxable, tax, date: books.docDate };
  }
  // in-IMS-unfiled (a saved-not-filed IMS record with no books side): fall
  // back to the IMS side's totals so a saved-not-filed card still totals.
  const ims = r.ims;
  const taxable = ims?.ims.reduce((s, l) => s + l.taxableValue, 0) ?? 0;
  const tax = ims?.ims.reduce((s, l) => s + l.igst + l.cgst + l.sgst + l.cess, 0) ?? 0;
  return { taxable, tax, date: ims?.docDate ?? "" };
}

/** Per-supplier aggregation of every chase-listed result (F4) — invoices, value, ITC, date span. */
export function getChaseCards(rec: Reconciliation): SupplierChaseCard[] {
  const onChase = rec.results.filter((r) => r.onChase);
  const bySupplier = new Map<string, MatchResult[]>();
  for (const r of onChase) {
    const gstin = r.books?.supplierGstin ?? r.ims?.supplierGstin ?? "unknown";
    const list = bySupplier.get(gstin) ?? [];
    list.push(r);
    bySupplier.set(gstin, list);
  }

  const cards: SupplierChaseCard[] = [];
  for (const [gstin, results] of bySupplier) {
    const supplierName = results[0].books?.supplierName ?? results[0].ims?.supplierGstin ?? gstin;
    let taxableValue = 0;
    let itcAtStake = 0;
    let firstDate = "";
    let lastDate = "";
    for (const r of results) {
      const { taxable, tax, date } = headerValue(r);
      taxableValue += taxable;
      itcAtStake += tax;
      if (date) {
        if (!firstDate || date < firstDate) firstDate = date;
        if (!lastDate || date > lastDate) lastDate = date;
      }
    }
    cards.push({
      supplierGstin: gstin,
      supplierName,
      invoiceCount: results.length,
      invoiceValue: taxableValue + itcAtStake,
      taxableValue,
      itcAtStake,
      firstDate,
      lastDate,
      results,
    });
  }
  return cards.sort((a, b) => b.itcAtStake - a.itcAtStake);
}

/** The chase screen's header totals — must equal the sum of the cards by construction. */
export function chaseTotals(rec: Reconciliation): {
  invoices: number;
  suppliers: number;
  itc: number;
  invoiceValue: number;
  taxableValue: number;
} {
  const cards = getChaseCards(rec);
  return {
    invoices: cards.reduce((s, c) => s + c.invoiceCount, 0),
    suppliers: cards.length,
    itc: cards.reduce((s, c) => s + c.itcAtStake, 0),
    invoiceValue: cards.reduce((s, c) => s + c.invoiceValue, 0),
    taxableValue: cards.reduce((s, c) => s + c.taxableValue, 0),
  };
}
