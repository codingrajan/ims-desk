// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * The deemed cron's logic (S11, 04 §5), kept out of `route.ts` so it runs
 * under Vitest on a fake clock and a `memoryKV()`. For every client-period it
 * reads the stored documents through the `Store`, asks the pure
 * `applyDeemed` (engine/deemed.ts) which are due, and applies them through
 * `Store.deemDocuments` — the kernel's `deem()` re-checks each one.
 */
import { type DeemCandidate, applyDeemed } from "@/engine/deemed";
import type { Client, Store } from "@/store/types";

export interface DeemedRunDeps {
  now: Date;
  clients: ReadonlyArray<Client>;
  /** The tax periods ("YYYY-MM") to sweep for a client. */
  periodsFor: (client: Client) => ReadonlyArray<string>;
  storeFor: (client: Client) => Store;
}

export interface DeemedRunResult {
  deemed: number;
  refused: number;
  notDue: number;
  periods: number;
}

export async function runDeemedCron(deps: DeemedRunDeps): Promise<DeemedRunResult> {
  const out: DeemedRunResult = { deemed: 0, refused: 0, notDue: 0, periods: 0 };
  for (const client of deps.clients) {
    const stateCode = client.stateCode ?? client.gstin?.slice(0, 2) ?? null;
    const clocks = stateCode ? { [client.id]: { qrmp: client.qrmp, stateCode } } : {};
    const store = deps.storeFor(client);
    for (const taxPeriod of deps.periodsFor(client)) {
      out.periods++;
      const docs = await store.listPeriodDocuments(client.id, taxPeriod);
      const candidates: DeemCandidate[] = docs.map(({ side, doc }) => ({
        id: doc.id,
        clientId: client.id,
        taxPeriod,
        side,
        state: doc.state,
        classification: doc.classification,
        inImsUnfiled: doc.inImsUnfiled,
      }));
      const plan = applyDeemed(deps.now, candidates, clocks);
      out.notDue += plan.skipped.notDue;
      if (plan.deem.length === 0) continue;
      const results = await store.deemDocuments(plan.deem.map((d) => d.id));
      for (const r of results) {
        if (r.result.ok) out.deemed++;
        else out.refused++;
      }
    }
  }
  return out;
}
