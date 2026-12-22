// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * S11 trial wiring (S16 open items, D-037). Two pieces:
 *   - `firmFirstExportAt`: the firm's first `export` audit event, read
 *     through each client's `Store` (M1's kernel store is tenant-scoped per
 *     client, so the firm-wide roll-up is the earliest across them) and
 *     reduced by billing/trial.ts's own `firstExportAt`.
 *   - `worklistReadOnlyReason`: an expired, unsubscribed trial makes the
 *     worklist read-only with the reason shown; nothing else is gated —
 *     import, history and export stay available (never lock a CA out of
 *     their own data).
 */
import { type TrialState, firstExportAt } from "@/billing/trial";
import type { AuditEventRow } from "@/kernel/audit";

export async function firmFirstExportAt(
  clientIds: ReadonlyArray<string>,
  listExportEvents: (clientId: string) => Promise<AuditEventRow[]>,
): Promise<Date | null> {
  const all = await Promise.all(clientIds.map((id) => listExportEvents(id)));
  return firstExportAt(all.flat());
}

const fmt = (d: Date) =>
  d.toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "Asia/Kolkata",
  });

export function worklistReadOnlyReason(trial: TrialState | null): string | null {
  if (trial?.kind !== "trial_ended") return null;
  return trial.reason === "first_export"
    ? `Your free trial ended when your first export was recorded on ${fmt(trial.endedAt)}. Subscribe to keep deciding documents.`
    : `Your 45-day free trial ended on ${fmt(trial.endedAt)}. Subscribe to keep deciding documents.`;
}
