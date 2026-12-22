// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * The document-carrying half of the `Store` seam (S8b, D-055): an import
 * batch persists `document_versions` + `document_lines` (04 §4) for every
 * register and portal record, and `getWorklist` rebuilds the engine's inputs
 * from those stored rows and runs the unmodified `reconcile` /
 * `summarizeWorklist` over them — one data path for every screen.
 *
 * Each imported record is its own `documents` row on one side ("books" for a
 * register document, "ims" for a portal record); pairing is the matcher's
 * job at read time, never ingest's. A changed re-import is a new version via
 * the kernel's `supersede` (D-031); the current version is never mutated.
 *
 * Pure shapes and helpers only — adapters (`local-documents.ts`,
 * `supabase.ts`) do the I/O.
 */
import type { WorklistCounts } from "@/engine/buckets";
import type {
  DocumentHeader,
  NormalizedDocument,
  PortalDocument,
  Reconciliation,
  TaxLine,
} from "@/engine/types";
import { sha256Hex } from "@/kernel/audit";

export type DocumentSide = "books" | "ims";

/** `import_batches.kind` (04 §4). */
export type BatchKind = "register" | "ims" | "2b";

/** A `document_lines` row (04 §4, `db/types.ts`): one rate per side, typed numerics. */
export interface DocumentLineRow {
  id: string;
  versionId: string;
  side: DocumentSide;
  rate: number | null;
  taxable: number;
  igst: number;
  cgst: number;
  sgst: number;
  cess: number;
  pos: string | null;
  /** Portal side: the 2B availability flag ("Y"/"N"); null on the books side. */
  itcFlag: string | null;
}

/**
 * The header fields a version carries — the `documents` header columns plus
 * the portal-only flags. Kept per version, since a changed re-import can
 * change a header field (supplier name, date) as well as a figure.
 */
export type BooksHeader = DocumentHeader;
export type ImsHeader = Omit<PortalDocument, "ims">;

export type VersionContent =
  | { versionId: string; side: "books"; header: BooksHeader; lines: DocumentLineRow[] }
  | { versionId: string; side: "ims"; header: ImsHeader; lines: DocumentLineRow[] };

/** An `import_batches` row (04 §4). */
export interface ImportBatch {
  id: string;
  clientId: string;
  periodId: string;
  kind: BatchKind;
  sourceFingerprint: string;
  rowCounts: { documents: number };
  createdAt: string;
}

export type IngestBatchInput = {
  clientId: string;
  /** The tax period, "YYYY-MM" — also the matcher's `taxPeriod`. */
  periodId: string;
  /** sha256 of the source file's bytes — batch-level re-import idempotency. */
  sourceFingerprint: string;
} & (
  | { kind: "register"; documents: NormalizedDocument[] }
  | { kind: "ims" | "2b"; documents: PortalDocument[] }
);

export interface IngestBatchResult {
  /** The same file as the latest batch in this slot: no batch minted, nothing written. */
  duplicate: boolean;
  batchId: string | null;
  documentsSeen: number;
  documentsNew: number;
  documentsChanged: number;
  documentsUnchanged: number;
}

/** The documents behind one `MatchResult`, by side. */
export interface WorklistDocIds {
  books: string | null;
  ims: string | null;
}

export interface Worklist {
  reconciliation: Reconciliation;
  summary: WorklistCounts;
  /** Parallel to `reconciliation.results`: the stored document(s) each row came from. */
  docIds: WorklistDocIds[];
  /** Whether any register / portal batch has been imported for this client-period. */
  hasRegister: boolean;
  hasPortal: boolean;
}

export interface DocumentStore {
  ingestBatch(input: IngestBatchInput): Promise<IngestBatchResult>;
  getWorklist(clientId: string, periodId: string): Promise<Worklist>;
}

/** Matcher tolerance the worklist runs with (PRD default ₹1). */
export const WORKLIST_TOLERANCE_RUPEES = 1;

export function slotOf(kind: BatchKind): "register" | "portal" {
  return kind === "register" ? "register" : "portal";
}

