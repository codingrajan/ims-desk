// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * One client-resolution path (S19b, D-059): every client screen resolves
 * its client through the Store's `ClientStore` (S14, `store/types.ts`) —
 * never the compile-time `FIXTURE_CLIENTS` array. `undefined` while
 * loading; `null` once loaded if no client with this id exists — an
 * unknown id renders a not-found state, never a crash or a fixture
 * fallback.
 *
 * Local mode only: `FIXTURE_CLIENTS` is seeded into the same KV/`CLIENTS_KEY`
 * `LocalStore`'s `ClientStore` reads (`ui/data/clients.ts`'s
 * `seedClientsIfEmpty`), the first time any client screen loads — same as
 * today, just triggered here so every screen sees it, not only
 * import/onboarding. `seedClientsIfEmpty` never overwrites a client already
 * on file (a CA's own, or already-seeded fixtures).
 */
"use client";

import { accountStore } from "@/auth/store";
import { supabaseBrowser } from "@/auth/supabase-browser";
import type { Client } from "@/store/types";
import { useEffect, useState } from "react";
import { seedClientsIfEmpty } from "./clients";
import { appKv } from "./kv-instance";

export function useClients(): Client[] | undefined {
  const [clients, setClients] = useState<Client[] | undefined>(undefined);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (!supabaseBrowser()) await seedClientsIfEmpty(appKv());
      const r = await accountStore().listClients();
      if (!cancelled) setClients(r.ok ? r.value : []);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  return clients;
}

/** `undefined` while loading, `null` if `clientId` matches no client on file. */
export function useClient(clientId: string): Client | null | undefined {
  const clients = useClients();
  if (clients === undefined) return undefined;
  return clients.find((c) => c.id === clientId) ?? null;
}
