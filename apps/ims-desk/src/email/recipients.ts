// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Recipient resolution for the **builder** weekly digest only (controller
 * ruling, post-S12 merge): the builder is not a firm member, so there is no
 * `Store` row for their address — one configured recipient list from the
 * environment is the honest answer here, not a stopgap. The firm T-3
 * digest's recipients now come from `Store.listMembers()` instead
 * (`firmRecipients.ts`), since S12 added real firm/member records.
 */
export function digestRecipients(
  env: Record<string, string | undefined> = process.env,
): string[] | null {
  const raw = env.DIGEST_RECIPIENTS;
  if (!raw) return null;
  const list = raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return list.length > 0 ? list : null;
}
