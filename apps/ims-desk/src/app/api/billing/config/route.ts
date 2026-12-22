// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * GET /api/billing/config — whether Razorpay is configured on this build
 * (S16 packet point 1: `/billing` renders the honest not-configured state
 * with keys absent, and D-052 never lets keys reach this repo). Reads the
 * same three env names `createSubscription`'s `REQUIRED_KEYS` checks
 * (`src/billing/razorpay.ts`, S15, out of this session's touch list and not
 * exported) — duplicated here rather than calling `createSubscription`
 * itself, so that loading `/billing` never has a side effect even in a
 * hypothetical future build where the keys are real.
 */
const REQUIRED_KEYS = ["RAZORPAY_KEY_ID", "RAZORPAY_KEY_SECRET", "RAZORPAY_PLAN_ID"] as const;

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const missing = REQUIRED_KEYS.filter((k) => !process.env[k]?.trim());
  return Response.json({ configured: missing.length === 0, missing });
}
