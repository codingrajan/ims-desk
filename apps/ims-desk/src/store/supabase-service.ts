// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * `SupabaseServiceStore` — the service-role half of the Supabase adapter
 * (S18 packet point 4b; the S20 open item in `src/email/firmRecipients.ts`).
 * A server cron has no signed-in user, so `SupabaseStore.listMembers()`
 * (which calls `list_members()` as `authenticated`, scoped by
 * `auth_firm_id()`) cannot answer "who are firm X's admins?". This class
 * can, because it is handed a service-role client, which bypasses RLS.
 *
 * Where it may be used — ROUTE HANDLERS ONLY (05 §6: the service-role key
 * lives in `app/api/**` and nowhere else):
 * - This file never reads the environment and never constructs a client. The
 *   only constructor of a service-role client is
 *   `src/app/api/_lib/serviceClient.ts`; `serviceClient.test.ts` fails if the
 *   key name or that module is referenced from any file outside `app/api/`.
 * - `LocalStore` has no equivalent and keeps refusing session-less callers
 *   (`listMembers()` → `forbidden`), which is also tested there.
 *
 * Reads, never writes: `members` for the firm's admin user ids, then Auth's
 * admin API for each address (emails live in `auth.users`, which PostgREST
 * does not expose). UNTESTED LIVE until keys row 1 (D-051/D-052); proven here
 * against a structural fake.
 */
import type { AccountResult, Role } from "./types";

interface PostgrestError {
  code: string;
  message: string;
}

interface Result<T> {
  data: T | null;
  error: PostgrestError | null;
}

interface MemberFilter extends PromiseLike<Result<Array<{ user_id: string; role: Role }>>> {
  eq(column: "firm_id" | "role", value: string): MemberFilter;
}

/** The slice of a service-role `@supabase/supabase-js` client this store calls. */
export interface ServiceSupabaseLike {
  from(table: "members"): { select(columns: "user_id, role"): MemberFilter };
  auth: {
    admin: {
      getUserById(id: string): PromiseLike<{
        data: { user: { id: string; email?: string | null } | null };
        error: { message: string } | null;
      }>;
    };
  };
}

export class SupabaseServiceStore {
  constructor(private readonly client: ServiceSupabaseLike) {}

  /**
   * The email addresses of firm `firmId`'s admin members, for server crons
   * (the T-3 digest). An admin with no address on file is skipped, not an
   * error; zero admins with an address is an empty list (the caller says
   * "nothing to send"). Any read error refuses the whole call — a partial
   * recipient list would silently drop someone.
   */
  async listFirmAdminEmails(firmId: string): Promise<AccountResult<string[]>> {
    if (!firmId) return { ok: false, code: "refused", message: "firmId is required" };
    const { data, error } = await this.client
      .from("members")
      .select("user_id, role")
      .eq("firm_id", firmId)
      .eq("role", "admin");
    if (error) return { ok: false, code: "refused", message: error.message };

    const emails: string[] = [];
    for (const row of data ?? []) {
      if (row.role !== "admin") continue; // belt and braces over the filter
      const got = await this.client.auth.admin.getUserById(row.user_id);
      if (got.error) return { ok: false, code: "refused", message: got.error.message };
      const email = got.data.user?.email?.trim();
      if (email) emails.push(email);
    }
    return { ok: true, value: emails };
  }
}

// ---------------------------------------------------------------------------
// Retention (S18b item 2, role-6 finding 2a). The service-role half of the
// 90-day purge: `purge_due_firms()` lists the firms whose window has elapsed
// (0006) and `purge_expired_firm(id)` (0005) deletes one, re-checking the
// window itself. Both are service_role-only in the database. Called only by
// `/api/cron/purge`; UNTESTED LIVE until keys row 1.
// ---------------------------------------------------------------------------

/** The slice of a service-role client the retention cron calls. */
export interface RetentionSupabaseLike {
  rpc(fn: "purge_due_firms"): PromiseLike<Result<string[]>>;
  rpc(fn: "purge_expired_firm", args: { target_firm_id: string }): PromiseLike<Result<string>>;
}

export type PurgeOutcome =
  | { ok: true; deletionLogId: string }
  | { ok: false; code: string; message: string };

export class SupabaseRetentionStore {
  constructor(private readonly client: RetentionSupabaseLike) {}

  /** Firm ids past their retention window, or a refusal on any read error. */
  async listDueFirms(): Promise<AccountResult<string[]>> {
    const { data, error } = await this.client.rpc("purge_due_firms");
    if (error) return { ok: false, code: "refused", message: error.message };
    return { ok: true, value: data ?? [] };
  }

  /** Hard-deletes one firm; the database refuses (55000) if its window has not elapsed. */
  async purgeFirm(firmId: string): Promise<PurgeOutcome> {
    const { data, error } = await this.client.rpc("purge_expired_firm", {
      target_firm_id: firmId,
    });
    if (error) return { ok: false, code: error.code, message: error.message };
    return { ok: true, deletionLogId: data ?? "" };
  }
}
