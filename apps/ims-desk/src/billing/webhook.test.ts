// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * The webhook handler end to end over a memory `LocalBillingStore`, with
 * SYNTHETIC payloads (./fixtures.ts) and a fetch stub that throws. 05 §9:
 * a tampered signature is a 400; 05 §8: a replayed event is a no-op.
 */
import { createHmac } from "node:crypto";
import { type BillingStore, LocalBillingStore } from "@/store/billing";
import { type KV, memoryKV } from "@/store/kv";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FIRM_ID, SUB_ID, type SyntheticEvent, T0, syntheticEvent } from "./fixtures";
import { handleRazorpayWebhook } from "./webhook";

const SECRET = "whsec_SYNTHETIC_not_a_real_secret";
const URL = "http://localhost/api/webhooks/razorpay";

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("network call in a test");
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

/** A KV that counts writes of the firm's subscription row — "state changes". */
function countingKV(): { kv: KV; stateWrites: () => number } {
  const inner = memoryKV();
  let n = 0;
  return {
    kv: {
      get: inner.get,
      set: inner.set,
      async setMany(entries) {
        n += entries.filter(([k]) => k.startsWith("bill:sub:")).length;
        await inner.setMany(entries);
      },
    },
    stateWrites: () => n,
  };
}

function request(body: string, headers: Record<string, string | undefined>) {
  const h = new Headers();
  for (const [k, v] of Object.entries(headers)) if (v !== undefined) h.set(k, v);
  return new Request(URL, { method: "POST", body, headers: h });
}

const sign = (body: string) => createHmac("sha256", SECRET).update(body).digest("hex");

function deliver(store: BillingStore, name: SyntheticEvent, eventId: string, at: number) {
  const d = syntheticEvent(name, { eventId, at });
  return handleRazorpayWebhook(
    request(d.body, { "x-razorpay-signature": sign(d.body), "x-razorpay-event-id": eventId }),
    { secret: SECRET, store },
  );
}

