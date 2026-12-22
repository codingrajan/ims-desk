// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * `LocalStore` — the in-browser adapter (D-051). It stands in for the
 * database, so it does what the database does: `applyAction` runs the same
 * machine and gates `apply_action` runs server-side, and every event is
 * sealed with the JS equivalent of `audit_events_seal()` (sha256 over the
 * same canonical fields, src/kernel/audit.ts). State change and event are
 * written in one KV transaction, and actions are serialised per store.
 *
 * `putDocument` / `ingestVersion` are the per-document writes under
 * `ingestBatch` (S8b, `local-documents.ts`); they are not on `Store`.
 */
import { normalizeGstin, validateGstin } from "@/engine/gstin";
import { type Actor, type AuditEventRow, buildAuditEvent } from "@/kernel/audit";
import {
  type ActionRequest,
  type Supersession,
  type VersionRow,
  deem,
  supersede,
  transition,
} from "@/kernel/machine";
import { appendToChain } from "@newideas/kernel-approvals/store";
import {
  type IngestBatchInput,
  type IngestBatchResult,
  type Worklist,
  periodSubjectIdFor,
} from "./documents";
import { type EnumerableKV, type KV, isEnumerableKV } from "./kv";
import {
  getWorklistLocal,
  ingestBatchLocal,
  listPeriodDocumentsLocal,
  listPeriodHistoryLocal,
} from "./local-documents";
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

const docKey = (id: string) => `doc:${id}`;
const versionsKey = (docId: string) => `ver:${docId}`;
const auditKey = (subjectId: string) => `audit:${subjectId}`;
// S11: `exports` rows per client-period, the period subjects that carry an
// `export` event (the trial's firm-wide read), and `tieout_inputs`.
const exportsKey = (t: string, c: string, p: string) => `exports:${t}:${c}:${p}`;
const exportSubjectsKey = (t: string) => `export-subjects:${t}`;
const tieoutKey = (t: string, c: string, p: string) => `tieout:${t}:${c}:${p}`;

interface StoredTieout {
  rule37aAmount: number | null;
  enteredBy: string;
  enteredAt: string;
}

/** Kernel §3/§5: the statutory clock's actor. */
export const DEEMED_ACTOR: Actor = { kind: "system", id: null, name: "system:deemed" };

// ---------------------------------------------------------------------------
// S9 test hook (local*.ts only, per the packet's touch list). Simulates
// `apply_action` passing the kernel gate but never reaching the server, so
// Playwright can exercise the worklist's optimistic-revert + toast path
// (02-worklist.html "Action write failed") without a real backend. Guarded by
// `NEXT_PUBLIC_IMS_TEST_HOOKS`, set only for the e2e build — with it unset
// (any ordinary `next build`), `TEST_HOOKS_ENABLED` is the literal `false`
// and this whole block is dead code, eliminated from production bundles.
// ---------------------------------------------------------------------------
const TEST_HOOKS_ENABLED = process.env.NEXT_PUBLIC_IMS_TEST_HOOKS === "1";
let forceApplyActionFailure = false;
// D-053's CN one-tax-period pend limit is counted over a `carriedFrom` chain
// across periods (`#priorPends` below) — a fresh single-period import never
// builds one, so a Playwright test can't reach the gate through the UI alone.
// This lets a test fast-forward one document straight to "already pended in
// a prior period" without fabricating a whole second import.
const forcedPriorPends = new Map<string, number>();
const testRegistry = new Map<string, LocalStore>();

interface ImsTestHooks {
  forceApplyActionFailure(v: boolean): void;
  forcePriorPends(docId: string, n: number): void;
  auditEventCount(tenantId: string, docId: string): Promise<number>;
}

declare global {
  interface Window {
    __IMS_TEST_HOOKS__?: ImsTestHooks;
  }
}

if (TEST_HOOKS_ENABLED && typeof window !== "undefined") {
  window.__IMS_TEST_HOOKS__ = {
    forceApplyActionFailure(v: boolean) {
      forceApplyActionFailure = v;
    },
    forcePriorPends(docId: string, n: number) {
      forcedPriorPends.set(docId, n);
    },
    async auditEventCount(tenantId: string, docId: string) {
      const store = testRegistry.get(tenantId);
      return store ? (await store.listAuditEvents(docId)).length : 0;
    },
  };
}

