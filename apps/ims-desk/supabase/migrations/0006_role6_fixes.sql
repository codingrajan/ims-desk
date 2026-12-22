-- SPDX-License-Identifier: Apache-2.0
-- Copyright 2026 Rajan Agarwal
-- IMS Desk — 0006: the role-6 findings that live in the database (S18b).
--
-- Binding sources:
--   docs/ims-desk/packets/S18b.md items 2, 3, 4, 5, 6
--   docs/ims-desk/evidence/m2/role6-consultation.md  findings 2b, 2d, 3a, 4a, 4b, 5a, A1
--   docs/ims-desk/05-security-privacy.md §2 (security definer, pinned search_path,
--                                            tenancy inside the body), §3 (the
--                                            deletion_log tuple; retention), §8
--   DECISIONS.md D-043, D-047 (forward-only), D-051 (proven by
--   supabase/tests/retention.test.sql and supabase/tests/rpcs.test.sql on the
--   migration-probe cluster), D-052, D-058.
--
-- PENDING LEGAL REVIEW. Treating a subscription stuck in `pending`/`halted`
-- as a cancellation, and the 90-day window itself, are the conservative
-- posture D-058 takes until the CA/legal consult.
--
-- Contents:
--   1. deletion_log keeps only 05 §3's tuple: firm id, actor (a user id or
--      `system:retention`, never an email), time, row counts + scope.
--   2. document_versions.content_hash: the change key `ingest_batch` compares.
--   3. retention_purge_due_at: pending/halted open the window like a cancel.
--   4. the deletion paths rewritten: minimal log row, and the members'
--      auth.users rows removed when they belong to no other firm.
--   5. purge_due_firms(): the retention cron's list (service role only).
--   6. ingest_batch / record_export: the two missing tenancy RPCs.
--   7. tieout_inputs: every write audited by trigger (05 §2 row, finding A1).
--   8. health_heartbeat(): /api/health without the service role (finding 5a).

-- ============================================================================
-- 1. deletion_log: 05 §3's tuple, nothing more (finding 3a)
-- ============================================================================

-- The firm's name is deleted content; the requester's email identifies a
-- person. The row keeps the firm id, the actor as an id, the time and counts.
alter table deletion_log drop column firm_name_was;
alter table deletion_log rename column requested_by to actor;
-- Rows written before 0006 carried an email snapshot; replace it, never keep it.
update deletion_log set actor = 'redacted:pre-0006' where actor like '%@%';
alter table deletion_log
  add constraint deletion_log_actor_not_email check (actor not like '%@%');

-- ============================================================================
-- 2. The version change key
-- ============================================================================

-- sha256 over the version's header and lines (src/store/documents.ts
-- `contentHashOf`). Null on versions written before 0006: such a version
-- compares as changed on its next re-import, which mints a version, never
-- loses one.
alter table document_versions add column content_hash text;

-- ============================================================================
-- 3. The window (finding 2b)
-- ============================================================================

-- As 0005, except pending | halted: a subscription whose payments failed and
-- never recovered is treated as cancelled from its last event, so its 90-day
-- window opens then (pending legal review). A later event on the same
-- subscription moves last_event_at forward and pushes the window back.
create or replace function retention_purge_due_at(target_firm_id uuid) returns timestamptz
language plpgsql security definer stable
set search_path = ''
as $$
declare
  f          public.firms%rowtype;
  s          public.subscriptions%rowtype;
  day_limit  timestamptz;
  first_exp  timestamptz;
  opened_at  timestamptz;
begin
  select * into f from public.firms where id = target_firm_id;
  if not found then
    return null;
  end if;
  select * into s from public.subscriptions where firm_id = target_firm_id;

  if found and s.status in ('active', 'authenticated') then
    return null;
  elsif found and s.status in ('cancelled', 'completed', 'pending', 'halted') then
    opened_at := coalesce(s.last_event_at, s.updated_at);
  else
    day_limit := f.created_at + interval '45 days';
    select min(a.created_at) into first_exp
      from public.audit_events a
     where a.tenant_id = target_firm_id and a.action = 'export';
    opened_at := case when first_exp is not null and first_exp <= day_limit
                      then first_exp else day_limit end;
    if opened_at > now() then
      return null; -- still inside the trial
    end if;
  end if;

  return opened_at + interval '90 days';
