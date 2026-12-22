// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * The route as deployed from this repo: no keys (D-052), so it must answer
 * 503 not_configured and never reach Razorpay. The success/error paths are
 * exercised with a mocked env + fetch, exactly as
 * `src/billing/razorpay.test.ts` proves `createSubscription` itself — this
 * test is only about the route's own request handling (body parsing, status
 * codes), not re-proving the reducer/signature logic.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POLICIES, resetRateLimits } from "../../_lib/rateLimit";
import { POST } from "./route";

const KEYS = ["RAZORPAY_KEY_ID", "RAZORPAY_KEY_SECRET", "RAZORPAY_PLAN_ID"];

function req(body: unknown): Request {
  return new Request("http://localhost/api/billing/subscribe", {
    method: "POST",
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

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

describe("POST /api/billing/subscribe", () => {
  it("with no keys: 503 not_configured, nothing fetched", async () => {
    const res = await POST(req({ firmId: "firm_1" }));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      ok: false,
      code: "not_configured",
      missing: KEYS,
    });
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("missing firmId: 400, nothing fetched", async () => {
    const res = await POST(req({}));
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("bad_request");
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("non-JSON body: 400", async () => {
    const res = await POST(req("not json"));
    expect(res.status).toBe(400);
  });

  it("with keys and a mocked 2xx response: 200, the created subscription", async () => {
    vi.stubEnv("RAZORPAY_KEY_ID", "rzp_test_x");
    vi.stubEnv("RAZORPAY_KEY_SECRET", "s3cr3t");
    vi.stubEnv("RAZORPAY_PLAN_ID", "plan_x");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          id: "sub_SYNTHETIC1",
          status: "created",
          short_url: "https://rzp.io/x",
        }),
      })),
    );
    const res = await POST(req({ firmId: "firm_1" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      subscription: { id: "sub_SYNTHETIC1", status: "created", shortUrl: "https://rzp.io/x" },
    });
  });

  it("with keys and a mocked non-2xx response: 502 provider_error", async () => {
    vi.stubEnv("RAZORPAY_KEY_ID", "rzp_test_x");
    vi.stubEnv("RAZORPAY_KEY_SECRET", "s3cr3t");
    vi.stubEnv("RAZORPAY_PLAN_ID", "plan_x");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        status: 401,
        json: async () => ({ error: { description: "bad auth" } }),
      })),
    );
    const res = await POST(req({ firmId: "firm_1" }));
    expect(res.status).toBe(502);
    expect((await res.json()).code).toBe("provider_error");
  });

  it("rate-limited per IP (S18): past the burst it answers 429 before reading the body", async () => {
    const r = () =>
      new Request("http://localhost/api/billing/subscribe", {
        method: "POST",
        body: "not json",
        headers: { "x-real-ip": "203.0.113.7" },
      });
    for (let i = 0; i < POLICIES.billing.capacity; i++) expect((await POST(r())).status).toBe(400);
    const res = await POST(r());
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBeTruthy();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});
