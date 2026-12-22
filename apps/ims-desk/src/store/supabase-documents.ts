// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import type { Database } from "@/db/types";
/**
 * `SupabaseStore`'s document path (S8b, D-055). Typed against the 0001
 * tables (`documents`, `document_versions`, `document_lines`,
 * `import_batches`, via `db/types.ts`); compiles; UNTESTED LIVE (keys row 1).
 *
 * Writes: `documents`/`document_*` are RPC-only under 0001's grants, so
 * `ingestBatch` calls `ingest_batch` (migration 0006, S18b: security definer,
 * tenancy checked in the body, `authenticated` only; `periodId` is the
 * `periods.id`). The payload is the same version content the LocalStore
 * persists; the RPC reads exactly these fields.
 *
 * Reads: `getWorklist` rebuilds engine records from `documents` headers and
 * the current version's `document_lines`, then runs the unmodified matcher.
 * Gaps, stated: 0001 has no column for a portal record's `source`/`section`
 * or a books row's `reverseCharge`; they are re-derived from
 * `classification`, which carries the only rule-relevant part of each.
 */
import { summarizeWorklist } from "@/engine/buckets";
import { reconcile } from "@/engine/match";
import type {
  Classification,
  DocType,
  NormalizedDocument,
  PortalDocument,
  TaxLine,
} from "@/engine/types";
import {
  type IngestBatchInput,
  type IngestBatchResult,
  type VersionContent,
  WORKLIST_TOLERANCE_RUPEES,
  type Worklist,
  contentHashOf,
  documentIdFor,
  sideOf,
  toVersionContent,
} from "./documents";

type Tables = Database["public"]["Tables"];
type LineRow = Tables["document_lines"]["Row"];
export type WorklistDocumentRow = Tables["documents"]["Row"] & {
  periods: { firm_id: string; tax_period: string };
};

interface PostgrestError {
  code: string;
  message: string;
}

interface Result<T> {
  data: T | null;
  error: PostgrestError | null;
}

interface Query<T> extends PromiseLike<Result<T[]>> {
  eq(column: string, value: string): Query<T>;
  in(column: string, values: string[]): Query<T>;
}

/** One record of an `ingest_batch` call: its deterministic id, change key, and version content. */
export interface IngestBatchRecord {
  document_id: string;
  content_hash: string;
  classification: Classification;
  content: VersionContent;
}

export interface IngestBatchArgs {
  period_id: string;
  kind: IngestBatchInput["kind"];
  source_fingerprint: string;
  records: IngestBatchRecord[];
}

export interface IngestBatchReturn {
  duplicate: boolean;
  batch_id: string | null;
  new: number;
  changed: number;
  unchanged: number;
}

export interface SupabaseDocumentsLike {
  rpc(fn: "ingest_batch", args: IngestBatchArgs): PromiseLike<Result<IngestBatchReturn>>;
  from(table: "documents"): { select(columns: string): Query<WorklistDocumentRow> };
  from(table: "document_lines"): { select(columns: string): Query<LineRow> };
}

export async function ingestBatchSupabase(
  client: SupabaseDocumentsLike,
  input: IngestBatchInput,
  classify: (r: NormalizedDocument | PortalDocument) => Classification,
): Promise<IngestBatchResult> {
  const side = sideOf(input.kind);
  const ordinals = new Map<string, number>();
  const records: IngestBatchRecord[] = [];
  const docs: Array<NormalizedDocument | PortalDocument> = input.documents;
  for (const record of docs) {
    const base = await documentIdFor(input.clientId, input.periodId, side, record);
    const n = ordinals.get(base) ?? 0;
    ordinals.set(base, n + 1);
    const id =
      n === 0 ? base : await documentIdFor(input.clientId, input.periodId, side, record, n);
    records.push({
      document_id: id,
      content_hash: await contentHashOf(record),
      classification: classify(record),
      // The server mints the version id; the placeholder is replaced on insert.
      content: toVersionContent("", record, side),
    });
  }
  const { data, error } = await client.rpc("ingest_batch", {
    period_id: input.periodId,
    kind: input.kind,
    source_fingerprint: input.sourceFingerprint,
    records,
  });
  if (error || !data) throw new Error(`ingest_batch: ${error?.code} ${error?.message}`);
  return {
    duplicate: data.duplicate,
    batchId: data.batch_id,
    documentsSeen: records.length,
    documentsNew: data.new,
    documentsChanged: data.changed,
    documentsUnchanged: data.unchanged,
  };
}

function toTaxLine(l: LineRow): TaxLine {
  return {
    rate: l.rate,
    taxableValue: l.taxable,
    igst: l.igst,
    cgst: l.cgst,
    sgst: l.sgst,
    cess: l.cess,
    placeOfSupply: l.pos ?? "",
  };
}

export async function getWorklistSupabase(
  client: SupabaseDocumentsLike,
  periodId: string,
): Promise<Worklist> {
  const docs = await client
    .from("documents")
    .select("*, periods!inner(firm_id, tax_period)")
    .eq("period_id", periodId);
  if (docs.error) throw new Error(`getWorklist: ${docs.error.code} ${docs.error.message}`);
  const rows = docs.data ?? [];
  const lines = rows.length
    ? await client
        .from("document_lines")
        .select("*")
        .in(
          "version_id",
          rows.map((d) => d.current_version_id),
        )
    : { data: [] as LineRow[], error: null };
  if (lines.error) throw new Error(`getWorklist: ${lines.error.code} ${lines.error.message}`);
  const byVersion = new Map<string, LineRow[]>();
  for (const l of lines.data ?? []) {
    byVersion.set(l.version_id, [...(byVersion.get(l.version_id) ?? []), l]);
  }

  const books: NormalizedDocument[] = [];
  const ims: PortalDocument[] = [];
  const idOf = new Map<object, string>();
  for (const d of rows) {
    const ls = byVersion.get(d.current_version_id) ?? [];
    const header = {
      supplierGstin: d.supplier_gstin,
      invoiceNo: d.invoice_no ?? "",
      invoiceNoNorm: d.invoice_no_norm ?? "",
      docDate: d.doc_date ?? "",
      docType: d.doc_type as DocType,
    };
    if (ls[0]?.side === "ims") {
      const rec: PortalDocument = {
        ...header,
        ims: ls.map(toTaxLine),
        itcEligible: ls[0].itc_flag === "Y",
        blockedUnder17_5: d.eligibility === "blocked_17_5",
        section:
          d.classification === "excluded_import"
            ? "impg"
            : d.classification === "excluded_isd"
              ? "isd"
              : undefined,
      };
      idOf.set(rec, d.id);
      ims.push(rec);
    } else {
      const rec: NormalizedDocument = {
        ...header,
        supplierName: d.supplier_name ?? "",
        books: ls.map(toTaxLine),
        ...(d.classification === "excluded_rcm" ? { reverseCharge: true } : {}),
      };
      idOf.set(rec, d.id);
      books.push(rec);
    }
  }

  const taxPeriod = rows[0]?.periods.tax_period;
  const reconciliation = reconcile(books, ims, {
    amountToleranceRupees: WORKLIST_TOLERANCE_RUPEES,
    taxPeriod,
  });
  return {
    reconciliation,
    summary: summarizeWorklist(reconciliation),
    docIds: reconciliation.results.map((r) => ({
      books: (r.books && idOf.get(r.books)) ?? null,
      ims: (r.ims && idOf.get(r.ims)) ?? null,
    })),
    hasRegister: books.length > 0,
    hasPortal: ims.length > 0,
  };
}