// Accounts (S12): one firm per browser. Keys mirror 0001/0003's tables.
const FIRM_KEY = "acct:firm";
const MEMBERS_KEY = "acct:members";
const INVITES_KEY = "acct:invites";
const SESSION_KEY = "acct:session";
const INVITE_TTL_MS = 7 * 24 * 3600 * 1000; // 0003: now() + interval '7 days'
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

// Clients + periods (S14). "clients" is the SAME appKv key S7's
// `ui/data/clients.ts` seeds/reads (CLIENTS_KEY there) — one list, not a
// fork; this class adds validated CRUD + period lifecycle over it.
const CLIENTS_KEY = "clients";
const PERIODS_KEY = "periods";
const TAX_PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

/**
 * S17 (05 §3): the local `deletion_log` — the one key `deleteFirm` never
 * removes. Append-only; counts, never content.
 */
export const DELETION_LOG_KEY = "deletion_log";

export interface LocalDeletionLogEntry {
  id: string;
  firmIdWas: string;
  firmNameWas: string;
  requestedBy: string;
  scope: "firm:admin";
  rowCounts: { members: number; invites: number; clients: number; periods: number; keys: number };
  deletedAt: string;
}

interface StoredInvite extends PendingInvite {
  tokenHash: string;
  acceptedAt: string | null;
}

const refuse = (code: RefusalCode, message: string): Refusal => ({ ok: false, code, message });
const sameEmail = (a: string | null, b: string) => a?.toLowerCase() === b.toLowerCase();

