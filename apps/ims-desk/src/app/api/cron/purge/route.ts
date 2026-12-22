// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Retention purge cron (S18b item 2; 05 §3: cancellation → 90-day read-only
 * window → hard delete; pending legal review). Scheduled in `vercel.json`.
 * Secret-gated (`cronAuth.ts`, fail closed on a missing `CRON_SECRET`) and
 * rate-limited as mutating. One of the named files allowed the service role
 * (`serviceClient.test.ts` ALLOWED; 05 §6: `/api/cron/*` and the webhook).
 * With the key absent the route answers 503 not configured (D-052).
 */
import { rateLimit } from "@/app/api/_lib/rateLimit";
import { serviceRoleClient } from "@/app/api/_lib/serviceClient";
import { verifyCronSecret } from "@/email/cronAuth";
import { type RetentionSupabaseLike, SupabaseRetentionStore } from "@/store/supabase-service";
import { runPurgeCron } from "./run";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const limited = rateLimit(request, "cron");
  if (limited) return limited;
  const auth = verifyCronSecret(request.headers.get("authorization"));
  if (!auth.ok) {
    return Response.json({ ok: false, reason: auth.reason }, { status: 401 });
  }
  const client = serviceRoleClient();
  const store = client
    ? new SupabaseRetentionStore(client as unknown as RetentionSupabaseLike)
    : null;
  const { status, body } = await runPurgeCron(store);
  return Response.json(body, { status });
}
