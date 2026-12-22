-- SPDX-License-Identifier: Apache-2.0
-- Copyright 2026 Rajan Agarwal
-- IMS Desk — initial schema.
--
-- Binding sources:
--   docs/ims-desk/04-architecture.md §4      (table list, RLS pattern, indexes, immutability rule,
--                                             tenancy bootstrap)
--   docs/shared/kernel-approvals.md §4       (audit_events schema — FROZEN, copied verbatim)
--   docs/shared/kernel-approvals.md §5       (clocks)
--   docs/ims-desk/05-security-privacy.md §2  (per-table RLS policy table, RPC tenancy rule)
--   docs/ims-desk/05-security-privacy.md §3  (deletion_log, period deletion)
--   DECISIONS.md D-031 (supersession), D-032 (header + rate-wise lines + versions),
--   D-033 (typed columns, no jsonb blobs), D-043 (tenancy bootstrap, audited period
--   deletion, default privileges, webhook replay control), D-047 (this file revised in place).
--
-- Revision (S0b, D-047): revised in place rather than superseded by a 0002,
-- because no Supabase project has ever applied it. Forward-only discipline
-- begins at first deploy; from then on every change is a new numbered file.
-- The pre-revision file is the red evidence
-- (docs/agents/runs/migration-probe/2026-09-21-4b691b5-s0b-red.md).
--
-- Region: this migration is app-agnostic, but the project it runs against
-- MUST be provisioned in ap-south-1 (Mumbai) per 05-security-privacy.md §4 —
-- that is a Supabase *project setting*, not something this file can enforce.
--
-- Scope note: schema + RLS + the kernel audit trigger + the two tenancy RPCs
-- D-043 makes load-bearing (`create_firm`, `delete_period`). The RPCs that
-- perform state transitions and imports (`apply_action`, `ingest_batch`,
-- `record_export` — 04 §4, 05 §2) are feature code and are deliberately NOT
-- created here; until they exist, `documents`, `document_versions` and
-- `document_lines` have no write grant at all for `authenticated` (see grants
-- at the bottom), which already satisfies "the browser never writes `state`
-- directly" the hard way.

-- ============================================================================
-- 0. Extensions and default privileges
-- ============================================================================

-- pgcrypto lives in `extensions`, where every Supabase project already has it
-- (so both statements are no-ops there); on a bare cluster they create it in
-- the same place. The audit seal names it as `extensions.digest` so that its
-- search_path can be pinned empty.
create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions; -- digest() for the audit hash chain

-- Supabase ships
--   alter default privileges in schema public grant all on tables|functions|sequences
--     to anon, authenticated, service_role;
-- for the migration role, so every object any LATER migration creates would
-- arrive granted to the API roles, silently re-opening what section 5 closes
-- (D-043). Take the defaults back first, before this file creates anything.
-- No `for role`: this applies to the role running the migration, which is the
-- role whose defaults Supabase set.
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on functions from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;

-- ============================================================================
-- 1. Tenancy helpers (05 §2)
-- ============================================================================

create table firms (
  id         uuid primary key default gen_random_uuid(),
  name       text not null,
  created_at timestamptz not null default now()
);

create table members (
  user_id  uuid primary key references auth.users (id) on delete cascade,
  firm_id  uuid not null references firms (id) on delete cascade,
  role     text not null check (role in ('admin', 'staff'))
);

create index members_firm_id_idx on members (firm_id);

-- security definer helper: resolves the caller's tenant once so every RLS
-- policy below is a one-line, index-friendly equality check (04 §4, 05 §2).
create function auth_firm_id() returns uuid
language sql security definer stable
-- search_path is pinned empty and every object below is schema-qualified.
-- A security-definer function with a mutable search_path runs the caller's
-- resolution rules with the owner's privileges: anyone able to create an
-- object in a schema that resolves earlier than `public` could shadow
-- `members` and make this function return a firm_id of their choosing --
-- which would defeat every RLS policy in section 4 at once, since all of
-- them are one-line equality checks against this value.
set search_path = ''
as $$
  select firm_id from public.members where user_id = (select auth.uid())
$$;


-- companion helper for the admin-only write gates (billing/firm settings —
-- 05 §1: "Billing and firm settings ... are admin-only").
create function auth_role() returns text
language sql security definer stable
set search_path = ''
as $$
  select role from public.members where user_id = (select auth.uid())
