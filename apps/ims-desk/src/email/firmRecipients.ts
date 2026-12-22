// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Firm T-3 digest recipients (controller ruling, post-S12 merge): the
 * firm's own admin members, read through `Store.listMembers()` — not
 * `DIGEST_RECIPIENTS`, which is now the builder's own address only (the
 * builder is not a firm member).
 *
 * Stated gap ("if the Store lacks what you need, use listMembers and say
 * so"): `LocalStore.listMembers()` (src/store/local.ts) refuses with
 * `forbidden` unless a session is already signed in — it reads `me` off
 * `SESSION_KEY`, a browser-only assumption (05 §1's local-mode design). A
 * server cron process has no signed-in session, so under local-mode Store
 * this always refuses today; the digest then sends to nobody and logs why,
 * the same honest "nothing to send" path as a missing env var. Fixing this
 * needs either a service-role/tenant-scoped read on `SupabaseStore` (real
 * accounts, S12 keys) or a session-less `listMembers(firmId)` overload on
 * `Store` — both are `src/store/` changes, out of this session's touch list.
 */
import type { AccountResult, Member } from "@/store/types";

export type ListMembersFn = () => Promise<AccountResult<Member[]>>;

export interface FirmRecipientsResult {
  ok: boolean;
  emails: string[];
  reason?: string;
}

export async function firmAdminRecipients(
  listMembers: ListMembersFn,
): Promise<FirmRecipientsResult> {
  const result = await listMembers();
  if (!result.ok) {
    return {
      ok: false,
      emails: [],
      reason: `Store.listMembers() refused: ${result.code} — ${result.message}`,
    };
  }
  const emails = result.value
    .filter((m): m is Member & { email: string } => m.role === "admin" && !!m.email)
    .map((m) => m.email);
  if (emails.length === 0) {
    return { ok: false, emails: [], reason: "no admin member has an email on file" };
  }
  return { ok: true, emails };
}
