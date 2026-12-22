// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * `/api/health` — pure logic (04-architecture.md §"Route handlers", 06-ops-runbook.md §4).
 *
 * DB ping and cron-heartbeat read go through `HealthDeps` so this module has no network
 * calls of its own and every branch is unit-testable with a fake clock (D-052: no network
 * in any test). `deps.ts` supplies the real implementation; it is compiled but never
 * exercised against a live Supabase project in CI (no keys — D-052 §0).
 *
 * Local mode (Supabase env absent, D-051's LocalStore path): db reports "not-configured"
 * and is treated as healthy — there is no database to be down. Cron heartbeat has the
 * same reading: no cron runs in local mode, so a missing heartbeat is not staleness,
 * it's the expected state. This mirrors the "not configured" honesty pattern the other
 * S12-era external integrations use (D-052).
 */

export type DbStatus = "ok" | "not-configured" | "error";

export interface HealthBody {
  db: DbStatus;
  cron: {
    /** ISO timestamp of the last recorded cron heartbeat, or null if none yet. */
    lastAt: string | null;
    /** Age of that heartbeat in hours, or null if there is no heartbeat to age. */
    ageHours: number | null;
    stale: boolean;
  };
}

export interface HealthResult {
  status: 200 | 503;
  body: HealthBody;
}

export interface HealthDeps {
  now(): Date;
  /** True when Supabase env is present — mirrors the other D-052 "not configured" seams. */
  supabaseConfigured(): boolean;
  /** Only called when `supabaseConfigured()` is true. Resolves false on any ping failure. */
  pingDb(): Promise<boolean>;
  /** Only called when `supabaseConfigured()` is true. Null when no heartbeat row exists yet. */
  lastCronAt(): Promise<Date | null>;
}

/** 06-ops-runbook.md §4: 503 if the last cron stamp is older than 26h. */
const STALE_HOURS = 26;

export async function checkHealth(deps: HealthDeps): Promise<HealthResult> {
  const now = deps.now();
  const configured = deps.supabaseConfigured();

  const db: DbStatus = configured ? ((await deps.pingDb()) ? "ok" : "error") : "not-configured";

  const lastAt = configured ? await deps.lastCronAt() : null;
  const ageHours = lastAt ? (now.getTime() - lastAt.getTime()) / 3_600_000 : null;
  // No heartbeat yet reads as "not stale" (see file header) — only an aged one is stale.
  const stale = ageHours !== null && ageHours > STALE_HOURS;

  const healthy = db !== "error" && !stale;

  return {
    status: healthy ? 200 : 503,
    body: {
      db,
      cron: {
        lastAt: lastAt ? lastAt.toISOString() : null,
        ageHours,
        stale,
      },
    },
  };
}
