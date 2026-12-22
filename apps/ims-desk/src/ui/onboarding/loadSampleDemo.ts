// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { accountStore } from "@/auth/store";
/**
 * S19 packet point 1: "Try with sample files" — ingest the M1 fixture pair
 * (register + GSTR-2B) for the "shakti" fixture client without a manual file
 * drop, so a fresh firm reaches a rendered worklist in one click.
 *
 * "shakti" was, at the time, the only client id every downstream screen
 * (dashboard, worklist, chase, export, history) actually read — those
 * screens were out of S19's touch list, so the sample demo targeted that id
 * rather than minting a new client the rest of the app could not yet see.
 * S19b (D-059) fixed every downstream screen to resolve through the Store's
 * `ClientStore` instead, so this constraint is now historical — kept as
 * "shakti" regardless, since it is still the id the M1 fixture files
 * (register + GSTR-2B) are keyed to. This mirrors exactly the
 * ingest path `ImportScreen` (`src/ui/ImportScreen.tsx`) runs on a manual
 * drop — same detect/resolve-mapping/parse/ingest calls, just fed the
 * embedded fixture text (`./sampleData.ts`) instead of a `File`.
 *
 * The DEMO badge (packet: "badge DEMO everywhere it appears") is carried in
 * the client's own `name` field via `accountStore().updateClient` — every
 * existing screen renders `client.name` as data, so suffixing it here is
 * the only in-scope way to mark the demo client everywhere without editing
 * those screens.
 */
import { detectSourcePreset } from "@/engine/normalize";
import { parsePortalJson } from "@/engine/portal";
import { DEFAULT_PERIOD_ID, seedClientsIfEmpty } from "@/ui/data/clients";
import { ingestPortal, ingestRegister } from "@/ui/data/ingest";
import { appKv } from "@/ui/data/kv-instance";
import { resolveMapping, saveMapping } from "@/ui/data/mapping-presets";
import { parseRegisterCsv } from "@/ui/data/parse-client";
import { parseCsvText } from "@/worker/parse-core";
import { SAMPLE_PORTAL_JSON, SAMPLE_REGISTER_CSV } from "./sampleData";

export const DEMO_CLIENT_ID = "shakti";
const DEMO_SUFFIX = " — DEMO";

/** Idempotent: safe to call more than once (e.g. a retried onboarding step). */
export async function loadSampleDemo(): Promise<{ clientId: string }> {
  const kv = appKv();
  // Ensures "shakti" (and its siblings) exist in the app's client list —
  // a no-op once any client screen has already seeded it.
  await seedClientsIfEmpty(kv);

  const store = accountStore();
  const clients = await store.listClients();
  if (clients.ok) {
    const shakti = clients.value.find((c) => c.id === DEMO_CLIENT_ID);
    if (shakti && !shakti.name.includes("DEMO")) {
      await store.updateClient(DEMO_CLIENT_ID, { name: `${shakti.name}${DEMO_SUFFIX}` });
    }
  }

  // Register: the same detect → resolve mapping → parse → ingest sequence
  // `ImportScreen.handleRegisterFile`/`confirmMapping` runs on a real drop.
  const rows = parseCsvText(SAMPLE_REGISTER_CSV);
  const headers = rows.length > 0 ? Object.keys(rows[0]) : [];
  const preset = detectSourcePreset(headers);
  const { mapping } = await resolveMapping(kv, DEMO_CLIENT_ID, preset, headers);
  await saveMapping(kv, DEMO_CLIENT_ID, preset, mapping);
  const parsedRegister = await parseRegisterCsv({ text: SAMPLE_REGISTER_CSV, mapping });
  await ingestRegister(
    DEMO_CLIENT_ID,
    DEFAULT_PERIOD_ID,
    SAMPLE_REGISTER_CSV,
    parsedRegister.documents,
  );

  // Portal: the same parse → ingest sequence `handlePortalFile` runs.
  const parsedPortal = parsePortalJson(JSON.parse(SAMPLE_PORTAL_JSON));
  await ingestPortal(
    DEMO_CLIENT_ID,
    DEFAULT_PERIOD_ID,
    SAMPLE_PORTAL_JSON,
    parsedPortal.documents,
    parsedPortal.kind,
  );

  return { clientId: DEMO_CLIENT_ID };
}
