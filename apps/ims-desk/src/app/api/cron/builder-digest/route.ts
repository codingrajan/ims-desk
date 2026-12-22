// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Weekly builder digest cron (S20 packet, 06-ops-runbook.md §4). See
 * `src/app/api/cron/digest/route.ts` for the shared shape.
 */
import { rateLimit } from "@/app/api/_lib/rateLimit";
import { verifyCronSecret } from "@/email/cronAuth";
import { runBuilderDigestCron } from "@/email/digestRunners";
import { appKv } from "@/ui/data/kv-instance";

export async function GET(request: Request) {
  // GET because Vercel cron calls GET, but it sends email: rate-limited as mutating.
  const limited = rateLimit(request, "cron");
  if (limited) return limited;
  const auth = verifyCronSecret(request.headers.get("authorization"));
  if (!auth.ok) {
    return Response.json({ ok: false, reason: auth.reason }, { status: 401 });
  }

  const result = await runBuilderDigestCron({ now: new Date(), kv: appKv() });
  return Response.json({ ok: true, ...result });
}
