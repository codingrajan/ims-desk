// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Deemed transitions (04 §5: "for periods past 2B-generation date: bulk
 * 'deem' transitions (actor system:deemed) — date from period.clock,
 * QRMP-aware (D-021)"). Pure: `now`, the documents and each client's rhythm
 * in; the plan out. The Store applies it through the kernel's `deem()`,
 * which re-checks every gate (app/api/cron/deemed/run.ts).
 *
 * Readings taken here (S11 report):
 *   - Due from 00:00 IST on the 2B-generation date `computeClock` gives for
 *     the client's own rhythm (monthly: the 14th of the next month; QRMP:
 *     the quarter's 14th).
 *   - Only `open` is deemed. A pended record is not deemed: IMS carries it
 *     forward, and the credit-note one-period limit is the kernel's gate,
 *     not the clock's. Decided records are terminal (D-031).
 *   - Only IMS-side documents: a books row has nothing for GSTN to deem.
 *   - A record saved but not filed by the supplier (D-043) is not in 2B, so
 *     GSTN does not deem it; it stays open for chase (D-050's conservative
 *     posture — never lock a record the portal has not locked).
 *   - A client with no rhythm on record is skipped, never guessed.
 */
import type { DocState } from "@/kernel/machine";
import { computeClock } from "./clock";
import type { Classification } from "./types";

export interface DeemCandidate {
  id: string;
  clientId: string;
  /** "YYYY-MM". */
  taxPeriod: string;
  side: "books" | "ims";
  state: DocState;
  classification: Classification | null;
  inImsUnfiled: boolean;
}

/** A client's own filing rhythm (store `Client.qrmp` / `stateCode`). */
export interface RhythmClock {
  qrmp: boolean;
  stateCode: string;
}

export interface DeemPlan {
  deem: Array<{ id: string; gen2bDate: string }>;
  skipped: {
    books: number;
    notOpen: number;
    excluded: number;
    unfiled: number;
    noClock: number;
    notDue: number;
  };
}

const IST_OFFSET_MS = 330 * 60 * 1000;

/** The IST calendar date of an instant, yyyy-mm-dd. */
export function istDate(now: Date): string {
  return new Date(now.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

export function applyDeemed(
  now: Date,
  documents: ReadonlyArray<DeemCandidate>,
  clocks: Readonly<Record<string, RhythmClock | undefined>>,
): DeemPlan {
  const today = istDate(now);
  const plan: DeemPlan = {
    deem: [],
    skipped: { books: 0, notOpen: 0, excluded: 0, unfiled: 0, noClock: 0, notDue: 0 },
  };
  for (const d of documents) {
    if (d.side !== "ims") {
      plan.skipped.books++;
      continue;
    }
    if (d.state !== "open") {
      plan.skipped.notOpen++;
      continue;
    }
    if (d.classification?.startsWith("excluded_")) {
      plan.skipped.excluded++;
      continue;
    }
    if (d.inImsUnfiled) {
      plan.skipped.unfiled++;
      continue;
    }
    const rhythm = clocks[d.clientId];
    if (!rhythm) {
      plan.skipped.noClock++;
      continue;
    }
    const { gen2bDate } = computeClock({ taxPeriod: d.taxPeriod, ...rhythm }, now);
    if (today < gen2bDate) {
      plan.skipped.notDue++;
      continue;
    }
    plan.deem.push({ id: d.id, gen2bDate });
  }
  return plan;
}
