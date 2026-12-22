// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * The browser's `LocalStore` for one client (D-051). S7 scoped the store's
 * tenant to the client id; that holds until S12's firm/member session gives
 * the store a real firm. Every screen that reads documents — import,
 * worklist, dashboard, chase — builds its store here, over the one kernel KV.
 */
import type { Actor } from "@/kernel/audit";
import { LocalStore } from "@/store/local";
import { kernelKv } from "./kv-instance";

export const IMPORTER_ACTOR: Actor = {
  kind: "authenticated",
  id: "demo-importer",
  name: "Import (S7 demo)",
};

export function localStoreFor(clientId: string): LocalStore {
  return new LocalStore(kernelKv(), { tenantId: clientId, actor: IMPORTER_ACTOR });
}
