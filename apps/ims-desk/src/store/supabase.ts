// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * `SupabaseStore` — the adapter over the migration's RPCs (D-051). A typed
 * stub: it compiles against the generated row types and the `apply_action`
 * signature in 0002, and is UNTESTED LIVE until a Supabase project exists
 * (keys row 1). The behaviour it relies on — gates, tenancy, sealing — is
 * proven where it lives, by supabase/tests/kernel.test.sql.
 *
 * The client is structural (`SupabaseLike`) so this file adds no dependency;
 * `@supabase/supabase-js`'s client satisfies it.
 */
import type { Database } from "@/db/types";
import { classify } from "@/engine/classify";
import { normalizeGstin, validateGstin } from "@/engine/gstin";
import type { Classification, DocType } from "@/engine/types";
import type { AuditEventRow } from "@/kernel/audit";
import type { ActionRequest, DocState, ImsAction } from "@/kernel/machine";
import type { BatchKind, IngestBatchInput, IngestBatchResult, Worklist } from "./documents";
import {
  type SupabaseDocumentsLike,
  getWorklistSupabase,
  ingestBatchSupabase,
} from "./supabase-documents";
import type {
  AccountResult,
  ApplyResult,
  Client,
  ClientInput,
  ExportRecord,
  Firm,
  Member,
  PendingInvite,
  Period,
  PeriodDocument,
  PeriodHistoryEntry,
  Profile,
  RecordExportInput,
  Refusal,
  RefusalCode,
  Role,
  Session,
  Store,
  StoredDocument,
} from "./types";

const S11_NOT_DEPLOYED =
  "not available in Supabase mode yet: the migration set has no export listing / period-documents read / bulk deem RPC";

type Tables = Database["public"]["Tables"];
type DocumentRow = Tables["documents"]["Row"] & { periods: { firm_id: string } };

interface PostgrestError {
  code: string;
  message: string;
}

interface Result<T> {
  data: T | null;
  error: PostgrestError | null;
}

/** `apply_action(doc_id uuid, action text, reason text) returns text` — 0002. */
export interface ApplyActionArgs {
  doc_id: string;
  action: ImsAction;
  reason: string | null;
}

interface Filterable<T> extends PromiseLike<Result<T[]>> {
  eq(column: string, value: string): Filterable<T>;
  in(column: string, values: string[]): Filterable<T>;
}

type Functions = Database["public"]["Functions"];

/** `list_members() returns table (user_id uuid, email text, role text)` — 0003. */
export interface ListMembersRow {
  user_id: string;
  email: string | null;
  role: Role;
}

/** The RPCs this adapter calls: argument names from the generated types, returns as 0001–0003 declare them. */
interface Rpc {
  apply_action: { args: ApplyActionArgs; returns: string };
  create_firm: { args: Functions["create_firm"]["Args"]; returns: string };
  set_firm_gstin: { args: Functions["set_firm_gstin"]["Args"]; returns: null };
  list_members: { args: Functions["list_members"]["Args"]; returns: ListMembersRow[] };
  invite_member: { args: { invite_email: string; invite_role: Role }; returns: string };
  accept_invite: { args: Functions["accept_invite"]["Args"]; returns: string };
  remove_member: { args: Functions["remove_member"]["Args"]; returns: null };
  /** `delete_period(target_period_id uuid, confirm_tax_period text)` — 0001, D-043. */
  delete_period: { args: { target_period_id: string; confirm_tax_period: string }; returns: null };
  /** `delete_firm(target_firm_id uuid, confirm_firm_name text) returns uuid` — 0005, S17. */
  delete_firm: { args: Functions["delete_firm"]["Args"]; returns: string };
  /** `record_export(period_id uuid, kind text, action_counts jsonb, content_hash text) returns jsonb` — 0006, S18b. */
  record_export: {
    args: {
      period_id: string;
      kind: RecordExportInput["kind"];
      action_counts: RecordExportInput["actionCounts"];
      content_hash: string;
    };
    returns: RecordExportReturn;
  };
}

