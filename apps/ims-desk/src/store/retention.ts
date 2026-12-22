// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * The retention window (05-security-privacy.md §3), as a pure function:
 * life of account, then a 90-day read-only export window after cancellation
 * — a lapsed trial counts as a cancellation (D-033) — then hard delete.
 * `now` is passed in, so the boundaries are tested on a fake clock.
 *
 * PENDING LEGAL REVIEW: the 90 days and the trial-lapse rule are the stance
 * 05 §Judgment-1 sends to the CA/legal consult. Conservative posture until
 * then: nothing is due before a full 90 days, a payment issue
 * (pending/halted) is never a cancellation, and a cancellation with no
 * recorded event time never becomes due.
 *
 * SQL twin: `retention_purge_due_at` in supabase/migrations/0005_retention.sql
 * (window start = the last applied event for cancelled/completed; the D-037
 * trial clock otherwise). Keep the two in step.
 */
import type { StoredStatus } from "@/billing/razorpay";
import { trialState } from "@/billing/trial";

/** Days of read-only export after cancellation. Pending legal review (05 §Judgment-1). */
export const RETENTION_EXPORT_WINDOW_DAYS = 90;
const DAY_MS = 86_400_000;

export type RetentionState =
  | { kind: "live" }
  | {
      kind: "export_window";
      readOnly: true;
      openedAt: Date;
      purgeDueAt: Date;
      daysLeft: number;
    }
  | { kind: "purge_due"; openedAt: Date; purgeDueAt: Date };

export function retentionWindow(input: {
  firmCreatedAt: Date;
  /** The first `export` audit event; null before any. */
  firstExportAt: Date | null;
  subscription: { status: StoredStatus; lastEventAt: string | null } | null;
  now: Date;
}): RetentionState {
  const status = input.subscription?.status;
  let openedAt: Date;

  if (
    status === "active" ||
    status === "authenticated" ||
    status === "pending" ||
    status === "halted"
  ) {
    return { kind: "live" };
  }
  if (status === "cancelled" || status === "completed") {
    const t = input.subscription?.lastEventAt
      ? Date.parse(input.subscription.lastEventAt)
      : Number.NaN;
    openedAt = Number.isFinite(t) ? new Date(t) : input.now;
  } else {
    // trialing | created | no row: the D-037 trial clock.
    const trial = trialState({
      firmCreatedAt: input.firmCreatedAt,
      firstExportAt: input.firstExportAt,
      subscription: null,
      now: input.now,
    });
    if (trial.kind !== "trial_ended") return { kind: "live" };
    openedAt = trial.endedAt;
  }

  const purgeDueAt = new Date(openedAt.getTime() + RETENTION_EXPORT_WINDOW_DAYS * DAY_MS);
  if (input.now.getTime() >= purgeDueAt.getTime()) {
    return { kind: "purge_due", openedAt, purgeDueAt };
  }
  return {
    kind: "export_window",
    readOnly: true,
    openedAt,
    purgeDueAt,
    daysLeft: Math.ceil((purgeDueAt.getTime() - input.now.getTime()) / DAY_MS),
  };
}