async function sha256Hex(s: string): Promise<string> {
  const d = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function randomHex(bytes: number): string {
  const a = globalThis.crypto.getRandomValues(new Uint8Array(bytes));
  return [...a].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export interface LocalStoreContext {
  tenantId: string;
  actor: Actor;
}

export class LocalStore implements Store {
  #queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly kv: KV,
    private readonly ctx: LocalStoreContext,
  ) {
    if (TEST_HOOKS_ENABLED) testRegistry.set(ctx.tenantId, this);
  }

  /** Serialise every write, as the row lock in `apply_action` does. */
  #exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(fn, fn);
    this.#queue = run.catch(() => undefined);
    return run;
  }

  /** Tenancy as `apply_action` checks it: another firm's row does not exist. */
  async getDocument(id: string): Promise<StoredDocument | null> {
    const d = await this.kv.get<StoredDocument>(docKey(id));
    return d && d.tenantId === this.ctx.tenantId ? d : null;
  }

  async listAuditEvents(subjectId: string): Promise<AuditEventRow[]> {
    if (!(await this.getDocument(subjectId))) return [];
    return (await this.kv.get<AuditEventRow[]>(auditKey(subjectId))) ?? [];
  }

  async listVersions(docId: string): Promise<VersionRow[]> {
    if (!(await this.getDocument(docId))) return [];
    return (await this.kv.get<VersionRow[]>(versionsKey(docId))) ?? [];
  }

  ingestBatch(input: IngestBatchInput): Promise<IngestBatchResult> {
    return ingestBatchLocal(this, this.kv, this.ctx.tenantId, input);
  }

  getWorklist(clientId: string, periodId: string): Promise<Worklist> {
    return getWorklistLocal(this, this.kv, this.ctx.tenantId, clientId, periodId);
  }

  /** Seed a document born `open` on its first version (import). */
  putDocument(doc: StoredDocument, first: VersionRow): Promise<void> {
    return this.#exclusive(() =>
      this.kv.setMany([
        [docKey(doc.id), doc],
        [versionsKey(doc.id), [first]],
      ]),
    );
  }

  applyAction(docId: string, req: ActionRequest): Promise<ApplyResult> {
    return this.#exclusive(async () => {
      const doc = await this.getDocument(docId);
      if (!doc) {
        return { ok: false, code: "not_found", message: "no such document in this firm" };
      }
      const pendedInPriorPeriods =
        TEST_HOOKS_ENABLED && forcedPriorPends.has(doc.id)
          ? (forcedPriorPends.get(doc.id) as number)
          : await this.#priorPends(doc);
      const t = transition({ ...doc, pendedInPriorPeriods }, req);
      if (!t.ok) return t;

      if (TEST_HOOKS_ENABLED && forceApplyActionFailure) {
        throw new Error("apply_action: forced failure (S9 test hook)");
      }

      const event = await this.#append(
        buildAuditEvent({
          tenantId: doc.tenantId,
          subjectId: doc.id,
          versionId: t.versionId,
          action: t.auditAction,
          fromState: t.from,
          toState: t.to,
          actor: this.ctx.actor,
          reason: t.reason,
        }),
      );
      const next: StoredDocument = {
        ...doc,
        state: t.to,
        stateMeta: { ...doc.stateMeta, version_id: t.versionId },
      };
      await this.kv.setMany([
        [docKey(doc.id), next],
        [auditKey(doc.id), event.all],
      ]);
      return { ok: true, state: t.to, event: event.row };
    });
  }

  /**
   * A re-import of `docId`'s content (D-031): unchanged → nothing; changed →
   * a new version superseding the current one, the document reopened on it,
   * and an `ims:supersede` event. The current version row is never rewritten.
   */
  ingestVersion(
    docId: string,
    next: { id?: string; contentHash: string; sourceBatchId: string | null },
  ): Promise<Supersession | { changed: false; notFound: true }> {
    return this.#exclusive(async () => {
      const doc = await this.getDocument(docId);
      if (!doc) return { changed: false, notFound: true } as const;
      const versions = (await this.kv.get<VersionRow[]>(versionsKey(docId))) ?? [];
      const current = versions.find((v) => v.id === doc.currentVersionId);
      if (!current) throw new Error(`document ${docId} has no current version row`);

      const s = supersede(
        { state: doc.state, current },
        { ...next, id: next.id ?? globalThis.crypto.randomUUID() },
      );
      if (!s.changed) return s;

      const event = await this.#append(
        buildAuditEvent({
          tenantId: doc.tenantId,
          subjectId: doc.id,
          versionId: s.version.id,
          action: s.auditAction,
          fromState: s.from,
          toState: s.to,
          actor: this.ctx.actor,
          reason: "changed re-import",
          meta: { supersedes_version_id: current.id },
        }),
      );
      await this.kv.setMany([
        [versionsKey(docId), [...versions, s.version]],
        [docKey(docId), { ...doc, state: s.to, currentVersionId: s.version.id }],
        [auditKey(docId), event.all],
      ]);
      return s;
    });
  }

  // -------------------------------------------------------------------------
  // Export + tie-out + deemed (S11). The `exports` row and its `export` audit
  // event are one KV transaction, as `record_export` would be one Postgres
  // transaction. Period-level events hang on `periodSubjectIdFor`.
  // -------------------------------------------------------------------------

  recordExport(input: RecordExportInput): Promise<AccountResult<ExportRecord>> {
    return this.#exclusive(async () => {
      if (!/^[0-9a-f]{64}$/.test(input.contentHash)) {
        return refuse("refused", "content hash must be a sha256 hex digest");
      }
      if (input.actionCounts.total <= 0) {
        return refuse("refused", "an export with no actions is never recorded");
      }
      const t = this.ctx.tenantId;
      const subject = await periodSubjectIdFor(t, input.clientId, input.periodId);
      const key = exportsKey(t, input.clientId, input.periodId);
      const prior = (await this.kv.get<ExportRecord[]>(key)) ?? [];
      const id = globalThis.crypto.randomUUID();
      const event = await this.#append(
        buildAuditEvent({
          tenantId: t,
          subjectId: subject,
          versionId: subject,
          action: "export",
          fromState: prior.length > 0 ? "exported" : "in_progress",
          toState: "exported",
          actor: this.ctx.actor,
          reason: null,
          contentHash: input.contentHash,
          meta: {
            export_id: id,
            kind: input.kind,
            period: input.periodId,
            action_counts: {
              accept: input.actionCounts.accept,
              reject: input.actionCounts.reject,
              pend: input.actionCounts.pend,
              total: input.actionCounts.total,
            },
          },
        }),
      );
      const record: ExportRecord = {
        id,
        clientId: input.clientId,
        periodId: input.periodId,
        kind: input.kind,
        actionCounts: { ...input.actionCounts },
        contentHash: input.contentHash,
        createdAt: event.row.created_at,
        actorName: this.ctx.actor.name,
        actorEmail: this.ctx.actor.email ?? null,
      };
      const subjects = (await this.kv.get<string[]>(exportSubjectsKey(t))) ?? [];
      await this.kv.setMany([
        [key, [...prior, record]],
        [auditKey(subject), event.all],
        [exportSubjectsKey(t), subjects.includes(subject) ? subjects : [...subjects, subject]],
      ]);
      return { ok: true, value: record };
    });
  }

  async listExports(clientId: string, periodId: string): Promise<ExportRecord[]> {
    const all =
      (await this.kv.get<ExportRecord[]>(exportsKey(this.ctx.tenantId, clientId, periodId))) ?? [];
    return [...all].reverse();
  }

  async listExportEvents(): Promise<AuditEventRow[]> {
    const subjects = (await this.kv.get<string[]>(exportSubjectsKey(this.ctx.tenantId))) ?? [];
    const out: AuditEventRow[] = [];
    for (const s of subjects) {
      const chain = (await this.kv.get<AuditEventRow[]>(auditKey(s))) ?? [];
      out.push(...chain.filter((e) => e.action === "export" && e.tenant_id === this.ctx.tenantId));
    }
    return out.sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
  }

  async getTieoutInput(clientId: string, periodId: string): Promise<number | null> {
    const row = await this.kv.get<StoredTieout>(tieoutKey(this.ctx.tenantId, clientId, periodId));
    return row?.rule37aAmount ?? null;
  }

  setTieoutInput(
    clientId: string,
    periodId: string,
    amount: number | null,
  ): Promise<AccountResult<null>> {
    return this.#exclusive(async () => {
      if (amount !== null && (!Number.isFinite(amount) || amount < 0)) {
        return refuse("refused", "the rule-37A reversal is a non-negative amount");
      }
      const t = this.ctx.tenantId;
      const key = tieoutKey(t, clientId, periodId);
      const prev = (await this.kv.get<StoredTieout>(key))?.rule37aAmount ?? null;
      const next = amount === null ? null : Math.round(amount * 100) / 100;
      if (prev === next) return { ok: true, value: null };
      const subject = await periodSubjectIdFor(t, clientId, periodId);
      const event = await this.#append(
        buildAuditEvent({
          tenantId: t,
          subjectId: subject,
          versionId: subject,
          action: "ims:tieout_input",
          fromState: prev === null ? "unentered" : String(prev),
          toState: next === null ? "unentered" : String(next),
          actor: this.ctx.actor,
          reason: "rule 37A / s.16(2)(c) reversal, CA-entered",
        }),
      );
      const row: StoredTieout = {
        rule37aAmount: next,
        enteredBy: this.ctx.actor.name,
        enteredAt: event.row.created_at,
      };
      await this.kv.setMany([
        [key, row],
        [auditKey(subject), event.all],
      ]);
      return { ok: true, value: null };
    });
  }

  listPeriodDocuments(clientId: string, periodId: string): Promise<PeriodDocument[]> {
    return listPeriodDocumentsLocal(this, this.kv, this.ctx.tenantId, clientId, periodId);
  }

  deemDocuments(docIds: string[]): Promise<Array<{ id: string; result: ApplyResult }>> {
    return this.#exclusive(async () => {
      const out: Array<{ id: string; result: ApplyResult }> = [];
      for (const id of docIds) {
        const doc = await this.getDocument(id);
        if (!doc) {
          out.push({ id, result: refuse("not_found", "no such document in this firm") });
          continue;
        }
        const t = deem({ ...doc, pendedInPriorPeriods: 0 });
        if (!t.ok) {
          out.push({ id, result: t });
          continue;
        }
        const event = await this.#append(
          buildAuditEvent({
            tenantId: doc.tenantId,
            subjectId: doc.id,
            versionId: t.versionId,
            action: t.auditAction,
            fromState: t.from,
            toState: t.to,
            actor: DEEMED_ACTOR,
            reason: null,
          }),
        );
        await this.kv.setMany([
          [
            docKey(doc.id),
            { ...doc, state: t.to, stateMeta: { ...doc.stateMeta, version_id: t.versionId } },
          ],
          [auditKey(doc.id), event.all],
        ]);
        out.push({ id, result: { ok: true, state: t.to, event: event.row } });
      }
      return out;
    });
  }

  // -------------------------------------------------------------------------
  // Accounts (S12). The same refusals 0003 raises, against this browser's
  // one firm. The session is a local profile id: no password, nothing sent.
  // `ctx` is the kernel's actor and plays no part here.
  // -------------------------------------------------------------------------

  async #accounts() {
    const [firm, members, invites, sessionId] = await Promise.all([
      this.kv.get<Firm>(FIRM_KEY),
      this.kv.get<Member[]>(MEMBERS_KEY),
      this.kv.get<StoredInvite[]>(INVITES_KEY),
      this.kv.get<string | null>(SESSION_KEY),
    ]);
    const all = members ?? [];
    const me = all.find((m) => m.userId === sessionId) ?? null;
    return { firm: firm ?? null, members: all, invites: invites ?? [], me };
  }

  async currentSession(): Promise<Session | null> {
    const { firm, me } = await this.#accounts();
    return firm && me ? { member: me, firm } : null;
  }

  createFirm(input: { firmName: string; gstin: string | null; you: Profile }): Promise<
    AccountResult<Firm>
  > {
    return this.#exclusive(async () => {
      const name = input.firmName.trim();
      if (!name) return refuse("refused", "Firm name is required.");
      const gstin = input.gstin?.trim() ? normalizeGstin(input.gstin) : null;
      if (gstin && !validateGstin(gstin).valid) {
        return refuse("refused", `${gstin} is not a valid GSTIN.`);
      }
      const profile = this.#profile(input.you);
      if (!profile.ok) return profile;
      if ((await this.#accounts()).firm) {
        return refuse("conflict", "This browser already holds a firm.");
      }
      const firm: Firm = { id: globalThis.crypto.randomUUID(), name, gstin };
      const admin: Member = {
        userId: globalThis.crypto.randomUUID(),
        ...profile.value,
        role: "admin",
      };
      await this.kv.setMany([
        [FIRM_KEY, firm],
        [MEMBERS_KEY, [admin]],
        [INVITES_KEY, []],
        [SESSION_KEY, admin.userId],
      ]);
      return { ok: true, value: firm };
    });
  }

  async listMembers(): Promise<AccountResult<Member[]>> {
    const { members, me } = await this.#accounts();
    if (!me) return refuse("forbidden", "Sign in to a firm first.");
    return { ok: true, value: members };
  }

  async listInvites(): Promise<AccountResult<PendingInvite[]>> {
    const { invites, me } = await this.#accounts();
    if (me?.role !== "admin") return refuse("forbidden", "Admins only.");
    const now = Date.now();
    return {
      ok: true,
      value: invites
        .filter((i) => !i.acceptedAt && Date.parse(i.expiresAt) > now)
        .map(({ id, email, role, expiresAt }) => ({ id, email, role, expiresAt })),
    };
  }

  inviteMember(email: string, role: Role): Promise<AccountResult<{ token: string }>> {
    return this.#exclusive(async () => {
      const { members, invites, me } = await this.#accounts();
      if (me?.role !== "admin") return refuse("forbidden", "Only an admin can invite.");
      if (role !== "admin" && role !== "staff")
        return refuse("refused", "Role must be admin or staff.");
      const norm = email.trim().toLowerCase();
      if (!EMAIL_RE.test(norm)) return refuse("refused", "Enter a valid email.");
      if (members.some((m) => sameEmail(m.email, norm))) {
        return refuse("conflict", `${norm} is already a member of this firm.`);
      }
      const token = randomHex(24);
      const invite: StoredInvite = {
        id: globalThis.crypto.randomUUID(),
        email: norm,
        role,
        expiresAt: new Date(Date.now() + INVITE_TTL_MS).toISOString(),
        tokenHash: await sha256Hex(token),
        acceptedAt: null,
      };
      const kept = invites.filter((i) => i.acceptedAt || !sameEmail(i.email, norm));
      await this.kv.set(INVITES_KEY, [...kept, invite]);
      return { ok: true, value: { token } };
    });
  }

  acceptInvite(token: string, you: Profile): Promise<AccountResult<Firm>> {
    return this.#exclusive(async () => {
      const { firm, members, invites } = await this.#accounts();
      const hash = await sha256Hex(token);
      const invite = invites.find((i) => i.tokenHash === hash);
      if (!firm || !invite) return refuse("not_found", "No such invite.");
      if (invite.acceptedAt) return refuse("invite_invalid", "This invite has already been used.");
      if (Date.parse(invite.expiresAt) <= Date.now()) {
        return refuse("invite_invalid", "This invite has expired. Ask an admin for a new one.");
      }
      const profile = this.#profile(you);
      if (!profile.ok) return profile;
      if (!sameEmail(invite.email, profile.value.email)) {
        return refuse("forbidden", `This invite is for ${invite.email}.`);
      }
      if (members.some((m) => sameEmail(m.email, profile.value.email))) {
        return refuse("forbidden", `${profile.value.email} already belongs to a firm.`);
      }
      const member: Member = {
        userId: globalThis.crypto.randomUUID(),
        ...profile.value,
        role: invite.role,
      };
      await this.kv.setMany([
        [MEMBERS_KEY, [...members, member]],
        [
          INVITES_KEY,
          invites.map((i) =>
            i.id === invite.id ? { ...i, acceptedAt: new Date().toISOString() } : i,
          ),
        ],
        [SESSION_KEY, member.userId],
      ]);
      return { ok: true, value: firm };
    });
  }

  setMemberRole(userId: string, role: Role): Promise<AccountResult<null>> {
    return this.#exclusive(async () => {
      const { members, me } = await this.#accounts();
      if (me?.role !== "admin") return refuse("forbidden", "Only an admin can change roles.");
      if (role !== "admin" && role !== "staff")
        return refuse("refused", "Role must be admin or staff.");
      const target = members.find((m) => m.userId === userId);
      if (!target) return refuse("not_found", "No such member in this firm.");
      if (target.role === "admin" && role !== "admin" && this.#lastAdmin(members, userId)) {
        return refuse("last_admin", "A firm must keep at least one admin.");
      }
      await this.kv.set(
        MEMBERS_KEY,
        members.map((m) => (m.userId === userId ? { ...m, role } : m)),
      );
      return { ok: true, value: null };
    });
  }

  removeMember(userId: string): Promise<AccountResult<null>> {
    return this.#exclusive(async () => {
      const { members, me } = await this.#accounts();
      if (me?.role !== "admin") return refuse("forbidden", "Only an admin can remove members.");
      const target = members.find((m) => m.userId === userId);
      if (!target) return refuse("not_found", "No such member in this firm.");
      if (target.role === "admin" && this.#lastAdmin(members, userId)) {
        return refuse("last_admin", "The last admin cannot be removed.");
      }
      const entries: Array<readonly [string, unknown]> = [
        [MEMBERS_KEY, members.filter((m) => m.userId !== userId)],
      ];
      if (userId === me.userId) entries.push([SESSION_KEY, null]);
      await this.kv.setMany(entries);
      return { ok: true, value: null };
    });
  }

  // -------------------------------------------------------------------------
  // Clients + periods (S14, 04 §4). Local mode: one firm per browser, same as
  // accounts above — `firmId` on a stored row is the current firm's id once
  // one exists, else the "local" placeholder pre-signup demo clients carry.
  // -------------------------------------------------------------------------

  async #firmId(): Promise<string> {
    return (await this.#accounts()).firm?.id ?? "local";
  }

  async #allClients(): Promise<Client[]> {
    return (await this.kv.get<Client[]>(CLIENTS_KEY)) ?? [];
  }

  async #allPeriods(): Promise<Period[]> {
    return (await this.kv.get<Period[]>(PERIODS_KEY)) ?? [];
  }

  #validateClientInput(input: ClientInput): Refusal | null {
    if (!input.name.trim()) return refuse("refused", "Client name is required.");
    if (input.gstin) {
      const gstin = normalizeGstin(input.gstin);
      const v = validateGstin(gstin);
      if (!v.valid) {
        return refuse(
          "refused",
          v.reason === "checksum_mismatch"
            ? `${gstin} fails the GSTIN check digit.`
            : `${gstin} is not a valid GSTIN.`,
        );
      }
    }
    if (input.stateCode && !/^\d{2}$/.test(input.stateCode)) {
      return refuse("refused", "State code must be two digits.");
    }
    return null;
  }

  #normalizeClientInput(input: ClientInput): ClientInput {
    const gstin = input.gstin?.trim() ? normalizeGstin(input.gstin) : null;
    const stateCode = input.stateCode?.trim() || gstin?.slice(0, 2) || null;
    return { name: input.name.trim(), gstin, qrmp: input.qrmp, stateCode };
  }

  async listClients(): Promise<AccountResult<Client[]>> {
    return { ok: true, value: await this.#allClients() };
  }

  createClient(input: ClientInput): Promise<AccountResult<Client>> {
    return this.#exclusive(async () => {
      const bad = this.#validateClientInput(input);
      if (bad) return bad;
      const norm = this.#normalizeClientInput(input);
      const clients = await this.#allClients();
      const client: Client = {
        id: globalThis.crypto.randomUUID(),
        firmId: await this.#firmId(),
        ...norm,
      };
      await this.kv.set(CLIENTS_KEY, [...clients, client]);
      return { ok: true, value: client };
    });
  }

  updateClient(id: string, patch: Partial<ClientInput>): Promise<AccountResult<Client>> {
    return this.#exclusive(async () => {
      const clients = await this.#allClients();
      const existing = clients.find((c) => c.id === id);
      if (!existing) return refuse("not_found", "No such client.");
      const merged: ClientInput = {
        name: patch.name ?? existing.name,
        gstin: patch.gstin !== undefined ? patch.gstin : existing.gstin,
        qrmp: patch.qrmp ?? existing.qrmp,
        stateCode: patch.stateCode !== undefined ? patch.stateCode : existing.stateCode,
      };
      const bad = this.#validateClientInput(merged);
      if (bad) return bad;
      const norm = this.#normalizeClientInput(merged);
      const next: Client = { ...existing, ...norm };
      await this.kv.set(
        CLIENTS_KEY,
        clients.map((c) => (c.id === id ? next : c)),
      );
      return { ok: true, value: next };
    });
  }

  async listPeriods(clientId: string): Promise<AccountResult<Period[]>> {
    const periods = (await this.#allPeriods())
      .filter((p) => p.clientId === clientId)
      .sort((a, b) => a.taxPeriod.localeCompare(b.taxPeriod));
    return { ok: true, value: periods };
  }

  ensurePeriod(clientId: string, taxPeriod: string): Promise<AccountResult<Period>> {
    return this.#exclusive(async () => {
      if (!TAX_PERIOD_RE.test(taxPeriod)) {
        return refuse("refused", `'${taxPeriod}' is not a 'YYYY-MM' tax period.`);
      }
      const clients = await this.#allClients();
      const client = clients.find((c) => c.id === clientId);
      if (!client) return refuse("not_found", "No such client.");
      const periods = await this.#allPeriods();
      const existing = periods.find((p) => p.clientId === clientId && p.taxPeriod === taxPeriod);
      if (existing) return { ok: true, value: existing };
      const period: Period = {
        id: globalThis.crypto.randomUUID(),
        firmId: client.firmId,
        clientId,
        taxPeriod,
        cycle: client.qrmp ? "qrmp" : "monthly",
        status: "not_started",
      };
      await this.kv.set(PERIODS_KEY, [...periods, period]);
      return { ok: true, value: period };
    });
  }

  /** Admin-only, audited, double-confirmed (D-043) — the same shape 0001's `delete_period` RPC enforces. */
  deletePeriod(periodId: string, confirmTaxPeriod: string): Promise<AccountResult<null>> {
    return this.#exclusive(async () => {
      const { me } = await this.#accounts();
      if (me?.role !== "admin") return refuse("forbidden", "Only an admin can delete a period.");
      const periods = await this.#allPeriods();
      const target = periods.find((p) => p.id === periodId);
      if (!target) return refuse("not_found", "No such period.");
      if (target.taxPeriod !== confirmTaxPeriod) {
        return refuse("refused", "Confirmation does not match the period's tax period.");
      }
      const event = await this.#append(
        buildAuditEvent({
          tenantId: target.firmId,
          subjectId: target.id,
          versionId: target.id,
          action: "ims:period_deleted",
          fromState: target.status,
          toState: "deleted",
          actor: this.ctx.actor,
          reason: `confirmed tax_period ${target.taxPeriod}`,
        }),
      );
      await this.kv.setMany([
        [PERIODS_KEY, periods.filter((p) => p.id !== periodId)],
        [auditKey(target.id), event.all],
      ]);
      return { ok: true, value: null };
    });
  }

  // -------------------------------------------------------------------------
  // History + firm deletion (S17)
  // -------------------------------------------------------------------------

  listPeriodHistory(clientId: string, periodId: string): Promise<PeriodHistoryEntry[]> {
    return listPeriodHistoryLocal(this, this.kv, this.ctx.tenantId, clientId, periodId);
  }

  /**
   * 0005's `delete_firm`, locally: admin-only, confirmed by the firm's exact
   * name. The deletion log entry is written first; then every other key in
   * this KV — and in each of `alsoPurge` (the browser's separate kernel KV
   * holds the firm's documents) — is removed. One firm per browser, so
   * "every key but the log" is exactly the firm's data.
   */
  deleteFirm(
    confirmFirmName: string,
    alsoPurge: ReadonlyArray<EnumerableKV> = [],
  ): Promise<AccountResult<{ deletionLogId: string }>> {
    return this.#exclusive(async () => {
      const { firm, members, invites, me } = await this.#accounts();
      if (!firm || me?.role !== "admin") {
        return refuse("forbidden", "Only an admin can delete the firm.");
      }
      if (confirmFirmName !== firm.name) {
        return refuse("refused", "Confirmation does not match the firm's name.");
      }
      const kv = this.kv;
      if (!isEnumerableKV(kv)) {
        return refuse("refused", "This store cannot enumerate its keys; nothing was deleted.");
      }
      const doomed = (await kv.keys()).filter((k) => k !== DELETION_LOG_KEY);
      const entry: LocalDeletionLogEntry = {
        id: globalThis.crypto.randomUUID(),
        firmIdWas: firm.id,
        firmNameWas: firm.name,
        requestedBy: me.email ?? me.userId,
        scope: "firm:admin",
        rowCounts: {
          members: members.length,
          invites: invites.length,
          clients: (await this.#allClients()).length,
          periods: (await this.#allPeriods()).length,
          keys: doomed.length,
        },
        deletedAt: new Date().toISOString(),
      };
      const log = (await this.kv.get<LocalDeletionLogEntry[]>(DELETION_LOG_KEY)) ?? [];
      await kv.set(DELETION_LOG_KEY, [...log, entry]);
      await kv.delMany(doomed);
      for (const other of alsoPurge) {
        await other.delMany((await other.keys()).filter((k) => k !== DELETION_LOG_KEY));
      }
      return { ok: true, value: { deletionLogId: entry.id } };
    });
  }

  /** Local mode only: the profiles this browser holds, to continue as one. */
  async listProfiles(): Promise<Member[]> {
    return (await this.#accounts()).members;
  }

  /** Local mode only: "sign in" as a local profile (no password — single device). */
  async switchProfile(userId: string): Promise<AccountResult<null>> {
    const { members } = await this.#accounts();
    if (!members.some((m) => m.userId === userId)) return refuse("not_found", "No such profile.");
    await this.kv.set(SESSION_KEY, userId);
    return { ok: true, value: null };
  }

  async signOut(): Promise<void> {
    await this.kv.set(SESSION_KEY, null);
  }

  /** Local mode only: the email an invite names, so the join form can show it. */
  async inviteEmail(token: string): Promise<string | null> {
    const hash = await sha256Hex(token);
    return (await this.#accounts()).invites.find((i) => i.tokenHash === hash)?.email ?? null;
  }

  #profile(you: Profile): AccountResult<{ name: string; email: string }> {
    const name = you.name.trim();
    const email = you.email.trim().toLowerCase();
    if (!name) return refuse("refused", "Your name is required.");
    if (!EMAIL_RE.test(email)) return refuse("refused", "Enter a valid email.");
    return { ok: true, value: { name, email } };
  }

  #lastAdmin(members: Member[], userId: string): boolean {
    return !members.some((m) => m.role === "admin" && m.userId !== userId);
  }

  /** Seal `draft` onto its subject's chain; returns the row and the new chain (unwritten). */
  async #append(draft: ReturnType<typeof buildAuditEvent>) {
    const chain = (await this.kv.get<AuditEventRow[]>(auditKey(draft.subject_id))) ?? [];
    return appendToChain(chain, draft, {
      id: globalThis.crypto.randomUUID(),
      created_at: new Date().toISOString(),
    });
  }

  /** Ancestors via `carriedFrom` that were ever pended (the CN one-period gate). */
  async #priorPends(doc: StoredDocument): Promise<number> {
    let n = 0;
    const seen = new Set<string>([doc.id]);
    let id = doc.carriedFrom;
    while (id && !seen.has(id)) {
      seen.add(id);
      const ancestor = await this.kv.get<StoredDocument>(docKey(id));
      if (!ancestor) break;
      const events = (await this.kv.get<AuditEventRow[]>(auditKey(id))) ?? [];
      if (ancestor.state === "pending" || events.some((e) => e.to_state === "pending")) n++;
      id = ancestor.carriedFrom;
    }
    return n;
  }
}
