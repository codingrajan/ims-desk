// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { afterEach, describe, expect, it } from "vitest";
import { POLICIES, clientIp, createRateLimiter, rateLimit, resetRateLimits } from "./rateLimit";

afterEach(() => resetRateLimits());

function clock(start = 0) {
  let t = start;
  return {
    now: () => t,
    advance: (ms: number) => {
      t += ms;
    },
  };
}

describe("createRateLimiter (token bucket)", () => {
  it("allows a burst of exactly `capacity`, then refuses", () => {
    const c = clock();
    const l = createRateLimiter({ capacity: 3, refillPerSec: 1 }, c.now);
    expect([l.take("ip"), l.take("ip"), l.take("ip")].every((r) => r.ok)).toBe(true);
    const fourth = l.take("ip");
    expect(fourth.ok).toBe(false);
    if (!fourth.ok) expect(fourth.retryAfterSec).toBe(1);
  });

  it("refills at refillPerSec and never above capacity", () => {
    const c = clock();
    const l = createRateLimiter({ capacity: 2, refillPerSec: 0.5 }, c.now);
    l.take("ip");
    l.take("ip");
    expect(l.take("ip").ok).toBe(false);
    c.advance(1999);
    expect(l.take("ip").ok).toBe(false);
    c.advance(1);
    expect(l.take("ip").ok).toBe(true);
    c.advance(3_600_000);
    expect(l.take("ip")).toEqual({ ok: true, remaining: 1 });
  });

  it("keys are independent: one IP's exhaustion does not limit another", () => {
    const l = createRateLimiter({ capacity: 1, refillPerSec: 0.001 }, clock().now);
    expect(l.take("a").ok).toBe(true);
    expect(l.take("a").ok).toBe(false);
    expect(l.take("b").ok).toBe(true);
  });

  it("holds at most maxKeys buckets, dropping the least recently seen", () => {
    const l = createRateLimiter({ capacity: 1, refillPerSec: 0.001 }, clock().now, 2);
    l.take("a");
    l.take("b");
    l.take("a"); // a is now most recent (and refused)
    l.take("c"); // evicts b
    expect(l.size()).toBe(2);
    expect(l.take("a").ok).toBe(false); // a kept its empty bucket
    expect(l.take("b").ok).toBe(true); // b was forgotten, so it starts full
  });
});

describe("clientIp", () => {
  const req = (h: Record<string, string>) => new Request("http://x/api", { headers: h });
  it("prefers x-real-ip, then the first x-forwarded-for hop, else unknown", () => {
    expect(clientIp(req({ "x-real-ip": "1.1.1.1", "x-forwarded-for": "2.2.2.2" }))).toBe("1.1.1.1");
    expect(clientIp(req({ "x-forwarded-for": " 2.2.2.2 , 10.0.0.1" }))).toBe("2.2.2.2");
    expect(clientIp(req({}))).toBe("unknown");
  });
});

describe("rateLimit(req, policy)", () => {
  const req = (ip: string) =>
    new Request("http://x/api/billing/subscribe", {
      method: "POST",
      headers: { "x-real-ip": ip },
    });

  it("billing: capacity requests pass, the next is a 429 with Retry-After and no echo", async () => {
    for (let i = 0; i < POLICIES.billing.capacity; i++)
      expect(rateLimit(req("9.9.9.9"), "billing")).toBeNull();
    const res = rateLimit(req("9.9.9.9"), "billing");
    expect(res?.status).toBe(429);
    expect(Number(res?.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await res?.json()).toEqual({
      ok: false,
      code: "rate_limited",
      message: "Too many requests. Try again shortly.",
    });
    expect(rateLimit(req("8.8.8.8"), "billing")).toBeNull();
  });

  it("policies are separate buckets: exhausting billing leaves webhook open", () => {
    for (let i = 0; i <= POLICIES.billing.capacity; i++) rateLimit(req("7.7.7.7"), "billing");
    expect(rateLimit(req("7.7.7.7"), "webhook")).toBeNull();
  });
});