export function sideOf(kind: BatchKind): DocumentSide {
  return kind === "register" ? "books" : "ims";
}

function financialYear(isoDate: string): string {
  const year = Number.parseInt(isoDate.slice(0, 4), 10);
  const month = Number.parseInt(isoDate.slice(5, 7), 10);
  const start = month >= 4 ? year : year - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, "0")}`;
}

/** A sha256 hex digest shaped as a UUID, so a deterministic id fits `documents.id uuid`. */
function uuidFromHex(h: string): string {
  const v = `5${h.slice(13, 16)}`;
  const variant = ((Number.parseInt(h[16], 16) & 0x3) | 0x8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${v}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/**
 * A document's identity: (client, period, side, GSTIN, normalised number,
 * doc type, FY). A re-import finds the same id and goes through supersession
 * instead of minting a duplicate. `ordinal` separates records a single batch
 * repeats under one key (conflicting duplicates the matcher must still see).
 */
export async function documentIdFor(
  clientId: string,
  periodId: string,
  side: DocumentSide,
  h: Pick<DocumentHeader, "supplierGstin" | "invoiceNoNorm" | "docType" | "docDate">,
  ordinal = 0,
): Promise<string> {
  const key = [
    side,
    clientId,
    periodId,
    h.supplierGstin ?? "",
    h.invoiceNoNorm,
    h.docType,
    financialYear(h.docDate),
    String(ordinal),
  ].join("|");
  return uuidFromHex(await sha256Hex(key));
}

/**
 * S11: the audit subject a client-period's own events hang on (`export`,
 * the rule-37A entry) — a deterministic UUID, as `periods.id` is the subject
 * of `delete_period`'s event in Postgres.
 */
export async function periodSubjectIdFor(
  tenantId: string,
  clientId: string,
  periodId: string,
): Promise<string> {
  return uuidFromHex(await sha256Hex(["period", tenantId, clientId, periodId].join("|")));
}

function toLineRows(
  versionId: string,
  side: DocumentSide,
  lines: TaxLine[],
  itcFlag: string | null,
): DocumentLineRow[] {
  return lines.map((l, i) => ({
    id: `${versionId}:${i}`,
    versionId,
    side,
    rate: l.rate,
    taxable: l.taxableValue,
    igst: l.igst,
    cgst: l.cgst,
    sgst: l.sgst,
    cess: l.cess,
    pos: l.placeOfSupply,
    itcFlag,
  }));
}

function toTaxLine(r: DocumentLineRow): TaxLine {
  return {
    rate: r.rate,
    taxableValue: r.taxable,
    igst: r.igst,
    cgst: r.cgst,
    sgst: r.sgst,
    cess: r.cess,
    placeOfSupply: r.pos ?? "",
  };
}

/** Split an engine record into the version's header and its line rows. */
export function toVersionContent(
  versionId: string,
  record: NormalizedDocument | PortalDocument,
  side: DocumentSide,
): VersionContent {
  if (side === "books") {
    const { books, ...header } = record as NormalizedDocument;
    return { versionId, side, header, lines: toLineRows(versionId, side, books, null) };
  }
  const { ims, ...header } = record as PortalDocument;
  const flag = header.itcEligible ? "Y" : "N";
  return { versionId, side, header, lines: toLineRows(versionId, side, ims, flag) };
}

/** Rebuild the engine record a stored version holds — the inverse of `toVersionContent`. */
export function fromVersionContent(c: VersionContent): NormalizedDocument | PortalDocument {
  const lines = c.lines.map(toTaxLine);
  return c.side === "books" ? { ...c.header, books: lines } : { ...c.header, ims: lines };
}

function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v);
}

/**
 * The change-detection key a version is stored under (`VersionRow.contentHash`):
 * sha256 over the header and the rate-wise lines, in order. Line ids and the
 * version id are not content.
 */
export function contentHashOf(record: NormalizedDocument | PortalDocument): Promise<string> {
  return sha256Hex(canonical(record));
}
