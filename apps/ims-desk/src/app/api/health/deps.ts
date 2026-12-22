// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Default `HealthDeps` (check.ts) — the real, network-reaching implementation `route.ts`
 * wires up. Untested live (no keys, D-052 §0): every branch this file has is exercised in
 * check.test.ts against a fake `HealthDeps`, and deps.test.ts against a stubbed `fetch`.
 * Plain `fetch` against PostgREST, no new dependency.
 *
 * ANON KEY ONLY (S18b item 4, role-6 finding 5a). `/api/health` is public and
 * unauthenticated, so it must not hold the service-role key (05 §6: that key is for
 * `/api/cron/*` and the webhook route only; 05 §8: "No service-role key in any app-server
 * code path that handles user requests"). It calls `health_heartbeat()` (migration 0006):
 * a security-definer function granted to `anon` alone that returns one timestamp — the
 * newest `clocks.fired_at` across every firm — and no tenant, row or payload. A successful
 * call is also the database ping.
 */
import type { HealthDeps } from "./check";

const HEARTBEAT_RPC = "rest/v1/rpc/health_heartbeat";

function supabaseUrl(): string | null {
  return process.env.NEXT_PUBLIC_SUPABASE_URL || null;
}

function anonKey(): string | null {
  return process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || null;
}

/** One call: `{ firedAt }`, or null when the call failed or the env is absent. */
async function heartbeat(): Promise<{ firedAt: string | null } | null> {
  const url = supabaseUrl();
  const key = anonKey();
  if (!url || !key) return null;
  try {
    const res = await fetch(`${url}/${HEARTBEAT_RPC}`, {
      method: "POST",
      headers: { apikey: key, Authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: "{}",
      cache: "no-store",
    });
    if (!res.ok) return null;
    const firedAt = (await res.json()) as string | null;
    return { firedAt: typeof firedAt === "string" ? firedAt : null };
  } catch {
    return null;
  }
}

export const healthDeps: HealthDeps = {
  now: () => new Date(),

  supabaseConfigured: () => Boolean(supabaseUrl() && anonKey()),

  async pingDb() {
    return (await heartbeat()) !== null;
  },

  async lastCronAt() {
    const hb = await heartbeat();
    return hb?.firedAt ? new Date(hb.firedAt) : null;
  },
};