/** What `record_export` returns (0006). */
export interface RecordExportReturn {
  id: string;
  created_at: string;
  actor_name: string;
  actor_email: string | null;
}

/** The `documents` header columns the history timeline names. */
type HistoryDocumentRow = Pick<
  Tables["documents"]["Row"],
  "id" | "supplier_name" | "supplier_gstin" | "invoice_no"
>;

type MemberWithFirm = Tables["members"]["Row"] & {
  firms: Pick<Tables["firms"]["Row"], "id" | "name" | "gstin">;
};

type ClientRow = Tables["clients"]["Row"];
type PeriodRow = Tables["periods"]["Row"];

export interface SupabaseLike {
  auth: { getUser(): PromiseLike<{ data: { user: { id: string; email?: string } | null } }> };
  rpc<K extends keyof Rpc>(fn: K, args: Rpc[K]["args"]): PromiseLike<Result<Rpc[K]["returns"]>>;
  from(table: "documents"): { select(columns: string): Filterable<DocumentRow> };
  from(table: "import_batches"): {
    select(columns: string): Filterable<Tables["import_batches"]["Row"]>;
  };
  from(table: "audit_events"): {
    select(columns: string): Filterable<Tables["audit_events"]["Row"]>;
  };
  from(table: "members"): {
    select(columns: string): Filterable<MemberWithFirm>;
    update(values: { role: Role }): {
      eq(
        column: string,
        value: string,
      ): { select(columns: string): PromiseLike<Result<Array<{ user_id: string }>>> };
    };
  };
  from(table: "invites"): { select(columns: string): Filterable<Tables["invites"]["Row"]> };
  from(table: "clients"): {
    select(columns: string): Filterable<ClientRow>;
    insert(values: Tables["clients"]["Insert"]): {
      select(columns: string): PromiseLike<Result<ClientRow[]>>;
    };
    update(values: Partial<Tables["clients"]["Insert"]>): {
      eq(
        column: string,
        value: string,
      ): {
        select(columns: string): PromiseLike<Result<ClientRow[]>>;
      };
    };
  };
  from(table: "periods"): {
    select(columns: string): Filterable<PeriodRow>;
    insert(values: Tables["periods"]["Insert"]): {
      select(columns: string): PromiseLike<Result<PeriodRow[]>>;
    };
  };
  /** Direct grant (0001); every write is stamped and audited by 0006's triggers. */
  from(table: "tieout_inputs"): {
    select(columns: string): Filterable<Tables["tieout_inputs"]["Row"]>;
    upsert(
      values: Pick<Tables["tieout_inputs"]["Insert"], "period_id" | "rule37a_amount">,
    ): PromiseLike<Result<null>>;
  };
}

/**
 * SQLSTATEs 0001–0003 raise: 42501 no caller / not admin / not your invite;
 * P0002 no such row in the caller's firm; 23514 last admin; 23505 already a
 * member; 22023 bad input (for `accept_invite`: used or expired).
 */
function refusal(e: PostgrestError, on22023: RefusalCode = "refused"): Refusal {
  switch (e.code) {
    case "P0002":
      return { ok: false, code: "not_found", message: e.message };
    case "42501":
      return { ok: false, code: "forbidden", message: e.message };
    case "23514":
      return { ok: false, code: "last_admin", message: e.message };
    case "23505":
      return { ok: false, code: "conflict", message: e.message };
    case "22023":
      return { ok: false, code: on22023, message: e.message };
    default:
      return { ok: false, code: "refused", message: e.message };
  }
}

function toClient(r: ClientRow): Client {
  return {
    id: r.id,
    firmId: r.firm_id,
    name: r.name,
    gstin: r.gstin,
    qrmp: r.qrmp,
    stateCode: r.state_code,
  };
}

