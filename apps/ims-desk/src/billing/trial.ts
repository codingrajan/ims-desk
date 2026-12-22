// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * The cycle-anchored trial (D-037): free through the firm's first completed
 * export, or 45 days from sign-up, whichever comes first. No card up front.
 *
 * Pure: every input is passed in, `now` included, so the boundary days are
 * tested on a fake clock. Readings of the rule taken here (S15 report):
 *   - "through the first completed export": the export itself is inside the
 *     trial; the trial has ended from the instant it is recorded.
 *   - "45 days": 45 × 24h from `firms.created_at`; ended at exactly that
 *     instant. `daysLeft` rounds up, so the last day reads 1, never 0.
 *   - A subscription that is `active`/`authenticated` overrides the clock;
 *     `pending`/`halted` is a payment issue; `created`, `cancelled` and
 *     `completed` fall back to the trial clock (starting checkout and
 *     abandoning it neither shortens nor extends the trial).
 */
import type { StoredStatus } from "./razorpay";

export const TRIAL_DAYS = 45;

/** The trial and its worklist lock are off unless a deployment sets NEXT_PUBLIC_IMS_TRIAL=1 at build time. */
export function trialEnabled(flag: string | undefined): boolean {
  return flag === "1";
}

const DAY_MS = 86_400_000;

export type TrialState =
  | { kind: "trial"; endsAt: Date; daysLeft: number }
  | { kind: "trial_ended"; endedAt: Date; reason: "first_export" | "45_days" }
  | { kind: "subscribed"; status: "active" | "authenticated" }
  | { kind: "payment_issue"; status: "pending" | "halted" };

export function trialState(input: {
  firmCreatedAt: Date;
  /** The first `export` audit event (written by `record_export`); null before any. */
  firstExportAt: Date | null;
  subscription: { status: StoredStatus } | null;
  now: Date;
}): TrialState {
  const status = input.subscription?.status;
  if (status === "active" || status === "authenticated") return { kind: "subscribed", status };
  if (status === "pending" || status === "halted") return { kind: "payment_issue", status };

  const dayLimit = new Date(input.firmCreatedAt.getTime() + TRIAL_DAYS * DAY_MS);
  const exp = input.firstExportAt;
  const byExport = exp !== null && exp.getTime() <= dayLimit.getTime();
  const endsAt = byExport && exp ? exp : dayLimit;

  if (input.now.getTime() >= endsAt.getTime()) {
    return { kind: "trial_ended", endedAt: endsAt, reason: byExport ? "first_export" : "45_days" };
  }
  // Before the export happens it is unknown, so the only date to show is day 45.
  return {
    kind: "trial",
    endsAt: dayLimit,
    daysLeft: Math.ceil((dayLimit.getTime() - input.now.getTime()) / DAY_MS),
  };
}

/** The earliest `export` audit event's time, or null. */
export function firstExportAt(
  events: ReadonlyArray<{ action: string; created_at: string }>,
): Date | null {
  let first: number | null = null;
  for (const e of events) {
    if (e.action !== "export") continue;
    const t = Date.parse(e.created_at);
    if (Number.isFinite(t) && (first === null || t < first)) first = t;
  }
  return first === null ? null : new Date(first);
}
