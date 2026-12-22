// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Supabase Auth, server side (RSC / route handlers): the same cookie session
 * `supabase-browser.ts` writes, read through `next/headers`. Null in local
 * mode. Never the service role — that key stays in /api/cron/* and the
 * billing webhook (05 §6). Compiled, UNTESTED LIVE until keys row 1.
 */
import { createServerClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { readAuthConfig } from "./config";

export async function supabaseServer(): Promise<SupabaseClient | null> {
  const cfg = readAuthConfig();
  if (cfg.mode !== "supabase") return null;
  const jar = await cookies();
  return createServerClient(cfg.url, cfg.anonKey, {
    cookies: {
      getAll: () => jar.getAll(),
      setAll: (toSet) => {
        try {
          for (const { name, value, options } of toSet) jar.set(name, value, options);
        } catch {
          // Called from a Server Component, where cookies are read-only; the
          // browser client refreshes the session instead.
        }
      },
    },
  });
}
