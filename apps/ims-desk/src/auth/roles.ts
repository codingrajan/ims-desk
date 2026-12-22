// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * The role gate (05 §1): billing and firm settings — member invites, roles,
 * firm name/GSTIN — are admin-only; reconciliation work is open to every
 * member. Pure, so the gate is unit-tested; `RoleGate` (src/ui/account)
 * renders it. The database enforces the same rule on its own (0001 policies,
 * 0003 RPCs); this gate is the UI's honesty, not the boundary.
 */
import type { Role, Session } from "@/store/types";

export type RoleCheck =
  | { ok: true; session: Session }
  | { ok: false; reason: "signed_out" | "forbidden" };

const RANK: Record<Role, number> = { staff: 0, admin: 1 };

export function requireRole(required: Role, session: Session | null): RoleCheck {
  if (!session) return { ok: false, reason: "signed_out" };
  if (RANK[session.member.role] < RANK[required]) return { ok: false, reason: "forbidden" };
  return { ok: true, session };
}
