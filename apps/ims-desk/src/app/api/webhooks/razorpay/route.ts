// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * POST /api/webhooks/razorpay — Razorpay subscription events (S15). The raw
 * body is read once and verified before anything else (05 §6, §9); only a
 * failed verification counts toward the per-IP rate limit (S18b item 7,
 * `handler.ts`). The service-role key is used here and in /api/cron/* only;
 * with it or the webhook secret absent the route answers 503 not configured
 * (D-052: keys rows 1 and 4 are blank, so every build in this repo does).
 */
import { rateLimit } from "@/app/api/_lib/rateLimit";
import { serviceRoleClient } from "@/app/api/_lib/serviceClient";
import { type BillingSupabaseLike, SupabaseBillingStore } from "@/store/billing";
import { razorpayWebhookPost } from "./handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function serviceStore(): SupabaseBillingStore | null {
  const client = serviceRoleClient();
  return client ? new SupabaseBillingStore(client as unknown as BillingSupabaseLike) : null;
}

export async function POST(req: Request): Promise<Response> {
  return razorpayWebhookPost(req, {
    secret: process.env.RAZORPAY_WEBHOOK_SECRET?.trim(),
    store: serviceStore(),
    limitFailure: (r) => rateLimit(r, "webhook"),
  });
}
