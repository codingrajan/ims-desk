// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Per-client filing rhythm (QRMP vs monthly, registration state) for the
 * clock (F3/F6, D-021: "QRMP is a client attribute").
 *
 * S14 ("Clients + periods + QRMP cycles") gave `src/ui/data/clients.ts`'s
 * `Client` real `qrmp`/`stateCode` fields (the Store's own `clients` shape,
 * 04 §4) — this file no longer keeps a separate override map. S19b (D-059):
 * every caller now resolves its client through the Store's `ClientStore`
 * before it ever needs a rhythm, so `rhythmFor` just reads the fields off
 * the resolved record — no fixture lookup by id. `gstin`'s prefix is the
 * fallback for a client with no `stateCode` on file.
 */
import type { Client } from "@/ui/data/clients";

export interface ClientRhythm {
  qrmp: boolean;
  stateCode: string;
}

export function rhythmFor(client: Pick<Client, "qrmp" | "stateCode" | "gstin">): ClientRhythm {
  return { qrmp: client.qrmp, stateCode: client.stateCode ?? (client.gstin ?? "").slice(0, 2) };
}

/**
 * The dashboard's fixed viewing instant (02-ux.md's "before the 14th" story,
 * design/ims-desk/mockups/01-dashboard.html's "viewed 11 Sep 2026 (T-3)"
 * fixture comment). No auth/periods session exists yet (S12+); a real
 * `now` replaces this the moment a signed-in firm has a live period clock.
 */
export const DASHBOARD_NOW = new Date("2026-09-11T00:00:00Z");
