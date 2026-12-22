// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * S19b (D-059): `seedClientsIfEmpty` is now called from every client screen
 * (`use-client.ts`), not only import/onboarding — so its guard must survive
 * a client a CA already created before any screen has ever seeded the
 * fixture demo clients. The old guard read only a separate `SEEDED_KEY`
 * boolean, so a CA's own client (written straight to `CLIENTS_KEY` by
 * `LocalStore.createClient`, which never touches `SEEDED_KEY`) was silently
 * overwritten with `FIXTURE_CLIENTS` the next time a fixture-seeding screen
 * loaded. This checks the CLIENTS_KEY itself, so any existing list — the
 * CA's own, or already-seeded fixtures — is left alone.
 */
import { memoryKV } from "@/store/kv";
import type { Client } from "@/store/types";
import { describe, expect, it } from "vitest";
import { FIXTURE_CLIENTS, seedClientsIfEmpty } from "./clients";

const acme: Client = {
  id: "acme",
  firmId: "acme-firm",
  name: "Acme Test Co",
  gstin: null,
  qrmp: false,
  stateCode: "07",
};

describe("seedClientsIfEmpty", () => {
  it("seeds FIXTURE_CLIENTS on a truly empty KV", async () => {
    const kv = memoryKV();
    const result = await seedClientsIfEmpty(kv);
    expect(result).toEqual(FIXTURE_CLIENTS);
    expect(await kv.get("clients")).toEqual(FIXTURE_CLIENTS);
  });

  it("never overwrites a client already written to CLIENTS_KEY, even without SEEDED_KEY set", async () => {
    const kv = memoryKV();
    // Mirrors `LocalStore.createClient`: writes CLIENTS_KEY directly,
    // never touches the seed flag.
    await kv.set("clients", [acme]);

    const result = await seedClientsIfEmpty(kv);

    expect(result).toEqual([acme]);
    expect(await kv.get("clients")).toEqual([acme]);
  });

  it("is idempotent once seeded", async () => {
    const kv = memoryKV();
    await seedClientsIfEmpty(kv);
    const second = await seedClientsIfEmpty(kv);
    expect(second).toEqual(FIXTURE_CLIENTS);
  });
});