async function outcome(res: Response) {
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

describe("handleRazorpayWebhook", () => {
  it("tampered signature → 400, nothing recorded", async () => {
    const { kv, stateWrites } = countingKV();
    const store = new LocalBillingStore(kv);
    const d = syntheticEvent("subscription.activated", { eventId: "evt_t", at: T0 });
    const tampered = d.body.replace(FIRM_ID, "22222222-2222-4222-8222-222222222222");
    const res = await handleRazorpayWebhook(
      request(tampered, { "x-razorpay-signature": sign(d.body), "x-razorpay-event-id": "evt_t" }),
      { secret: SECRET, store },
    );
    expect(await outcome(res)).toEqual({ status: 400, body: { error: "bad_signature" } });
    expect(stateWrites()).toBe(0);
    // The untampered delivery of the same id is still accepted afterwards.
    expect(
      (await outcome(await deliver(store, "subscription.activated", "evt_t", T0))).body,
    ).toEqual({
      outcome: "applied",
    });
  });

  it("missing signature → 400", async () => {
    const store = new LocalBillingStore(memoryKV());
    const d = syntheticEvent("subscription.activated", { eventId: "evt_m", at: T0 });
    const res = await handleRazorpayWebhook(request(d.body, { "x-razorpay-event-id": "evt_m" }), {
      secret: SECRET,
      store,
    });
    expect(await outcome(res)).toEqual({ status: 400, body: { error: "bad_signature" } });
    expect(await store.getSubscription(FIRM_ID)).toBeNull();
  });

  it("no webhook secret or no store → 503 not_configured, even for a well-signed body", async () => {
    const d = syntheticEvent("subscription.activated", { eventId: "evt_n", at: T0 });
    const signed = () => request(d.body, { "x-razorpay-signature": sign(d.body) });
    const store = new LocalBillingStore(memoryKV());
    for (const deps of [
      { secret: undefined, store },
      { secret: "", store },
      { secret: SECRET, store: null },
    ]) {
      expect(await outcome(await handleRazorpayWebhook(signed(), deps))).toEqual({
        status: 503,
        body: { error: "not_configured" },
      });
    }
    expect(await store.getSubscription(FIRM_ID)).toBeNull();
  });

  it("replay of the same event.id twice → one state change, both 200", async () => {
    const { kv, stateWrites } = countingKV();
    const store = new LocalBillingStore(kv);
    const first = await outcome(await deliver(store, "subscription.activated", "evt_r", T0));
    const second = await outcome(await deliver(store, "subscription.activated", "evt_r", T0));
    expect(first).toEqual({ status: 200, body: { outcome: "applied" } });
    expect(second).toEqual({ status: 200, body: { outcome: "replay" } });
    expect(stateWrites()).toBe(1);
    expect(await store.getSubscription(FIRM_ID)).toMatchObject({
      status: "active",
      razorpaySubId: SUB_ID,
    });
  });

  it("the same signed body under a new event id is still a replay (the id header is unsigned)", async () => {
    const { kv, stateWrites } = countingKV();
    const store = new LocalBillingStore(kv);
    const d = syntheticEvent("subscription.halted", { eventId: "evt_h", at: T0 });
    const send = (id: string) =>
      handleRazorpayWebhook(
        request(d.body, { "x-razorpay-signature": sign(d.body), "x-razorpay-event-id": id }),
        {
          secret: SECRET,
          store,
        },
      );
    expect((await outcome(await send("evt_h"))).body).toEqual({ outcome: "applied" });
    expect((await outcome(await send("evt_h_relabelled"))).body).toEqual({ outcome: "replay" });
    expect(stateWrites()).toBe(1);
  });

  it("no event-id header: the payload hash is the id, and a second delivery is a replay", async () => {
    const store = new LocalBillingStore(memoryKV());
    const d = syntheticEvent("subscription.activated", { eventId: "unused", at: T0 });
    const send = () =>
      handleRazorpayWebhook(request(d.body, { "x-razorpay-signature": sign(d.body) }), {
        secret: SECRET,
        store,
      });
    expect((await outcome(await send())).body).toEqual({ outcome: "applied" });
    expect((await outcome(await send())).body).toEqual({ outcome: "replay" });
  });

  it("out of order: activated arriving after a later halted is stale; halted stands", async () => {
    const { kv, stateWrites } = countingKV();
    const store = new LocalBillingStore(kv);
    expect(
      (await outcome(await deliver(store, "subscription.halted", "evt_2", T0 + 3600))).body,
    ).toEqual({
      outcome: "applied",
    });
    expect(
      (await outcome(await deliver(store, "subscription.activated", "evt_1", T0))).body,
    ).toEqual({
      outcome: "stale",
    });
    expect(await store.getSubscription(FIRM_ID)).toMatchObject({ status: "halted" });
    expect(stateWrites()).toBe(1);
  });

  it("out of order: a charge delivered after the cancellation cannot revive it", async () => {
    const store = new LocalBillingStore(memoryKV());
    await deliver(store, "subscription.cancelled", "evt_c", T0 + 60);
    expect(
      (await outcome(await deliver(store, "subscription.charged", "evt_ch", T0 + 120))).body,
    ).toEqual({
      outcome: "terminal",
    });
    expect(await store.getSubscription(FIRM_ID)).toMatchObject({ status: "cancelled" });
  });

  it("in order: authenticated → activated → charged → pending → halted lands on halted", async () => {
    const store = new LocalBillingStore(memoryKV());
    const seq: SyntheticEvent[] = [
      "subscription.authenticated",
      "subscription.activated",
      "subscription.charged",
      "subscription.pending",
      "subscription.halted",
    ];
    for (const [i, name] of seq.entries()) {
      expect((await outcome(await deliver(store, name, `evt_${i}`, T0 + i * 60))).body).toEqual({
        outcome: "applied",
      });
    }
    expect(await store.getSubscription(FIRM_ID)).toMatchObject({ status: "halted" });
  });

  it("an unmodelled event is acknowledged and ignored", async () => {
    const { kv, stateWrites } = countingKV();
    const store = new LocalBillingStore(kv);
    expect(await outcome(await deliver(store, "subscription.paused", "evt_p", T0))).toEqual({
      status: 200,
      body: { outcome: "ignored" },
    });
    expect(stateWrites()).toBe(0);
  });

  it("a signed body that is not a subscription event → 400 bad_event", async () => {
    const store = new LocalBillingStore(memoryKV());
    const body = JSON.stringify({
      entity: "event",
      event: "subscription.activated",
      payload: {},
      created_at: T0,
    });
    const res = await handleRazorpayWebhook(request(body, { "x-razorpay-signature": sign(body) }), {
      secret: SECRET,
      store,
    });
    expect((await outcome(res)).status).toBe(400);
  });

  it("the store throwing → 500 and the event is not recorded, so the retry applies", async () => {
    const good = new LocalBillingStore(memoryKV());
    let fail = true;
    const flaky: BillingStore = {
      getSubscription: (f) => good.getSubscription(f),
      applySubscriptionEvent: (i) =>
        fail ? Promise.reject(new Error("db down")) : good.applySubscriptionEvent(i),
    };
    expect(
      (await outcome(await deliver(flaky, "subscription.activated", "evt_f", T0))).status,
    ).toBe(500);
    fail = false;
    expect(
      (await outcome(await deliver(flaky, "subscription.activated", "evt_f", T0))).body,
    ).toEqual({
      outcome: "applied",
    });
  });
});
