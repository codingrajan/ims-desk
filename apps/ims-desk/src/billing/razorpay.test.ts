// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FIRM_ID, PLAN_ID, SUB_ID, T0, syntheticEvent } from "./fixtures";
import {
  type SubscriptionRecord,
  createSubscription,
  parseWebhookEvent,
  reduceSubscription,
  verifyWebhookSignature,
} from "./razorpay";

const SECRET = "whsec_SYNTHETIC_not_a_real_secret";
const sign = (body: string, secret = SECRET) =>
  createHmac("sha256", secret).update(body).digest("hex");

// No test in this file may reach the network (D-052).
beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("network call in a test");
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

describe("verifyWebhookSignature", () => {
  const { body } = syntheticEvent("subscription.activated", { eventId: "evt_1", at: T0 });

  it("accepts the HMAC-SHA256 hex of the raw body", async () => {
    expect(await verifyWebhookSignature(body, sign(body), SECRET)).toBe(true);
  });

  it("refuses a tampered body", async () => {
    const tampered = body.replace('"active"', '"cancelled"');
    expect(tampered).not.toBe(body);
    expect(await verifyWebhookSignature(tampered, sign(body), SECRET)).toBe(false);
  });

  it("refuses a signature made with another secret", async () => {
    expect(await verifyWebhookSignature(body, sign(body, "other"), SECRET)).toBe(false);
  });

  it("refuses a missing, empty, short or non-hex header", async () => {
    const good = sign(body);
    for (const h of [
      null,
      undefined,
      "",
      good.slice(0, 63),
      `${good.slice(0, 63)}z`,
      `${good}00`,
    ]) {
      expect(await verifyWebhookSignature(body, h, SECRET)).toBe(false);
    }
  });

  it("refuses when no secret is configured, even for a matching signature", async () => {
    expect(await verifyWebhookSignature(body, sign(body, ""), "")).toBe(false);
  });

  it("accepts an upper-case hex header (case is not part of the MAC)", async () => {
    expect(await verifyWebhookSignature(body, sign(body).toUpperCase(), SECRET)).toBe(true);
  });
});

describe("parseWebhookEvent", () => {
  it("reads event, status target, firm, subscription id, time and period end", () => {
    const { body } = syntheticEvent("subscription.charged", { eventId: "evt_2", at: T0 });
    expect(parseWebhookEvent(body, "evt_2")).toEqual({
      ok: true,
      event: {
        eventId: "evt_2",
        name: "subscription.charged",
        firmId: FIRM_ID,
        razorpaySubId: SUB_ID,
        status: "active",
        eventAt: new Date(T0 * 1000).toISOString(),
        currentPeriodEnd: new Date((T0 + 30 * 86_400) * 1000).toISOString(),
      },
    });
  });

  it("maps every packet state from its event", () => {
    const cases = [
      ["subscription.authenticated", "authenticated"],
      ["subscription.activated", "active"],
      ["subscription.charged", "active"],
      ["subscription.pending", "pending"],
      ["subscription.halted", "halted"],
      ["subscription.cancelled", "cancelled"],
      ["subscription.completed", "completed"],
    ] as const;
    for (const [name, status] of cases) {
      const r = parseWebhookEvent(syntheticEvent(name, { eventId: "e", at: T0 }).body, "e");
      expect(r.ok && r.event?.status).toBe(status);
    }
  });

  it("an event outside the modelled set parses to no state change", () => {
    const r = parseWebhookEvent(
      syntheticEvent("subscription.paused", { eventId: "e", at: T0 }).body,
      "e",
    );
    expect(r).toEqual({ ok: true, event: null });
  });

  it("a firm-less subscription carries firmId null", () => {
    const r = parseWebhookEvent(
      syntheticEvent("subscription.activated", { eventId: "e", at: T0, firmId: null }).body,
      "e",
    );
    expect(r.ok && r.event?.firmId).toBeNull();
  });

  it("refuses non-JSON and bodies without a subscription entity or event time", () => {
    expect(parseWebhookEvent("not json", "e").ok).toBe(false);
    expect(
      parseWebhookEvent(JSON.stringify({ event: "subscription.activated", created_at: T0 }), "e")
        .ok,
    ).toBe(false);
    const noTime = JSON.parse(
      syntheticEvent("subscription.activated", { eventId: "e", at: T0 }).body,
    );
    noTime.created_at = undefined;
    expect(parseWebhookEvent(JSON.stringify(noTime), "e").ok).toBe(false);
  });
});

