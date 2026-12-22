// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * The browser-side `BillingStore` the billing screen and the trial banner
 * read/write (S16). Local mode only (D-052: no Supabase keys in this repo);
 * a Supabase-backed billing screen would read `subscriptions` directly
 * (select-only for `authenticated`, 05 §2) rather than go through this seam,
 * which S15 scoped to the webhook route's service-role writes. Kept over the
 * same app-level KV `auth/store.ts` and `ui/data/clients.ts` already share
 * (firms, clients, mapping presets) — subscriptions are one more app-level
 * record `Store` (types.ts) does not model.
 */
import { LocalBillingStore } from "@/store/billing";
import { appKv } from "@/ui/data/kv-instance";

let instance: LocalBillingStore | null = null;

export function billingStore(): LocalBillingStore {
  instance ??= new LocalBillingStore(appKv());
  return instance;
}
