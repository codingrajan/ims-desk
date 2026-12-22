// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Combines the signed-in session with `billing/trial.ts`'s pure
 * `trialState()`: the subscription record (`LocalBillingStore`), the trial
 * anchor (`trialAnchor.ts`) and the test-clock override (S16, e2e day-40
 * case). S11: `firstExportAt` is the firm's first recorded `export` audit
 * event, rolled up across its clients' stores (`gating.ts`) — D-037's
 * "free through the first completed export" now fires.
 */
"use client";

import type { SubscriptionRecord } from "@/billing/razorpay";
import { type TrialState, trialEnabled, trialState } from "@/billing/trial";
import { getTestNow, installBillingTestHooks } from "@/store/local-billing-test-hooks";
import { useSession } from "@/ui/account/useSession";
import { listClients } from "@/ui/data/clients";
import { appKv } from "@/ui/data/kv-instance";
import { localStoreFor } from "@/ui/data/store-instance";
import { useCallback, useEffect, useState } from "react";
import { firmFirstExportAt } from "./gating";
import { billingStore } from "./store";
import { getOrInitTrialAnchor } from "./trialAnchor";

export type TrialInfo =
  | { loading: true }
  | { loading: false; trial: TrialState | null; reload: () => void };

const TRIAL_ON = trialEnabled(process.env.NEXT_PUBLIC_IMS_TRIAL);

/** null when signed out or when the trial is switched off — there is nothing to show or lock. */
export function useTrial(): TrialInfo {
  const session = useSession();
  const [trial, setTrial] = useState<TrialState | null | undefined>(undefined);
  const [gen, setGen] = useState(0);
  const reload = useCallback(() => setGen((n) => n + 1), []);

  useEffect(() => {
    installBillingTestHooks(billingStore());
  }, []);

  const currentSession = session.loading ? null : session.session;

  // `gen` is not read in the effect body; bumping it is `reload()`'s only
  // job — it exists purely to re-run this effect on demand.
  // biome-ignore lint/correctness/useExhaustiveDependencies: gen retriggers the re-read on demand
  useEffect(() => {
    if (!currentSession) {
      if (!session.loading) setTrial(null);
      return;
    }
    const firmId = currentSession.firm.id;
    let cancelled = false;
    (async () => {
      const [anchor, sub, firstExport] = await Promise.all([
        getOrInitTrialAnchor(appKv(), firmId),
        billingStore().getSubscription(firmId),
        listClients(appKv()).then((clients) =>
          firmFirstExportAt(
            clients.map((c) => c.id),
            (id) => localStoreFor(id).listExportEvents(),
          ),
        ),
      ]);
      if (cancelled) return;
      setTrial(
        trialState({
          firmCreatedAt: anchor,
          firstExportAt: firstExport,
          subscription: (sub as SubscriptionRecord | null) && { status: sub!.status },
          now: getTestNow() ?? new Date(),
        }),
      );
    })();
    return () => {
      cancelled = true;
    };
  }, [session.loading, currentSession, gen]);

  if (!TRIAL_ON) return { loading: false, trial: null, reload };
  if (session.loading || trial === undefined) return { loading: true };
  return { loading: false, trial, reload };
}
