// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * T-3 digest cron (S20 packet, 01-prd.md F3). Vercel invokes this per
 * `vercel.json`'s `crons` entry; the actual logic lives in
 * `digestRunners.ts` so it is unit-tested without a Next request/response.
 * Secret-gated (`cronAuth.ts`, fail closed on a missing `CRON_SECRET`).
 */
import { rateLimit } from "@/app/api/_lib/rateLimit";
import { verifyCronSecret } from "@/email/cronAuth";
import { runT3DigestCron } from "@/email/digestRunners";
import { appKv } from "@/ui/data/kv-instance";

export async function GET(request: Request) {
  // GET because Vercel cron calls GET, but it sends email: rate-limited as mutating.
  const limited = rateLimit(request, "cron");
  if (limited) return limited;
  const auth = verifyCronSecret(request.headers.get("authorization"));
  if (!auth.ok) {
    return Response.json({ ok: false, reason: auth.reason }, { status: 401 });
  }

  const result = await runT3DigestCron({ now: new Date(), kv: appKv() });
  return Response.json({ ok: true, ...result });
}