function toPeriod(r: PeriodRow): Period {
  return {
    id: r.id,
    firmId: r.firm_id,
    clientId: r.client_id,
    taxPeriod: r.tax_period,
    cycle: r.cycle as Period["cycle"],
    status: r.status as Period["status"],
  };
}

/** Same validation `LocalStore` runs client-side; the RLS/check-constraint row is the real gate. */
function validateClientInput(input: ClientInput): Refusal | null {
  if (!input.name.trim())
    return { ok: false, code: "refused", message: "Client name is required." };
  if (input.gstin) {
    const gstin = normalizeGstin(input.gstin);
    const v = validateGstin(gstin);
    if (!v.valid) {
      return {
        ok: false,
        code: "refused",
        message:
          v.reason === "checksum_mismatch"
            ? `${gstin} fails the GSTIN check digit.`
            : `${gstin} is not a valid GSTIN.`,
      };
    }
  }
  if (input.stateCode && !/^\d{2}$/.test(input.stateCode)) {
    return { ok: false, code: "refused", message: "State code must be two digits." };
  }
  return null;
}

function normalizeClientInput(input: ClientInput): ClientInput {
  const gstin = input.gstin?.trim() ? normalizeGstin(input.gstin) : null;
  const stateCode = input.stateCode?.trim() || gstin?.slice(0, 2) || null;
  return { name: input.name.trim(), gstin, qrmp: input.qrmp, stateCode };
}

function toStored(r: DocumentRow): StoredDocument {
  return {
    id: r.id,
    tenantId: r.periods.firm_id,
    periodId: r.period_id,
    docType: r.doc_type as DocType,
    classification: r.classification as Classification | null,
    // No filing-status column exists yet. D-050: unknown reads as unfiled,
    // which keeps every row out of bulk accept until ingest persists the field.
    inImsUnfiled: true,
    state: r.state as DocState,
    stateMeta: (r.state_meta ?? {}) as StoredDocument["stateMeta"],
    carriedFrom: r.carried_from,
    currentVersionId: r.current_version_id,
  };
}

export class SupabaseStore implements Store {
  constructor(private readonly client: SupabaseLike & SupabaseDocumentsLike) {}

  ingestBatch(input: IngestBatchInput): Promise<IngestBatchResult> {
    return ingestBatchSupabase(this.client, input, classify);
  }

  /** RLS scopes the read to the caller's firm; `periodId` is the `periods.id` of the client-period. */
  getWorklist(_clientId: string, periodId: string): Promise<Worklist> {
    return getWorklistSupabase(this.client, periodId);
  }

  async getDocument(id: string): Promise<StoredDocument | null> {
    const { data, error } = await this.client
      .from("documents")
      .select("*, periods!inner(firm_id)")
      .eq("id", id);
    if (error) throw new Error(`getDocument: ${error.code} ${error.message}`);
    return data && data.length > 0 ? toStored(data[0]) : null;
  }

  async applyAction(docId: string, req: ActionRequest): Promise<ApplyResult> {
    // The one gate the server cannot see: it acts on one row at a time.
    if (req.bulk && req.action === "accept") {
      const doc = await this.getDocument(docId);
      if (doc?.inImsUnfiled) {
        return { ok: false, code: "bulk_unfiled", message: "never bulk-accepted" };
      }
    }
    const { data, error } = await this.client.rpc("apply_action", {
      doc_id: docId,
      action: req.action,
      reason: req.reason ?? null,
    });
    if (error) return refusal(error);
    return { ok: true, state: data as DocState };
  }

  async listAuditEvents(subjectId: string): Promise<AuditEventRow[]> {
    const { data, error } = await this.client
      .from("audit_events")
      .select("*")
      .eq("subject_id", subjectId);
    if (error) throw new Error(`listAuditEvents: ${error.code} ${error.message}`);
    return ((data ?? []) as AuditEventRow[]).sort((a, b) => a.seq - b.seq);
  }

