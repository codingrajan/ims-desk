// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Kernel audit events — extracted to `packages/kernel-approvals` at K1
 * (docs/shared/kernel/packets/K1.md). This file is a re-export shim so
 * ims-desk's `@/kernel/audit` imports and tests stay unchanged.
 */
export {
  type Actor,
  type ActorKind,
  type AuditEventDraft,
  type AuditEventRow,
  type Json,
  buildAuditEvent,
  canonicalString,
  inetText,
  jsonbText,
  sealEvent,
  sha256Hex,
} from "@newideas/kernel-approvals";
export {
  type ChainProblem,
  type ChainVerdict,
  verifyChain,
} from "@newideas/kernel-approvals/export";
