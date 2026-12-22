// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * The Razorpay webhook handler (S15), separate from the route file so tests
 * drive it with a memory `BillingStore` and no Next runtime.
 *
 *   503 not configured — no RAZORPAY_WEBHOOK_SECRET, or no store (no
 *       service-role Supabase). Nothing is read past the headers.
 *   400 missing or bad `X-Razorpay-Signature` (05 §9), or a signed body that
 *       is not a subscription event. The body is never logged (05 §6).
 *   200 applied / replay / stale / terminal / ignored / … — every verified,
 *       well-formed event is acknowledged so Razorpay stops retrying; the
 *       outcome is in the JSON for the audit of this seam.
 *   500 the store threw: nothing was recorded, Razorpay retries.
 */
import type { BillingStore } from "@/store/billing";
import { parseWebhookEvent, sha256Hex, verifyWebhookSignature } from "./razorpay";

export interface WebhookDeps {
  secret: string | undefined;
  store: BillingStore | null;
}

const json = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

export async function handleRazorpayWebhook(req: Request, deps: WebhookDeps): Promise<Response> {
  if (!deps.secret || !deps.store) return json(503, { error: "not_configured" });

  const raw = await req.text();
  if (!(await verifyWebhookSignature(raw, req.headers.get("x-razorpay-signature"), deps.secret))) {
    return json(400, { error: "bad_signature" });
  }

  const payloadHash = await sha256Hex(raw);
  const eventId = req.headers.get("x-razorpay-event-id")?.trim() || `body:${payloadHash}`;
  const parsed = parseWebhookEvent(raw, eventId);
  if (!parsed.ok) return json(400, { error: "bad_event", message: parsed.message });

  try {
    const outcome = await deps.store.applySubscriptionEvent({
      eventId,
      payloadHash,
      event: parsed.event,
    });
    return json(200, { outcome });
  } catch {
    return json(500, { error: "store_failed" });
  }
}
