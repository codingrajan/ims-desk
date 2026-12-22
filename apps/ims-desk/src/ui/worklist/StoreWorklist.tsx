// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * The worklist's data wiring (S8b, D-055): the reconciliation comes from
 * `Store.getWorklist` — the rows the import screen persisted, run through
 * the unmodified engine — never from the fixture files. `?synthetic=N` (the
 * S8 timing harness) bypasses the store in `WorklistScreen` itself.
 */
"use client";

import type { Reconciliation } from "@/engine/types";
import { worklistReadOnlyReason } from "@/ui/billing/gating";
import { useTrial } from "@/ui/billing/useTrial";
import type { Client } from "@/ui/data/clients";
import { useWorklist } from "@/ui/data/use-worklist";
import { WorklistScreen } from "./WorklistScreen";
import type { TabKey } from "./model";

const EMPTY: Reconciliation = { results: [], excluded: [] };

export function StoreWorklist({
  client,
  periodLabel,
  syntheticCount,
  initialTab,
}: {
  client: Client;
  periodLabel: string;
  syntheticCount?: number;
  initialTab?: TabKey;
}) {
  const worklist = useWorklist(client.id);
  // S11 (D-037): an expired, unsubscribed trial → read-only, reason shown.
  const trial = useTrial();
  const readOnlyReason = trial.loading ? null : worklistReadOnlyReason(trial.trial);
  if (syntheticCount) {
    return (
      <WorklistScreen
        client={client}
        periodLabel={periodLabel}
        reconciliation={EMPTY}
        syntheticCount={syntheticCount}
        initialTab={initialTab}
      />
    );
  }
  if (!worklist) {
    return (
      <main style={{ padding: "24px" }}>
        <p>Loading&hellip;</p>
      </main>
    );
  }
  return (
    <WorklistScreen
      client={client}
      periodLabel={periodLabel}
      reconciliation={worklist.reconciliation}
      docIds={worklist.docIds}
      readOnlyReason={readOnlyReason}
      initialTab={initialTab}
    />
  );
}
