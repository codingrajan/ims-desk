// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Supabase Auth, browser side (05 §1: `@supabase/ssr`, httpOnly cookie
 * session, refresh handled by the library). Returns null in local mode, so
 * nothing constructs a client — or opens a connection — without keys.
 * Compiled, UNTESTED LIVE until keys row 1.
 */
import { createBrowserClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";
import { readAuthConfig } from "./config";

let client: SupabaseClient | null = null;

export function supabaseBrowser(): SupabaseClient | null {
  const cfg = readAuthConfig();
  if (cfg.mode !== "supabase") return null;
  client ??= createBrowserClient(cfg.url, cfg.anonKey);
  return client;
}
