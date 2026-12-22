// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Rate limiting for the mutating `app/api/**` routes (S18 packet point 3).
 * An in-memory token bucket per client IP, one bucket map per named policy.
 *
 * PER-INSTANCE, stated plainly: the buckets live in this server process's
 * memory. On Vercel every warm function instance keeps its own map and a
 * cold start begins empty, so the effective ceiling is `capacity × live
 * instances`, not a global limit. That is enough to blunt a single client
 * hammering one route (a runaway retry loop, a scripted POST flood against
 * `/api/billing/subscribe`); it is not a distributed limiter. A shared store
 * (Redis/Upstash) would be a new network service (never added by a build
 * session, `_common.md`), so this stays per-instance until that is decided.
 *
 * The `_lib` folder is private to the App Router (underscore prefix), so
 * nothing here is routable. Routes adopt it with one line at the top of the
 * handler: `const limited = rateLimit(req, "billing"); if (limited) return limited;`
 * — S11's export routes and `/api/cron/deemed` can do the same.
 */

export interface RateLimitPolicy {
  /** Burst size: requests allowed back to back from one IP. */
  capacity: number;
  /** Sustained rate: tokens returned per second. */
  refillPerSec: number;
}

/**
 * The policies in use. Webhook counts only deliveries that FAIL signature
 * verification (S18b, `webhooks/razorpay/handler.ts`): a correctly signed
 * Razorpay event is never limited, since every firm shares Razorpay's few
 * source IPs; billing is tight (a person clicks
 * "Start subscription" once); cron is tighter still (Vercel calls once a day
 * or week, and the secret gate already refuses strangers).
 */
export const POLICIES = {
  webhook: { capacity: 60, refillPerSec: 1 },
  billing: { capacity: 5, refillPerSec: 5 / 60 },
  cron: { capacity: 5, refillPerSec: 1 / 60 },
} as const satisfies Record<string, RateLimitPolicy>;

export type PolicyName = keyof typeof POLICIES;

/** Distinct IPs tracked per policy before the oldest bucket is dropped (memory bound). */
export const MAX_KEYS = 10_000;

interface Bucket {
  tokens: number;
  at: number;
}

export type TakeResult = { ok: true; remaining: number } | { ok: false; retryAfterSec: number };

export interface RateLimiter {
  take(key: string): TakeResult;
  size(): number;
}

export function createRateLimiter(
  policy: RateLimitPolicy,
  now: () => number = Date.now,
  maxKeys: number = MAX_KEYS,
): RateLimiter {
  const buckets = new Map<string, Bucket>();
  return {
    take(key) {
      const t = now();
      const prev = buckets.get(key);
      let tokens = policy.capacity;
      if (prev) {
        const elapsedSec = Math.max(0, t - prev.at) / 1000;
        tokens = Math.min(policy.capacity, prev.tokens + elapsedSec * policy.refillPerSec);
        // Re-insert so Map order is least-recently-seen first.
        buckets.delete(key);
      } else if (buckets.size >= maxKeys) {
        const oldest = buckets.keys().next().value;
        if (oldest !== undefined) buckets.delete(oldest);
      }
      if (tokens >= 1) {
        buckets.set(key, { tokens: tokens - 1, at: t });
        return { ok: true, remaining: Math.floor(tokens - 1) };
      }
      buckets.set(key, { tokens, at: t });
      return { ok: false, retryAfterSec: Math.ceil((1 - tokens) / policy.refillPerSec) };
    },
    size() {
      return buckets.size;
    },
  };
}

/**
 * The client IP as Vercel's edge reports it: `x-real-ip`, else the first
 * `x-forwarded-for` hop. Vercel overwrites both on ingress, so a client
 * cannot choose its own bucket there; off Vercel (local `next start`) every
 * request without the headers shares the one `unknown` bucket, which fails
 * towards limiting, not towards letting everything through.
 */
export function clientIp(req: Request): string {
  const real = req.headers.get("x-real-ip")?.trim();
  if (real) return real;
  const first = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return first || "unknown";
}

const limiters = new Map<PolicyName, RateLimiter>();

function limiterFor(name: PolicyName): RateLimiter {
  let l = limiters.get(name);
  if (!l) {
    l = createRateLimiter(POLICIES[name]);
    limiters.set(name, l);
  }
  return l;
}

/**
 * `null` when the request may proceed; otherwise the 429 to return as-is.
 * The body names no payload and echoes nothing from the request.
 */
export function rateLimit(req: Request, policy: PolicyName): Response | null {
  const r = limiterFor(policy).take(clientIp(req));
  if (r.ok) return null;
  return Response.json(
    { ok: false, code: "rate_limited", message: "Too many requests. Try again shortly." },
    { status: 429, headers: { "retry-after": String(r.retryAfterSec) } },
  );
}

/** Tests only: forget every bucket so one test's requests don't spend another's tokens. */
export function resetRateLimits(): void {
  limiters.clear();
}
