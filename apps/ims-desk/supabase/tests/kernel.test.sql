-- SPDX-License-Identifier: Apache-2.0
-- Copyright 2026 Rajan Agarwal
-- supabase/tests/kernel.test.sql — the kernel's database properties (S6).
--
-- Run by scripts/migration-probe/sql-tests.sh on the migration-probe
-- throwaway cluster (every migration applied, auth stub in place). The file
-- raises on the first failed check (psql ON_ERROR_STOP) and prints one
-- `NOTICE:  PASS <check>` per check that holds. Everything happens inside
-- one transaction that is rolled back.
--
-- Properties (packets/S6.md step 4):
--   chain:*     the per-subject hash chain recomputes over every event written
--   golden:*    the seal matches the JS seal (src/kernel/audit.test.ts)
--   append:*    UPDATE/DELETE/TRUNCATE on audit_events refused to the API roles
--   gate:*      apply_action enforces the machine's gates server-side
--   tenancy:*   tenant A cannot action tenant B's document
--   state:*     documents.state has no direct client write path

\set ON_ERROR_STOP on
\set QUIET on

begin;

-- --------------------------------------------------------------------------
-- helpers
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

-- Acts as `uid` through the `authenticated` role, as a Supabase request
-- would; any error comes back as 'err:<sqlstate>' instead of aborting.
create function pg_temp.act(uid uuid, doc uuid, act text, why text) returns text
language plpgsql as $$
declare
  r text;
begin
  perform set_config('request.jwt.claim.sub', coalesce(uid::text, ''), true);
  set local role authenticated;
  r := public.apply_action(doc, act, why);
  reset role;
  return 'ok:' || coalesce(r, '');
exception when others then
  return 'err:' || sqlstate;
end;
$$;

-- Runs `stmt` as `role_name` (with `uid` as the JWT sub).
create function pg_temp.run_as(role_name text, uid uuid, stmt text) returns text
language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce(uid::text, ''), true);
  execute format('set local role %I', role_name);
  execute stmt;
  reset role;
  return 'ok';
exception when others then
  return 'err:' || sqlstate;
end;
$$;

-- A document born `open` on its first version, as ingest would write it.
create function pg_temp.seed_doc(
  doc uuid, period uuid, dtype text, cls text, carried uuid default null
) returns void
language plpgsql as $$
declare
  ver uuid := gen_random_uuid();
begin
  insert into public.documents (id, period_id, doc_type, classification, carried_from, current_version_id)
  values (doc, period, dtype, cls, carried, ver);
  insert into public.document_versions (id, document_id, seq) values (ver, doc, 1);
end;
$$;

create function pg_temp.state_of(doc uuid) returns text
language sql as $$ select state from public.documents where id = doc $$;

create function pg_temp.events_of(doc uuid) returns bigint
language sql as $$ select count(*) from public.audit_events where subject_id = doc $$;

-- --------------------------------------------------------------------------
-- seed: firm A (user a001, admin) and firm B (user b001, admin); a001's
-- firm has July and August; user n001 belongs to no firm.
-- --------------------------------------------------------------------------

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-0000000000a1', 'a@kernel.invalid'),
  ('00000000-0000-4000-8000-0000000000b1', 'b@kernel.invalid'),
  ('00000000-0000-4000-8000-0000000000c1', 'nobody@kernel.invalid');
insert into public.firms (id, name) values
  ('00000000-0000-4000-8000-00000000000a', 'Firm A'),
  ('00000000-0000-4000-8000-00000000000b', 'Firm B');
insert into public.members (user_id, firm_id, role) values
  ('00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-00000000000a', 'admin'),
  ('00000000-0000-4000-8000-0000000000b1', '00000000-0000-4000-8000-00000000000b', 'admin');
insert into public.clients (id, firm_id, name) values
  ('00000000-0000-4000-8000-0000000c000a', '00000000-0000-4000-8000-00000000000a', 'Client A'),
  ('00000000-0000-4000-8000-0000000c000b', '00000000-0000-4000-8000-00000000000b', 'Client B');