describe("reduceSubscription", () => {
  const ev = (name: Parameters<typeof syntheticEvent>[0], at: number, id = `evt_${name}_${at}`) => {
    const r = parseWebhookEvent(syntheticEvent(name, { eventId: id, at }).body, id);
    if (!r.ok || !r.event) throw new Error("fixture did not parse");
    return r.event;
  };

  it("creates the row on the first event", () => {
    const r = reduceSubscription(null, ev("subscription.authenticated", T0));
    expect(r.outcome).toBe("applied");
    expect(r.next).toMatchObject({
      firmId: FIRM_ID,
      razorpaySubId: SUB_ID,
      status: "authenticated",
    });
  });

  it("walks authenticated → active → pending → halted → active → cancelled", () => {
    let s: SubscriptionRecord | null = null;
    const seq = [
      ["subscription.authenticated", "authenticated"],
      ["subscription.activated", "active"],
      ["subscription.pending", "pending"],
      ["subscription.halted", "halted"],
      ["subscription.charged", "active"],
      ["subscription.cancelled", "cancelled"],
    ] as const;
    seq.forEach(([name, status], i) => {
      const r = reduceSubscription(s, ev(name, T0 + i * 60));
      expect(r.outcome).toBe("applied");
      s = r.next;
      expect(s?.status).toBe(status);
    });
  });

  it("an event older than the last applied one is stale and changes nothing", () => {
    const s = reduceSubscription(null, ev("subscription.halted", T0 + 600)).next;
    const r = reduceSubscription(s, ev("subscription.activated", T0));
    expect(r.outcome).toBe("stale");
    expect(r.next).toEqual(s);
  });

  it("cancelled and completed are terminal", () => {
    for (const end of ["subscription.cancelled", "subscription.completed"] as const) {
      const s = reduceSubscription(null, ev(end, T0)).next;
      const r = reduceSubscription(s, ev("subscription.charged", T0 + 60));
      expect(r.outcome).toBe("terminal");
      expect(r.next).toEqual(s);
    }
  });

  it("an equal timestamp still applies (charged and activated share a second)", () => {
    const s = reduceSubscription(null, ev("subscription.activated", T0)).next;
    const r = reduceSubscription(s, ev("subscription.charged", T0));
    expect(r.outcome).toBe("applied");
    expect(r.next?.status).toBe("active");
  });

  it("the same event twice leaves the state as one application did", () => {
    const e = ev("subscription.activated", T0);
    const once = reduceSubscription(null, e).next;
    expect(reduceSubscription(once, e).next).toEqual(once);
  });
});

describe("createSubscription", () => {
  it("is NotConfigured without the key id, secret or plan, and never calls fetch", async () => {
    const f = vi.fn();
    const r = await createSubscription({ firmId: FIRM_ID }, { env: {}, fetch: f });
    expect(r).toEqual({
      ok: false,
      code: "not_configured",
      missing: ["RAZORPAY_KEY_ID", "RAZORPAY_KEY_SECRET", "RAZORPAY_PLAN_ID"],
    });
    expect(f).not.toHaveBeenCalled();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("uses the global fetch by default — which the stub makes throw", async () => {
    const env = {
      RAZORPAY_KEY_ID: "rzp_test_X",
      RAZORPAY_KEY_SECRET: "s",
      RAZORPAY_PLAN_ID: PLAN_ID,
    };
    const r = await createSubscription({ firmId: FIRM_ID }, { env });
    expect(r).toMatchObject({ ok: false, code: "provider_error" });
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });

  it("posts plan, count and firm note with basic auth to the subscriptions endpoint (mocked)", async () => {
    const f = vi.fn(
      async (_url: string, _init: RequestInit) =>
        new Response(
          JSON.stringify({
            id: SUB_ID,
            status: "created",
            short_url: "https://rzp.io/i/SYNTHETIC",
          }),
          {
            status: 200,
          },
        ),
    );
    const env = {
      RAZORPAY_KEY_ID: "rzp_test_X",
      RAZORPAY_KEY_SECRET: "s3cret",
      RAZORPAY_PLAN_ID: PLAN_ID,
    };
    const r = await createSubscription({ firmId: FIRM_ID }, { env, fetch: f });
    expect(r).toEqual({
      ok: true,
      subscription: { id: SUB_ID, status: "created", shortUrl: "https://rzp.io/i/SYNTHETIC" },
    });
    const [url, init] = f.mock.calls[0];
    expect(url).toBe("https://api.razorpay.com/v1/subscriptions");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>).Authorization).toBe(
      `Basic ${Buffer.from("rzp_test_X:s3cret").toString("base64")}`,
    );
    expect(JSON.parse(init.body as string)).toEqual({
      plan_id: PLAN_ID,
      total_count: 120,
      customer_notify: 1,
      notes: { firm_id: FIRM_ID },
    });
  });

  it("a non-2xx answer is a provider_error carrying the provider's description", async () => {
    const f = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ error: { code: "BAD_REQUEST_ERROR", description: "plan not found" } }),
          {
            status: 400,
          },
        ),
    );
    const env = { RAZORPAY_KEY_ID: "k", RAZORPAY_KEY_SECRET: "s", RAZORPAY_PLAN_ID: PLAN_ID };
    expect(await createSubscription({ firmId: FIRM_ID }, { env, fetch: f })).toEqual({
      ok: false,
      code: "provider_error",
      message: "Razorpay 400: plan not found",
    });
  });
});
