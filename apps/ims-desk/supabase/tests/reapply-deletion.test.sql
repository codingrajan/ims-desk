-- SPDX-License-Identifier: Apache-2.0
-- Copyright 2026 Rajan Agarwal
-- supabase/tests/reapply-deletion.test.sql — reapply_deletion (0007, S25 item 3).
--
-- Run by scripts/migration-probe/sql-tests.sh on the throwaway cluster, every
-- migration applied, auth stub in place. Raises on the first failed check
-- (psql ON_ERROR_STOP) and prints one `NOTICE:  PASS <check>` per check that
-- holds. One transaction, rolled back.
--
-- Contract: packet S25 item 3; 06-ops-runbook.md §3 (re-applying deletion_log
-- after a restore: a pre-deletion backup, restored, brings the deleted rows
-- AND misses the deletion_log row back — the runbook step restores the
-- saved row itself, then calls reapply_deletion to remove the resurrected
-- data with no second log row).
--
--   grants:*  EXECUTE: reapply_deletion -> service_role only
--   period:*  delete_period (0007 item 1) writes a deletion_log row whose
--             row_counts carries the period's own id; the period and its
--             document are re-inserted (simulating a restore), then
--             reapply_deletion(firm, 'period', that same row's row_counts)
--             removes exactly that period again -- the firm's OTHER period
--             is untouched and no second deletion_log row appears
--   firm:*    delete_firm's cascade, restored the same way: reapply_deletion
--             leaves no firm rows (including the admin's auth.users row)
--             and still exactly one deletion_log row
--   refuse:*  an unknown scope, and a scope='period' row_counts with no
--             period_id, are both refused (22023) and change nothing

\set ON_ERROR_STOP on
\set QUIET on

begin;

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

-- --------------------------------------------------------------------------
-- grants (checked before anything is seeded)
-- --------------------------------------------------------------------------

select pg_temp.check('grants:reapply_deletion:service_role_only',
  has_function_privilege('service_role', 'public.reapply_deletion(uuid, text, jsonb)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'public.reapply_deletion(uuid, text, jsonb)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.reapply_deletion(uuid, text, jsonb)', 'EXECUTE'));
select pg_temp.check('grants:reapply_deletion:search_path_pinned',
  (select exists (select 1 from unnest(p.proconfig) c where c = 'search_path=""')
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'reapply_deletion'));

-- --------------------------------------------------------------------------
-- period: firm FA, admin A1, client C1, two periods (KEEP, DEL) each with
-- one document. delete_period removes DEL for real; a restore is simulated
-- by re-inserting DEL's rows; reapply_deletion (fed the real deletion_log
-- row) removes DEL again without touching KEEP.
-- --------------------------------------------------------------------------

insert into auth.users (id, email) values
  ('00000000-0000-4000-a200-0000000000a1', 'a1@reap.invalid');
insert into public.firms (id, name) values
  ('00000000-0000-4000-a200-000000000001', 'Reapply Firm A');
insert into public.members (user_id, firm_id, role) values
  ('00000000-0000-4000-a200-0000000000a1', '00000000-0000-4000-a200-000000000001', 'admin');
insert into public.clients (id, firm_id, name) values
  ('00000000-0000-4000-a200-000000000c01', '00000000-0000-4000-a200-000000000001', 'Reapply Client A');
insert into public.periods (id, firm_id, client_id, tax_period, cycle) values
  ('00000000-0000-4000-a200-000000000e01', '00000000-0000-4000-a200-000000000001',
   '00000000-0000-4000-a200-000000000c01', '2026-07', 'monthly'),
  ('00000000-0000-4000-a200-000000000e02', '00000000-0000-4000-a200-000000000001',
   '00000000-0000-4000-a200-000000000c01', '2026-08', 'monthly');
insert into public.documents (id, period_id, doc_type, current_version_id) values
  ('00000000-0000-4000-a200-000000000d01', '00000000-0000-4000-a200-000000000e01',
   'b2b_invoice', '00000000-0000-4000-a200-000000000b01'),
  ('00000000-0000-4000-a200-000000000d02', '00000000-0000-4000-a200-000000000e02',
   'b2b_invoice', '00000000-0000-4000-a200-000000000b02');
insert into public.document_versions (id, document_id, seq) values
  ('00000000-0000-4000-a200-000000000b01', '00000000-0000-4000-a200-000000000d01', 1),
  ('00000000-0000-4000-a200-000000000b02', '00000000-0000-4000-a200-000000000d02', 1);

select pg_temp.expect('period:admin_deletes_period_del',
  pg_temp.run_as('authenticated', '00000000-0000-4000-a200-0000000000a1',
    format('select public.delete_period(%L, %L)',
           '00000000-0000-4000-a200-000000000e02', '2026-08')), array['ok:1']);

select pg_temp.check('period:del_gone_keep_present',
  pg_temp.su_count('periods', $$id = '00000000-0000-4000-a200-000000000e02'$$) = 0
  and pg_temp.su_count('periods', $$id = '00000000-0000-4000-a200-000000000e01'$$) = 1);
select pg_temp.check('period:one_deletion_log_row',
  pg_temp.su_count('deletion_log', $$firm_id_was = '00000000-0000-4000-a200-000000000001'$$) = 1);
select pg_temp.check('period:log_row_counts_names_period_id',
  (select row_counts->>'period_id' = '00000000-0000-4000-a200-000000000e02'
     from public.deletion_log where firm_id_was = '00000000-0000-4000-a200-000000000001'));

-- Simulate a restore from a pre-deletion backup: DEL's period and document
-- come back (the same ids -- exactly what pg_dump/restore would reproduce).
insert into public.periods (id, firm_id, client_id, tax_period, cycle) values
  ('00000000-0000-4000-a200-000000000e02', '00000000-0000-4000-a200-000000000001',
   '00000000-0000-4000-a200-000000000c01', '2026-08', 'monthly');
insert into public.documents (id, period_id, doc_type, current_version_id) values
  ('00000000-0000-4000-a200-000000000d02', '00000000-0000-4000-a200-000000000e02',
   'b2b_invoice', '00000000-0000-4000-a200-000000000b02');
insert into public.document_versions (id, document_id, seq) values
  ('00000000-0000-4000-a200-000000000b02', '00000000-0000-4000-a200-000000000d02', 1);

select pg_temp.check('period:restored_before_reapply',
  pg_temp.su_count('periods', $$id = '00000000-0000-4000-a200-000000000e02'$$) = 1);

select pg_temp.expect('period:reapply_call_succeeds',
  pg_temp.run_as('service_role', null,
    (select format('select public.reapply_deletion(%L, %L, %L)',
                   firm_id_was, row_counts->>'scope', row_counts)
       from public.deletion_log where firm_id_was = '00000000-0000-4000-a200-000000000001')),
  array['ok:1']);

select pg_temp.check('period:reapply_removes_del_again',
  pg_temp.su_count('periods', $$id = '00000000-0000-4000-a200-000000000e02'$$) = 0
  and pg_temp.su_count('documents', $$id = '00000000-0000-4000-a200-000000000d02'$$) = 0);
select pg_temp.check('period:keep_untouched',
  pg_temp.su_count('periods', $$id = '00000000-0000-4000-a200-000000000e01'$$) = 1
  and pg_temp.su_count('documents', $$id = '00000000-0000-4000-a200-000000000d01'$$) = 1);
select pg_temp.check('period:firm_untouched',
  pg_temp.su_count('firms', $$id = '00000000-0000-4000-a200-000000000001'$$) = 1);
select pg_temp.check('period:still_one_deletion_log_row',
  pg_temp.su_count('deletion_log', $$firm_id_was = '00000000-0000-4000-a200-000000000001'$$) = 1);

-- --------------------------------------------------------------------------
-- firm: firm FB, admin A2, client, period, document -- delete_firm's full
-- cascade, restored the same way, then reapply_deletion (scope='firm:admin').
-- --------------------------------------------------------------------------

insert into auth.users (id, email) values
  ('00000000-0000-4000-a200-0000000000a2', 'a2@reap.invalid');
insert into public.firms (id, name) values
  ('00000000-0000-4000-a200-000000000002', 'Reapply Firm B');
insert into public.members (user_id, firm_id, role) values
  ('00000000-0000-4000-a200-0000000000a2', '00000000-0000-4000-a200-000000000002', 'admin');
insert into public.clients (id, firm_id, name) values
  ('00000000-0000-4000-a200-000000000c02', '00000000-0000-4000-a200-000000000002', 'Reapply Client B');
insert into public.periods (id, firm_id, client_id, tax_period, cycle) values
  ('00000000-0000-4000-a200-000000000e03', '00000000-0000-4000-a200-000000000002',
   '00000000-0000-4000-a200-000000000c02', '2026-08', 'monthly');
insert into public.documents (id, period_id, doc_type, current_version_id) values
  ('00000000-0000-4000-a200-000000000d03', '00000000-0000-4000-a200-000000000e03',
   'b2b_invoice', '00000000-0000-4000-a200-000000000b03');
insert into public.document_versions (id, document_id, seq) values
  ('00000000-0000-4000-a200-000000000b03', '00000000-0000-4000-a200-000000000d03', 1);

select pg_temp.expect('firm:admin_deletes_firm_b',
  pg_temp.run_as('authenticated', '00000000-0000-4000-a200-0000000000a2',
    format('select public.delete_firm(%L, %L)',
           '00000000-0000-4000-a200-000000000002', 'Reapply Firm B')), array['ok:1']);
select pg_temp.check('firm:one_deletion_log_row',
  pg_temp.su_count('deletion_log', $$firm_id_was = '00000000-0000-4000-a200-000000000002'$$) = 1);

-- Simulate a restore: firm B's whole graph, and the admin's auth.users row,
-- come back with the same ids.
insert into public.firms (id, name) values
  ('00000000-0000-4000-a200-000000000002', 'Reapply Firm B');
insert into auth.users (id, email) values
  ('00000000-0000-4000-a200-0000000000a2', 'a2@reap.invalid');
insert into public.members (user_id, firm_id, role) values
  ('00000000-0000-4000-a200-0000000000a2', '00000000-0000-4000-a200-000000000002', 'admin');
insert into public.clients (id, firm_id, name) values
  ('00000000-0000-4000-a200-000000000c02', '00000000-0000-4000-a200-000000000002', 'Reapply Client B');
insert into public.periods (id, firm_id, client_id, tax_period, cycle) values
  ('00000000-0000-4000-a200-000000000e03', '00000000-0000-4000-a200-000000000002',
   '00000000-0000-4000-a200-000000000c02', '2026-08', 'monthly');
insert into public.documents (id, period_id, doc_type, current_version_id) values
  ('00000000-0000-4000-a200-000000000d03', '00000000-0000-4000-a200-000000000e03',
   'b2b_invoice', '00000000-0000-4000-a200-000000000b03');
insert into public.document_versions (id, document_id, seq) values
  ('00000000-0000-4000-a200-000000000b03', '00000000-0000-4000-a200-000000000d03', 1);

select pg_temp.expect('firm:reapply_call_succeeds',
  pg_temp.run_as('service_role', null,
    (select format('select public.reapply_deletion(%L, %L, %L)',
                   firm_id_was, row_counts->>'scope', row_counts)
       from public.deletion_log where firm_id_was = '00000000-0000-4000-a200-000000000002')),
  array['ok:1']);

select pg_temp.check('firm:no_firm_rows_left',
  pg_temp.su_count('firms', $$id = '00000000-0000-4000-a200-000000000002'$$) = 0
  and pg_temp.su_count('members', $$firm_id = '00000000-0000-4000-a200-000000000002'$$) = 0
  and pg_temp.su_count('clients', $$firm_id = '00000000-0000-4000-a200-000000000002'$$) = 0
  and pg_temp.su_count('periods', $$firm_id = '00000000-0000-4000-a200-000000000002'$$) = 0
  and pg_temp.su_count('documents', $$id = '00000000-0000-4000-a200-000000000d03'$$) = 0);
select pg_temp.check('firm:admins_auth_user_removed',
  (select count(*) from auth.users where id = '00000000-0000-4000-a200-0000000000a2') = 0);
select pg_temp.check('firm:still_one_deletion_log_row',
  pg_temp.su_count('deletion_log', $$firm_id_was = '00000000-0000-4000-a200-000000000002'$$) = 1);

-- --------------------------------------------------------------------------
-- refuse: malformed input changes nothing
-- --------------------------------------------------------------------------

select pg_temp.expect('refuse:unknown_scope',
  pg_temp.run_as('service_role', null,
    format('select public.reapply_deletion(%L, %L, %L)',
           '00000000-0000-4000-a200-000000000001', 'client', '{}'::jsonb)),
  array['err:22023']);
select pg_temp.expect('refuse:period_scope_missing_period_id',
  pg_temp.run_as('service_role', null,
    format('select public.reapply_deletion(%L, %L, %L)',
           '00000000-0000-4000-a200-000000000001', 'period', '{}'::jsonb)),
  array['err:22023']);
select pg_temp.check('refuse:firm_a_untouched_by_refusals',
  pg_temp.su_count('periods', $$id = '00000000-0000-4000-a200-000000000e01'$$) = 1);
select pg_temp.expect('refuse:authenticated_cannot_call',
  pg_temp.run_as('authenticated', '00000000-0000-4000-a200-0000000000a1',
    format('select public.reapply_deletion(%L, %L, %L)',
           '00000000-0000-4000-a200-000000000001', 'period', '{}'::jsonb)),
  array['err:42501']);
select pg_temp.expect('refuse:anon_cannot_call',
  pg_temp.run_as('anon', null,
    format('select public.reapply_deletion(%L, %L, %L)',
           '00000000-0000-4000-a200-000000000001', 'period', '{}'::jsonb)),
  array['err:42501']);

rollback;