insert into public.periods (id, firm_id, client_id, tax_period, cycle) values
  ('00000000-0000-4000-8000-0000000e0a07', '00000000-0000-4000-8000-00000000000a',
   '00000000-0000-4000-8000-0000000c000a', '2026-07', 'monthly'),
  ('00000000-0000-4000-8000-0000000e0a08', '00000000-0000-4000-8000-00000000000a',
   '00000000-0000-4000-8000-0000000c000a', '2026-08', 'monthly'),
  ('00000000-0000-4000-8000-0000000e0b08', '00000000-0000-4000-8000-00000000000b',
   '00000000-0000-4000-8000-0000000c000b', '2026-08', 'monthly');

\set A     '''00000000-0000-4000-8000-0000000000a1'''
\set B     '''00000000-0000-4000-8000-0000000000b1'''
\set NOONE '''00000000-0000-4000-8000-0000000000c1'''
\set PA07  '''00000000-0000-4000-8000-0000000e0a07'''
\set PA08  '''00000000-0000-4000-8000-0000000e0a08'''
\set PB08  '''00000000-0000-4000-8000-0000000e0b08'''
\set D1    '''00000000-0000-4000-8000-0000000d0001'''
\set D2    '''00000000-0000-4000-8000-0000000d0002'''
\set D3    '''00000000-0000-4000-8000-0000000d0003'''
\set DX    '''00000000-0000-4000-8000-0000000d0004'''
\set CN7   '''00000000-0000-4000-8000-0000000d0c07'''
\set CN8   '''00000000-0000-4000-8000-0000000d0c08'''
\set IN7   '''00000000-0000-4000-8000-0000000d0107'''
\set IN8   '''00000000-0000-4000-8000-0000000d0108'''
\set DB    '''00000000-0000-4000-8000-0000000d000b'''

select pg_temp.seed_doc(:D1,  :PA08, 'b2b_invoice', 'matchable');
select pg_temp.seed_doc(:D2,  :PA08, 'b2b_invoice', 'matchable');
select pg_temp.seed_doc(:D3,  :PA08, 'b2b_invoice', 'matchable');
select pg_temp.seed_doc(:DX,  :PA08, 'b2b_invoice', 'excluded_rcm');
select pg_temp.seed_doc(:CN7, :PA07, 'credit_note', 'matchable');
select pg_temp.seed_doc(:IN7, :PA07, 'b2b_invoice', 'matchable');
select pg_temp.seed_doc(:DB,  :PB08, 'b2b_invoice', 'matchable');

-- --------------------------------------------------------------------------
-- apply_action: shape and the happy path
-- --------------------------------------------------------------------------

select pg_temp.check('rpc:security_definer_search_path_pinned',
  exists (select 1 from pg_proc
          where oid = 'public.apply_action(uuid,text,text)'::regprocedure
            and prosecdef and proconfig @> array['search_path=""']));
select pg_temp.check('rpc:authenticated_execute',
  has_function_privilege('authenticated', 'public.apply_action(uuid,text,text)', 'EXECUTE'));
select pg_temp.check('rpc:anon_no_execute',
  not has_function_privilege('anon', 'public.apply_action(uuid,text,text)', 'EXECUTE'));

select pg_temp.check('rpc:accept_open', pg_temp.act(:A, :D1, 'accept', null) = 'ok:accepted');
select pg_temp.check('rpc:accept_writes_state', pg_temp.state_of(:D1) = 'accepted');
select pg_temp.check('rpc:accept_writes_one_audit_row_same_txn',
  (select count(*) = 1 from public.audit_events e
     join public.documents d on d.id = e.subject_id
    where e.subject_id = :D1 and e.seq = 1 and e.action = 'approve'
      and e.from_state = 'open' and e.to_state = 'accepted'
      and e.version_id = d.current_version_id
      and e.tenant_id = '00000000-0000-4000-8000-00000000000a'
      and e.actor_kind = 'authenticated' and e.actor_id = :A
      and e.actor_name = 'a@kernel.invalid'));

