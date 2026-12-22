// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * The ONE place a service-role Supabase client is constructed (05 §6: the
 * service-role key is used only in `app/api/**` route handlers — never in an
 * RSC, a client component, or `src/store/`, which receives the client
 * already built). `serviceClient.test.ts` enforces that by walking `src/`.
 *
 * `null` when `NEXT_PUBLIC_SUPABASE_URL` or `SUPABASE_SERVICE_ROLE_KEY` is
 * missing (D-052: always, in this repo) — callers answer 503 not configured.
 */
import { type ServiceSupabaseLike, SupabaseServiceStore } from "@/store/supabase-service";
import { type SupabaseClient, createClient } from "@supabase/supabase-js";

export function serviceRoleClient(
  env: Record<string, string | undefined> = process.env,
): SupabaseClient | null {
  const url = env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const key = env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

/** The service-role store for server crons, or null when not configured. */
export function serviceStore(
  env: Record<string, string | undefined> = process.env,
): SupabaseServiceStore | null {
  const client = serviceRoleClient(env);
  return client ? new SupabaseServiceStore(client as unknown as ServiceSupabaseLike) : null;
}
