// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Browser hooks over `Store.getWorklist` (S8b, D-055) — the one read path the
 * worklist, dashboard and chase screens share. `undefined` while loading.
 */
import type { Worklist } from "@/store/documents";
import { flushPendingWrites } from "@/ui/worklist/pending-writes";
import { useEffect, useState } from "react";
import { DEFAULT_PERIOD_ID } from "./clients";
import { localStoreFor } from "./store-instance";

/** Reads after every in-flight worklist write has landed (S11b), so no screen shows a stale decision. */
export async function loadWorklist(
  clientId: string,
  periodId = DEFAULT_PERIOD_ID,
): Promise<Worklist> {
  await flushPendingWrites();
  return localStoreFor(clientId).getWorklist(clientId, periodId);
}

export function useWorklists(
  clientIds: readonly string[],
  periodId = DEFAULT_PERIOD_ID,
): Record<string, Worklist> | undefined {
  const [worklists, setWorklists] = useState<Record<string, Worklist> | undefined>(undefined);
  const key = clientIds.join("|");

  useEffect(() => {
    let cancelled = false;
    const ids = key.split("|").filter(Boolean);
    // S19b: `clientIds` can now change after mount (StoreDashboard's own
    // client list loads before its worklists do) — reset to "loading" for
    // the new id set instead of returning the previous set's stale value
    // while the new fetch is in flight.
    setWorklists(undefined);
    Promise.all(ids.map((id) => loadWorklist(id, periodId))).then((all) => {
      if (!cancelled) setWorklists(Object.fromEntries(ids.map((id, i) => [id, all[i]])));
    });
    return () => {
      cancelled = true;
    };
  }, [key, periodId]);

  return worklists;
}

export function useWorklist(clientId: string, periodId = DEFAULT_PERIOD_ID): Worklist | undefined {
  return useWorklists([clientId], periodId)?.[clientId];
}
