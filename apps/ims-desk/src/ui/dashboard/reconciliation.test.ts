// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { summarizeBuckets, summarizeWorklist } from "@/engine/buckets";
import { shaktiWorklist } from "@/store/fixtures.testkit";
/**
 * Tie-out: the dashboard/chase reconciliation loader's totals must equal
 * what `buckets.ts`'s own `summarizeWorklist`/`summarizeBuckets` compute
 * over the identical `reconcile()` output — the S10 packet's "chase totals
 * tie to the engine's bucket output, not S8's UI" requirement, proved here
 * independently of the Playwright path.
 */
import { describe, expect, it } from "vitest";
import { chaseTotals, getChaseCards, getClientDashboardState } from "./reconciliation";

// S8b: the fixture pair is imported through the store and read back with
// `getWorklist` — the screens' own data path — never read directly.
const worklist = await shaktiWorklist();
const getShaktiReconciliation = () => worklist.reconciliation;

describe("the stored Shakti worklist", () => {
  it("produces at least one of each headline bucket on the real fixture set", () => {
    const rec = getShaktiReconciliation();
    const counts = summarizeBuckets(rec.results);
    expect(counts.matched).toBeGreaterThan(0);
    expect(counts.not_filed).toBeGreaterThan(0);
    expect(rec.results.length).toBeGreaterThan(0);
  });
});

describe("chase totals tie to the worklist's own onChase count and figures", () => {
  it("card invoice count sums to the worklist's onChase count", () => {
    const rec = getShaktiReconciliation();
    const worklist = summarizeWorklist(rec);
    const totals = chaseTotals(rec);
    expect(totals.invoices).toBe(worklist.onChase);
  });

  it("the header totals are exactly the sum of the per-supplier cards", () => {
    const rec = getShaktiReconciliation();
    const cards = getChaseCards(rec);
    const totals = chaseTotals(rec);
    expect(totals.itc).toBe(cards.reduce((s, c) => s + c.itcAtStake, 0));
    expect(totals.invoiceValue).toBe(cards.reduce((s, c) => s + c.invoiceValue, 0));
    expect(totals.suppliers).toBe(cards.length);
    expect(cards.reduce((s, c) => s + c.invoiceCount, 0)).toBe(totals.invoices);
  });

  it("no chase card's results ever include an exempt or excluded-by-rule record", () => {
    const rec = getShaktiReconciliation();
    for (const card of getChaseCards(rec)) {
      for (const r of card.results) {
        expect(r.onChase).toBe(true);
      }
    }
  });
});

describe("getClientDashboardState", () => {
  it("a client with an imported pair (shakti) is in_progress with real bucket counts", () => {
    const state = getClientDashboardState("shakti", worklist);
    expect(state.status).toBe("in_progress");
    expect(state.bucketCounts?.notFiled).toBeGreaterThan(0);
    expect(state.itcUnactioned).toBeGreaterThan(0);
  });

  it("a client with nothing imported is not_started (vasant, ganpati)", () => {
    expect(getClientDashboardState("vasant", null).status).toBe("not_started");
    expect(getClientDashboardState("ganpati", null).status).toBe("not_started");
  });
});
