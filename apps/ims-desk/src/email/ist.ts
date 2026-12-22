// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * IST is a fixed UTC+5:30 offset — no DST, so no `Intl`/tz-database call is
 * needed (04-architecture.md's deemed cron, 06-ops-runbook.md's IST windows).
 * Kept tiny and pure so cron-boundary tests can drive it with a fake `now`.
 */
const IST_OFFSET_MINUTES = 5 * 60 + 30;

/** `now` shifted so its UTC getters read as IST wall-clock fields. */
function toIstFields(now: Date): Date {
  return new Date(now.getTime() + IST_OFFSET_MINUTES * 60_000);
}

/** IST calendar date as `YYYY-MM-DD` — the day key every per-day counter uses. */
export function istDateKey(now: Date): string {
  const ist = toIstFields(now);
  const y = ist.getUTCFullYear();
  const m = String(ist.getUTCMonth() + 1).padStart(2, "0");
  const d = String(ist.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** IST hour-of-day (0-23), for window checks. */
export function istHour(now: Date): number {
  return toIstFields(now).getUTCHours();
}