  // -------------------------------------------------------------------------
  // Accounts (S12) — 0001 `create_firm`, 0003 RPCs. The auth user (signed up
  // through Supabase Auth, src/auth/) is the profile, so `you` is unused here.
  // UNTESTED LIVE until keys row 1; the refusals are proven in
  // supabase/tests/members.test.sql.
  // -------------------------------------------------------------------------

  async currentSession(): Promise<Session | null> {
    const { data: auth } = await this.client.auth.getUser();
    if (!auth.user) return null;
    const { data, error } = await this.client
      .from("members")
      .select("user_id, firm_id, role, firms!inner(id, name, gstin)")
      .eq("user_id", auth.user.id);
    if (error) throw new Error(`currentSession: ${error.code} ${error.message}`);
    const row = data?.[0];
    if (!row) return null;
    return {
      member: {
        userId: row.user_id,
        email: auth.user.email ?? null,
        name: null,
        role: row.role as Role,
      },
      firm: { id: row.firms.id, name: row.firms.name, gstin: row.firms.gstin },
    };
  }

  async createFirm(input: { firmName: string; gstin: string | null; you: Profile }): Promise<
    AccountResult<Firm>
  > {
    const made = await this.client.rpc("create_firm", { firm_name: input.firmName });
    if (made.error) return refusal(made.error);
    const gstin = input.gstin?.trim() ? input.gstin.trim().toUpperCase() : null;
    if (gstin) {
      const set = await this.client.rpc("set_firm_gstin", { firm_gstin: gstin });
      if (set.error) return refusal(set.error);
    }
    return { ok: true, value: { id: made.data as string, name: input.firmName.trim(), gstin } };
  }

  async listMembers(): Promise<AccountResult<Member[]>> {
    const { data, error } = await this.client.rpc("list_members", {});
    if (error) return refusal(error);
    return {
      ok: true,
      value: (data ?? []).map((r) => ({
        userId: r.user_id,
        email: r.email,
        name: null,
        role: r.role,
      })),
    };
  }

  async listInvites(): Promise<AccountResult<PendingInvite[]>> {
    // RLS shows invites to admins only; say so rather than return an empty list.
    const session = await this.currentSession();
    if (session?.member.role !== "admin") {
      return { ok: false, code: "forbidden", message: "Admins only." };
    }
    const { data, error } = await this.client
      .from("invites")
      .select("id, email, role, expires_at, accepted_at");
    if (error) return refusal(error);
    const now = Date.now();
    return {
      ok: true,
      value: (data ?? [])
        .filter((i) => !i.accepted_at && Date.parse(i.expires_at) > now)
        .map((i) => ({ id: i.id, email: i.email, role: i.role as Role, expiresAt: i.expires_at })),
    };
  }

  async inviteMember(email: string, role: Role): Promise<AccountResult<{ token: string }>> {
    const { data, error } = await this.client.rpc("invite_member", {
      invite_email: email,
      invite_role: role,
    });
    if (error) return refusal(error);
    return { ok: true, value: { token: data as string } };
  }

  async acceptInvite(token: string, _you: Profile): Promise<AccountResult<Firm>> {
    const { data, error } = await this.client.rpc("accept_invite", { invite_token: token });
    if (error) return refusal(error, "invite_invalid");
    const session = await this.currentSession();
    return { ok: true, value: session?.firm ?? { id: data as string, name: "", gstin: null } };
  }

  async setMemberRole(userId: string, role: Role): Promise<AccountResult<null>> {
    // 0001 grants admins UPDATE on members; 0003's trigger refuses the last
    // admin's demotion (23514). RLS makes a staff caller's update touch nothing.
    const { data, error } = await this.client
      .from("members")
      .update({ role })
      .eq("user_id", userId)
      .select("user_id");
    if (error) return refusal(error);
    if (!data || data.length === 0) {
      return { ok: false, code: "forbidden", message: "No such member, or not an admin." };
    }
    return { ok: true, value: null };
  }

