// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * The billing seam's own logic. LocalBillingStore: firm resolution and the
 * cross-subscription rules. SupabaseBillingStore: only the RPC name and the
 * argument shape it sends, and that an error throws (so the route answers 500
 * and nothing is recorded) — the SQL itself is proven by
 * supabase/tests/billing.test.sql. No network: fetch throws.
 */
import { FIRM_ID, SUB_ID, type SyntheticEvent, T0, syntheticEvent } from "@/billing/fixtures";
import { type SubscriptionEvent, parseWebhookEvent } from "@/billing/razorpay";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type BillingSupabaseLike, LocalBillingStore, SupabaseBillingStore } from "./billing";
import { memoryKV } from "./kv";

beforeEach(() => {
  vi.stubGlobal("fetch", () => {
    throw new Error("no network in tests");
  });
});
afterEach(() => vi.unstubAllGlobals());

function ev(
  name: SyntheticEvent,
  id: string,
  at: number,
  opts: { firmId?: string | null; subId?: string } = {},
) {
  const r = parseWebhookEvent(syntheticEvent(name, { eventId: id, at, ...opts }).body, id);
  if (!r.ok || !r.event) throw new Error("fixture did not parse");
  return r.event;
}
const input = (event: SubscriptionEvent) => ({
  eventId: event.eventId,
  payloadHash: `h-${event.eventId}`,
  event,
});

describe("LocalBillingStore", () => {
  it("an event without a firm note finds its firm through the subscription id", async () => {
    const s = new LocalBillingStore(memoryKV());
    expect(await s.applySubscriptionEvent(input(ev("subscription.activated", "e1", T0)))).toBe(
      "applied",
    );
    expect(
      await s.applySubscriptionEvent(
        input(ev("subscription.halted", "e2", T0 + 60, { firmId: null })),
      ),
    ).toBe("applied");
    expect(await s.getSubscription(FIRM_ID)).toMatchObject({ status: "halted" });
  });

  it("no firm note and an unknown subscription id → unknown_firm, recorded (a replay is a replay)", async () => {
    const s = new LocalBillingStore(memoryKV());
    const e = ev("subscription.activated", "e1", T0, { firmId: null });
    expect(await s.applySubscriptionEvent(input(e))).toBe("unknown_firm");
    expect(await s.applySubscriptionEvent(input(e))).toBe("replay");
  });

  it("a different live subscription on the firm → other_subscription; after cancel, a new one takes the row", async () => {
    const s = new LocalBillingStore(memoryKV());
    await s.applySubscriptionEvent(input(ev("subscription.activated", "e1", T0)));
    expect(
      await s.applySubscriptionEvent(
        input(ev("subscription.activated", "e2", T0 + 60, { subId: "sub_SYNTHETIC00002" })),
      ),
    ).toBe("other_subscription");
    await s.applySubscriptionEvent(input(ev("subscription.cancelled", "e3", T0 + 120)));
    expect(
      await s.applySubscriptionEvent(
        input(ev("subscription.activated", "e4", T0 + 180, { subId: "sub_SYNTHETIC00002" })),
      ),
    ).toBe("applied");
    expect(await s.getSubscription(FIRM_ID)).toMatchObject({
      razorpaySubId: "sub_SYNTHETIC00002",
      status: "active",
    });
  });
});

describe("SupabaseBillingStore", () => {
  function fake(reply: { data?: string | null; error?: { code: string; message: string } }) {
    const calls: Array<{ fn: string; args: unknown }> = [];
    const client = {
      rpc: async (fn: string, args: unknown) => {
        calls.push({ fn, args });
        return { data: reply.data ?? null, error: reply.error ?? null };
      },
      from: () => {
        throw new Error("not used here");
      },
    } as unknown as BillingSupabaseLike;
    return { client, calls };
  }

  it("sends one apply_subscription_event call with every field of the event", async () => {
    const { client, calls } = fake({ data: "applied" });
    const e = ev("subscription.charged", "evt_9", T0);
    expect(await new SupabaseBillingStore(client).applySubscriptionEvent(input(e))).toBe("applied");
    expect(calls).toEqual([
      {
        fn: "apply_subscription_event",
        args: {
          evt_id: "evt_9",
          evt_hash: "h-evt_9",
          evt_firm: FIRM_ID,
          evt_sub_id: SUB_ID,
          evt_status: "active",
          evt_at: new Date(T0 * 1000).toISOString(),
          evt_period_end: new Date((T0 + 30 * 86_400) * 1000).toISOString(),
        },
      },
    ]);
  });

  it("an unmodelled event sends nulls for the state fields", async () => {
    const { client, calls } = fake({ data: "ignored" });
    expect(
      await new SupabaseBillingStore(client).applySubscriptionEvent({
        eventId: "e",
        payloadHash: "h",
        event: null,
      }),
    ).toBe("ignored");
    expect(calls[0].args).toMatchObject({
      evt_firm: null,
      evt_sub_id: null,
      evt_status: null,
      evt_at: null,
    });
  });

  it("an RPC error or an unknown result throws", async () => {
    const e = input(ev("subscription.activated", "e", T0));
    await expect(
      new SupabaseBillingStore(
        fake({ error: { code: "22023", message: "bad event" } }).client,
      ).applySubscriptionEvent(e),
    ).rejects.toThrow("22023");
    await expect(
      new SupabaseBillingStore(fake({ data: "surprise" }).client).applySubscriptionEvent(e),
    ).rejects.toThrow("unexpected");
  });
});
