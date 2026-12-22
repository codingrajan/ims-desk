// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * The D-051 data-access seam: every read and write of kernel state goes
 * through `Store`. Two adapters — `LocalStore` (in-browser, drives M1) and
 * `SupabaseStore` (the migration's RPCs, untested live until keys row 1).
 */
import type { Classification, DocType } from "@/engine/types";
import type { AuditEventRow, Json } from "@/kernel/audit";
import type { ActionRequest, DocState, ViolationCode } from "@/kernel/machine";
import type { BatchKind, DocumentStore } from "./documents";

/** A `documents` header row, as the kernel needs it (04 §4). */
export interface StoredDocument {
  id: string;
  /** The firm — `periods.firm_id` in Postgres; kept on the row in the local store. */
  tenantId: string;
  periodId: string;
  docType: DocType;
  classification: Classification | null;
  /** D-043 filing-status guard; no column in 0001/0002 yet (see SupabaseStore). */
  inImsUnfiled: boolean;
  state: DocState;
  stateMeta: { [key: string]: Json };
  carriedFrom: string | null;
  currentVersionId: string;
}

export type RefusalCode =
  | ViolationCode
  | "not_found"
  | "forbidden"
  | "refused"
  | "conflict"
  | "invite_invalid"
  | "last_admin";

export interface Refusal {
  ok: false;
  code: RefusalCode;
  message: string;
}

export type ApplyResult = { ok: true; state: DocState; event?: AuditEventRow } | Refusal;

// ---------------------------------------------------------------------------
// Accounts (S12): firm, members, invites. Supabase mode is 0001's
// `create_firm` + 0003's RPCs; local mode is one firm per browser, each
// member a password-less local profile (05 §1 roles, same refusals).
// ---------------------------------------------------------------------------

export type Role = "admin" | "staff";

export interface Firm {
  id: string;
  name: string;
  gstin: string | null;
}

export interface Member {
  userId: string;
  email: string | null;
  /** Local profiles carry a display name; Supabase members have only an email. */
  name: string | null;
  role: Role;
}

export interface Session {
  member: Member;
  firm: Firm;
}

export interface PendingInvite {
  id: string;
  email: string;
  role: Role;
  expiresAt: string;
}

/** Who is signing up / accepting. Local mode stores it; Supabase mode ignores it (the auth user is the profile). */
export interface Profile {
  name: string;
  email: string;
}

export type AccountResult<T> = { ok: true; value: T } | Refusal;

export interface AccountStore {
  /** The signed-in member and their firm; null when signed out or not yet in a firm. */
  currentSession(): Promise<Session | null>;
  createFirm(input: { firmName: string; gstin: string | null; you: Profile }): Promise<
    AccountResult<Firm>
  >;
  listMembers(): Promise<AccountResult<Member[]>>;
  /** Admin-only. */
  listInvites(): Promise<AccountResult<PendingInvite[]>>;
  /** Admin-only. Returns the raw token once; only its hash is kept. Nothing is sent. */
  inviteMember(email: string, role: Role): Promise<AccountResult<{ token: string }>>;
  acceptInvite(token: string, you: Profile): Promise<AccountResult<Firm>>;
  /** Admin-only; the last admin cannot be demoted. */
  setMemberRole(userId: string, role: Role): Promise<AccountResult<null>>;
  /** Admin-only; the last admin cannot be removed. */
  removeMember(userId: string): Promise<AccountResult<null>>;
  /**
   * S17, 05 §3: admin-only hard delete of the whole firm, double-confirmed by
   * its exact name (0005's `delete_firm`). The deletion log row is written
   * first and survives; returns its id.
   */
  deleteFirm(confirmFirmName: string): Promise<AccountResult<{ deletionLogId: string }>>;
}

// ---------------------------------------------------------------------------
// Clients + periods (S14, 04 §4 `clients`/`periods`): CRUD lives on the Store
// so both adapters answer the same shape. `qrmp`/`stateCode` are the client's
// own rhythm fields (D-021: "QRMP is a client attribute") — the clock reads
// them directly, replacing S10's `clientRhythm.ts` override map.
// ---------------------------------------------------------------------------

export interface Client {
  id: string;
  firmId: string;
  name: string;
  /** Nullable (04 §4): a trader client using the firm's own flow may not have a second GSTIN yet. */
  gstin: string | null;
  qrmp: boolean;
  /** Two-digit GST state code — QRMP due-date group (clock.ts). Defaults from `gstin`'s prefix when omitted. */
  stateCode: string | null;
}

export interface ClientInput {
  name: string;
  gstin: string | null;
  qrmp: boolean;
  stateCode: string | null;
}

/** `periods.status` (04 §4 check constraint). */
export type PeriodStatus = "not_started" | "in_progress" | "exported" | "done";
export type PeriodCycle = "monthly" | "qrmp";

export interface Period {
  id: string;
  firmId: string;
  clientId: string;
  /** 'YYYY-MM'. */
  taxPeriod: string;
  cycle: PeriodCycle;
  status: PeriodStatus;
}

export interface ClientStore {
  listClients(): Promise<AccountResult<Client[]>>;
  createClient(input: ClientInput): Promise<AccountResult<Client>>;
  updateClient(id: string, patch: Partial<ClientInput>): Promise<AccountResult<Client>>;
  /** All of one client's periods, oldest first. */
  listPeriods(clientId: string): Promise<AccountResult<Period[]>>;
  /** Idempotent: the client's period for `taxPeriod`, minted `not_started` the first time it's asked for. */
  ensurePeriod(clientId: string, taxPeriod: string): Promise<AccountResult<Period>>;
  /** Admin-only, audited, double-confirmed by the period's own `taxPeriod` (D-043; 0001's `delete_period`). */
  deletePeriod(periodId: string, confirmTaxPeriod: string): Promise<AccountResult<null>>;
}

// ---------------------------------------------------------------------------
// History (S17, 02-ux S7): one client-period's timeline — its import batches
// and every audit event on its documents, oldest first.
// ---------------------------------------------------------------------------

/** The document an event acted on, as the timeline names it (current version's header). */
export interface HistoryDocument {
  supplierName: string | null;
  supplierGstin: string | null;
  invoiceNo: string | null;
}

export type PeriodHistoryEntry =
  | { kind: "event"; at: string; event: AuditEventRow; document: HistoryDocument | null }
  | {
      kind: "import";
      at: string;
      batch: { id: string; kind: BatchKind; documents: number; sourceFingerprint: string };
    };

export interface HistoryStore {
  listPeriodHistory(clientId: string, periodId: string): Promise<PeriodHistoryEntry[]>;
}

// ---------------------------------------------------------------------------
// Export + tie-out + deemed (S11). `exports` / `tieout_inputs` rows (04 §4);
// recording an export writes the kernel `export` audit event the trial reads
// (D-037, billing/trial.ts `firstExportAt`). `periodId` here is the tax
// period "YYYY-MM", as in `DocumentStore`.
// ---------------------------------------------------------------------------

export type ExportKind = "offline_json" | "csv";

export interface ExportActionCounts {
  accept: number;
  reject: number;
  pend: number;
  total: number;
}

export interface ExportRecord {
  id: string;
  clientId: string;
  periodId: string;
  kind: ExportKind;
  actionCounts: ExportActionCounts;
  contentHash: string;
  createdAt: string;
  /** Who recorded it (the audit event's actor). */
  actorName: string;
  actorEmail: string | null;
}

export interface RecordExportInput {
  clientId: string;
  periodId: string;
  kind: ExportKind;
  actionCounts: ExportActionCounts;
  contentHash: string;
}

/** A client-period's stored document and the side it was imported on. */
export interface PeriodDocument {
  side: "books" | "ims";
  doc: StoredDocument;
}

export interface ExportStore {
  /** Writes the `exports` row and its `export` audit event together. */
  recordExport(input: RecordExportInput): Promise<AccountResult<ExportRecord>>;
  /** One client-period's exports, newest first. */
  listExports(clientId: string, periodId: string): Promise<ExportRecord[]>;
  /** Every `export` audit event this store's tenant holds, oldest first (the trial's trigger). */
  listExportEvents(): Promise<AuditEventRow[]>;
  /** The CA-entered rule-37A figure (`tieout_inputs.rule37a_amount`); null until entered. */
  getTieoutInput(clientId: string, periodId: string): Promise<number | null>;
  /** Audited: every change writes an event. null clears the entry. */
  setTieoutInput(
    clientId: string,
    periodId: string,
    amount: number | null,
  ): Promise<AccountResult<null>>;
  /** Every document imported into a client-period, both sides. */
  listPeriodDocuments(clientId: string, periodId: string): Promise<PeriodDocument[]>;
  /** The kernel's `deem()` per document, actor `system:deemed`; each re-checks its own gate. */
  deemDocuments(docIds: string[]): Promise<Array<{ id: string; result: ApplyResult }>>;
}

/** `DocumentStore` (S8b): import batches carry versions + lines; `getWorklist` reads them. */
export interface Store extends AccountStore, DocumentStore, ClientStore, HistoryStore, ExportStore {
  getDocument(id: string): Promise<StoredDocument | null>;
  applyAction(docId: string, req: ActionRequest): Promise<ApplyResult>;
  listAuditEvents(subjectId: string): Promise<AuditEventRow[]>;
}
