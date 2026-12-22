// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * `LocalStore`'s document path (S8b, D-055): `ingestBatch` persists each
 * record's version header + `document_lines` rows beside the kernel's
 * `documents`/`document_versions` records, and `getWorklist` rebuilds the
 * engine's inputs from the current versions and runs the unmodified matcher.
 *
 * KV layout (beside `local.ts`'s `doc:`/`ver:`/`audit:` keys):
 *   content:<versionId>                 VersionContent (header + line rows)
 *   period-docs:<tenant>:<client>:<period>  { books: id[], ims: id[] } in first-import order
 *   batches:<tenant>:<client>:<period>      ImportBatch[] (append-only)
 *   batch-latest:<tenant>:<client>:<period>:<slot>  the slot's latest ImportBatch
 *
 * Writes go through `LocalStore.putDocument` / `ingestVersion`, each one KV
 * transaction; a version's content is written before the version row that
 * names it, so a reader never finds a version without its lines.
 */
import { summarizeWorklist } from "@/engine/buckets";
import { classify, imsFilingGuard } from "@/engine/classify";
import { reconcile } from "@/engine/match";
import type { NormalizedDocument, PortalDocument } from "@/engine/types";
import {
  type DocumentSide,
  type ImportBatch,
  type IngestBatchInput,
  type IngestBatchResult,
  type VersionContent,
  WORKLIST_TOLERANCE_RUPEES,
  type Worklist,
  type WorklistDocIds,
  contentHashOf,
  documentIdFor,
  fromVersionContent,
  periodSubjectIdFor,
  sideOf,
  slotOf,
  toVersionContent,
} from "./documents";
import type { KV } from "./kv";
import type { LocalStore } from "./local";
import type { PeriodDocument, PeriodHistoryEntry, StoredDocument } from "./types";

type PeriodIndex = Record<DocumentSide, string[]>;

const contentKey = (versionId: string) => `content:${versionId}`;
const scope = (tenant: string, clientId: string, periodId: string) =>
  `${tenant}:${clientId}:${periodId}`;
const indexKey = (s: string) => `period-docs:${s}`;
const batchesKey = (s: string) => `batches:${s}`;
const latestKey = (s: string, slot: string) => `batch-latest:${s}:${slot}`;

export async function ingestBatchLocal(
  store: LocalStore,
  kv: KV,
  tenantId: string,
  input: IngestBatchInput,
): Promise<IngestBatchResult> {
  const s = scope(tenantId, input.clientId, input.periodId);
  const slot = slotOf(input.kind);
  const side = sideOf(input.kind);
  const seen = input.documents.length;

  const latest = await kv.get<ImportBatch>(latestKey(s, slot));
  if (latest?.sourceFingerprint === input.sourceFingerprint) {
    return {
      duplicate: true,
      batchId: null,
      documentsSeen: seen,
      documentsNew: 0,
      documentsChanged: 0,
      documentsUnchanged: 0,
    };
  }

  const batch: ImportBatch = {
    id: globalThis.crypto.randomUUID(),
    clientId: input.clientId,
    periodId: input.periodId,
    kind: input.kind,
    sourceFingerprint: input.sourceFingerprint,
    rowCounts: { documents: seen },
    createdAt: new Date().toISOString(),
  };
  const index = (await kv.get<PeriodIndex>(indexKey(s))) ?? { books: [], ims: [] };
  const known = new Set(index[side]);
  const ordinals = new Map<string, number>();
  let documentsNew = 0;
  let documentsChanged = 0;
  let documentsUnchanged = 0;

  const records: Array<NormalizedDocument | PortalDocument> = input.documents;
  for (const record of records) {
    const baseId = await documentIdFor(input.clientId, input.periodId, side, record);
    const ordinal = ordinals.get(baseId) ?? 0;
    ordinals.set(baseId, ordinal + 1);
    const id =
      ordinal === 0
        ? baseId
        : await documentIdFor(input.clientId, input.periodId, side, record, ordinal);
    const contentHash = await contentHashOf(record);
    const existing = await store.getDocument(id);

    if (!existing) {
      const versionId = globalThis.crypto.randomUUID();
      await kv.set(contentKey(versionId), toVersionContent(versionId, record, side));
      const doc: StoredDocument = {
        id,
        tenantId,
        periodId: input.periodId,
        docType: record.docType,
        classification: classify(record),
        inImsUnfiled:
          side === "ims" && imsFilingGuard(record as PortalDocument) === "in_ims_unfiled",
        state: "open",
        stateMeta: {},
        carriedFrom: null,
        currentVersionId: versionId,
      };
      await store.putDocument(doc, {
        id: versionId,
        documentId: id,
        seq: 1,
        supersedesVersionId: null,
        sourceBatchId: batch.id,
        contentHash,
      });
      if (!known.has(id)) {
        known.add(id);
        index[side].push(id);
      }
      documentsNew++;
      continue;
    }

    const current = (await store.listVersions(id)).find((v) => v.id === existing.currentVersionId);
    if (current?.contentHash === contentHash) {
      documentsUnchanged++;
      continue;
    }
    const versionId = globalThis.crypto.randomUUID();
    await kv.set(contentKey(versionId), toVersionContent(versionId, record, side));
    const r = await store.ingestVersion(id, {
      id: versionId,
      contentHash,
      sourceBatchId: batch.id,
    });
    if ("changed" in r && r.changed) documentsChanged++;
    else documentsUnchanged++;
  }

  const batches = (await kv.get<ImportBatch[]>(batchesKey(s))) ?? [];
  await kv.setMany([
    [indexKey(s), index],
    [batchesKey(s), [...batches, batch]],
    [latestKey(s, slot), batch],
  ]);

  return {
    duplicate: false,
    batchId: batch.id,
    documentsSeen: seen,
    documentsNew,
    documentsChanged,
    documentsUnchanged,
  };
}

export async function getWorklistLocal(
  store: LocalStore,
  kv: KV,
  tenantId: string,
  clientId: string,
  periodId: string,
): Promise<Worklist> {
  const s = scope(tenantId, clientId, periodId);
  const index = (await kv.get<PeriodIndex>(indexKey(s))) ?? { books: [], ims: [] };
  const idOf = new Map<object, string>();

  async function load<T extends NormalizedDocument | PortalDocument>(ids: string[]): Promise<T[]> {
    const out: T[] = [];
    for (const id of ids) {
      const doc = await store.getDocument(id);
      if (!doc) continue;
      const content = await kv.get<VersionContent>(contentKey(doc.currentVersionId));
      if (!content) throw new Error(`document ${id}: version ${doc.currentVersionId} has no lines`);
      const record = fromVersionContent(content) as T;
      idOf.set(record, id);
      out.push(record);
    }
    return out;
  }

  const books = await load<NormalizedDocument>(index.books);
  const ims = await load<PortalDocument>(index.ims);
  const reconciliation = reconcile(books, ims, {
    amountToleranceRupees: WORKLIST_TOLERANCE_RUPEES,
    taxPeriod: periodId,
  });
  const docIds: WorklistDocIds[] = reconciliation.results.map((r) => ({
    books: (r.books && idOf.get(r.books)) ?? null,
    ims: (r.ims && idOf.get(r.ims)) ?? null,
  }));

  return {
    reconciliation,
    summary: summarizeWorklist(reconciliation),
    docIds,
    hasRegister: (await kv.get(latestKey(s, "register"))) !== undefined,
    hasPortal: (await kv.get(latestKey(s, "portal"))) !== undefined,
  };
}

/** S11: every document the period index names, with its side (the deemed cron's input). */
export async function listPeriodDocumentsLocal(
  store: LocalStore,
  kv: KV,
  tenantId: string,
  clientId: string,
  periodId: string,
): Promise<PeriodDocument[]> {
  const index = (await kv.get<PeriodIndex>(indexKey(scope(tenantId, clientId, periodId)))) ?? {
    books: [],
    ims: [],
  };
  const out: PeriodDocument[] = [];
  for (const side of ["books", "ims"] as const) {
    for (const id of index[side]) {
      const doc = await store.getDocument(id);
      if (doc) out.push({ side, doc });
    }
  }
  return out;
}

/**
 * S17: one client-period's timeline — its import batches, every audit event
 * on the documents the period index names (each with the header of the
 * document's current version), and the period's own `export` events (S24b;
 * `recordExport` in `local.ts` seals these against the period-level subject
 * `periodSubjectIdFor` gives, not a document id, so they hang off
 * `listExportEvents` instead of the document walk below). Oldest first; ties
 * keep batches before events and each chain in seq order.
 */
export async function listPeriodHistoryLocal(
  store: LocalStore,
  kv: KV,
  tenantId: string,
  clientId: string,
  periodId: string,
): Promise<PeriodHistoryEntry[]> {
  const s = scope(tenantId, clientId, periodId);
  const index = (await kv.get<PeriodIndex>(indexKey(s))) ?? { books: [], ims: [] };
  const batches = (await kv.get<ImportBatch[]>(batchesKey(s))) ?? [];

  const entries: PeriodHistoryEntry[] = batches.map((b) => ({
    kind: "import",
    at: b.createdAt,
    batch: {
      id: b.id,
      kind: b.kind,
      documents: b.rowCounts.documents,
      sourceFingerprint: b.sourceFingerprint,
    },
  }));

  for (const id of [...index.books, ...index.ims]) {
    const doc = await store.getDocument(id);
    if (!doc) continue;
    const events = await store.listAuditEvents(id);
    if (events.length === 0) continue;
    const content = await kv.get<VersionContent>(contentKey(doc.currentVersionId));
    const h = content?.header;
    const document = h
      ? {
          supplierName: "supplierName" in h ? h.supplierName : null,
          supplierGstin: h.supplierGstin,
          invoiceNo: h.invoiceNo,
        }
      : null;
    for (const event of events) {
      entries.push({ kind: "event", at: event.created_at, event, document });
    }
  }

  const periodSubject = await periodSubjectIdFor(tenantId, clientId, periodId);
  const exportEvents = (await store.listExportEvents()).filter(
    (e) => e.subject_id === periodSubject,
  );
  for (const event of exportEvents) {
    entries.push({ kind: "event", at: event.created_at, event, document: null });
  }

  return entries
    .map((e, i) => ({ e, i }))
    .sort((a, b) => Date.parse(a.e.at) - Date.parse(b.e.at) || a.i - b.i)
    .map(({ e }) => e);
}