  async removeMember(userId: string): Promise<AccountResult<null>> {
    const { error } = await this.client.rpc("remove_member", { target_user: userId });
    if (error) return refusal(error);
    return { ok: true, value: null };
  }

  // -------------------------------------------------------------------------
  // Clients + periods (S14, 04 §4). RLS scopes every row to the caller's firm
  // (`clients_select`/`clients_write`, `periods_select/insert/update`);
  // `delete_period` is the only path off a period (D-043). UNTESTED LIVE.
  // -------------------------------------------------------------------------

  async listClients(): Promise<AccountResult<Client[]>> {
    // RLS (`clients_select`) scopes the read to the caller's own firm.
    const { data, error } = await this.client.from("clients").select("*");
    if (error) throw new Error(`listClients: ${error.code} ${error.message}`);
    return { ok: true, value: (data ?? []).map(toClient) };
  }

  async createClient(input: ClientInput): Promise<AccountResult<Client>> {
    const bad = validateClientInput(input);
    if (bad) return bad;
    const norm = normalizeClientInput(input);
    const session = await this.currentSession();
    if (!session) return { ok: false, code: "forbidden", message: "Sign in to a firm first." };
    const { data, error } = await this.client
      .from("clients")
      .insert({
        firm_id: session.firm.id,
        name: norm.name,
        gstin: norm.gstin,
        qrmp: norm.qrmp,
        state_code: norm.stateCode,
      })
      .select("*");
    if (error) return refusal(error);
    return { ok: true, value: toClient((data ?? [])[0]) };
  }

  async updateClient(id: string, patch: Partial<ClientInput>): Promise<AccountResult<Client>> {
    const { data: existingRows, error: readError } = await this.client
      .from("clients")
      .select("*")
      .eq("id", id);
    if (readError) return refusal(readError);
    const existing = existingRows?.[0];
    if (!existing) return { ok: false, code: "not_found", message: "No such client." };
    const merged: ClientInput = {
      name: patch.name ?? existing.name,
      gstin: patch.gstin !== undefined ? patch.gstin : existing.gstin,
      qrmp: patch.qrmp ?? existing.qrmp,
      stateCode: patch.stateCode !== undefined ? patch.stateCode : existing.state_code,
    };
    const bad = validateClientInput(merged);
    if (bad) return bad;
    const norm = normalizeClientInput(merged);
    const { data, error } = await this.client
      .from("clients")
      .update({ name: norm.name, gstin: norm.gstin, qrmp: norm.qrmp, state_code: norm.stateCode })
      .eq("id", id)
      .select("*");
    if (error) return refusal(error);
    return { ok: true, value: toClient((data ?? [])[0]) };
  }

  async listPeriods(clientId: string): Promise<AccountResult<Period[]>> {
    const { data, error } = await this.client.from("periods").select("*").eq("client_id", clientId);
    if (error) throw new Error(`listPeriods: ${error.code} ${error.message}`);
    return {
      ok: true,
      value: (data ?? []).map(toPeriod).sort((a, b) => a.taxPeriod.localeCompare(b.taxPeriod)),
    };
  }

  async ensurePeriod(clientId: string, taxPeriod: string): Promise<AccountResult<Period>> {
    const existing = await this.client
      .from("periods")
      .select("*")
      .eq("client_id", clientId)
      .eq("tax_period", taxPeriod);
    if (existing.error) return refusal(existing.error);
    if (existing.data && existing.data.length > 0)
      return { ok: true, value: toPeriod(existing.data[0]) };

    const { data: clientRows, error: clientError } = await this.client
      .from("clients")
      .select("*")
      .eq("id", clientId);
    if (clientError) return refusal(clientError);
    const client = clientRows?.[0];
    if (!client) return { ok: false, code: "not_found", message: "No such client." };

    const { data, error } = await this.client
      .from("periods")
      .insert({
        firm_id: client.firm_id,
        client_id: clientId,
        tax_period: taxPeriod,
        cycle: client.qrmp ? "qrmp" : "monthly",
      })
      .select("*");
    if (error) return refusal(error);
    return { ok: true, value: toPeriod((data ?? [])[0]) };
  }

