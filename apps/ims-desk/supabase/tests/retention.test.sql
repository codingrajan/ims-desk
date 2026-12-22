-- SPDX-License-Identifier: Apache-2.0
-- Copyright 2026 Rajan Agarwal
-- supabase/tests/retention.test.sql — firm deletion + the retention window (S17, 0005).
--
-- Run by scripts/migration-probe/sql-tests.sh on the throwaway cluster, every
-- migration applied, auth stub in place. Raises on the first failed check
-- (psql ON_ERROR_STOP) and prints one `NOTICE:  PASS <check>` per check that
-- holds. One transaction, rolled back.
--
-- Contract: packet S17 step 3; 05-security-privacy.md §3.
--   coverage:*  every public base table is DERIVED from information_schema and
--               must equal the spec below (firm-owned, survivor, or not
--               firm-owned) — a new table without a spec row fails first
--   seed:*      firms A and B hold >= 1 row in every firm-owned table, so
--               "zero rows after" cannot be vacuous
--   fn:*        EXECUTE: delete_firm → authenticated only; purge_expired_firm
--               and retention_purge_due_at → service_role only; the cascade → nobody
--   refuse:*    staff, another firm's admin, a non-member, a wrong or missing
--               confirmation and the service role cannot delete A; A is intact
--   delete:*    A's admin deletes A: the deletion_log row is written, and
--   gone:*      every row A held, in every firm-owned table, is gone (by primary key,
--               snapshotted before the delete) — and
--   intact:*    B is byte-identical
--   window:*    purge_expired_firm: cancelled 91 days ago → purged; cancelled 10 days
--               ago, trialing, halted 10 days → refused 55000; trial lapsed 135+ days,
--               halted 91 days, pending 91 days → purged (0006, finding 2b: a
--               payment-issue state opens the window like a cancel, pending legal review);
--               purge_due_firms() lists exactly the due firms
--   survive:*   exactly one deletion_log row per deleted firm, present at the end, holding
--               05 §3's tuple only: no firm name, no email (0006, finding 3a)
--   accounts:*  the deleted firm's members' auth.users rows are gone; other users are
--               not (0006, finding 2d)

\set ON_ERROR_STOP on
\set QUIET on

begin;

-- --------------------------------------------------------------------------
-- helpers (the rls.test.sql shapes)
-- --------------------------------------------------------------------------

create function pg_temp.check(name text, ok boolean, detail text default '') returns void
language plpgsql as $$
begin
  if ok is distinct from true then
    raise exception 'FAIL %: %', name, detail;
  end if;
  raise notice 'PASS %', name;
end;
$$;

create function pg_temp.expect(name text, actual text, allowed text[]) returns void
language sql as $$
  select pg_temp.check(name, actual = any (allowed),
                       'got ' || actual || ', allowed ' || array_to_string(allowed, '|'))
$$;

-- One statement as `role_name` with `uid` as the JWT sub: 'ok:<rows>' or 'err:<sqlstate>'.
create function pg_temp.run_as(role_name text, uid uuid, stmt text) returns text
language plpgsql as $$
declare
  n bigint;
begin
  perform set_config('request.jwt.claim.sub', coalesce(uid::text, ''), true);
  execute format('set local role %I', role_name);
  execute stmt;
  get diagnostics n = row_count;
  reset role;
  perform set_config('request.jwt.claim.sub', '', true);
  return 'ok:' || n;
exception when others then
  perform set_config('request.jwt.claim.sub', '', true);
  return 'err:' || sqlstate;
end;
$$;

create function pg_temp.su_count(tbl text, pred text) returns bigint
language plpgsql as $$
declare
  n bigint;
begin
  execute format('select count(*) from public.%I where %s', tbl, pred) into n;
  return n;
end;
$$;

create function pg_temp.su_print(tbl text, pred text) returns text
language plpgsql as $$
declare
  h text;
