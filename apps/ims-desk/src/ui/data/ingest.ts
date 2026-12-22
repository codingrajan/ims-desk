// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import type { NormalizedDocument, PortalDocument, PortalSchemaKind } from "@/engine/types";
/**
 * Import ingestion: the import screen's two slots write through the D-051
 * `Store`'s `ingestBatch` (S8b, D-055), which persists every register and
 * portal record as a document with its version and rate-wise lines —
 * fingerprint-idempotent at the batch level ("same file twice = no new
 * batch", S7 packet point 2) and supersession-aware per document (D-031:
 * a changed re-import is a new version, never a mutation).
 *
 * The worklist, dashboard and chase screens read the same rows back through
 * `Store.getWorklist`; nothing reads the fixture files directly.
 */
import { sha256Hex } from "@/kernel/audit";
import type { Store } from "@/store/types";
import { localStoreFor } from "./store-instance";

export { IMPORTER_ACTOR } from "./store-instance";

export interface IngestSummary {
  /** True when this exact file was already imported for this slot — no new batch minted. */
  duplicate: boolean;
  documentsSeen: number;
  documentsNew: number;
  documentsChanged: number;
  documentsUnchanged: number;
}

/**
 * Ingest a parsed register (already mapped + grouped, S3's
 * `parseAndValidate` output) for one client/period. `fileText` is hashed for
 * the batch-level idempotency check.
 */
export async function ingestRegister(
  clientId: string,
  periodId: string,
  fileText: string,
  documents: NormalizedDocument[],
  store: Store = localStoreFor(clientId),
): Promise<IngestSummary> {
  const r = await store.ingestBatch({
    clientId,
    periodId,
    kind: "register",
    sourceFingerprint: await sha256Hex(fileText),
    documents,
  });
  return {
    duplicate: r.duplicate,
    documentsSeen: r.documentsSeen,
    documentsNew: r.documentsNew,
    documentsChanged: r.documentsChanged,
    documentsUnchanged: r.documentsUnchanged,
  };
}

export interface PortalIngestSummary {
  duplicate: boolean;
  documentsSeen: number;
}

/** Ingest a parsed portal payload (IMS dashboard or GSTR-2B) for one client/period. */
export async function ingestPortal(
  clientId: string,
  periodId: string,
  fileText: string,
  documents: PortalDocument[],
  schemaKind: PortalSchemaKind,
  store: Store = localStoreFor(clientId),
): Promise<PortalIngestSummary> {
  const r = await store.ingestBatch({
    clientId,
    periodId,
    kind: schemaKind === "gstr2b" ? "2b" : "ims",
    sourceFingerprint: await sha256Hex(fileText),
    documents,
  });
  return { duplicate: r.duplicate, documentsSeen: r.documentsSeen };
}