  async deletePeriod(periodId: string, confirmTaxPeriod: string): Promise<AccountResult<null>> {
    const { error } = await this.client.rpc("delete_period", {
      target_period_id: periodId,
      confirm_tax_period: confirmTaxPeriod,
    });
    if (error) return refusal(error, "refused");
    return { ok: true, value: null };
  }

  // -------------------------------------------------------------------------
  // History + firm deletion (S17). RLS scopes every read to the caller's
  // firm; `delete_firm` (0005) is admin-only and name-confirmed. UNTESTED
  // LIVE; the SQL is proven in supabase/tests/retention.test.sql.
  // -------------------------------------------------------------------------

  /** `periodId` is the `periods.id` of the client-period. */
  async listPeriodHistory(_clientId: string, periodId: string): Promise<PeriodHistoryEntry[]> {
    const batches = await this.client.from("import_batches").select("*").eq("period_id", periodId);
    if (batches.error)
      throw new Error(`listPeriodHistory: ${batches.error.code} ${batches.error.message}`);
    const docs = await this.client
      .from("documents")
      .select("id, supplier_name, supplier_gstin, invoice_no")
      .eq("period_id", periodId);
    if (docs.error) throw new Error(`listPeriodHistory: ${docs.error.code} ${docs.error.message}`);
    const byId = new Map(
      ((docs.data ?? []) as HistoryDocumentRow[]).map((d) => [
        d.id,
        { supplierName: d.supplier_name, supplierGstin: d.supplier_gstin, invoiceNo: d.invoice_no },
      ]),
    );

    const entries: PeriodHistoryEntry[] = (batches.data ?? []).map((b) => ({
      kind: "import",
      at: b.created_at,
      batch: {
        id: b.id,
        kind: b.kind as BatchKind,
        documents: Number((b.row_counts as { documents?: number } | null)?.documents ?? 0),
        sourceFingerprint: b.source_fingerprint,
      },
    }));
    if (byId.size > 0) {
      const ev = await this.client
        .from("audit_events")
        .select("*")
        .in("subject_id", [...byId.keys()]);
      if (ev.error) throw new Error(`listPeriodHistory: ${ev.error.code} ${ev.error.message}`);
      for (const event of (ev.data ?? []) as AuditEventRow[]) {
        entries.push({
          kind: "event",
          at: event.created_at,
          event,
          document: byId.get(event.subject_id) ?? null,
        });
      }
    }

    // D-062 open item: `record_export` (0006) seals its `export` audit event
    // against the period itself (subject_id = periods.id), not a document —
    // the document walk above never sees it. Mirrors LocalStore's S24b fix
    // (`listExportEvents()` filtered to `action = "export"`).
    const periodEv = await this.client
      .from("audit_events")
      .select("*")
      .eq("subject_id", periodId)
      .eq("action", "export");
    if (periodEv.error)
      throw new Error(`listPeriodHistory: ${periodEv.error.code} ${periodEv.error.message}`);
    for (const event of (periodEv.data ?? []) as AuditEventRow[]) {
      entries.push({ kind: "event", at: event.created_at, event, document: null });
    }

    return entries.sort(
      (a, b) =>
        Date.parse(a.at) - Date.parse(b.at) ||
        (a.kind === "event" && b.kind === "event" && a.event.subject_id === b.event.subject_id
          ? a.event.seq - b.event.seq
          : 0),
    );
  }

