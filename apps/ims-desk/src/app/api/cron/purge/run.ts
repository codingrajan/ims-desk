// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * The retention cron's logic (S18b item 2, role-6 finding 2a; 05 §3). Lists
 * every firm past its 90-day window (pending legal review) and purges each
 * one through `purge_expired_firm`, which re-checks the window in the
 * database — a firm that reactivated between the list and the purge is
 * refused there (55000) and reported as `refused`, never forced.
 *
 * Takes the store at the seam so it is tested without a Next request, a
 * client or the network. `null` = the service role is not configured (D-052:
 * always, in this repo) → 503, nothing attempted.
 */
import type { AccountResult } from "@/store/types";

export interface PurgeStore {
  listDueFirms(): Promise<AccountResult<string[]>>;
  purgeFirm(
    firmId: string,
  ): Promise<{ ok: true; deletionLogId: string } | { ok: false; code: string; message: string }>;
}

export interface PurgeRunBody {
  ok: boolean;
  error?: "not_configured" | "list_failed";
  due: number;
  purged: number;
  /** Refused by the database's own window check (55000). */
  refused: number;
  failed: number;
}

export async function runPurgeCron(
  store: PurgeStore | null,
): Promise<{ status: number; body: PurgeRunBody }> {
  const empty = { due: 0, purged: 0, refused: 0, failed: 0 };
  if (!store) return { status: 503, body: { ok: false, error: "not_configured", ...empty } };

  const due = await store.listDueFirms();
  if (!due.ok) return { status: 500, body: { ok: false, error: "list_failed", ...empty } };

  const body: PurgeRunBody = { ok: true, ...empty, due: due.value.length };
  for (const firmId of due.value) {
    const r = await store.purgeFirm(firmId);
    if (r.ok) body.purged++;
    else if (r.code === "55000") body.refused++;
    else body.failed++;
  }
  // Counts only: the response names no firm (Vercel keeps cron responses in its logs).
  return { status: body.failed > 0 ? 500 : 200, body: { ...body, ok: body.failed === 0 } };
}
