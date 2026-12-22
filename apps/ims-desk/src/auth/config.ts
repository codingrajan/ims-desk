// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Which auth the app runs on (S12, D-052). Supabase Auth only when both
 * public keys are set; otherwise `local` — a password-less profile in this
 * browser, nothing sent anywhere. The keys are never set in this repo (keys
 * row 1), so every build here is local.
 *
 * `process.env.NEXT_PUBLIC_*` must be written out literally for Next to
 * inline it into the client bundle.
 */
export type AuthConfig = { mode: "local" } | { mode: "supabase"; url: string; anonKey: string };

export function readAuthConfig(
  env: { url: string | undefined; anonKey: string | undefined } = {
    url: process.env.NEXT_PUBLIC_SUPABASE_URL,
    anonKey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  },
): AuthConfig {
  const url = env.url?.trim();
  const anonKey = env.anonKey?.trim();
  return url && anonKey ? { mode: "supabase", url, anonKey } : { mode: "local" };
}

export const authMode: AuthConfig["mode"] = readAuthConfig().mode;

export const LOCAL_MODE_LABEL = "Local mode — nothing leaves this browser";
