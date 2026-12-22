// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * POST /api/billing/subscribe — the "Start subscription" button on
 * `/billing` (S16 packet point 1). Server-side only, because `createSubscription`
 * (S15, `src/billing/razorpay.ts`) reads `RAZORPAY_KEY_SECRET`. With keys
 * absent (D-052, every build in this repo) it returns `not_configured` and
 * makes no network call, matching the route's own not-configured render.
 *
 * The created subscription is NOT persisted here: this repo runs on
 * `LocalStore` (D-051), which lives in the browser's IndexedDB, unreachable
 * from a server route. The client applies the returned subscription into its
 * own `LocalBillingStore` on success (`ui/billing/store.ts`) — the S15 open
 * item ("createSubscription must persist razorpay_sub_id through the
 * Store"). A `SupabaseStore` deployment would instead have this route call
 * `apply_subscription_event` itself under the service role, the same path
 * the webhook route uses; that is out of scope while keys row 1 is blank.
 */
import { rateLimit } from "@/app/api/_lib/rateLimit";
import { createSubscription } from "@/billing/razorpay";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  const limited = rateLimit(req, "billing");
  if (limited) return limited;
  let firmId: unknown;
  try {
    ({ firmId } = (await req.json()) as { firmId?: unknown });
  } catch {
    return Response.json(
      { ok: false, code: "bad_request", message: "invalid JSON body" },
      { status: 400 },
    );
  }
  if (typeof firmId !== "string" || !firmId) {
    return Response.json(
      { ok: false, code: "bad_request", message: "firmId is required" },
      { status: 400 },
    );
  }

  const result = await createSubscription({ firmId });
  const status = result.ok ? 200 : result.code === "not_configured" ? 503 : 502;
  return Response.json(result, { status });
}