$$;

-- ============================================================================
-- 2. Product tables (04 §4)
-- ============================================================================

create table clients (
  id               uuid primary key default gen_random_uuid(),
  firm_id          uuid not null references firms (id) on delete cascade,
  name             text not null,
  gstin            text, -- validated app-side (engine/gstin.ts); nullable — a
                          -- trader client using the firm's own flow may not
                          -- have a second GSTIN to key on at creation time.
  source_preset    text, -- 'tally' | 'busy' | 'zoho' | free text (D-008)
  qrmp             boolean not null default false,
  state_code       text,
  contact_defaults jsonb not null default '{}'::jsonb,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

create index clients_firm_id_idx on clients (firm_id);

create table mappings (
  id             uuid primary key default gen_random_uuid(),
  firm_id        uuid not null references firms (id) on delete cascade,
  client_id      uuid not null references clients (id) on delete cascade,
  source_preset  text not null,
  columns        jsonb not null,
  updated_at     timestamptz not null default now()
);

create index mappings_firm_id_idx on mappings (firm_id);
create index mappings_client_id_idx on mappings (client_id);

create table supplier_contacts (
  id         uuid primary key default gen_random_uuid(),
  firm_id    uuid not null references firms (id) on delete cascade,
  client_id  uuid not null references clients (id) on delete cascade,
  gstin      text,
  name       text,
  phone      text,
  email      text,
  created_at timestamptz not null default now()
);

create index supplier_contacts_firm_id_idx on supplier_contacts (firm_id);
create index supplier_contacts_client_id_idx on supplier_contacts (client_id);

create table periods (
  id          uuid primary key default gen_random_uuid(),
  firm_id     uuid not null references firms (id) on delete cascade,
  client_id   uuid not null references clients (id) on delete cascade,
  tax_period  text not null check (tax_period ~ '^\d{4}-(0[1-9]|1[0-2])$'), -- 'YYYY-MM'
  cycle       text not null check (cycle in ('monthly', 'qrmp')),
  status      text not null default 'not_started'
                check (status in ('not_started', 'in_progress', 'exported', 'done')),
  clock       jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- 04 §4 indexes: periods(firm_id, tax_period)
create index periods_firm_id_tax_period_idx on periods (firm_id, tax_period);
create unique index periods_client_tax_period_key on periods (client_id, tax_period);

create table import_batches (
  id                 uuid primary key default gen_random_uuid(),
  period_id          uuid not null references periods (id) on delete cascade,
  kind               text not null check (kind in ('register', 'ims', '2b')),
  row_counts         jsonb not null default '{}'::jsonb,
  error_report       jsonb not null default '{}'::jsonb,
  source_fingerprint text not null, -- sha256 of the parsed file, for re-import idempotency
  created_at         timestamptz not null default now()
);

create index import_batches_period_id_idx on import_batches (period_id);
create unique index import_batches_period_fingerprint_key
  on import_batches (period_id, source_fingerprint);

-- documents is the HEADER only (D-032): identity, classification, bucket,
-- trace and kernel state. The figures live in document_lines, one row per
-- rate per side, under the version current_version_id names — the per-side
-- jsonb blobs the pre-D-032 shape carried are gone (D-033: row size is a
-- measured budget).
create table documents (
  id                 uuid primary key default gen_random_uuid(),
  period_id          uuid not null references periods (id) on delete cascade,
  doc_type           text not null check (
                       doc_type in (
                         'b2b_invoice', 'debit_note', 'credit_note',
                         'isd_invoice', 'isd_credit_note', 'eco_document'
                       )
                     ),
  supplier_gstin     text, -- null for imports/BoE rows — no supplier GSTIN (PRD F2)
  supplier_name      text,
  invoice_no         text,
  invoice_no_norm    text,
  doc_date           date,
  eligibility        text,  -- 2B availability flag + s.17(5) blocked marker (free text, engine-owned)
  classification     text check (
                       classification in (
                         'excluded_rcm', 'excluded_import', 'excluded_isd', 'exempt', 'matchable'
                       )
                     ),
  bucket             text check (
                       bucket in (
                         'matched', 'mismatched', 'head_mismatch',
                         'not_filed', 'in_ims_only', 'cross_period'
                       )
                     ),
  rule_trace         text,
  state              text not null default 'open'
                       check (state in ('open', 'accepted', 'rejected', 'pending', 'deemed')),
  state_meta         jsonb not null default '{}'::jsonb,
  carried_from       uuid references documents (id) on delete set null,
  -- decided state binds to THIS version (D-031); FK added below, deferred,
  -- because a document and its first version are born in one transaction.
  current_version_id uuid not null,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

-- 04 §4 indexes
create index documents_period_id_bucket_idx on documents (period_id, bucket);
create index documents_period_id_state_idx on documents (period_id, state);
create index documents_supplier_gstin_period_id_idx on documents (supplier_gstin, period_id);

-- Kernel versions (D-031/D-032). A new version is minted on a changed
-- re-import (GSTR-1A) or a reopen; a decided version is never mutated — the
-- superseding version points back at it.
create table document_versions (
  id                    uuid primary key default gen_random_uuid(),
  document_id           uuid not null references documents (id) on delete cascade,
  seq                   integer not null check (seq >= 1),
  supersedes_version_id uuid references document_versions (id),
  source_batch_id       uuid references import_batches (id),
  created_at            timestamptz not null default now()
);

-- 04 §4 index: document_versions(document_id, seq) unique
create unique index document_versions_document_id_seq_key
  on document_versions (document_id, seq);

alter table documents
  add constraint documents_current_version_id_fkey
  foreign key (current_version_id) references document_versions (id)
  deferrable initially deferred;

-- Rate-wise tax lines (D-032): one row per rate per side. Typed numerics,
-- never jsonb (D-033). rate is nullable: an exempt/nil books-side entry has
-- no rate to carry (fixtures/ims-desk Ramesh Traders).
create table document_lines (
  id          uuid primary key default gen_random_uuid(),
  version_id  uuid not null references document_versions (id) on delete cascade,
  side        text not null check (side in ('books', 'ims')),
  rate        numeric,
  taxable     numeric not null,
  igst        numeric not null default 0,
  cgst        numeric not null default 0,
  sgst        numeric not null default 0,
  cess        numeric not null default 0,
  pos         text,
  itc_flag    text
);

-- 04 §4 index: document_lines(version_id)
create index document_lines_version_id_idx on document_lines (version_id);

create table exports (
  id            uuid primary key default gen_random_uuid(),
  period_id     uuid not null references periods (id) on delete cascade,
  kind          text not null check (kind in ('offline_json', 'csv')),
  action_counts jsonb not null default '{}'::jsonb,
  content_hash  text not null,
  created_at    timestamptz not null default now()
);

create index exports_period_id_idx on exports (period_id);

create table tieout_inputs (
  period_id       uuid primary key references periods (id) on delete cascade,
  rule37a_amount  numeric,
  entered_by      uuid references auth.users (id),
  entered_at      timestamptz
);

create table subscriptions (
  firm_id             uuid primary key references firms (id) on delete cascade,
  razorpay_sub_id     text unique,
  status              text not null default 'trialing',
  trial_ends_at       timestamptz,
  current_period_end  timestamptz,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

-- Razorpay replay control (D-043). The webhook route (service role) inserts
-- the event id before acting; a replayed id hits the primary key and is
-- dropped. No firm_id, no policy, no grant: never reachable from the API.
create table webhook_events (
  event_id      text primary key,
  provider      text not null,
  received_at   timestamptz not null default now(),
  payload_hash  text not null,
  processed_at  timestamptz
);

-- Tenancy (D-043): the only way a second member arrives. Issued and revoked
-- admin-only; the token itself is never stored, only its hash. Accepting an
-- invite is a security-definer RPC (feature code, not in this file).
create table invites (
  id           uuid primary key default gen_random_uuid(),
  firm_id      uuid not null references firms (id) on delete cascade,
  email        text not null,
  role         text not null check (role in ('admin', 'staff')),
  token_hash   text not null unique,
  expires_at   timestamptz not null,
  accepted_at  timestamptz,
  created_at   timestamptz not null default now()
);

create index invites_firm_id_idx on invites (firm_id);

-- Survives the firm cascade deliberately — see §5 below. Not part of the
-- firm's foreign-key graph on purpose (05 §3: "this row lives in a separate
-- deletion_log table ... so the fact of deletion outlives the firm").
create table deletion_log (
  id             uuid primary key default gen_random_uuid(),
  firm_id_was    uuid not null, -- NOT a foreign key — the firm no longer exists
  firm_name_was  text not null,
  requested_by   text not null, -- email snapshot, not a user_id (the user may cascade away too)
  row_counts     jsonb not null default '{}'::jsonb, -- aggregate counts only, never row content
  deleted_at     timestamptz not null default now()
);

-- ============================================================================
-- 3. Kernel tables — audit_events (frozen, copied verbatim) and clocks
--    (docs/shared/kernel-approvals.md §4, §5)
--
-- The block below is the kernel's text byte-for-byte (migration-probe KERNEL
-- diffs it against the doc). seq, prev_hash and this_hash carry no default:
-- the BEFORE INSERT seal assigns all three on every row, and NOT NULL is
-- checked after it runs. actor_kind carries no CHECK: the kernel keeps that
-- list in its comment, and a second copy here would be a second source of
-- truth (D-047).
-- ============================================================================

create table audit_events (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null,
  subject_id    uuid not null,
  version_id    uuid,                    -- null for subject-level events (e.g. released flag)
  seq           bigint not null,         -- per-subject monotonic, assigned in trigger
  action        text not null,           -- 'submit' | 'approve' | 'reject' | 'return' | 'delegate' | 'deem' | 'release' | 'export' | product-namespaced extras
  from_state    text,
  to_state      text,
  actor_kind    text not null,           -- 'authenticated' | 'named_external' | 'system'
  actor_id      uuid,                    -- auth user id when authenticated
  actor_name    text not null,           -- snapshot at event time, never joined
  actor_email   text,
  actor_ip      inet,
  actor_ua      text,
  reason        text,                    -- required for reject/return (product validates)
  content_hash  text,                    -- sha256 of the version content being decided, when applicable
  meta          jsonb not null default '{}',
  prev_hash     text not null,           -- hash of previous event for this subject ('genesis' for seq 1)
  this_hash     text not null,           -- sha256(prev_hash || canonical_json(event fields))
  created_at    timestamptz not null default now()
);
create unique index on audit_events (subject_id, seq);
create index audit_events_tenant_id_idx on audit_events (tenant_id);

-- Belt-and-braces per kernel doc §4: append-only, enforced by RLS (no
-- update/delete policy, below) AND a hard REVOKE.
revoke update, delete on audit_events from public;

-- ----------------------------------------------------------------------------
-- Audit hash-chain trigger — kernel doc §4 "audit trigger skeleton".
--
-- Computed server-side so "no client can write an unchained row" (05 §5).
-- Whatever seq/prev_hash/this_hash the caller sends is discarded; this
-- trigger is the sole source of truth for all three.
--
-- search_path is pinned empty and every reference is schema-qualified
-- (`public.audit_events`, `extensions.digest`; the rest is pg_catalog, which
-- is always searched). The seal runs inside the security-definer RPCs'
-- transactions, so an unpinned path would let a caller-controlled schema
-- shadow `audit_events` or `digest` under the owner's privileges (D-043).
--
-- The concatenation order below is this migration's canonical form for
-- hashing. Phase B's packages/kernel-approvals `core` layer (kernel doc §6)
-- must reproduce this byte-for-byte for client-side chain verification —
-- until that exists, this is a skeleton proving the mechanism, not a
-- cross-verified contract.
-- ----------------------------------------------------------------------------

create function audit_events_seal() returns trigger
language plpgsql
set search_path = ''
as $$
declare
  last_seq  bigint;
  last_hash text;
  canonical text;
begin
  select seq, this_hash into last_seq, last_hash
    from public.audit_events
   where subject_id = new.subject_id
   order by seq desc
   limit 1;

  new.seq := coalesce(last_seq, 0) + 1;
  new.prev_hash := coalesce(last_hash, 'genesis');

  canonical :=
    coalesce(new.tenant_id::text, '') || '|' ||
    coalesce(new.subject_id::text, '') || '|' ||
    coalesce(new.version_id::text, '') || '|' ||
    new.seq::text || '|' ||
    new.action || '|' ||
    coalesce(new.from_state, '') || '|' ||
    coalesce(new.to_state, '') || '|' ||
    new.actor_kind || '|' ||
    coalesce(new.actor_id::text, '') || '|' ||
    new.actor_name || '|' ||
    coalesce(new.actor_email, '') || '|' ||
    coalesce(new.actor_ip::text, '') || '|' ||
    coalesce(new.actor_ua, '') || '|' ||
    coalesce(new.reason, '') || '|' ||
    coalesce(new.content_hash, '') || '|' ||
    coalesce(new.meta::text, '{}') || '|' ||
    new.prev_hash;

  new.this_hash := encode(extensions.digest(canonical, 'sha256'), 'hex');
  new.created_at := now();

  return new;
end;
$$;

create trigger audit_events_seal_trigger
  before insert on audit_events
  for each row execute function audit_events_seal();

create table clocks (
  id         uuid primary key default gen_random_uuid(),
  tenant_id  uuid not null references firms (id) on delete cascade,
  subject_id uuid not null,
  kind       text not null check (kind in ('reminder', 'deemed')),
  fire_at    timestamptz not null,
  fired_at   timestamptz,
  recurrence text,
  payload    jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index clocks_tenant_id_idx on clocks (tenant_id);
create index clocks_fire_at_idx on clocks (fire_at) where fired_at is null;

-- ============================================================================
-- 4. Row-level security (05-security-privacy.md §2 — one row per table)
-- ============================================================================

alter table firms             enable row level security;
alter table members           enable row level security;
alter table clients           enable row level security;
alter table mappings          enable row level security;
alter table supplier_contacts enable row level security;
alter table periods           enable row level security;
alter table import_batches    enable row level security;
alter table documents         enable row level security;
alter table document_versions enable row level security;
alter table document_lines    enable row level security;
alter table audit_events      enable row level security;
alter table clocks            enable row level security;
alter table exports           enable row level security;
alter table tieout_inputs     enable row level security;
alter table subscriptions     enable row level security;
alter table webhook_events    enable row level security; -- no policy at all: service role only
alter table invites           enable row level security;
alter table deletion_log      enable row level security; -- no policy at all: unreadable via the API

-- firms — select only; no client insert/update. A firm is minted only by
-- create_firm (section 6).
create policy firms_select on firms
  for select using (id = auth_firm_id());

-- members — the one table keyed by user_id; write restricted to admin role.
-- No insert grant (section 5): members arrive via create_firm or an invite.
create policy members_select on members
  for select using (firm_id = auth_firm_id());
create policy members_write on members
  for all using (firm_id = auth_firm_id() and auth_role() = 'admin')
  with check (firm_id = auth_firm_id() and auth_role() = 'admin');

-- clients — reconciliation work is unrestricted between admin/staff (F7).
create policy clients_select on clients
  for select using (firm_id = auth_firm_id());
create policy clients_write on clients
  for all using (firm_id = auth_firm_id())
  with check (firm_id = auth_firm_id());

-- mappings
create policy mappings_select on mappings
  for select using (firm_id = auth_firm_id());
create policy mappings_write on mappings
  for all using (firm_id = auth_firm_id())
  with check (firm_id = auth_firm_id());

-- supplier_contacts
create policy supplier_contacts_select on supplier_contacts
  for select using (firm_id = auth_firm_id());
create policy supplier_contacts_write on supplier_contacts
  for all using (firm_id = auth_firm_id())
  with check (firm_id = auth_firm_id());

-- periods — insert and update only. There is deliberately no delete policy
-- and no delete grant: a period (and its whole cascade) is deleted only by
-- the admin-only, double-confirmed, audited delete_period RPC (D-043, 05 §3).
create policy periods_select on periods
  for select using (firm_id = auth_firm_id());
create policy periods_insert on periods
  for insert with check (firm_id = auth_firm_id());
create policy periods_update on periods
  for update using (firm_id = auth_firm_id())
  with check (firm_id = auth_firm_id());

-- import_batches — scoped via parent periods row (05 §2).
create policy import_batches_select on import_batches
  for select using (
    period_id in (select id from periods where firm_id = auth_firm_id())
  );
-- no write policy: writes are RPC-only (`ingest_batch`, Phase B) via
-- security-definer, which bypasses RLS/grants entirely.

-- documents — write path is RPC-only (05 §2), not raw table grants.
create policy documents_select on documents
  for select using (
    period_id in (select id from periods where firm_id = auth_firm_id())
  );
-- deliberately no insert/update/delete policy on documents in this migration.

-- document_versions / document_lines — via parent documents → periods, same
-- helper underneath (05 §2); writes only via ingest_batch / the kernel RPC.
create policy document_versions_select on document_versions
  for select using (
    document_id in (
      select d.id from documents d
      join periods p on p.id = d.period_id
      where p.firm_id = auth_firm_id()
    )
  );
create policy document_lines_select on document_lines
  for select using (
    version_id in (
      select v.id from document_versions v
      join documents d on d.id = v.document_id
      join periods p on p.id = d.period_id
      where p.firm_id = auth_firm_id()
    )
  );

-- audit_events — select only for the tenant; no insert/update/delete policy
-- at all (kernel schema verbatim — writes only via the trigger above, which
-- runs as the inserting role; Phase B RPCs insert as security definer).
create policy audit_events_select on audit_events
  for select using (tenant_id = auth_firm_id());

-- clocks — select only; writes via the cron service role (bypasses RLS).
create policy clocks_select on clocks
  for select using (tenant_id = auth_firm_id());

-- exports
create policy exports_select on exports
  for select using (
    period_id in (select id from periods where firm_id = auth_firm_id())
  );
-- writes via `record_export` (Phase B RPC, security definer).

-- tieout_inputs — write path is audited (CA-entered rule-37A figure, 04 §4).
create policy tieout_inputs_select on tieout_inputs
  for select using (
    period_id in (select id from periods where firm_id = auth_firm_id())
  );
create policy tieout_inputs_write on tieout_inputs
  for all using (
    period_id in (select id from periods where firm_id = auth_firm_id())
  )
  with check (
    period_id in (select id from periods where firm_id = auth_firm_id())
  );

-- subscriptions — select only; writes via the webhook route (service role,
-- never the browser — 04 §6, 05 §6).
create policy subscriptions_select on subscriptions
  for select using (firm_id = auth_firm_id());

-- invites — admin-only in every direction (issue, list, revoke); staff never
-- see token hashes.
create policy invites_admin_select on invites
  for select using (firm_id = auth_firm_id() and auth_role() = 'admin');
create policy invites_admin_insert on invites
  for insert with check (firm_id = auth_firm_id() and auth_role() = 'admin');
create policy invites_admin_delete on invites
  for delete using (firm_id = auth_firm_id() and auth_role() = 'admin');

-- ============================================================================
-- 5. Grants
--
-- Supabase's convention: RLS restricts rows, GRANTs gate the operation at
-- all. We grant narrowly so "no UPDATE grant on documents.state" (05 §2) is
-- true at the privilege level, not just by RLS omission.
-- ============================================================================

-- Supabase projects ship with
--   alter default privileges for role postgres in schema public
--     grant all on tables to postgres, anon, authenticated, service_role;
-- Section 0 revokes those defaults before anything is created, so the tables
-- above should arrive ungranted; this revoke is kept as the second belt, so
-- the narrow grants below mean what this header claims even if section 0's
-- defaults were set for a different role than the one running this file.
-- Revoke first, then grant exactly what is wanted.
revoke all on all tables in schema public from anon, authenticated;

grant usage on schema public to anon, authenticated;

grant select on firms, members, clients, mappings, supplier_contacts,
  periods, import_batches, documents, document_versions, document_lines,
  audit_events, clocks, exports, tieout_inputs, subscriptions, invites
  to authenticated;

grant insert, update, delete on clients, mappings, supplier_contacts,
  tieout_inputs
  to authenticated;

-- members: no insert (D-043 — create_firm and invites are the only paths in).
grant update, delete on members to authenticated;

-- periods: no delete (D-043 — delete_period is the only path).
grant insert, update on periods to authenticated;

-- invites: issue and revoke, admin-gated by the policies above; never update
-- (acceptance is an RPC).
grant insert, delete on invites to authenticated;

-- documents/document_versions/document_lines/import_batches/exports/
-- audit_events/clocks/subscriptions: no insert/update/delete grant to
-- authenticated. All writes to these tables happen through security-definer
-- RPCs or service-role contexts (cron, webhooks), which run with the
-- function owner's/service role's privileges and are unaffected by these
-- table-level grants. webhook_events and deletion_log: no grant at all.

-- ============================================================================
-- 6. Tenancy RPCs (D-043; 04 §4 "Tenancy bootstrap", 05 §3 "Deletion path")
--
-- Both are security definer with search_path pinned empty and every object
-- schema-qualified (05 §2: the rule binds every security-definer function).
-- ============================================================================

-- The only path that mints a tenant: the firms row and the caller's admin
-- members row in one transaction, so no state exists where a user has no
-- firm or a firm has no admin.
create function create_firm(firm_name text) returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  caller   uuid := auth.uid();
  new_firm uuid;
begin
  if caller is null then
    raise exception 'create_firm: no authenticated caller' using errcode = '42501';
  end if;
  if exists (select 1 from public.members where user_id = caller) then
    raise exception 'create_firm: caller already belongs to a firm' using errcode = '23505';
  end if;
  if firm_name is null or btrim(firm_name) = '' then
    raise exception 'create_firm: firm name required' using errcode = '22023';
  end if;

  insert into public.firms (name) values (btrim(firm_name)) returning id into new_firm;
  insert into public.members (user_id, firm_id, role) values (caller, new_firm, 'admin');
  return new_firm;
end;
$$;

-- Period deletion (D-043, 05 §3): admin-only, double-confirmed — the caller
-- must pass the period's own tax_period ('YYYY-MM') as confirm_tax_period —
-- and audited: the audit event and the deletion_log row are written in the
-- same transaction, BEFORE the cascade. The audit row survives the cascade
-- (audit_events is keyed to the firm, not the period).
create function delete_period(target_period_id uuid, confirm_tax_period text) returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  caller       uuid := auth.uid();
  caller_firm  uuid := public.auth_firm_id();
  target       public.periods%rowtype;
  firm_name    text;
  caller_email text;
  counts       jsonb;
begin
  if caller is null or caller_firm is null or public.auth_role() is distinct from 'admin' then
    raise exception 'delete_period: admin only' using errcode = '42501';
  end if;

  select * into target
    from public.periods
   where id = target_period_id and firm_id = caller_firm
   for update;
  if not found then
    raise exception 'delete_period: no such period in the caller''s firm' using errcode = 'P0002';
  end if;

  if confirm_tax_period is distinct from target.tax_period then
    raise exception 'delete_period: confirmation does not match the period''s tax_period'
      using errcode = '22023';
  end if;

  select f.name into firm_name from public.firms f where f.id = caller_firm;
  select u.email into caller_email from auth.users u where u.id = caller;

  counts := jsonb_build_object(
    'documents',      (select count(*) from public.documents where period_id = target.id),
    'import_batches', (select count(*) from public.import_batches where period_id = target.id),
    'exports',        (select count(*) from public.exports where period_id = target.id)
  );

  insert into public.audit_events (
    tenant_id, subject_id, action, from_state, to_state,
    actor_kind, actor_id, actor_name, actor_email, reason, meta
  ) values (
    caller_firm, target.id, 'ims:period_deleted', target.status, 'deleted',
    'authenticated', caller, coalesce(caller_email, caller::text), caller_email,
    'confirmed tax_period ' || target.tax_period,
    counts || jsonb_build_object('client_id', target.client_id, 'tax_period', target.tax_period)
  );

  insert into public.deletion_log (firm_id_was, firm_name_was, requested_by, row_counts)
  values (
    caller_firm, firm_name, coalesce(caller_email, caller::text),
    counts || jsonb_build_object('scope', 'period', 'tax_period', target.tax_period)
  );

  delete from public.periods where id = target.id;
end;
$$;

revoke all on function create_firm(text) from public, anon;
grant execute on function create_firm(text) to authenticated;
revoke all on function delete_period(uuid, text) from public, anon;
grant execute on function delete_period(uuid, text) to authenticated;

-- anon gets nothing beyond schema usage — there is no zero-login surface in
-- ims-desk (kernel doc §2: every actor here is `authenticated` or `system`).
