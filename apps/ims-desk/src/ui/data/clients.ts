// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * DEMO firm + fixture clients (S7 packet point 1: "Seed a DEMO firm + three
 * fixture clients into LocalStore on first load"). `Store` has no firm/client
 * concept (it is the kernel documents/audit seam, D-051) — these are
 * app-level records kept in the sibling `app` KV object store
 * (kv-instance.ts), seeded once and read by the AppShell / import screen.
 *
 * "shakti" is the only client wired to real fixture files
 * (fixtures/ims-desk/registers|portal) — its GSTIN and period match those
 * files exactly. The other two are named per the 01-dashboard.html mockup
 * comment ("Vasant · Ganpati · Shakti · Arora · Nandini · Ratanlal") to keep
 * the client switcher non-trivial; their GSTINs are still real
 * checksum-valid values (withCheckDigit), just not backed by fixture files.
 */
import { withCheckDigit } from "@/engine/gstin";
import type { KV } from "@/store/kv";
import type { Client } from "@/store/types";

export const DEMO_FIRM_ID = "mehra-associates";
export const DEMO_FIRM_NAME = "Mehra & Associates";
export const DEFAULT_PERIOD_ID = "2026-08";
export const DEFAULT_PERIOD_LABEL = "Aug 2026";

// `Client` (id, firmId, name, gstin, qrmp, stateCode) is now the Store's own
// shape (S14, `store/types.ts`) — one type, not a fork. `qrmp`/`stateCode`
// replace S10's `clientRhythm.ts` override map: the clock reads them
// straight off the record.
export type { Client };

export const FIXTURE_CLIENTS: Client[] = [
  {
    id: "shakti",
    firmId: DEMO_FIRM_ID,
    name: "Shakti Polymers Pvt Ltd",
    gstin: "07AABCS1234F1ZT",
    qrmp: false,
    stateCode: "07",
  },
  {
    id: "vasant",
    firmId: DEMO_FIRM_ID,
    name: "Vasant Traders",
    gstin: withCheckDigit("27", "AAVPT4521Q", "1"),
    qrmp: true,
    stateCode: "27",
  },
  {
    id: "ganpati",
    firmId: DEMO_FIRM_ID,
    name: "Ganpati Industries",
    gstin: withCheckDigit("24", "AAGPI9087R", "1"),
    qrmp: false,
    stateCode: "24",
  },
];

const CLIENTS_KEY = "clients";
const SEEDED_KEY = "seeded";

/**
 * Idempotent: seeds once, a no-op on every later load. S19b (D-059): now
 * called from every client screen (`ui/data/use-client.ts`), not only
 * import/onboarding, so the guard checks `CLIENTS_KEY` itself rather than
 * the separate `SEEDED_KEY` flag — a client already written straight to
 * `CLIENTS_KEY` (`LocalStore.createClient`, which never touches
 * `SEEDED_KEY`) is left alone instead of being overwritten with
 * `FIXTURE_CLIENTS` the next time a fixture-seeding screen loads.
 */
export async function seedClientsIfEmpty(kv: KV): Promise<Client[]> {
  const existing = await kv.get<Client[]>(CLIENTS_KEY);
  if (existing) return existing;
  await kv.setMany([
    [CLIENTS_KEY, FIXTURE_CLIENTS],
    [SEEDED_KEY, true],
  ]);
  return FIXTURE_CLIENTS;
}

export async function listClients(kv: KV): Promise<Client[]> {
  return seedClientsIfEmpty(kv);
}

export async function getClient(kv: KV, clientId: string): Promise<Client | null> {
  const clients = await listClients(kv);
  return clients.find((c) => c.id === clientId) ?? null;
}
