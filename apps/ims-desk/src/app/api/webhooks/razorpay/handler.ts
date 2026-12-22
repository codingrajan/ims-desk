// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { verifyWebhookSignature } from "@/billing/razorpay";
/**
 * The route's ordering around `handleRazorpayWebhook` (S18b item 7, role-6
 * finding 6a). Razorpay delivers every firm's events from a small shared set
 * of source IPs, so a per-IP limit in front of verification would put all of
 * them in one bucket and could 429 genuine billing events. Instead:
 *
 *   1. not configured → 503 (as before; nothing can be verified, nothing counts)
 *   2. verify the HMAC over the raw body first (constant-time, cheap)
 *   3. a correctly signed delivery is NEVER rate-limited
 *   4. only a delivery that fails verification spends a token of the
 *      `webhook` policy, keyed by IP: past the burst, forgeries get 429
 *      instead of 400
 *
 * Kept out of `route.ts` because a Next route file may export only its
 * handlers; the route wires the real limiter and store into this.
 */
import { handleRazorpayWebhook } from "@/billing/webhook";
import type { WebhookDeps } from "@/billing/webhook";

export interface WebhookRouteDeps extends WebhookDeps {
  /** The per-IP limiter for failed verifications: null = proceed, else the 429 to return. */
  limitFailure: (req: Request) => Response | null;
}

export async function razorpayWebhookPost(req: Request, deps: WebhookRouteDeps): Promise<Response> {
  if (!deps.secret || !deps.store) return handleRazorpayWebhook(req, deps);

  const raw = await req.text();
  const signature = req.headers.get("x-razorpay-signature");
  if (!(await verifyWebhookSignature(raw, signature, deps.secret))) {
    const limited = deps.limitFailure(req);
    if (limited) return limited;
    return Response.json({ error: "bad_signature" }, { status: 400 });
  }

  // Verified: hand the same bytes on (the body stream is already consumed).
  return handleRazorpayWebhook(
    new Request(req.url, { method: "POST", headers: req.headers, body: raw }),
    { secret: deps.secret, store: deps.store },
  );
}
