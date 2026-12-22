// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * D-037's trial clock needs `firms.created_at`, which `Firm` (store/types.ts)
 * does not carry yet — no session line names that as this session's touch
 * list, and the accounts schema/interface is out of scope here (S16 packet
 * touches `ui/billing` + `app/**` only). The honest, additive stand-in: the
 * first time this firm's trial is read, its instant is recorded once under
 * its own namespaced key in the same app KV `auth/store.ts` already uses for
 * firm/member records; every later read returns that same instant. A real
 * `firms.created_at` (accounts follow-on) replaces this outright — this file
 * disappears, callers change one import.
 */
import type { KV } from "@/store/kv";

const anchorKey = (firmId: string) => `bill:trial-anchor:${firmId}`;

export async function getOrInitTrialAnchor(kv: KV, firmId: string): Promise<Date> {
  const existing = await kv.get<string>(anchorKey(firmId));
  if (existing) return new Date(existing);
  const now = new Date();
  await kv.set(anchorKey(firmId), now.toISOString());
  return now;
}
