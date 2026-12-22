// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * The route as deployed from this repo: no keys (D-052), so it must answer
 * 503 not_configured and never reach Supabase or the network. And the
 * ordering (S18b item 7, finding 6a): HMAC first; a correctly signed delivery
 * is never rate-limited; only failed verifications spend the per-IP bucket.
 */
import { T0, syntheticEvent } from "@/billing/fixtures";
import { hmacSha256 } from "@/billing/razorpay";
import type { BillingEventInput, BillingStore } from "@/store/billing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POLICIES, rateLimit, resetRateLimits } from "../../_lib/rateLimit";
import { razorpayWebhookPost } from "./handler";
import { POST } from "./route";

const KEYS = ["RAZORPAY_WEBHOOK_SECRET", "NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"];
const SECRET = "whsec_SYNTHETIC";
const IP = "203.0.113.8"; // one Razorpay source IP, shared by every firm's deliveries

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("network call in a test");
    }),
  );
  for (const k of KEYS) vi.stubEnv(k, "");
});
afterEach(() => {
  resetRateLimits();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");

async function delivery(body: string, signature?: string): Promise<Request> {
  const sig = signature ?? hex(await hmacSha256(SECRET, body));
  return new Request("http://localhost/api/webhooks/razorpay", {
    method: "POST",
    body,
    headers: { "x-razorpay-signature": sig, "x-real-ip": IP },
  });
}

function memoryStore(): BillingStore & { seen: BillingEventInput[] } {
  const seen: BillingEventInput[] = [];
  return {
    seen,
    applySubscriptionEvent: async (input) => {
      seen.push(input);
      return "ignored";
    },
    getSubscription: async () => null,
  };
}

const deps = (store: BillingStore) => ({
  secret: SECRET,
  store,
  limitFailure: (r: Request) => rateLimit(r, "webhook"),
});

/** A well-formed, signed subscription event (synthetic, D-050), distinct per n. */
const EVENT = (n: number) =>
  syntheticEvent("subscription.activated", { eventId: `evt_SYNTHETIC_${n}`, at: T0 + n }).body;

describe("POST /api/webhooks/razorpay (no keys)", () => {
  it("with no keys: 503 not_configured", async () => {
    const res = await POST(
      new Request("http://localhost/api/webhooks/razorpay", {
        method: "POST",
        body: "{}",
        headers: { "x-razorpay-signature": "0".repeat(64) },
      }),
    );
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "not_configured" });
  });

  it("with the webhook secret but no service role: still 503, nothing fetched", async () => {
    vi.stubEnv("RAZORPAY_WEBHOOK_SECRET", SECRET);
    const res = await POST(
      new Request("http://localhost/api/webhooks/razorpay", { method: "POST", body: "{}" }),
    );
    expect(res.status).toBe(503);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});

describe("HMAC before the rate limit (finding 6a)", () => {
  it(`${POLICIES.webhook.capacity + 1} signed deliveries from one IP in one burst: none is limited`, async () => {
    const store = memoryStore();
    const statuses: number[] = [];
    for (let i = 0; i <= POLICIES.webhook.capacity; i++) {
      statuses.push((await razorpayWebhookPost(await delivery(EVENT(i)), deps(store))).status);
    }
    expect(statuses.filter((s) => s !== 200)).toEqual([]);
    expect(store.seen).toHaveLength(POLICIES.webhook.capacity + 1);
  });

  it("forgeries from one IP: 400 until the burst is spent, then 429; the store is never reached", async () => {
    const store = memoryStore();
    const statuses: number[] = [];
    for (let i = 0; i <= POLICIES.webhook.capacity; i++) {
      statuses.push(
        (await razorpayWebhookPost(await delivery(EVENT(i), "0".repeat(64)), deps(store))).status,
      );
    }
    expect(statuses.slice(0, POLICIES.webhook.capacity).every((s) => s === 400)).toBe(true);
    expect(statuses.at(-1)).toBe(429);
    expect(store.seen).toEqual([]);
  });

  it("a signed delivery still gets through after forgeries from the same IP spent the bucket", async () => {
    const store = memoryStore();
    for (let i = 0; i <= POLICIES.webhook.capacity; i++) {
      await razorpayWebhookPost(await delivery(EVENT(i), "f".repeat(64)), deps(store));
    }
    const res = await razorpayWebhookPost(await delivery(EVENT(999)), deps(store));
    expect(res.status).toBe(200);
    expect(store.seen).toHaveLength(1);
  });

  it("not configured never spends the bucket", async () => {
    const limitFailure = vi.fn(() => null);
    const res = await razorpayWebhookPost(await delivery("{}", "0".repeat(64)), {
      secret: undefined,
      store: null,
      limitFailure,
    });
    expect(res.status).toBe(503);
    expect(limitFailure).not.toHaveBeenCalled();
  });
});