end;
$$;

-- ============================================================================
-- 4. The deletion paths (findings 2d, 3a)
-- ============================================================================

-- As 0005, plus: the log row is 05 §3's tuple (the second argument is now the
-- actor — a user id or `system:retention`), and after the cascade every
-- member's auth.users row is removed unless that user still belongs to a firm
-- (members.user_id is the primary key, so today none can; the check keeps the
-- rule true if that ever changes). Removing auth.users takes the email and
-- password hash with it; Supabase's own auth tables cascade from it.
create or replace function delete_firm_cascade(target_firm_id uuid, requested_by text, scope text) returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  f        public.firms%rowtype;
  counts   jsonb;
  log_id   uuid;
  users    uuid[];
  removed  bigint;
begin
  select * into f from public.firms where id = target_firm_id for update;
  if not found then
    raise exception 'delete_firm: no such firm' using errcode = 'P0002';
  end if;

  users := array(select m.user_id from public.members m where m.firm_id = f.id);

  -- Aggregate counts only, never row content (05 §3).
  counts := jsonb_build_object(
    'members',           (select count(*) from public.members where firm_id = f.id),
    'invites',           (select count(*) from public.invites where firm_id = f.id),
    'clients',           (select count(*) from public.clients where firm_id = f.id),
    'mappings',          (select count(*) from public.mappings where firm_id = f.id),
    'supplier_contacts', (select count(*) from public.supplier_contacts where firm_id = f.id),
    'periods',           (select count(*) from public.periods where firm_id = f.id),
    'import_batches',    (select count(*) from public.import_batches b
                            join public.periods p on p.id = b.period_id where p.firm_id = f.id),
    'documents',         (select count(*) from public.documents d
                            join public.periods p on p.id = d.period_id where p.firm_id = f.id),
    'exports',           (select count(*) from public.exports e
                            join public.periods p on p.id = e.period_id where p.firm_id = f.id),
    'audit_events',      (select count(*) from public.audit_events where tenant_id = f.id),
    'clocks',            (select count(*) from public.clocks where tenant_id = f.id)
  );

  insert into public.deletion_log (firm_id_was, actor, row_counts)
  values (f.id, requested_by, counts || jsonb_build_object('scope', scope))
  returning id into log_id;

  delete from public.audit_events where tenant_id = f.id;
  -- Documents (→ versions → lines) before the firm: document_versions.
  -- source_batch_id references import_batches with no ON DELETE action.
  delete from public.documents
   where period_id in (select id from public.periods where firm_id = f.id);
  delete from public.firms where id = f.id;

  delete from auth.users u
   where u.id = any (users)
     and not exists (select 1 from public.members m where m.user_id = u.id);
  get diagnostics removed = row_count;
  update public.deletion_log
     set row_counts = row_counts || jsonb_build_object('auth_users', removed)
   where id = log_id;

  return log_id;
end;
$$;

-- As 0005; the actor is the caller's id, not their email.
create or replace function delete_firm(target_firm_id uuid, confirm_firm_name text) returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  caller       uuid := auth.uid();
  caller_firm  uuid := public.auth_firm_id();
  firm_name    text;
begin
  if caller is null or caller_firm is null or public.auth_role() is distinct from 'admin' then
    raise exception 'delete_firm: admin only' using errcode = '42501';
  end if;
  if target_firm_id is distinct from caller_firm then
    raise exception 'delete_firm: no such firm' using errcode = 'P0002';
  end if;

  select f.name into firm_name from public.firms f where f.id = caller_firm;
  if confirm_firm_name is distinct from firm_name then
    raise exception 'delete_firm: confirmation does not match the firm''s name' using errcode = '22023';
  end if;

  return public.delete_firm_cascade(caller_firm, caller::text, 'firm:admin');
