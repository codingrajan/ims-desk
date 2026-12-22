// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * The chase list's data wiring (S8b, D-055): supplier cards and header
 * totals are built from `Store.getWorklist` — the same stored rows the
 * worklist and dashboard read — via `reconciliation.ts`'s pure aggregation.
 */
"use client";

import { chaseTotals, getChaseCards } from "@/ui/dashboard/reconciliation";
import { useWorklist } from "@/ui/data/use-worklist";
import { ChaseScreen, type ChaseScreenProps } from "./ChaseScreen";
import { invoiceLinesOf } from "./templates";

export function StoreChase(props: Omit<ChaseScreenProps, "cards" | "totals">) {
  const worklist = useWorklist(props.clientId);
  if (!worklist) {
    return (
      <div className="content">
        <p>Loading&hellip;</p>
      </div>
    );
  }
  const rec = worklist.reconciliation;
  const cards = getChaseCards(rec).map((c) => ({
    supplierGstin: c.supplierGstin,
    supplierName: c.supplierName,
    invoiceCount: c.invoiceCount,
    invoiceValue: c.invoiceValue,
    taxableValue: c.taxableValue,
    itcAtStake: c.itcAtStake,
    firstDate: c.firstDate,
    lastDate: c.lastDate,
    invoiceLines: invoiceLinesOf(c.results),
  }));
  return <ChaseScreen {...props} cards={cards} totals={chaseTotals(rec)} />;
}