select pg_temp.check('rpc:pend_open', pg_temp.act(:A, :D2, 'pend', 'awaiting confirmation') = 'ok:pending');
select pg_temp.check('rpc:pending_then_accept', pg_temp.act(:A, :D2, 'accept', null) = 'ok:accepted');
select pg_temp.check('rpc:pend_then_accept_two_events',
  (select array_agg(action order by seq) = array['return', 'approve']
     from public.audit_events where subject_id = :D2));

-- --------------------------------------------------------------------------
-- gates (the machine's, server-side)
-- --------------------------------------------------------------------------

select pg_temp.check('gate:reject_without_reason_refused', pg_temp.act(:A, :D3, 'reject', '  ') = 'err:22023');
select pg_temp.check('gate:pend_without_reason_refused', pg_temp.act(:A, :D3, 'pend', null) = 'err:22023');
select pg_temp.check('gate:refusal_writes_nothing',
  pg_temp.state_of(:D3) = 'open' and pg_temp.events_of(:D3) = 0);
select pg_temp.check('gate:reject_with_reason', pg_temp.act(:A, :D3, 'reject', 'duplicate of 1123') = 'ok:rejected');
select pg_temp.check('gate:reason_recorded',
  (select reason = 'duplicate of 1123' from public.audit_events where subject_id = :D3));

select pg_temp.check('gate:decided_is_terminal', pg_temp.act(:A, :D1, 'reject', 'changed my mind') = 'err:55000');
select pg_temp.check('gate:decided_unchanged', pg_temp.state_of(:D1) = 'accepted' and pg_temp.events_of(:D1) = 1);
select pg_temp.check('gate:unknown_action_refused', pg_temp.act(:A, :D3, 'deem', null) = 'err:22023');
select pg_temp.check('gate:excluded_not_actionable', pg_temp.act(:A, :DX, 'accept', null) = 'err:55000');
select pg_temp.check('gate:excluded_unchanged', pg_temp.state_of(:DX) = 'open' and pg_temp.events_of(:DX) = 0);

-- Credit note: pended in July, carried into August, pended again -> refused.
select pg_temp.check('gate:cn_first_pend', pg_temp.act(:A, :CN7, 'pend', 'awaiting debit note') = 'ok:pending');
select pg_temp.seed_doc(:CN8, :PA08, 'credit_note', 'matchable', :CN7);
select pg_temp.check('gate:cn_pend_into_second_period_refused',
  pg_temp.act(:A, :CN8, 'pend', 'still waiting') = 'err:55000');
select pg_temp.check('gate:cn_refusal_writes_nothing',
  pg_temp.state_of(:CN8) = 'open' and pg_temp.events_of(:CN8) = 0);
select pg_temp.check('gate:carried_cn_still_acceptable', pg_temp.act(:A, :CN8, 'accept', null) = 'ok:accepted');
-- Control: the limit is credit-note specific.
select pg_temp.check('gate:invoice_first_pend', pg_temp.act(:A, :IN7, 'pend', 'r') = 'ok:pending');
select pg_temp.seed_doc(:IN8, :PA08, 'b2b_invoice', 'matchable', :IN7);
select pg_temp.check('gate:carried_invoice_may_pend_again', pg_temp.act(:A, :IN8, 'pend', 'r') = 'ok:pending');

-- --------------------------------------------------------------------------
-- tenancy
-- --------------------------------------------------------------------------

select pg_temp.check('tenancy:a_cannot_action_b', pg_temp.act(:A, :DB, 'accept', null) = 'err:P0002');
select pg_temp.check('tenancy:a_cannot_reject_b', pg_temp.act(:A, :DB, 'reject', 'x') = 'err:P0002');
select pg_temp.check('tenancy:b_document_untouched',
  pg_temp.state_of(:DB) = 'open' and pg_temp.events_of(:DB) = 0);
select pg_temp.check('tenancy:no_firm_refused', pg_temp.act(:NOONE, :D3, 'accept', null) = 'err:42501');
select pg_temp.check('tenancy:b_can_action_own', pg_temp.act(:B, :DB, 'accept', null) = 'ok:accepted');
select pg_temp.check('tenancy:b_event_in_b_tenant',
  (select tenant_id = '00000000-0000-4000-8000-00000000000b'
     from public.audit_events where subject_id = :DB));

-- --------------------------------------------------------------------------
-- documents.state: no direct client write path
-- --------------------------------------------------------------------------

select pg_temp.check('state:no_update_privilege_on_state',
  not has_column_privilege('authenticated', 'public.documents', 'state', 'UPDATE')
  and not has_column_privilege('anon', 'public.documents', 'state', 'UPDATE'));
select pg_temp.check('state:direct_update_refused',
  pg_temp.run_as('authenticated', :A,
    format('update public.documents set state = %L where id = %L', 'accepted', :D3)) = 'err:42501');
select pg_temp.check('state:direct_insert_refused',
  pg_temp.run_as('authenticated', :A,
    format('insert into public.audit_events (tenant_id, subject_id, action, actor_kind, actor_name) '
           'values (%L, %L, %L, %L, %L)', '00000000-0000-4000-8000-00000000000a', :D3,
           'approve', 'authenticated', 'forged')) = 'err:42501');

-- --------------------------------------------------------------------------
-- append-only audit_events
-- --------------------------------------------------------------------------

select pg_temp.check('append:no_update_delete_truncate_privilege',
  not has_table_privilege('authenticated', 'public.audit_events', 'UPDATE')
  and not has_table_privilege('authenticated', 'public.audit_events', 'DELETE')
  and not has_table_privilege('authenticated', 'public.audit_events', 'TRUNCATE')
  and not has_table_privilege('anon', 'public.audit_events', 'UPDATE')
  and not has_table_privilege('anon', 'public.audit_events', 'DELETE')
  and not has_table_privilege('service_role', 'public.audit_events', 'UPDATE')
  and not has_table_privilege('service_role', 'public.audit_events', 'DELETE')
  and not has_table_privilege('service_role', 'public.audit_events', 'TRUNCATE'));
select pg_temp.check('append:authenticated_update_refused',
  pg_temp.run_as('authenticated', :A,
    format('update public.audit_events set reason = %L where subject_id = %L', 'rewritten', :D1)) = 'err:42501');
select pg_temp.check('append:authenticated_delete_refused',
  pg_temp.run_as('authenticated', :A,
    format('delete from public.audit_events where subject_id = %L', :D1)) = 'err:42501');
select pg_temp.check('append:service_role_update_refused',
  pg_temp.run_as('service_role', null,
    format('update public.audit_events set reason = %L where subject_id = %L', 'rewritten', :D1)) = 'err:42501');
select pg_temp.check('append:service_role_delete_refused',
  pg_temp.run_as('service_role', null,
    format('delete from public.audit_events where subject_id = %L', :D1)) = 'err:42501');
select pg_temp.check('append:service_role_truncate_refused',
  pg_temp.run_as('service_role', null, 'truncate public.audit_events') = 'err:42501');
select pg_temp.check('append:rows_intact',
  (select reason is null from public.audit_events where subject_id = :D1 and seq = 1));

-- --------------------------------------------------------------------------
-- golden vector (the same two hashes src/kernel/audit.test.ts asserts)
-- --------------------------------------------------------------------------

insert into public.audit_events (
  tenant_id, subject_id, version_id, action, from_state, to_state, actor_kind,
  actor_id, actor_name, actor_email, actor_ip, actor_ua, reason, content_hash, meta
) values (
  '00000000-0000-4000-8000-00000000f001', '00000000-0000-4000-8000-00000000d001',
  '00000000-0000-4000-8000-00000000b001', 'return', 'open', 'pending', 'authenticated',
  '00000000-0000-4000-8000-00000000a001', 'admin@probe.invalid', 'admin@probe.invalid',
  '10.0.0.1', 'probe/1', 'awaiting debit note', null, '{"b":1,"aa":"x"}'
);
insert into public.audit_events (
  tenant_id, subject_id, version_id, action, from_state, to_state, actor_kind, actor_id, actor_name
) values (
  '00000000-0000-4000-8000-00000000f001', '00000000-0000-4000-8000-00000000d001',
  '00000000-0000-4000-8000-00000000b001', 'approve', 'pending', 'accepted', 'authenticated',
  '00000000-0000-4000-8000-00000000a001', 'admin@probe.invalid'
);
select pg_temp.check('golden:seq1',
  (select this_hash = '206c9fa58518de84e0deedecacee8acb4bd6afb3ca7eb393533f4d89a3084f21'
     from public.audit_events where subject_id = '00000000-0000-4000-8000-00000000d001' and seq = 1));
select pg_temp.check('golden:seq2',
  (select this_hash = '4fcb773b1ea443849534a200a6a20f9b287789ca377ead59d13d78b5d78667e1'
     from public.audit_events where subject_id = '00000000-0000-4000-8000-00000000d001' and seq = 2));

-- --------------------------------------------------------------------------
-- chain: N actions through the RPC on fresh documents, then recompute every
-- subject's chain from the stored rows with the seal's formula stated here
-- independently (a change to the trigger's canonical form turns this red).
-- --------------------------------------------------------------------------

do $$
declare
  i int;
  doc uuid;
  r text;
begin
  for i in 1..12 loop
    doc := gen_random_uuid();
    perform pg_temp.seed_doc(doc, '00000000-0000-4000-8000-0000000e0a08', 'b2b_invoice', 'matchable');
    r := pg_temp.act('00000000-0000-4000-8000-0000000000a1', doc, 'pend', 'wave ' || i);
    if r <> 'ok:pending' then raise exception 'FAIL chain:seed pend %: %', i, r; end if;
    r := pg_temp.act('00000000-0000-4000-8000-0000000000a1', doc,
                     case when i % 2 = 0 then 'accept' else 'reject' end, 'close ' || i);
    if r not like 'ok:%' then raise exception 'FAIL chain:seed close %: %', i, r; end if;
  end loop;
end;
$$;

select pg_temp.check('chain:24_rpc_actions_written',
  (select count(*) from public.audit_events
    where reason like 'wave %' or reason like 'close %') = 24,
  (select count(*)::text from public.audit_events
    where reason like 'wave %' or reason like 'close %'));

do $$
declare
  e record;
  prev_subject uuid := null;
  expect_seq bigint;
  expect_prev text;
  recomputed text;
  n int := 0;
begin
  for e in select * from public.audit_events order by subject_id, seq loop
    if prev_subject is distinct from e.subject_id then
      expect_seq := 1;
      expect_prev := 'genesis';
      prev_subject := e.subject_id;
    end if;
    if e.seq <> expect_seq then
      raise exception 'FAIL chain:seq subject % seq % expected %', e.subject_id, e.seq, expect_seq;
    end if;
    if e.prev_hash <> expect_prev then
      raise exception 'FAIL chain:prev subject % seq %', e.subject_id, e.seq;
    end if;
    recomputed := encode(extensions.digest(
      coalesce(e.tenant_id::text, '') || '|' || coalesce(e.subject_id::text, '') || '|' ||
      coalesce(e.version_id::text, '') || '|' || e.seq::text || '|' || e.action || '|' ||
      coalesce(e.from_state, '') || '|' || coalesce(e.to_state, '') || '|' ||
      e.actor_kind || '|' || coalesce(e.actor_id::text, '') || '|' || e.actor_name || '|' ||
      coalesce(e.actor_email, '') || '|' || coalesce(e.actor_ip::text, '') || '|' ||
      coalesce(e.actor_ua, '') || '|' || coalesce(e.reason, '') || '|' ||
      coalesce(e.content_hash, '') || '|' || coalesce(e.meta::text, '{}') || '|' || e.prev_hash,
      'sha256'), 'hex');
    if recomputed <> e.this_hash then
      raise exception 'FAIL chain:hash subject % seq %', e.subject_id, e.seq;
    end if;
    expect_seq := expect_seq + 1;
    expect_prev := e.this_hash;
    n := n + 1;
  end loop;
  raise notice 'PASS chain:recomputes_over_% events', n;
end;
$$;

rollback;