begin
  execute format(
    'select count(*)::text || '':'' || coalesce(md5(string_agg(t::text, ''|'' order by t::text)), '''') '
    'from public.%I t where %s', tbl, pred) into h;
  return h;
end;
$$;

-- --------------------------------------------------------------------------
-- ids and seed (as the superuser). Firm A — admin A1, staff A2; firm B —
-- admin B1; N1 in no firm. Firms C…H exercise the window only.
-- --------------------------------------------------------------------------

create temp table ids (tok text primary key, id uuid not null);
insert into ids (tok, id)
select tok, ('00000000-0000-4000-9000-' || hex)::uuid
from (values
  ('FA', '00000000000a'), ('FB', '00000000000b'), ('FC', '00000000000c'), ('FD', '00000000000d'),
  ('FE', '00000000000e'), ('FT', '00000000001a'), ('FH', '00000000001b'),
  ('FG', '00000000001c'), ('FP', '00000000001d'),
  ('A1', '0000000000a1'), ('A2', '0000000000a2'), ('B1', '0000000000b1'), ('N1', '0000000000c1'),
  ('CA', '00000300000a'), ('CB', '00000300000b'),
  ('PA', '00000600000a'), ('PB', '00000600000b'),
  ('IA', '00000700000a'), ('IB', '00000700000b'),
  ('DA', '00000800000a'), ('DB', '00000800000b'),
  ('VA', '00000900000a'), ('VB', '00000900000b')
) v (tok, hex);

create function pg_temp.u(t text) returns uuid
language sql as $$ select id from pg_temp.ids where tok = t $$;

insert into auth.users (id, email) values
  (pg_temp.u('A1'), 'a1@ret.invalid'), (pg_temp.u('A2'), 'a2@ret.invalid'),
  (pg_temp.u('B1'), 'b1@ret.invalid'), (pg_temp.u('N1'), 'n1@ret.invalid');

insert into public.firms (id, name, created_at) values
  (pg_temp.u('FA'), 'Firm A', now() - interval '400 days'),
  (pg_temp.u('FB'), 'Firm B', now() - interval '400 days'),
  (pg_temp.u('FC'), 'Firm C cancelled 91d', now() - interval '400 days'),
  (pg_temp.u('FD'), 'Firm D cancelled 10d', now() - interval '400 days'),
  (pg_temp.u('FE'), 'Firm E trial lapsed', now() - interval '200 days'),
  (pg_temp.u('FT'), 'Firm T trialing', now() - interval '5 days'),
  (pg_temp.u('FH'), 'Firm H halted 10d', now() - interval '400 days'),
  (pg_temp.u('FG'), 'Firm G halted 91d', now() - interval '400 days'),
  (pg_temp.u('FP'), 'Firm P pending 91d', now() - interval '400 days');

insert into public.members (user_id, firm_id, role) values
  (pg_temp.u('A1'), pg_temp.u('FA'), 'admin'), (pg_temp.u('A2'), pg_temp.u('FA'), 'staff'),
  (pg_temp.u('B1'), pg_temp.u('FB'), 'admin');

-- A and B: one row of every firm-owned table each.
do $$
declare
  f text;
begin
  foreach f in array array['A', 'B'] loop
    insert into public.clients (id, firm_id, name)
      values (pg_temp.u('C' || f), pg_temp.u('F' || f), 'Client ' || f);
    insert into public.mappings (firm_id, client_id, source_preset, columns)
      values (pg_temp.u('F' || f), pg_temp.u('C' || f), 'tally', '{"x":1}');
    insert into public.supplier_contacts (firm_id, client_id, name)
      values (pg_temp.u('F' || f), pg_temp.u('C' || f), 'Supplier ' || f);
    insert into public.periods (id, firm_id, client_id, tax_period, cycle)
      values (pg_temp.u('P' || f), pg_temp.u('F' || f), pg_temp.u('C' || f), '2026-08', 'monthly');
    insert into public.import_batches (id, period_id, kind, source_fingerprint)
      values (pg_temp.u('I' || f), pg_temp.u('P' || f), 'register', 'fp-' || f);
    insert into public.documents (id, period_id, doc_type, current_version_id)
      values (pg_temp.u('D' || f), pg_temp.u('P' || f), 'b2b_invoice', pg_temp.u('V' || f));
    insert into public.document_versions (id, document_id, seq, source_batch_id)
      values (pg_temp.u('V' || f), pg_temp.u('D' || f), 1, pg_temp.u('I' || f));
    insert into public.document_lines (version_id, side, rate, taxable, igst)
      values (pg_temp.u('V' || f), 'books', 18, 1000, 180);
    insert into public.exports (period_id, kind, content_hash)
      values (pg_temp.u('P' || f), 'csv', 'hash-' || f);
    insert into public.tieout_inputs (period_id, rule37a_amount)
      values (pg_temp.u('P' || f), 100);
    insert into public.invites (firm_id, email, role, token_hash, expires_at)
      values (pg_temp.u('F' || f), 'inv-' || f || '@ret.invalid', 'staff', 'tok-' || f, now() + interval '7 days');
    insert into public.audit_events (tenant_id, subject_id, action, actor_kind, actor_name)
      values (pg_temp.u('F' || f), pg_temp.u('D' || f), 'approve', 'system', 'seed');
    insert into public.clocks (tenant_id, subject_id, kind, fire_at)
      values (pg_temp.u('F' || f), pg_temp.u('D' || f), 'deemed', now() + interval '1 day');
  end loop;
end;
$$;

-- A and B are live (so the service role cannot purge A); the window firms
-- carry the subscription states under test.
insert into public.subscriptions (firm_id, status, last_event_at, updated_at) values
  (pg_temp.u('FA'), 'active',    now() - interval '400 days', now() - interval '400 days'),
  (pg_temp.u('FB'), 'active',    now() - interval '400 days', now() - interval '400 days'),
  (pg_temp.u('FC'), 'cancelled', now() - interval '91 days',  now() - interval '91 days'),
  (pg_temp.u('FD'), 'cancelled', now() - interval '10 days',  now() - interval '10 days'),
  (pg_temp.u('FT'), 'trialing',  null,                        now() - interval '5 days'),
  (pg_temp.u('FH'), 'halted',    now() - interval '10 days',  now() - interval '10 days'),
  (pg_temp.u('FG'), 'halted',    now() - interval '91 days',  now() - interval '91 days'),
  (pg_temp.u('FP'), 'pending',   now() - interval '91 days',  now() - interval '91 days');
-- FE has no subscription row: a trial that lapsed at day 45 and never converted.

insert into public.webhook_events (event_id, provider, payload_hash) values ('evt_ret', 'razorpay', 'ph-ret');

-- --------------------------------------------------------------------------
-- spec: every public base table. kind = 'firm' (must be emptied of the
-- firm's rows), 'survivor' (deletion_log), 'global' (no firm column).
-- pred is evaluated BEFORE the delete, with {F} the firm id.
-- --------------------------------------------------------------------------

create temp table spec (tbl text primary key, kind text not null, pred text);
insert into spec values
  ('firms',             'firm', $$id = {F}$$),
  ('members',           'firm', $$firm_id = {F}$$),
  ('invites',           'firm', $$firm_id = {F}$$),
  ('clients',           'firm', $$firm_id = {F}$$),
  ('mappings',          'firm', $$firm_id = {F}$$),
  ('supplier_contacts', 'firm', $$firm_id = {F}$$),
  ('periods',           'firm', $$firm_id = {F}$$),
  ('import_batches',    'firm', $$period_id in (select id from public.periods where firm_id = {F})$$),
  ('documents',         'firm', $$period_id in (select id from public.periods where firm_id = {F})$$),
  ('document_versions', 'firm', $$document_id in (select d.id from public.documents d join public.periods p on p.id = d.period_id where p.firm_id = {F})$$),
  ('document_lines',    'firm', $$version_id in (select v.id from public.document_versions v join public.documents d on d.id = v.document_id join public.periods p on p.id = d.period_id where p.firm_id = {F})$$),
  ('exports',           'firm', $$period_id in (select id from public.periods where firm_id = {F})$$),
  ('tieout_inputs',     'firm', $$period_id in (select id from public.periods where firm_id = {F})$$),
  ('subscriptions',     'firm', $$firm_id = {F}$$),
  ('audit_events',      'firm', $$tenant_id = {F}$$),
  ('clocks',            'firm', $$tenant_id = {F}$$),
  ('deletion_log',      'survivor', null),
  ('webhook_events',    'global', null);

create function pg_temp.pred(tbl text, firm uuid) returns text
language sql as $$
  select replace(s.pred, '{F}', quote_literal(firm::text)) from pg_temp.spec s where s.tbl = pred.tbl
$$;

-- The single-column primary key of a table, from information_schema.
create function pg_temp.pk(tbl text) returns text
language sql as $$
  select k.column_name::text
    from information_schema.table_constraints c
    join information_schema.key_column_usage k
      on k.constraint_name = c.constraint_name and k.table_schema = c.table_schema
   where c.table_schema = 'public' and c.table_name = pk.tbl and c.constraint_type = 'PRIMARY KEY'
$$;

-- --------------------------------------------------------------------------
-- coverage
-- --------------------------------------------------------------------------

do $$
declare
  derived text;
  tested  text;
  n       int;
begin
  select string_agg(table_name::text, ',' order by table_name), count(*) into derived, n
    from information_schema.tables
   where table_schema = 'public' and table_type = 'BASE TABLE';
  select string_agg(tbl, ',' order by tbl) into tested from pg_temp.spec;
  perform pg_temp.check(format('coverage:tables_derived_equals_spec n=%s [%s]', n, derived),
    derived is not distinct from tested,
    'derived [' || coalesce(derived, '') || '] spec [' || coalesce(tested, '') || ']');
end;
$$;

do $$
declare
  s record;
begin
  for s in select * from pg_temp.spec where kind = 'firm' order by tbl loop
    perform pg_temp.check('coverage:' || s.tbl || ':single_column_pk', pg_temp.pk(s.tbl) is not null);
    perform pg_temp.check('seed:' || s.tbl || ':a_and_b',
      pg_temp.su_count(s.tbl, pg_temp.pred(s.tbl, pg_temp.u('FA'))) >= 1
      and pg_temp.su_count(s.tbl, pg_temp.pred(s.tbl, pg_temp.u('FB'))) >= 1);
  end loop;
end;
$$;

-- deletion_log is outside the firm's foreign-key graph (05 §3).
select pg_temp.check('coverage:deletion_log:no_foreign_keys',
  not exists (select 1 from information_schema.table_constraints
               where table_schema = 'public' and table_name = 'deletion_log'
                 and constraint_type = 'FOREIGN KEY'));

-- snapshot: every firm-owned row of A and B, by primary key; B's content print.
create temp table snap (firm text, tbl text, pkval text);
create temp table bprint (tbl text primary key, print text);
do $$
declare
  s record;
  f text;
begin
  for s in select * from pg_temp.spec where kind = 'firm' loop
    foreach f in array array['A', 'B'] loop
      execute format('insert into pg_temp.snap select %L, %L, %I::text from public.%I where %s',
        f, s.tbl, pg_temp.pk(s.tbl), s.tbl, pg_temp.pred(s.tbl, pg_temp.u('F' || f)));
    end loop;
    insert into pg_temp.bprint values (s.tbl, pg_temp.su_print(s.tbl, pg_temp.pred(s.tbl, pg_temp.u('FB'))));
  end loop;
end;
$$;

create function pg_temp.remaining(f text, table_name text) returns bigint
language plpgsql as $$
declare
  n bigint;
begin
  execute format('select count(*) from public.%I t where t.%I::text in (select pkval from pg_temp.snap where firm = %L and tbl = %L)',
    table_name, pg_temp.pk(table_name), f, table_name) into n;
  return n;
end;
$$;

create function pg_temp.a_intact() returns boolean
language plpgsql as $$
declare
  s record;
begin
  for s in select distinct tbl from pg_temp.snap where firm = 'A' loop
    if pg_temp.remaining('A', s.tbl) <> (select count(*) from pg_temp.snap where firm = 'A' and tbl = s.tbl) then
      return false;
    end if;
  end loop;
  return true;
end;
$$;

-- --------------------------------------------------------------------------
-- fn: EXECUTE grants
-- --------------------------------------------------------------------------

select pg_temp.check('fn:delete_firm:authenticated_execute',
  has_function_privilege('authenticated', 'public.delete_firm(uuid, text)', 'EXECUTE'));
select pg_temp.check('fn:delete_firm:no_anon_or_service_role',
  not has_function_privilege('anon', 'public.delete_firm(uuid, text)', 'EXECUTE')
  and not has_function_privilege('service_role', 'public.delete_firm(uuid, text)', 'EXECUTE'));
select pg_temp.check('fn:purge_expired_firm:service_role_only',
  has_function_privilege('service_role', 'public.purge_expired_firm(uuid)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'public.purge_expired_firm(uuid)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.purge_expired_firm(uuid)', 'EXECUTE'));
select pg_temp.check('fn:retention_purge_due_at:service_role_only',
  has_function_privilege('service_role', 'public.retention_purge_due_at(uuid)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'public.retention_purge_due_at(uuid)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.retention_purge_due_at(uuid)', 'EXECUTE'));
select pg_temp.check('fn:delete_firm_cascade:no_api_role',
  not has_function_privilege('anon', 'public.delete_firm_cascade(uuid, text, text)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'public.delete_firm_cascade(uuid, text, text)', 'EXECUTE')
  and not has_function_privilege('service_role', 'public.delete_firm_cascade(uuid, text, text)', 'EXECUTE'));
select pg_temp.check('fn:all_security_definer_pinned',
  (select bool_and(p.prosecdef and exists (select 1 from unnest(p.proconfig) c where c = 'search_path=""'))
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in ('delete_firm', 'purge_expired_firm', 'delete_firm_cascade', 'retention_purge_due_at',
                        'purge_due_firms', 'delete_period')),
  'every 0005/0006 deletion function must be security definer with search_path pinned empty');
select pg_temp.check('fn:purge_due_firms:service_role_only',
  has_function_privilege('service_role', 'public.purge_due_firms()', 'EXECUTE')
  and not has_function_privilege('authenticated', 'public.purge_due_firms()', 'EXECUTE')
  and not has_function_privilege('anon', 'public.purge_due_firms()', 'EXECUTE'));
-- 05 §3's tuple, and nothing more (finding 3a): enumerated from information_schema.
select pg_temp.check('fn:deletion_log:columns_are_05_tuple',
  (select string_agg(column_name::text, ',' order by column_name)
     from information_schema.columns
    where table_schema = 'public' and table_name = 'deletion_log')
  = 'actor,deleted_at,firm_id_was,id,row_counts',
  (select string_agg(column_name::text, ',' order by column_name)
     from information_schema.columns
    where table_schema = 'public' and table_name = 'deletion_log'));

-- --------------------------------------------------------------------------
-- refuse: nobody but A's admin, with A's exact name, deletes A
-- --------------------------------------------------------------------------

select pg_temp.expect('refuse:staff_cannot_delete',
  pg_temp.run_as('authenticated', pg_temp.u('A2'),
    format('select public.delete_firm(%L, %L)', pg_temp.u('FA'), 'Firm A')), array['err:42501']);
select pg_temp.expect('refuse:other_firm_admin',
  pg_temp.run_as('authenticated', pg_temp.u('B1'),
    format('select public.delete_firm(%L, %L)', pg_temp.u('FA'), 'Firm A')), array['err:P0002']);
select pg_temp.expect('refuse:non_member',
  pg_temp.run_as('authenticated', pg_temp.u('N1'),
    format('select public.delete_firm(%L, %L)', pg_temp.u('FA'), 'Firm A')), array['err:42501']);
select pg_temp.expect('refuse:wrong_confirmation',
  pg_temp.run_as('authenticated', pg_temp.u('A1'),
    format('select public.delete_firm(%L, %L)', pg_temp.u('FA'), 'firm a')), array['err:22023']);
select pg_temp.expect('refuse:missing_confirmation',
  pg_temp.run_as('authenticated', pg_temp.u('A1'),
    format('select public.delete_firm(%L, null)', pg_temp.u('FA'))), array['err:22023']);
select pg_temp.expect('refuse:anon',
  pg_temp.run_as('anon', null,
    format('select public.delete_firm(%L, %L)', pg_temp.u('FA'), 'Firm A')), array['err:42501']);
select pg_temp.expect('refuse:service_role_delete_firm',
  pg_temp.run_as('service_role', null,
    format('select public.delete_firm(%L, %L)', pg_temp.u('FA'), 'Firm A')), array['err:42501']);
select pg_temp.expect('refuse:service_role_purge_live_firm',
  pg_temp.run_as('service_role', null,
    format('select public.purge_expired_firm(%L)', pg_temp.u('FA'))), array['err:55000']);
select pg_temp.expect('refuse:admin_cannot_purge',
  pg_temp.run_as('authenticated', pg_temp.u('A1'),
    format('select public.purge_expired_firm(%L)', pg_temp.u('FA'))), array['err:42501']);
select pg_temp.expect('refuse:admin_cannot_call_cascade',
  pg_temp.run_as('authenticated', pg_temp.u('A1'),
    format('select public.delete_firm_cascade(%L, %L, %L)', pg_temp.u('FA'), 'x', 'x')), array['err:42501']);
select pg_temp.check('refuse:a_intact_after_refusals', pg_temp.a_intact());
select pg_temp.check('refuse:no_deletion_log_yet',
  pg_temp.su_count('deletion_log', format('firm_id_was = %L', pg_temp.u('FA'))) = 0);

-- --------------------------------------------------------------------------
-- delete: A's admin deletes A
-- --------------------------------------------------------------------------

select pg_temp.expect('delete:admin_deletes_own_firm',
  pg_temp.run_as('authenticated', pg_temp.u('A1'),
    format('select public.delete_firm(%L, %L)', pg_temp.u('FA'), 'Firm A')), array['ok:1']);

do $$
declare
  s record;
  before bigint;
begin
  for s in select distinct tbl from pg_temp.snap where firm = 'A' order by tbl loop
    select count(*) into before from pg_temp.snap where firm = 'A' and tbl = s.tbl;
    perform pg_temp.check(format('gone:%s:%s_before_0_after', s.tbl, before),
      pg_temp.remaining('A', s.tbl) = 0, pg_temp.remaining('A', s.tbl) || ' remain');
  end loop;
end;
$$;

-- Belt: nothing keyed to A by its own firm column survives either (catches a
-- row inserted after the snapshot).
do $$
declare
  s record;
begin
  for s in select c.table_name::text as tbl, c.column_name::text as col
             from information_schema.columns c
            where c.table_schema = 'public' and c.column_name in ('firm_id', 'tenant_id')
            order by 1 loop
    perform pg_temp.check(format('gone:%s.%s=A', s.tbl, s.col),
      pg_temp.su_count(s.tbl, format('%I = %L', s.col, pg_temp.u('FA'))) = 0);
  end loop;
end;
$$;

select pg_temp.check('delete:one_deletion_log_row',
  pg_temp.su_count('deletion_log', format('firm_id_was = %L', pg_temp.u('FA'))) = 1);
select pg_temp.check('delete:log_row_actor_is_the_admins_id',
  (select actor = pg_temp.u('A1')::text
     from public.deletion_log where firm_id_was = pg_temp.u('FA')));
-- The surviving row, as text, carries none of the deleted content: not the
-- firm's name, not any member's or invitee's email.
select pg_temp.check('delete:log_row_carries_no_deleted_content',
  (select position('Firm A' in l::text) = 0 and position('@' in l::text) = 0
     from public.deletion_log l where firm_id_was = pg_temp.u('FA')),
  (select l::text from public.deletion_log l where firm_id_was = pg_temp.u('FA')));
select pg_temp.check('delete:log_row_counts_only',
  (select row_counts = jsonb_build_object(
            'members', 2, 'invites', 1, 'clients', 1, 'mappings', 1, 'supplier_contacts', 1,
            'periods', 1, 'import_batches', 1, 'documents', 1, 'exports', 1,
            -- audit_events 2: the seeded event + the tieout_inputs seed's audit (0006 trigger)
            'audit_events', 2, 'clocks', 1, 'auth_users', 2, 'scope', 'firm:admin')
     from public.deletion_log where firm_id_was = pg_temp.u('FA')),
  (select row_counts::text from public.deletion_log where firm_id_was = pg_temp.u('FA')));
select pg_temp.check('accounts:members_auth_users_removed',
  (select count(*) from auth.users where id in (pg_temp.u('A1'), pg_temp.u('A2'))) = 0);
select pg_temp.check('accounts:other_users_untouched',
  (select count(*) from auth.users where id in (pg_temp.u('B1'), pg_temp.u('N1'))) = 2);
select pg_temp.expect('accounts:email_never_storable_in_log',
  pg_temp.run_as(current_user::text, null,
    format('insert into public.deletion_log (firm_id_was, actor) values (%L, %L)',
           pg_temp.u('FA'), 'someone@ret.invalid')),
  array['err:23514']);

do $$
declare
  s record;
begin
  for s in select * from pg_temp.bprint order by tbl loop
    perform pg_temp.check('intact:b:' || s.tbl,
      pg_temp.su_print(s.tbl, pg_temp.pred(s.tbl, pg_temp.u('FB'))) = s.print);
  end loop;
end;
$$;
select pg_temp.check('intact:webhook_events',
  pg_temp.su_count('webhook_events', $$event_id = 'evt_ret'$$) = 1);

-- --------------------------------------------------------------------------
-- window (pending legal review: 90 days)
-- --------------------------------------------------------------------------

select pg_temp.check('window:due_at:cancelled_91d_is_due',
  public.retention_purge_due_at(pg_temp.u('FC')) <= now());
select pg_temp.check('window:due_at:cancelled_10d_in_window',
  public.retention_purge_due_at(pg_temp.u('FD')) = now() - interval '10 days' + interval '90 days');
select pg_temp.check('window:due_at:trialing_null',
  public.retention_purge_due_at(pg_temp.u('FT')) is null);
select pg_temp.check('window:due_at:halted_10d_in_window',
  public.retention_purge_due_at(pg_temp.u('FH')) = now() - interval '10 days' + interval '90 days');
select pg_temp.check('window:due_at:halted_91d_is_due',
  public.retention_purge_due_at(pg_temp.u('FG')) <= now());
select pg_temp.check('window:due_at:pending_91d_is_due',
  public.retention_purge_due_at(pg_temp.u('FP')) <= now());
select pg_temp.check('window:purge_due_firms:exactly_the_due_firms',
  (select array_agg(x order by x) from public.purge_due_firms() x)
    = (select array_agg(x order by x) from unnest(array[pg_temp.u('FC'), pg_temp.u('FE'), pg_temp.u('FG'), pg_temp.u('FP')]) x),
  (select string_agg(x::text, ',' order by x) from public.purge_due_firms() x));
select pg_temp.check('window:due_at:trial_lapsed_day45_plus_90',
  public.retention_purge_due_at(pg_temp.u('FE')) = now() - interval '200 days' + interval '45 days' + interval '90 days');
select pg_temp.check('window:due_at:live_null',
  public.retention_purge_due_at(pg_temp.u('FB')) is null);

select pg_temp.expect('window:purge:cancelled_10d_refused',
  pg_temp.run_as('service_role', null, format('select public.purge_expired_firm(%L)', pg_temp.u('FD'))),
  array['err:55000']);
select pg_temp.expect('window:purge:trialing_refused',
  pg_temp.run_as('service_role', null, format('select public.purge_expired_firm(%L)', pg_temp.u('FT'))),
  array['err:55000']);
select pg_temp.expect('window:purge:halted_refused',
  pg_temp.run_as('service_role', null, format('select public.purge_expired_firm(%L)', pg_temp.u('FH'))),
  array['err:55000']);
select pg_temp.expect('window:purge:missing_firm',
  pg_temp.run_as('service_role', null, format('select public.purge_expired_firm(%L)', pg_temp.u('FA'))),
  array['err:P0002']);
select pg_temp.check('window:refused_firms_intact',
  pg_temp.su_count('firms', format('id in (%L, %L, %L)', pg_temp.u('FD'), pg_temp.u('FT'), pg_temp.u('FH'))) = 3);

select pg_temp.expect('window:purge:cancelled_91d_purged',
  pg_temp.run_as('service_role', null, format('select public.purge_expired_firm(%L)', pg_temp.u('FC'))),
  array['ok:1']);
select pg_temp.expect('window:purge:trial_lapsed_purged',
  pg_temp.run_as('service_role', null, format('select public.purge_expired_firm(%L)', pg_temp.u('FE'))),
  array['ok:1']);
select pg_temp.expect('window:purge:halted_91d_purged',
  pg_temp.run_as('service_role', null, format('select public.purge_expired_firm(%L)', pg_temp.u('FG'))),
  array['ok:1']);
select pg_temp.expect('window:purge:pending_91d_purged',
  pg_temp.run_as('service_role', null, format('select public.purge_expired_firm(%L)', pg_temp.u('FP'))),
  array['ok:1']);
select pg_temp.check('window:purged_firms_gone',
  pg_temp.su_count('firms', format('id in (%L, %L)', pg_temp.u('FC'), pg_temp.u('FE'))) = 0
  and pg_temp.su_count('subscriptions', format('firm_id = %L', pg_temp.u('FC'))) = 0);
select pg_temp.check('window:log_rows_system_retention',
  (select count(*) = 4 and bool_and(actor = 'system:retention' and row_counts->>'scope' = 'firm:retention')
     from public.deletion_log
    where firm_id_was in (pg_temp.u('FC'), pg_temp.u('FE'), pg_temp.u('FG'), pg_temp.u('FP'))));

-- --------------------------------------------------------------------------
-- survive: one deletion_log row per deleted firm, none for the rest
-- --------------------------------------------------------------------------

select pg_temp.check('survive:one_row_per_deleted_firm',
  (select count(*) = 5 and count(distinct firm_id_was) = 5
     from public.deletion_log
    where firm_id_was in (pg_temp.u('FA'), pg_temp.u('FC'), pg_temp.u('FE'),
                          pg_temp.u('FG'), pg_temp.u('FP'))));
select pg_temp.check('survive:no_log_row_holds_an_email_or_a_firm_name',
  (select bool_and(position('@' in l::text) = 0 and position('Firm ' in l::text) = 0)
     from public.deletion_log l));
select pg_temp.check('survive:no_row_for_kept_firms',
  pg_temp.su_count('deletion_log', format('firm_id_was in (%L, %L, %L, %L)',
    pg_temp.u('FB'), pg_temp.u('FD'), pg_temp.u('FT'), pg_temp.u('FH'))) = 0);
select pg_temp.expect('survive:unreadable_by_authenticated',
  pg_temp.run_as('authenticated', pg_temp.u('B1'), 'select * from public.deletion_log'),
  array['err:42501']);

rollback;