end;
$$;

-- As 0001; the deletion_log row carries the caller's id, not the firm name or
-- an email. The audit event is the firm's own record and keeps its actor
-- snapshot (it is cascaded away with the firm).
create or replace function delete_period(target_period_id uuid, confirm_tax_period text) returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  caller       uuid := auth.uid();
  caller_firm  uuid := public.auth_firm_id();
  target       public.periods%rowtype;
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

  insert into public.deletion_log (firm_id_was, actor, row_counts)
  values (
    caller_firm, caller::text,
    counts || jsonb_build_object('scope', 'period', 'tax_period', target.tax_period)
  );

  delete from public.periods where id = target.id;
end;
$$;

-- ============================================================================
-- 5. The retention cron's list (finding 2a)
-- ============================================================================

-- Every firm whose window has elapsed, for /api/cron/purge (service role),
-- which then calls purge_expired_firm on each — that function re-checks.
create function purge_due_firms() returns setof uuid
language sql security definer stable
set search_path = ''
as $$
  select f.id from public.firms f
   where public.retention_purge_due_at(f.id) <= now()
   order by f.id
$$;

-- ============================================================================
-- 6. Tenancy RPCs (finding 4a; 05 §2 "Same pattern for ingest_batch and
--    record_export")
-- ============================================================================

-- One import batch into one period (src/store/local-documents.ts
-- `ingestBatchLocal` is the reference). The period must be the caller's
-- firm's; a record whose deterministic id already exists under another period
-- is refused, so a forged id cannot reach another firm's document.
--   records: [{ document_id, content_hash, classification,
--               content: { side, header: {...}, lines: [{rate, taxable, igst,
--                          cgst, sgst, cess, pos, itcFlag}] } }]
--   returns: { duplicate, batch_id, new, changed, unchanged }
-- duplicate = the same file as the latest batch in this slot (register vs
-- portal): nothing is written. A file imported into this period before but not
-- the latest is refused 23505 (import_batches is unique on period+fingerprint);
-- LocalStore accepts it — a stated divergence.
-- Errors: 42501 no caller/firm; P0002 no such period in the caller's firm, or a
-- document id outside it; 22023 malformed input; 23505 as above.
create function ingest_batch(period_id uuid, kind text, source_fingerprint text, records jsonb)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_caller    uuid := auth.uid();
  v_firm      uuid := public.auth_firm_id();
  v_period    public.periods%rowtype;
  v_side      text;
  v_slot      text[];
  v_latest    text;
  v_batch     uuid;
  v_email     text;
  r           jsonb;
  h           jsonb;
  v_doc_id    uuid;
  v_doc       public.documents%rowtype;
  v_cur       public.document_versions%rowtype;
  v_ver       uuid;
  v_new       integer := 0;
  v_changed   integer := 0;
  v_unchanged integer := 0;
begin
  if v_caller is null or v_firm is null then
    raise exception 'ingest_batch: no authenticated member' using errcode = '42501';
  end if;

  select p.* into v_period
    from public.periods p
   where p.id = ingest_batch.period_id and p.firm_id = v_firm
   for update;
  if not found then
    raise exception 'ingest_batch: no such period in the caller''s firm' using errcode = 'P0002';
  end if;

  if kind is null or kind not in ('register', 'ims', '2b') then
    raise exception 'ingest_batch: unknown kind %', kind using errcode = '22023';
  end if;
  if source_fingerprint is null or btrim(source_fingerprint) = '' then
    raise exception 'ingest_batch: source_fingerprint required' using errcode = '22023';
  end if;
  if records is null or jsonb_typeof(records) <> 'array' then
    raise exception 'ingest_batch: records must be an array' using errcode = '22023';
  end if;

  v_side := case when kind = 'register' then 'books' else 'ims' end;
  v_slot := case when kind = 'register' then array['register'] else array['ims', '2b'] end;

  select b.source_fingerprint into v_latest
    from public.import_batches b
   where b.period_id = v_period.id and b.kind = any (v_slot)
   order by b.created_at desc, b.id desc
   limit 1;
  if v_latest = source_fingerprint then
    return jsonb_build_object('duplicate', true, 'batch_id', null,
                              'new', 0, 'changed', 0, 'unchanged', 0);
  end if;
  if exists (select 1 from public.import_batches b
              where b.period_id = v_period.id and b.source_fingerprint = ingest_batch.source_fingerprint) then
    raise exception 'ingest_batch: this file was imported into this period before and is not the latest'
      using errcode = '23505';
  end if;

  -- clock_timestamp, not the column's now() default: "latest in the slot" must
  -- order two batches written in one transaction too.
  insert into public.import_batches (period_id, kind, row_counts, source_fingerprint, created_at)
  values (v_period.id, kind, jsonb_build_object('documents', jsonb_array_length(records)),
          source_fingerprint, clock_timestamp())
  returning id into v_batch;

  select u.email into v_email from auth.users u where u.id = v_caller;

  for r in select value from jsonb_array_elements(records) loop
    h := r->'content'->'header';
    if jsonb_typeof(h) is distinct from 'object'
       or jsonb_typeof(r->'content'->'lines') is distinct from 'array'
       or r->'content'->>'side' is distinct from v_side
       or coalesce(r->>'content_hash', '') = ''
       or coalesce(r->>'document_id', '') = '' then
      raise exception 'ingest_batch: malformed record' using errcode = '22023';
    end if;
    v_doc_id := (r->>'document_id')::uuid;

    select d.* into v_doc from public.documents d where d.id = v_doc_id for update;

    if not found then
      v_ver := gen_random_uuid();
      insert into public.documents (
        id, period_id, doc_type, supplier_gstin, supplier_name, invoice_no, invoice_no_norm,
        doc_date, eligibility, classification, current_version_id
      ) values (
        v_doc_id, v_period.id, h->>'docType', nullif(h->>'supplierGstin', ''), h->>'supplierName',
        h->>'invoiceNo', h->>'invoiceNoNorm', nullif(h->>'docDate', '')::date,
        case when (h->>'blockedUnder17_5')::boolean then 'blocked_17_5' end,
        r->>'classification', v_ver
      );
      insert into public.document_versions (id, document_id, seq, source_batch_id, content_hash)
      values (v_ver, v_doc_id, 1, v_batch, r->>'content_hash');
      v_new := v_new + 1;
    else
      if v_doc.period_id is distinct from v_period.id then
        raise exception 'ingest_batch: no such document in this period' using errcode = 'P0002';
      end if;
      select v.* into v_cur from public.document_versions v where v.id = v_doc.current_version_id;
      if v_cur.content_hash = r->>'content_hash' then
        v_unchanged := v_unchanged + 1;
        continue;
      end if;
      -- A changed re-import (D-031): the next version supersedes the current
      -- one, the document reopens on it, and an `ims:supersede` event is
      -- chained in the same transaction. The current version is never rewritten.
      v_ver := gen_random_uuid();
      insert into public.document_versions (
        id, document_id, seq, supersedes_version_id, source_batch_id, content_hash
      ) values (v_ver, v_doc_id, v_cur.seq + 1, v_cur.id, v_batch, r->>'content_hash');
      update public.documents
         set current_version_id = v_ver,
             state = 'open',
             supplier_name = h->>'supplierName',
             invoice_no = h->>'invoiceNo',
             doc_date = nullif(h->>'docDate', '')::date,
             eligibility = case when (h->>'blockedUnder17_5')::boolean then 'blocked_17_5' end,
             classification = r->>'classification',
             updated_at = now()
       where id = v_doc_id;
      insert into public.audit_events (
        tenant_id, subject_id, version_id, action, from_state, to_state,
        actor_kind, actor_id, actor_name, actor_email, reason, content_hash, meta
      ) values (
        v_firm, v_doc_id, v_ver, 'ims:supersede', v_doc.state, 'open',
        'authenticated', v_caller, coalesce(v_email, v_caller::text), v_email,
        'changed re-import', r->>'content_hash',
        jsonb_build_object('supersedes_version_id', v_cur.id)
      );
      v_changed := v_changed + 1;
    end if;

    insert into public.document_lines (version_id, side, rate, taxable, igst, cgst, sgst, cess, pos, itc_flag)
    select v_ver, v_side, (l->>'rate')::numeric, (l->>'taxable')::numeric,
           coalesce((l->>'igst')::numeric, 0), coalesce((l->>'cgst')::numeric, 0),
           coalesce((l->>'sgst')::numeric, 0), coalesce((l->>'cess')::numeric, 0),
           nullif(l->>'pos', ''), l->>'itcFlag'
      from jsonb_array_elements(r->'content'->'lines') l;
  end loop;

  return jsonb_build_object('duplicate', false, 'batch_id', v_batch,
                            'new', v_new, 'changed', v_changed, 'unchanged', v_unchanged);
end;
$$;

-- One export of one period: the `exports` row and its kernel `export` audit
-- event in one transaction (src/store/local.ts `recordExport` is the
-- reference). The event is what the trial clock and the retention window read
-- (D-037, finding 4b). Subject = the period's id, as delete_period's event.
--   returns: { id, created_at, actor_name, actor_email }
-- Errors: 42501 no caller/firm; P0002 no such period in the caller's firm;
-- 22023 bad kind, content hash or counts.
create function record_export(period_id uuid, kind text, action_counts jsonb, content_hash text)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_caller  uuid := auth.uid();
  v_firm    uuid := public.auth_firm_id();
  v_period  public.periods%rowtype;
  v_prior   boolean;
  v_email   text;
  v_name    text;
  v_id      uuid;
  v_at      timestamptz;
  v_counts  jsonb;
begin
  if v_caller is null or v_firm is null then
    raise exception 'record_export: no authenticated member' using errcode = '42501';
  end if;

  select p.* into v_period
    from public.periods p
   where p.id = record_export.period_id and p.firm_id = v_firm
   for update;
  if not found then
    raise exception 'record_export: no such period in the caller''s firm' using errcode = 'P0002';
  end if;

  if kind is null or kind not in ('offline_json', 'csv') then
    raise exception 'record_export: unknown kind %', kind using errcode = '22023';
  end if;
  if content_hash is null or content_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'record_export: content hash must be a sha256 hex digest' using errcode = '22023';
  end if;
  if jsonb_typeof(action_counts) is distinct from 'object'
     or coalesce((action_counts->>'total')::integer, 0) <= 0 then
    raise exception 'record_export: an export with no actions is never recorded' using errcode = '22023';
  end if;
  v_counts := jsonb_build_object(
    'accept', coalesce((action_counts->>'accept')::integer, 0),
    'reject', coalesce((action_counts->>'reject')::integer, 0),
    'pend',   coalesce((action_counts->>'pend')::integer, 0),
    'total',  (action_counts->>'total')::integer
  );

  v_prior := exists (select 1 from public.exports e where e.period_id = v_period.id);
  select u.email into v_email from auth.users u where u.id = v_caller;
  v_name := coalesce(v_email, v_caller::text);

  insert into public.exports (period_id, kind, action_counts, content_hash)
  values (v_period.id, kind, v_counts, content_hash)
  returning id, created_at into v_id, v_at;

  insert into public.audit_events (
    tenant_id, subject_id, action, from_state, to_state,
    actor_kind, actor_id, actor_name, actor_email, content_hash, meta
  ) values (
    v_firm, v_period.id, 'export',
    case when v_prior then 'exported' else 'in_progress' end, 'exported',
    'authenticated', v_caller, v_name, v_email, content_hash,
    jsonb_build_object('export_id', v_id, 'kind', kind, 'period', v_period.tax_period,
                       'action_counts', v_counts)
  );

  return jsonb_build_object('id', v_id, 'created_at', v_at,
                            'actor_name', v_name, 'actor_email', v_email);
end;
$$;

-- ============================================================================
-- 7. tieout_inputs: every write audited (finding A1; 05 §2 "write path
--    audited (CA-entered rule-37A figure)")
-- ============================================================================

-- The direct grant stays (0001) so the RLS row filter and the probe's
-- derived grant list are unchanged; what changes is that no write can happen
-- without its audit event. BEFORE: the entry is stamped with the caller and
-- the time, so an authenticated writer cannot name someone else.
create function tieout_inputs_stamp() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  new.entered_by := coalesce(auth.uid(), new.entered_by);
  new.entered_at := now();
  return new;
end;
$$;

-- AFTER: one chained audit event per change, on the period as subject (the
-- ims:tieout_input event LocalStore writes). An update that leaves the figure
-- unchanged writes nothing. A delete that arrives through the period's or the
-- firm's cascade (the period row is already gone) is not a CA's edit and
-- writes nothing: the deletion paths carry their own record.
create function tieout_inputs_audit() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_period  public.periods%rowtype;
  v_caller  uuid := auth.uid();
  v_email   text;
  v_old     numeric;
  v_new     numeric;
begin
  if tg_op = 'UPDATE' and old.rule37a_amount is not distinct from new.rule37a_amount then
    return null;
  end if;
  select p.* into v_period
    from public.periods p
   where p.id = case when tg_op = 'DELETE' then old.period_id else new.period_id end;
  if not found then
    return null;
  end if;
  v_old := case when tg_op = 'INSERT' then null else old.rule37a_amount end;
  v_new := case when tg_op = 'DELETE' then null else new.rule37a_amount end;
  if v_caller is not null then
    select u.email into v_email from auth.users u where u.id = v_caller;
  end if;

  insert into public.audit_events (
    tenant_id, subject_id, action, from_state, to_state,
    actor_kind, actor_id, actor_name, actor_email, reason, meta
  ) values (
    v_period.firm_id, v_period.id, 'ims:tieout_input',
    coalesce(v_old::text, 'unentered'), coalesce(v_new::text, 'unentered'),
    case when v_caller is null then 'system' else 'authenticated' end,
    v_caller, coalesce(v_email, v_caller::text, 'system'), v_email,
    'rule 37A / s.16(2)(c) reversal, CA-entered',
    jsonb_build_object('op', lower(tg_op), 'period', v_period.tax_period)
  );
  return null;
end;
$$;

create trigger tieout_inputs_stamp
  before insert or update on tieout_inputs
  for each row execute function tieout_inputs_stamp();

create trigger tieout_inputs_audit
  after insert or update or delete on tieout_inputs
  for each row execute function tieout_inputs_audit();

-- ============================================================================
-- 8. /api/health without the service role (finding 5a)
-- ============================================================================

-- The newest `clocks.fired_at` across every firm — one timestamp, no tenant,
-- no payload. Callable by `anon` only, so the public health route pings with
-- the anon key and the service role keeps exactly its two readers (05 §6).
create function health_heartbeat() returns timestamptz
language sql security definer stable
set search_path = ''
as $$
  select max(c.fired_at) from public.clocks c
$$;

-- ============================================================================
-- 9. Grants (Postgres grants EXECUTE to PUBLIC by default; the probe's stub
-- also reproduces Supabase's default grant to anon/authenticated/service_role)
-- ============================================================================

revoke all on function purge_due_firms() from public, anon, authenticated;
grant execute on function purge_due_firms() to service_role;

revoke all on function ingest_batch(uuid, text, text, jsonb) from public, anon, service_role;
grant execute on function ingest_batch(uuid, text, text, jsonb) to authenticated;

revoke all on function record_export(uuid, text, jsonb, text) from public, anon, service_role;
grant execute on function record_export(uuid, text, jsonb, text) to authenticated;

revoke all on function tieout_inputs_stamp() from public, anon, authenticated, service_role;
revoke all on function tieout_inputs_audit() from public, anon, authenticated, service_role;

revoke all on function health_heartbeat() from public, authenticated, service_role;
grant execute on function health_heartbeat() to anon;
