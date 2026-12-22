// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { shaktiWorklist } from "@/store/fixtures.testkit";
import { getChaseCards } from "@/ui/dashboard/reconciliation";
import { describe, expect, it } from "vitest";
import { buildChaseMessage, invoiceLinesOf, waMeLink } from "./templates";
import type { ChaseMessageCard } from "./templates";

// S8b: the Shakti pair imported through the store, read back with `getWorklist`.
const stored = await shaktiWorklist();

const ctx = {
  firmName: "Mehra & Associates",
  clientName: "Shakti Polymers Pvt Ltd",
  clientGstin: "07AABCS1234F1ZT",
  periodLabel: "August 2026",
  gen2bDateLabel: "14 September",
  dueDateLabel: "20 September",
};

function toMessageCard(c: ReturnType<typeof getChaseCards>[number]): ChaseMessageCard {
  return {
    supplierName: c.supplierName,
    invoiceCount: c.invoiceCount,
    invoiceValue: c.invoiceValue,
    itcAtStake: c.itcAtStake,
    invoiceLines: invoiceLinesOf(c.results),
  };
}

describe("buildChaseMessage", () => {
  const card = toMessageCard(getChaseCards(stored.reconciliation)[0]);

  it("formal English never states a single locking deadline (01-prd.md: the two-date truth)", () => {
    const msg = buildChaseMessage("formal_en", card, ctx);
    expect(msg).toContain("14 September");
    expect(msg).toContain("20 September");
    expect(msg).not.toMatch(/locks after/i);
  });

  it("names the supplier's invoice count and the client GSTIN", () => {
    const msg = buildChaseMessage("formal_en", card, ctx);
    expect(msg).toContain(String(card.invoiceCount));
    expect(msg).toContain(ctx.clientGstin);
  });

  it("hinglish carries the same two dates and figures, different prose", () => {
    const msg = buildChaseMessage("hinglish", card, ctx);
    expect(msg).toContain("14 September");
    expect(msg).toContain("20 September");
    expect(msg).toContain("Namaste");
  });

  it("sender defaults to the client, firm is a selectable fallback", () => {
    const clientMsg = buildChaseMessage("formal_en", card, ctx, "client");
    const firmMsg = buildChaseMessage("formal_en", card, ctx, "firm");
    expect(clientMsg).toContain(ctx.clientName);
    expect(firmMsg).toContain(ctx.firmName);
  });
});

describe("waMeLink", () => {
  it("strips everything but digits", () => {
    expect(waMeLink("+91 98200 41234")).toBe("https://wa.me/919820041234");
  });
});
