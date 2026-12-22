// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Test-only (node:fs): the checked-in Shakti fixture files, parsed exactly
 * as the import screen parses them (`parseAndValidate` with the Tally
 * preset; `parsePortalJson` with no options), and a helper that imports a
 * pair into a `Store` through the UI's own `ingestRegister`/`ingestPortal`.
 * Never imported by app code — the screens read `Store.getWorklist`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parsePortalJson } from "@/engine/portal";
import type { NormalizedDocument, PortalDocument, PortalSchemaKind } from "@/engine/types";
import { ingestPortal, ingestRegister } from "@/ui/data/ingest";
import { DEFAULT_MAPPINGS } from "@/ui/data/mapping-presets";
import { parseAndValidate } from "@/worker/parse-core";
import { memoryKV } from "./kv";
import { LocalStore } from "./local";
import type { Store } from "./types";

const ROOT = join(__dirname, "..", "..", "..", "..", "fixtures", "ims-desk");

export const SHAKTI = { clientId: "shakti", periodId: "2026-08" } as const;

export const FIXTURE_FILES = {
  tally: join(ROOT, "registers", "shakti-purchase-register-aug2026-tally.csv"),
  gstr2b: join(ROOT, "portal", "gstr2b-07AABCS1234F1ZT-082026.json"),
  imsDashboard: join(ROOT, "portal", "ims-dashboard-07AABCS1234F1ZT-082026.json"),
} as const;

export function readFixture(path: string): string {
  return readFileSync(path, "utf8");
}

export function parseRegister(text: string): NormalizedDocument[] {
  return parseAndValidate({ text, mapping: DEFAULT_MAPPINGS.tally }).documents;
}

export function parsePortal(text: string): { kind: PortalSchemaKind; documents: PortalDocument[] } {
  const { kind, documents } = parsePortalJson(JSON.parse(text));
  return { kind, documents };
}

/** Import a register text + portal text for Shakti · Aug 2026 the way the import screen does. */
export async function importPair(
  store: Store,
  registerText: string,
  portalText: string,
): Promise<void> {
  await ingestRegister(
    SHAKTI.clientId,
    SHAKTI.periodId,
    registerText,
    parseRegister(registerText),
    store,
  );
  const portal = parsePortal(portalText);
  await ingestPortal(
    SHAKTI.clientId,
    SHAKTI.periodId,
    portalText,
    portal.documents,
    portal.kind,
    store,
  );
}

/** Shakti · Aug 2026 imported into a fresh in-memory store, read back through `getWorklist`. */
export async function shaktiWorklist(portalPath: string = FIXTURE_FILES.imsDashboard) {
  const store = new LocalStore(memoryKV(), {
    tenantId: SHAKTI.clientId,
    actor: { kind: "authenticated", id: "testkit", name: "testkit" },
  });
  await importPair(store, readFixture(FIXTURE_FILES.tally), readFixture(portalPath));
  return store.getWorklist(SHAKTI.clientId, SHAKTI.periodId);
}