  // -------------------------------------------------------------------------
  // Export + tie-out + deemed (S11; S18b). `recordExport` calls 0006's
  // `record_export` (tenancy checked in the body, the `export` audit event in
  // the same transaction); the tie-out figure is read and written on
  // `tieout_inputs` directly, where 0006's triggers stamp the caller and chain
  // an `ims:tieout_input` event for every change. `periodId` is the
  // `periods.id` here, as in `getWorklist`. UNTESTED LIVE (keys row 1). The
  // listing reads and the bulk deem still have no RPC, so they refuse
  // honestly; M1 runs on LocalStore (D-051).
  // -------------------------------------------------------------------------

  async recordExport(input: RecordExportInput): Promise<AccountResult<ExportRecord>> {
    const { data, error } = await this.client.rpc("record_export", {
      period_id: input.periodId,
      kind: input.kind,
      action_counts: input.actionCounts,
      content_hash: input.contentHash,
    });
    if (error || !data) return refusal(error ?? { code: "XX000", message: "no row returned" });
    return {
      ok: true,
      value: {
        id: data.id,
        clientId: input.clientId,
        periodId: input.periodId,
        kind: input.kind,
        actionCounts: { ...input.actionCounts },
        contentHash: input.contentHash,
        createdAt: data.created_at,
        actorName: data.actor_name,
        actorEmail: data.actor_email,
      },
    };
  }

  async listExports(_clientId: string, _periodId: string): Promise<ExportRecord[]> {
    throw new Error(`listExports: ${S11_NOT_DEPLOYED}`);
  }

  async listExportEvents(): Promise<AuditEventRow[]> {
    const { data, error } = await this.client
      .from("audit_events")
      .select("*")
      .eq("action", "export");
    if (error) throw new Error(`listExportEvents: ${error.code} ${error.message}`);
    return ((data ?? []) as AuditEventRow[]).sort(
      (a, b) => Date.parse(a.created_at) - Date.parse(b.created_at),
    );
  }

  async getTieoutInput(_clientId: string, periodId: string): Promise<number | null> {
    const { data, error } = await this.client
      .from("tieout_inputs")
      .select("rule37a_amount")
      .eq("period_id", periodId);
    if (error) throw new Error(`getTieoutInput: ${error.code} ${error.message}`);
    return data?.[0]?.rule37a_amount ?? null;
  }

  async setTieoutInput(
    _clientId: string,
    periodId: string,
    amount: number | null,
  ): Promise<AccountResult<null>> {
    if (amount !== null && (!Number.isFinite(amount) || amount < 0)) {
      return {
        ok: false,
        code: "refused",
        message: "the rule-37A reversal is a non-negative amount",
      };
    }
    const next = amount === null ? null : Math.round(amount * 100) / 100;
    const { error } = await this.client
      .from("tieout_inputs")
      .upsert({ period_id: periodId, rule37a_amount: next });
    if (error) return refusal(error);
    return { ok: true, value: null };
  }

  async listPeriodDocuments(_clientId: string, _periodId: string): Promise<PeriodDocument[]> {
    throw new Error(`listPeriodDocuments: ${S11_NOT_DEPLOYED}`);
  }

  async deemDocuments(docIds: string[]): Promise<Array<{ id: string; result: ApplyResult }>> {
    return docIds.map((id) => ({
      id,
      result: { ok: false, code: "refused", message: S11_NOT_DEPLOYED },
    }));
  }

  async deleteFirm(confirmFirmName: string): Promise<AccountResult<{ deletionLogId: string }>> {
    const session = await this.currentSession();
    if (!session) return { ok: false, code: "forbidden", message: "Sign in to a firm first." };
    const { data, error } = await this.client.rpc("delete_firm", {
      target_firm_id: session.firm.id,
      confirm_firm_name: confirmFirmName,
    });
    if (error) return refusal(error, "refused");
    return { ok: true, value: { deletionLogId: data as string } };
  }
}
