// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Cron secret gate: fail closed. A missing `CRON_SECRET` refuses every
 * request rather than running unauthenticated (this is the *inbound* gate on
 * our own route, distinct from `resend.ts`'s `RESEND_API_KEY`). Vercel's own
 * cron invocations send `Authorization: Bearer $CRON_SECRET` when the env
 * var is set on the project — see `vercel.md`.
 */
export function verifyCronSecret(
  authorizationHeader: string | null,
  env: Record<string, string | undefined> = process.env,
): { ok: true } | { ok: false; reason: string } {
  const secret = env.CRON_SECRET;
  if (!secret) return { ok: false, reason: "CRON_SECRET not configured" };
  if (authorizationHeader !== `Bearer ${secret}`) {
    return { ok: false, reason: "missing or wrong bearer token" };
  }
  return { ok: true };
}
