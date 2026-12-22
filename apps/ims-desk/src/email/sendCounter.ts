// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * The T4 tripwire (DECISIONS.md D-043: "60 sends/day observed is a spend
 * escalation") as a hard refusal, not just a watermark: the 61st `sendEmail`
 * call on a calendar IST day is refused before it reaches Resend. Backed by
 * the same `KV` seam the rest of the app uses (D-051) so it is swappable and
 * testable with `memoryKV()` — no network, no real persistence claimed here
 * (a KV instance is per-process; see `route.ts` for the caveat this leaves
 * open in a serverless deployment, S22/keys-row territory).
 */
import type { KV } from "@/store/kv";
import { istDateKey } from "./ist";

export const DAILY_SEND_CAP = 60;

export interface SendCounter {
  /** Increments today's (IST) count; refuses once the cap is already hit. */
  increment(now: Date): Promise<{ ok: true; count: number } | { ok: false; count: number }>;
  /** Read-only: today's count so far, for the builder digest. */
  countFor(now: Date): Promise<number>;
}

function keyFor(now: Date): string {
  return `email-send-count:${istDateKey(now)}`;
}

export function makeSendCounter(kv: KV, cap: number = DAILY_SEND_CAP): SendCounter {
  return {
    async increment(now: Date) {
      const key = keyFor(now);
      const count = (await kv.get<number>(key)) ?? 0;
      if (count >= cap) return { ok: false, count };
      const next = count + 1;
      await kv.set(key, next);
      return { ok: true, count: next };
    },
    async countFor(now: Date) {
      return (await kv.get<number>(keyFor(now))) ?? 0;
    },
  };
}
