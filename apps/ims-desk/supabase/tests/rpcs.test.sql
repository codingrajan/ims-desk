-- SPDX-License-Identifier: Apache-2.0
-- Copyright 2026 Rajan Agarwal
-- supabase/tests/rpcs.test.sql — the 0006 tenancy RPCs, the audited tie-out
-- input and the anon health read (S18b; role-6 findings 4a, 4b, A1, 5a).
--
-- Run by scripts/migration-probe/sql-tests.sh on the throwaway cluster, every
-- migration applied, auth stub in place. Raises on the first failed check
-- (psql ON_ERROR_STOP) and prints one `NOTICE:  PASS <check>` per check that
-- holds. One transaction, rolled back.
--
-- Contract: packet S18b items 4–6; 05-security-privacy.md §2 ("Same pattern for
-- ingest_batch (import) and record_export"; tieout_inputs "write path audited").
--   fn:*       each function security definer with search_path pinned empty;
--              EXECUTE: ingest_batch/record_export → authenticated only,
--              health_heartbeat → anon only
--   ingest:*   the caller's own period: new / duplicate / unchanged / changed
--              (a new version superseding, the document reopened, an
--              `ims:supersede` event chained); another firm's period, or a
--              document id living in another firm's period, is refused and the
--              other firm's rows are byte-identical
--   export:*   the `exports` row and its `export` event in one call; another
--              firm's period refused; the trial's retention window moves (4b)
--   tieout:*   every insert/update/delete of the rule-37A figure writes a chained
--              event naming the real caller; a no-op update writes nothing;
--              another firm cannot touch it; a cascade delete writes nothing
--   health:*   one timestamp, readable by anon, by nobody else

\set ON_ERROR_STOP on
\set QUIET on

begin;

-- --------------------------------------------------------------------------
-- helpers (the retention.test.sql shapes, plus call_as for a returned value)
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

-- One expression as `role_name`/`uid`: its value as text, or 'err:<sqlstate>'.
create function pg_temp.call_as(role_name text, uid uuid, expr text) returns text
language plpgsql as $$
declare
  v text;
begin
  perform set_config('request.jwt.claim.sub', coalesce(uid::text, ''), true);
  execute format('set local role %I', role_name);
  execute 'select (' || expr || ')::text' into v;
  reset role;
  perform set_config('request.jwt.claim.sub', '', true);
  return v;
exception when others then
  perform set_config('request.jwt.claim.sub', '', true);
  return 'err:' || sqlstate;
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

-- The subject's audit chain: seq 1..n, each prev_hash the previous row's this_hash.
create function pg_temp.chain_ok(subj uuid) returns boolean
language sql as $$
  select coalesce(bool_and(e.prev_hash = coalesce(p.this_hash, 'genesis')
                           and e.seq = coalesce(p.seq, 0) + 1), false)
    from public.audit_events e
    left join public.audit_events p on p.subject_id = e.subject_id and p.seq = e.seq - 1
   where e.subject_id = subj
$$;

-- --------------------------------------------------------------------------
-- ids and seed (as the superuser). Firm A — admin A1, staff A2; firm B — admin
-- B1; N1 in no firm. A is a trial 10 days old with no subscription row.
-- --------------------------------------------------------------------------

create temp table ids (tok text primary key, id uuid not null);
insert into ids (tok, id)
select tok, ('00000000-0000-4000-a000-' || hex)::uuid
from (values
  ('FA', '00000000000a'), ('FB', '00000000000b'),
  ('A1', '0000000000a1'), ('A2', '0000000000a2'), ('B1', '0000000000b1'), ('N1', '0000000000c1'),
  ('CA', '00000300000a'), ('CB', '00000300000b'),
  ('PA', '00000600000a'), ('PB', '00000600000b'), ('PA2', '00000600001a'),
  ('D1', '00000800000a'), ('D2', '00000800000b'), ('DB', '00000800001b'), ('D3', '00000800000c')
) v (tok, hex);

create function pg_temp.u(t text) returns uuid
language sql as $$ select id from pg_temp.ids where tok = t $$;

insert into auth.users (id, email) values
  (pg_temp.u('A1'), 'a1@rpc.invalid'), (pg_temp.u('A2'), 'a2@rpc.invalid'),
  (pg_temp.u('B1'), 'b1@rpc.invalid'), (pg_temp.u('N1'), 'n1@rpc.invalid');

insert into public.firms (id, name, created_at) values
  (pg_temp.u('FA'), 'Firm A', now() - interval '10 days'),
  (pg_temp.u('FB'), 'Firm B', now() - interval '400 days');
insert into public.members (user_id, firm_id, role) values
  (pg_temp.u('A1'), pg_temp.u('FA'), 'admin'), (pg_temp.u('A2'), pg_temp.u('FA'), 'staff'),
  (pg_temp.u('B1'), pg_temp.u('FB'), 'admin');
insert into public.subscriptions (firm_id, status) values (pg_temp.u('FB'), 'active');
insert into public.clients (id, firm_id, name) values
  (pg_temp.u('CA'), pg_temp.u('FA'), 'Client A'), (pg_temp.u('CB'), pg_temp.u('FB'), 'Client B');
insert into public.periods (id, firm_id, client_id, tax_period, cycle) values
  (pg_temp.u('PA'),  pg_temp.u('FA'), pg_temp.u('CA'), '2026-08', 'monthly'),
  (pg_temp.u('PA2'), pg_temp.u('FA'), pg_temp.u('CA'), '2026-07', 'monthly'),
  (pg_temp.u('PB'),  pg_temp.u('FB'), pg_temp.u('CB'), '2026-08', 'monthly');

-- B holds one document, one batch, one export, one tie-out figure (the rows a
-- cross-firm call must leave byte-identical).
insert into public.import_batches (id, period_id, kind, source_fingerprint)
  values (pg_temp.u('DB'), pg_temp.u('PB'), 'register', 'fp-b');
insert into public.documents (id, period_id, doc_type, classification, current_version_id)
  values (pg_temp.u('DB'), pg_temp.u('PB'), 'b2b_invoice', 'matchable', pg_temp.u('DB'));
insert into public.document_versions (id, document_id, seq, source_batch_id, content_hash)
  values (pg_temp.u('DB'), pg_temp.u('DB'), 1, pg_temp.u('DB'), 'hash-b');
insert into public.exports (period_id, kind, content_hash) values (pg_temp.u('PB'), 'csv', 'hash-b');
insert into public.tieout_inputs (period_id, rule37a_amount) values (pg_temp.u('PB'), 77);
insert into public.tieout_inputs (period_id, rule37a_amount) values (pg_temp.u('PA2'), 5);
insert into public.clocks (tenant_id, subject_id, kind, fire_at, fired_at) values
  (pg_temp.u('FA'), pg_temp.u('D1'), 'deemed', now(), now() - interval '3 hours'),
  (pg_temp.u('FB'), pg_temp.u('DB'), 'deemed', now(), now() - interval '1 hour');

create temp table bprint (tbl text primary key, print text);
insert into bprint values
  ('documents',         pg_temp.su_print('documents', format('period_id = %L', pg_temp.u('PB')))),
  ('document_versions', pg_temp.su_print('document_versions', format('document_id = %L', pg_temp.u('DB')))),
  ('import_batches',    pg_temp.su_print('import_batches', format('period_id = %L', pg_temp.u('PB')))),
  ('exports',           pg_temp.su_print('exports', format('period_id = %L', pg_temp.u('PB')))),
  ('tieout_inputs',     pg_temp.su_print('tieout_inputs', format('period_id = %L', pg_temp.u('PB')))),
  ('audit_events',      pg_temp.su_print('audit_events', format('tenant_id = %L', pg_temp.u('FB'))));

create function pg_temp.b_intact() returns boolean
language sql as $$
  select bool_and(pg_temp.su_print(b.tbl, case b.tbl
      when 'documents' then format('period_id = %L', pg_temp.u('PB'))
      when 'document_versions' then format('document_id = %L', pg_temp.u('DB'))
      when 'import_batches' then format('period_id = %L', pg_temp.u('PB'))
      when 'exports' then format('period_id = %L', pg_temp.u('PB'))
      when 'tieout_inputs' then format('period_id = %L', pg_temp.u('PB'))
      when 'audit_events' then format('tenant_id = %L', pg_temp.u('FB')) end) = b.print)
    from pg_temp.bprint b
$$;

-- One ingest record, as src/store/supabase-documents.ts builds it.
create function pg_temp.rec(doc uuid, hash text, inv text, taxable numeric) returns jsonb
language sql as $$
  select jsonb_build_object(
    'document_id', doc, 'content_hash', hash, 'classification', 'matchable',
    'content', jsonb_build_object(
      'versionId', '', 'side', 'books',
      'header', jsonb_build_object('supplierGstin', '27AAAPA1234A1Z5', 'supplierName', 'Supplier ' || inv,
                                   'invoiceNo', inv, 'invoiceNoNorm', inv, 'docDate', '2026-08-05',
                                   'docType', 'b2b_invoice'),
      'lines', jsonb_build_array(jsonb_build_object(
        'id', '', 'versionId', '', 'side', 'books', 'rate', 18, 'taxable', taxable,
        'igst', taxable * 0.18, 'cgst', 0, 'sgst', 0, 'cess', 0, 'pos', '27', 'itcFlag', null))))
$$;

create function pg_temp.ingest_expr(period uuid, fp text, recs jsonb) returns text
language sql as $$
  select format('public.ingest_batch(%L::uuid, %L, %L, %L::jsonb)', period, 'register', fp, recs)
$$;

-- --------------------------------------------------------------------------
-- fn
-- --------------------------------------------------------------------------

select pg_temp.check('fn:all_security_definer_pinned',
  (select count(*) = 6
          and bool_and(p.prosecdef and exists (select 1 from unnest(p.proconfig) c where c = 'search_path=""'))
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in ('ingest_batch', 'record_export', 'tieout_inputs_stamp', 'tieout_inputs_audit',
                        'health_heartbeat', 'purge_due_firms')));
select pg_temp.check('fn:ingest_batch:authenticated_only',
  has_function_privilege('authenticated', 'public.ingest_batch(uuid, text, text, jsonb)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.ingest_batch(uuid, text, text, jsonb)', 'EXECUTE')
  and not has_function_privilege('service_role', 'public.ingest_batch(uuid, text, text, jsonb)', 'EXECUTE'));
select pg_temp.check('fn:record_export:authenticated_only',
  has_function_privilege('authenticated', 'public.record_export(uuid, text, jsonb, text)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.record_export(uuid, text, jsonb, text)', 'EXECUTE')
  and not has_function_privilege('service_role', 'public.record_export(uuid, text, jsonb, text)', 'EXECUTE'));
select pg_temp.check('fn:health_heartbeat:anon_only',
  has_function_privilege('anon', 'public.health_heartbeat()', 'EXECUTE')
  and not has_function_privilege('authenticated', 'public.health_heartbeat()', 'EXECUTE')
  and not has_function_privilege('service_role', 'public.health_heartbeat()', 'EXECUTE'));
select pg_temp.check('fn:tieout_triggers:no_api_role',
  not has_function_privilege('authenticated', 'public.tieout_inputs_audit()', 'EXECUTE')
  and not has_function_privilege('anon', 'public.tieout_inputs_audit()', 'EXECUTE')
  and not has_function_privilege('authenticated', 'public.tieout_inputs_stamp()', 'EXECUTE'));

-- --------------------------------------------------------------------------
-- ingest
-- --------------------------------------------------------------------------

select pg_temp.expect('ingest:refuse:other_firms_period',
  pg_temp.call_as('authenticated', pg_temp.u('A1'),
    pg_temp.ingest_expr(pg_temp.u('PB'), 'fp-x', jsonb_build_array(pg_temp.rec(pg_temp.u('D3'), 'h3', 'X-1', 100)))),
  array['err:P0002']);
select pg_temp.expect('ingest:refuse:non_member',
  pg_temp.call_as('authenticated', pg_temp.u('N1'),
    pg_temp.ingest_expr(pg_temp.u('PA'), 'fp-x', jsonb_build_array(pg_temp.rec(pg_temp.u('D3'), 'h3', 'X-1', 100)))),
  array['err:42501']);
select pg_temp.expect('ingest:refuse:anon',
  pg_temp.call_as('anon', null,
    pg_temp.ingest_expr(pg_temp.u('PA'), 'fp-x', jsonb_build_array(pg_temp.rec(pg_temp.u('D3'), 'h3', 'X-1', 100)))),
  array['err:42501']);
select pg_temp.check('ingest:refuse:b_intact', pg_temp.b_intact());
select pg_temp.check('ingest:refuse:nothing_written_for_a',
  not exists (select 1 from public.documents where id = pg_temp.u('D3')));

select pg_temp.expect('ingest:new:two_documents',
  pg_temp.call_as('authenticated', pg_temp.u('A1'),
    pg_temp.ingest_expr(pg_temp.u('PA'), 'fp-1', jsonb_build_array(
      pg_temp.rec(pg_temp.u('D1'), 'h1', 'INV-1', 1000), pg_temp.rec(pg_temp.u('D2'), 'h2', 'INV-2', 2000)))
    || '->>''new'''),
  array['2']);
select pg_temp.check('ingest:new:rows_written',
  (select count(*) = 2 from public.documents where period_id = pg_temp.u('PA'))
  and (select count(*) = 2 from public.document_versions
        where document_id in (pg_temp.u('D1'), pg_temp.u('D2')) and seq = 1 and content_hash in ('h1', 'h2'))
  and (select count(*) = 2 from public.document_lines l join public.documents d on d.current_version_id = l.version_id
        where d.period_id = pg_temp.u('PA') and l.side = 'books')
  and (select supplier_gstin = '27AAAPA1234A1Z5' and invoice_no = 'INV-1' and doc_date = '2026-08-05'
         and classification = 'matchable' and state = 'open'
         from public.documents where id = pg_temp.u('D1')));

select pg_temp.expect('ingest:duplicate:same_file_writes_nothing',
  pg_temp.call_as('authenticated', pg_temp.u('A1'),
    pg_temp.ingest_expr(pg_temp.u('PA'), 'fp-1', jsonb_build_array(pg_temp.rec(pg_temp.u('D1'), 'h1', 'INV-1', 1000)))
    || '->>''duplicate'''),
  array['true']);
select pg_temp.check('ingest:duplicate:one_batch',
  (select count(*) = 1 from public.import_batches where period_id = pg_temp.u('PA')));

-- D2 is accepted, then re-imported changed: a new version, reopened, chained.
select pg_temp.expect('ingest:changed:accept_first',
  pg_temp.call_as('authenticated', pg_temp.u('A1'),
    format('public.apply_action(%L::uuid, %L, null)', pg_temp.u('D2'), 'accept')),
  array['accepted']);
create temp table reimport (j jsonb);
insert into reimport
  select pg_temp.call_as('authenticated', pg_temp.u('A2'),
    pg_temp.ingest_expr(pg_temp.u('PA'), 'fp-2', jsonb_build_array(
      pg_temp.rec(pg_temp.u('D1'), 'h1', 'INV-1', 1000), pg_temp.rec(pg_temp.u('D2'), 'h2b', 'INV-2', 2100))))::jsonb;
select pg_temp.check('ingest:changed:one_unchanged_one_changed',
  (select j->>'new' = '0' and j->>'unchanged' = '1' and j->>'changed' = '1'
          and j->>'duplicate' = 'false' from pg_temp.reimport),
  (select j::text from pg_temp.reimport));
select pg_temp.check('ingest:changed:new_version_supersedes',
  (select v.seq = 2 and v.supersedes_version_id = (select id from public.document_versions
                                                     where document_id = pg_temp.u('D2') and seq = 1)
          and v.content_hash = 'h2b'
     from public.documents d join public.document_versions v on v.id = d.current_version_id
    where d.id = pg_temp.u('D2')));
select pg_temp.check('ingest:changed:reopened',
  (select state = 'open' from public.documents where id = pg_temp.u('D2')));
select pg_temp.check('ingest:changed:old_version_untouched',
  (select content_hash = 'h2' from public.document_versions where document_id = pg_temp.u('D2') and seq = 1)
  and (select sum(taxable) = 2000 from public.document_lines l join public.document_versions v on v.id = l.version_id
        where v.document_id = pg_temp.u('D2') and v.seq = 1));
select pg_temp.check('ingest:changed:supersede_event_by_caller',
  (select e.action = 'ims:supersede' and e.from_state = 'accepted' and e.to_state = 'open'
          and e.actor_id = pg_temp.u('A2') and e.actor_email = 'a2@rpc.invalid' and e.tenant_id = pg_temp.u('FA')
     from public.audit_events e where e.subject_id = pg_temp.u('D2') and e.seq = 2));
select pg_temp.check('ingest:changed:chain_intact', pg_temp.chain_ok(pg_temp.u('D2')));
select pg_temp.check('ingest:changed:unchanged_d1_one_version',
  (select count(*) = 1 from public.document_versions where document_id = pg_temp.u('D1')));

select pg_temp.expect('ingest:refuse:earlier_file_not_latest',
  pg_temp.call_as('authenticated', pg_temp.u('A1'),
    pg_temp.ingest_expr(pg_temp.u('PA'), 'fp-1', '[]'::jsonb)),
  array['err:23505']);

-- B forges A's document id into B's own period: refused, A's document untouched.
select pg_temp.expect('ingest:refuse:foreign_document_id',
  pg_temp.call_as('authenticated', pg_temp.u('B1'),
    pg_temp.ingest_expr(pg_temp.u('PB'), 'fp-forged', jsonb_build_array(pg_temp.rec(pg_temp.u('D1'), 'hx', 'INV-1', 1)))),
  array['err:P0002']);
select pg_temp.check('ingest:refuse:foreign_document_id_a_intact',
  (select period_id = pg_temp.u('PA') from public.documents where id = pg_temp.u('D1'))
  and (select count(*) = 1 from public.document_versions where document_id = pg_temp.u('D1')));
select pg_temp.check('ingest:refuse:b_intact_after_forgery', pg_temp.b_intact());
select pg_temp.expect('ingest:refuse:malformed_side',
  pg_temp.call_as('authenticated', pg_temp.u('A1'),
    format('public.ingest_batch(%L::uuid, %L, %L, %L::jsonb)', pg_temp.u('PA'), 'ims', 'fp-ims',
           jsonb_build_array(pg_temp.rec(pg_temp.u('D3'), 'h3', 'X-1', 100)))),
  array['err:22023']);

-- --------------------------------------------------------------------------
-- export (and finding 4b: the trial's window moves)
-- --------------------------------------------------------------------------

create function pg_temp.export_expr(period uuid, hash text, total int) returns text
language sql as $$
  select format('public.record_export(%L::uuid, %L, %L::jsonb, %L)', period, 'csv',
                jsonb_build_object('accept', total, 'reject', 0, 'pend', 0, 'total', total), hash)
$$;

select pg_temp.check('export:trial_window_closed_before',
  public.retention_purge_due_at(pg_temp.u('FA')) is null);
select pg_temp.expect('export:refuse:other_firms_period',
  pg_temp.call_as('authenticated', pg_temp.u('A1'), pg_temp.export_expr(pg_temp.u('PB'), repeat('a', 64), 1)),
  array['err:P0002']);
select pg_temp.expect('export:refuse:bad_hash',
  pg_temp.call_as('authenticated', pg_temp.u('A1'), pg_temp.export_expr(pg_temp.u('PA'), 'not-a-hash', 1)),
  array['err:22023']);
select pg_temp.expect('export:refuse:no_actions',
  pg_temp.call_as('authenticated', pg_temp.u('A1'), pg_temp.export_expr(pg_temp.u('PA'), repeat('a', 64), 0)),
  array['err:22023']);
select pg_temp.expect('export:refuse:anon',
  pg_temp.call_as('anon', null, pg_temp.export_expr(pg_temp.u('PA'), repeat('a', 64), 1)),
  array['err:42501']);
select pg_temp.check('export:refuse:b_intact', pg_temp.b_intact());
select pg_temp.check('export:refuse:nothing_for_a',
  not exists (select 1 from public.exports where period_id = pg_temp.u('PA')));

create temp table exported (j jsonb);
insert into exported
  select pg_temp.call_as('authenticated', pg_temp.u('A1'), pg_temp.export_expr(pg_temp.u('PA'), repeat('b', 64), 3))::jsonb;
select pg_temp.check('export:row_and_event_together',
  (select count(*) = 1 from public.exports e, pg_temp.exported x
    where e.id = (x.j->>'id')::uuid and e.period_id = pg_temp.u('PA') and e.content_hash = repeat('b', 64))
  and (select count(*) = 1 from public.audit_events a, pg_temp.exported x
        where a.action = 'export' and a.tenant_id = pg_temp.u('FA') and a.subject_id = pg_temp.u('PA')
          and a.from_state = 'in_progress' and a.to_state = 'exported'
          and a.actor_id = pg_temp.u('A1') and a.meta->>'export_id' = x.j->>'id'
          and a.meta->>'period' = '2026-08'));
select pg_temp.check('export:returns_actor',
  (select j->>'actor_email' = 'a1@rpc.invalid' from pg_temp.exported));
select pg_temp.check('export:trial_window_opens_at_first_export',
  public.retention_purge_due_at(pg_temp.u('FA')) = now() + interval '90 days',
  coalesce(public.retention_purge_due_at(pg_temp.u('FA'))::text, 'null'));
select pg_temp.expect('export:second_export_from_exported',
  pg_temp.call_as('authenticated', pg_temp.u('A2'), pg_temp.export_expr(pg_temp.u('PA'), repeat('c', 64), 1))::jsonb->>'actor_email',
  array['a2@rpc.invalid']);
select pg_temp.check('export:second_event_from_exported',
  (select from_state = 'exported' from public.audit_events
    where action = 'export' and subject_id = pg_temp.u('PA') and actor_id = pg_temp.u('A2')));

-- --------------------------------------------------------------------------
-- tieout (finding A1)
-- --------------------------------------------------------------------------

create function pg_temp.tieout_events(period uuid) returns bigint
language sql as $$
  select count(*) from public.audit_events where subject_id = period and action = 'ims:tieout_input'
$$;

select pg_temp.expect('tieout:insert_by_admin',
  pg_temp.run_as('authenticated', pg_temp.u('A1'),
    format('insert into public.tieout_inputs (period_id, rule37a_amount, entered_by) values (%L, 1234.5, %L)',
           pg_temp.u('PA'), pg_temp.u('B1'))),
  array['ok:1']);
select pg_temp.check('tieout:entered_by_is_the_caller_not_the_forged_value',
  (select entered_by = pg_temp.u('A1') and entered_at is not null
     from public.tieout_inputs where period_id = pg_temp.u('PA')));
select pg_temp.check('tieout:insert_audited',
  (select count(*) = 1 from public.audit_events
    where subject_id = pg_temp.u('PA') and action = 'ims:tieout_input' and from_state = 'unentered'
      and to_state = '1234.5' and actor_kind = 'authenticated' and actor_id = pg_temp.u('A1')
      and actor_email = 'a1@rpc.invalid' and tenant_id = pg_temp.u('FA')));

select pg_temp.expect('tieout:update_by_staff',
  pg_temp.run_as('authenticated', pg_temp.u('A2'),
    format('update public.tieout_inputs set rule37a_amount = 1500 where period_id = %L', pg_temp.u('PA'))),
  array['ok:1']);
select pg_temp.check('tieout:update_audited_and_chained',
  (select count(*) = 1 from public.audit_events
    where subject_id = pg_temp.u('PA') and action = 'ims:tieout_input' and from_state = '1234.5'
      and to_state = '1500' and actor_id = pg_temp.u('A2'))
  and pg_temp.chain_ok(pg_temp.u('PA')));

select pg_temp.expect('tieout:noop_update',
  pg_temp.run_as('authenticated', pg_temp.u('A1'),
    format('update public.tieout_inputs set rule37a_amount = 1500 where period_id = %L', pg_temp.u('PA'))),
  array['ok:1']);
select pg_temp.check('tieout:noop_update_writes_no_event', pg_temp.tieout_events(pg_temp.u('PA')) = 2);

select pg_temp.expect('tieout:other_firm_update_filtered',
  pg_temp.run_as('authenticated', pg_temp.u('B1'),
    format('update public.tieout_inputs set rule37a_amount = 1 where period_id = %L', pg_temp.u('PA'))),
  array['ok:0']);
select pg_temp.expect('tieout:other_firm_insert_refused',
  pg_temp.run_as('authenticated', pg_temp.u('B1'),
    format('insert into public.tieout_inputs (period_id, rule37a_amount) values (%L, 1)', pg_temp.u('PA2'))),
  array['err:42501', 'err:23505']);
select pg_temp.check('tieout:other_firm_left_no_trace',
  pg_temp.tieout_events(pg_temp.u('PA')) = 2
  and (select rule37a_amount = 1500 from public.tieout_inputs where period_id = pg_temp.u('PA')));

select pg_temp.expect('tieout:delete_by_admin',
  pg_temp.run_as('authenticated', pg_temp.u('A1'),
    format('delete from public.tieout_inputs where period_id = %L', pg_temp.u('PA'))),
  array['ok:1']);
select pg_temp.check('tieout:delete_audited',
  (select count(*) = 1 from public.audit_events
    where subject_id = pg_temp.u('PA') and action = 'ims:tieout_input' and from_state = '1500'
      and to_state = 'unentered' and actor_id = pg_temp.u('A1'))
  and pg_temp.chain_ok(pg_temp.u('PA')));

-- The period's own deletion cascades its tie-out row: no tie-out event for that.
select pg_temp.expect('tieout:cascade:delete_period',
  pg_temp.run_as('authenticated', pg_temp.u('A1'),
    format('select public.delete_period(%L, %L)', pg_temp.u('PA2'), '2026-07')),
  array['ok:1']);
select pg_temp.check('tieout:cascade:no_tieout_event_for_the_cascade',
  not exists (select 1 from public.audit_events
               where subject_id = pg_temp.u('PA2') and action = 'ims:tieout_input' and meta->>'op' = 'delete'));
select pg_temp.check('tieout:b_intact', pg_temp.b_intact());

-- --------------------------------------------------------------------------
-- health (finding 5a)
-- --------------------------------------------------------------------------

select pg_temp.expect('health:anon_reads_the_newest_heartbeat',
  pg_temp.call_as('anon', null, 'public.health_heartbeat() = now() - interval ''1 hour'''),
  array['true']);
select pg_temp.expect('health:authenticated_refused',
  pg_temp.call_as('authenticated', pg_temp.u('A1'), 'public.health_heartbeat()'),
  array['err:42501']);
select pg_temp.expect('health:anon_still_reads_no_table',
  pg_temp.run_as('anon', null, 'select * from public.clocks'),
  array['err:42501']);

rollback;
