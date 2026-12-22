// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * The one self-owned number the builder digest's "cron-run count (expected
 * vs actual)" field (06-ops-runbook.md §4) can report honestly: how many of
 * *this session's own* cron routes actually ran today, against how many were
 * scheduled to. Everything else that field could mean (other products' crons,
 * a missed invocation Vercel itself never called) is out of reach without a
 * real monitoring integration (S22) — not invented here.
 */
import type { KV } from "@/store/kv";
import { istDateKey } from "./ist";

export type CronJobName = "digest" | "builder-digest";

const ALL_JOBS: readonly CronJobName[] = ["digest", "builder-digest"];

function keyFor(now: Date): string {
  return `cron-runs:${istDateKey(now)}`;
}

/** Marks `job` as having run today (IST); idempotent (a `Set`, not a counter). */
export async function recordCronRun(kv: KV, job: CronJobName, now: Date): Promise<void> {
  const key = keyFor(now);
  const seen = (await kv.get<CronJobName[]>(key)) ?? [];
  if (!seen.includes(job)) await kv.set(key, [...seen, job]);
}

/** `digest` runs daily; `builder-digest` runs Mondays only (vercel.json). */
export function expectedCronRunsForDay(now: Date): number {
  const istDay = new Date(now.getTime() + (5 * 60 + 30) * 60_000).getUTCDay(); // 0=Sun..1=Mon
  return 1 + (istDay === 1 ? 1 : 0);
}

export async function actualCronRunsForDay(kv: KV, now: Date): Promise<number> {
  const seen = (await kv.get<CronJobName[]>(keyFor(now))) ?? [];
  return seen.filter((j) => ALL_JOBS.includes(j)).length;
}
