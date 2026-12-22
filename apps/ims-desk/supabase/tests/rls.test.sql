-- SPDX-License-Identifier: Apache-2.0
-- Copyright 2026 Rajan Agarwal
-- supabase/tests/rls.test.sql — the RLS proof suite (S13).
--
-- Run by scripts/migration-probe/sql-tests.sh (and by migration-probe's own
-- run.sh) on the throwaway cluster, every migration applied, auth stub in
-- place. Raises on the first failed check (psql ON_ERROR_STOP) and prints one
-- `NOTICE:  PASS <check>` per check that holds. One transaction, rolled back.
--
-- Contract: docs/ims-desk/05-security-privacy.md §2 (every table, positive +
-- negative). Firms A and B are seeded with at least one row of every table
-- each; then, acting as A's admin through the `authenticated` role:
--   read:*      A sees exactly its own rows, zero of B's
--   write_b:*   INSERT into B refused; UPDATE/DELETE of B's rows touch nothing
--   own:*       A's own INSERT/UPDATE/DELETE succeed exactly where 0001/0002
--               grant them, and are refused everywhere else — which is the
--               read-only proof for audit_events, documents.state,
--               webhook_events and deletion_log (05 §2)
--   hijack:*    moving an own row into B is refused (WITH CHECK)
--   intact:*    B's rows are byte-identical after all of the above
--   anon:*      anon holds zero privileges and reads zero rows, every table
--   coverage:*  the table list is DERIVED from information_schema and must
--               equal the tested list below — a new table without a spec row
--               fails the suite before anything else runs
--
-- The spec rows are the only per-table knowledge here; every check is the
-- same loop over them. Statements carry {TOKEN} ids, expanded once by
-- pg_temp.x() as the superuser before any role switch.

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

create function pg_temp.expect(name text, actual text, allowed text[]) returns void
language sql as $$
  select pg_temp.check(name, actual = any (allowed),
                       'got ' || actual || ', allowed ' || array_to_string(allowed, '|'))
$$;

-- Runs one statement as `role_name` with `uid` as the JWT sub, as a Supabase
-- request would. Returns 'ok:<rows affected>' or 'err:<sqlstate>'.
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
  return 'ok:' || n;
exception when others then
  return 'err:' || sqlstate;
end;
$$;

-- count(*) of `tbl` where `pred`, as `role_name`/`uid`: 'n:<count>' or 'err:<sqlstate>'.
create function pg_temp.count_as(role_name text, uid uuid, tbl text, pred text) returns text
language plpgsql as $$
declare
  n bigint;
begin
  perform set_config('request.jwt.claim.sub', coalesce(uid::text, ''), true);
  execute format('set local role %I', role_name);
  execute format('select count(*) from public.%I where %s', tbl, pred) into n;
  reset role;
  return 'n:' || n;
exception when others then
  return 'err:' || sqlstate;
end;
$$;

-- count / content fingerprint as the superuser (RLS bypassed).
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
-- ids: 00000000-0000-4000-8000-<12 hex>; table-number prefix, a/b = firm,
-- e = A's new row, f = the forged B row
-- --------------------------------------------------------------------------

create temp table ids (tok text primary key, id uuid not null);
insert into ids (tok, id)
select tok, ('00000000-0000-4000-8000-' || hex)::uuid
from (values
  ('FA',  '00000000000a'), ('FB',  '00000000000b'), ('FN',  '00000100000e'), ('FX',  '00000100000f'),
  ('A1',  '0000000000a1'), ('A2',  '0000000000a2'), ('A3',  '0000000000a3'),
  ('B1',  '0000000000b1'), ('N1',  '0000000000c1'), ('X1',  '0000000000d1'),
  ('CA',  '00000300000a'), ('CB',  '00000300000b'), ('CN',  '00000300000e'), ('CX',  '00000300000f'),
  ('MA',  '00000400000a'), ('MB',  '00000400000b'), ('MN',  '00000400000e'), ('MX',  '00000400000f'),
  ('SA',  '00000500000a'), ('SB',  '00000500000b'), ('SN',  '00000500000e'), ('SX',  '00000500000f'),
  ('PA',  '00000600000a'), ('PB',  '00000600000b'), ('PN',  '00000600000e'), ('PX',  '00000600000f'),
  ('PA2', '00000600001a'), ('PB2', '00000600001b'),
  ('IA',  '00000700000a'), ('IB',  '00000700000b'), ('IN',  '00000700000e'), ('IX',  '00000700000f'),
  ('DA',  '00000800000a'), ('DB',  '00000800000b'), ('DN',  '00000800000e'), ('DX',  '00000800000f'),
  ('VA',  '00000900000a'), ('VB',  '00000900000b'), ('VN',  '00000900000e'), ('VX',  '00000900000f'),
  ('LA',  '00001000000a'), ('LB',  '00001000000b'), ('LN',  '00001000000e'), ('LX',  '00001000000f'),
  ('EA',  '00001100000a'), ('EB',  '00001100000b'), ('EN',  '00001100000e'), ('EX',  '00001100000f'),
  ('NA',  '00001500000a'), ('NB',  '00001500000b'), ('NN',  '00001500000e'), ('NX',  '00001500000f'),
  ('GA',  '00001600000a'), ('GB',  '00001600000b'), ('GN',  '00001600000e'), ('GX',  '00001600000f'),
  ('AEA', '00001700000a'), ('AEB', '00001700000b'), ('AEN', '00001700000e'), ('AEX', '00001700000f'),
  ('KA',  '00001800000a'), ('KB',  '00001800000b'), ('KN',  '00001800000e'), ('KX',  '00001800000f')
) v (tok, hex);

-- {TOKEN} -> 'uuid' literal
create function pg_temp.x(s text) returns text
language plpgsql as $$
declare
  r record;
begin
  if s is null then return null; end if;
  for r in select tok, id from pg_temp.ids loop
    s := replace(s, '{' || r.tok || '}', quote_literal(r.id::text));
  end loop;
  return s;
end;
$$;

create function pg_temp.u(t text) returns uuid
language sql as $$ select id from pg_temp.ids where tok = t $$;

-- --------------------------------------------------------------------------
-- seed (as the superuser): firm A — admin A1, staff A2, staff A3; firm B —
-- admin B1; N1 belongs to no firm; X1 exists only as an auth user.
-- --------------------------------------------------------------------------

insert into auth.users (id, email) values
  (pg_temp.u('A1'), 'a1@rls.invalid'), (pg_temp.u('A2'), 'a2@rls.invalid'),
  (pg_temp.u('A3'), 'a3@rls.invalid'), (pg_temp.u('B1'), 'b1@rls.invalid'),
  (pg_temp.u('N1'), 'n1@rls.invalid'), (pg_temp.u('X1'), 'x1@rls.invalid');
insert into public.firms (id, name) values (pg_temp.u('FA'), 'Firm A'), (pg_temp.u('FB'), 'Firm B');
insert into public.members (user_id, firm_id, role) values
  (pg_temp.u('A1'), pg_temp.u('FA'), 'admin'), (pg_temp.u('A2'), pg_temp.u('FA'), 'staff'),
  (pg_temp.u('A3'), pg_temp.u('FA'), 'staff'), (pg_temp.u('B1'), pg_temp.u('FB'), 'admin');
insert into public.clients (id, firm_id, name) values
  (pg_temp.u('CA'), pg_temp.u('FA'), 'Client A'), (pg_temp.u('CB'), pg_temp.u('FB'), 'Client B');
insert into public.mappings (id, firm_id, client_id, source_preset, columns) values
  (pg_temp.u('MA'), pg_temp.u('FA'), pg_temp.u('CA'), 'tally', '{"a":1}'),
  (pg_temp.u('MB'), pg_temp.u('FB'), pg_temp.u('CB'), 'busy', '{"b":1}');
insert into public.supplier_contacts (id, firm_id, client_id, gstin, name, email) values
  (pg_temp.u('SA'), pg_temp.u('FA'), pg_temp.u('CA'), '27AAAAA0000A1Z5', 'Supplier A', 'sa@rls.invalid'),
  (pg_temp.u('SB'), pg_temp.u('FB'), pg_temp.u('CB'), '29BBBBB0000B1Z5', 'Supplier B', 'sb@rls.invalid');
insert into public.periods (id, firm_id, client_id, tax_period, cycle) values
  (pg_temp.u('PA'),  pg_temp.u('FA'), pg_temp.u('CA'), '2026-08', 'monthly'),
  (pg_temp.u('PA2'), pg_temp.u('FA'), pg_temp.u('CA'), '2026-09', 'monthly'),
  (pg_temp.u('PB'),  pg_temp.u('FB'), pg_temp.u('CB'), '2026-08', 'monthly'),
  (pg_temp.u('PB2'), pg_temp.u('FB'), pg_temp.u('CB'), '2026-09', 'monthly');
insert into public.import_batches (id, period_id, kind, source_fingerprint) values
  (pg_temp.u('IA'), pg_temp.u('PA'), 'register', 'fp-a'),
  (pg_temp.u('IB'), pg_temp.u('PB'), 'register', 'fp-b');
insert into public.documents (id, period_id, doc_type, supplier_gstin, classification, current_version_id) values
  (pg_temp.u('DA'), pg_temp.u('PA'), 'b2b_invoice', '27AAAAA0000A1Z5', 'matchable', pg_temp.u('VA')),
  (pg_temp.u('DB'), pg_temp.u('PB'), 'b2b_invoice', '29BBBBB0000B1Z5', 'matchable', pg_temp.u('VB'));
insert into public.document_versions (id, document_id, seq, source_batch_id) values
  (pg_temp.u('VA'), pg_temp.u('DA'), 1, pg_temp.u('IA')),
  (pg_temp.u('VB'), pg_temp.u('DB'), 1, pg_temp.u('IB'));
insert into public.document_lines (id, version_id, side, rate, taxable, igst) values
  (pg_temp.u('LA'), pg_temp.u('VA'), 'books', 18, 1000, 180),
  (pg_temp.u('LB'), pg_temp.u('VB'), 'books', 18, 2000, 360);
insert into public.exports (id, period_id, kind, content_hash) values
  (pg_temp.u('EA'), pg_temp.u('PA'), 'offline_json', 'hash-a'),
  (pg_temp.u('EB'), pg_temp.u('PB'), 'offline_json', 'hash-b');
insert into public.tieout_inputs (period_id, rule37a_amount, entered_by, entered_at) values
  (pg_temp.u('PA'), 100, pg_temp.u('A1'), now()),
  (pg_temp.u('PB'), 200, pg_temp.u('B1'), now());
insert into public.subscriptions (firm_id, razorpay_sub_id, status) values
  (pg_temp.u('FA'), 'sub_a', 'trialing'), (pg_temp.u('FB'), 'sub_b', 'active');
insert into public.webhook_events (event_id, provider, payload_hash) values
  ('evt_a', 'razorpay', 'ph-a'), ('evt_b', 'razorpay', 'ph-b');
insert into public.invites (id, firm_id, email, role, token_hash, expires_at) values
  (pg_temp.u('NA'), pg_temp.u('FA'), 'inv-a@rls.invalid', 'staff', 'tok-a', now() + interval '7 days'),
  (pg_temp.u('NB'), pg_temp.u('FB'), 'inv-b@rls.invalid', 'staff', 'tok-b', now() + interval '7 days');
insert into public.deletion_log (id, firm_id_was, actor) values
  (pg_temp.u('GA'), pg_temp.u('FA'), pg_temp.u('A1')::text),
  (pg_temp.u('GB'), pg_temp.u('FB'), pg_temp.u('B1')::text);
insert into public.audit_events (id, tenant_id, subject_id, action, actor_kind, actor_name) values
  (pg_temp.u('AEA'), pg_temp.u('FA'), pg_temp.u('DA'), 'submit', 'system', 'seed'),
  (pg_temp.u('AEB'), pg_temp.u('FB'), pg_temp.u('DB'), 'submit', 'system', 'seed');
insert into public.clocks (id, tenant_id, subject_id, kind, fire_at) values
  (pg_temp.u('KA'), pg_temp.u('FA'), pg_temp.u('DA'), 'deemed', now() + interval '1 day'),
  (pg_temp.u('KB'), pg_temp.u('FB'), pg_temp.u('DB'), 'deemed', now() + interval '1 day');

-- --------------------------------------------------------------------------
-- spec: one row per table (05 §2).
--   sel     'tenant' = A reads its own rows; 'deny' = no SELECT for the API
--   ops     the writes 0001/0002 grant `authenticated` (i/u/d); every other
--           write must be refused with 42501
--   a/b     predicates selecting A's / B's seeded rows by literal id (never
--           through a subquery RLS would itself filter)
-- --------------------------------------------------------------------------

create temp table spec (
  tbl      text primary key,
  sel      text not null check (sel in ('tenant', 'deny')),
  ops      text not null,
  a_pred   text not null,
  b_pred   text not null,
  ins_own  text not null,
  ins_b    text not null,
  set_expr text not null,
  upd_own  text not null,
  del_own  text not null,
  hijack   text
);

insert into spec values
('firms', 'tenant', '',
  $$id = {FA}$$, $$id = {FB}$$,
  $$insert into public.firms (id, name) values ({FN}, 'own')$$,
  $$insert into public.firms (id, name) values ({FX}, 'forged')$$,
  $$name = name$$, $$id = {FA}$$, $$id = {FA}$$, null),
('members', 'tenant', 'ud',
  $$firm_id = {FA}$$, $$firm_id = {FB}$$,
  $$insert into public.members (user_id, firm_id, role) values ({X1}, {FA}, 'staff')$$,
  $$insert into public.members (user_id, firm_id, role) values ({X1}, {FB}, 'staff')$$,
  $$role = role$$, $$user_id = {A2}$$, $$user_id = {A3}$$,
  $$update public.members set firm_id = {FB} where user_id = {A2}$$),
('clients', 'tenant', 'iud',
  $$firm_id = {FA}$$, $$firm_id = {FB}$$,
  $$insert into public.clients (id, firm_id, name) values ({CN}, {FA}, 'own')$$,
  $$insert into public.clients (id, firm_id, name) values ({CX}, {FB}, 'forged')$$,
  $$name = name$$, $$id = {CA}$$, $$id = {CN}$$,
  $$update public.clients set firm_id = {FB} where id = {CA}$$),
('mappings', 'tenant', 'iud',
  $$firm_id = {FA}$$, $$firm_id = {FB}$$,
  $$insert into public.mappings (id, firm_id, client_id, source_preset, columns) values ({MN}, {FA}, {CA}, 'tally', '{}')$$,
  $$insert into public.mappings (id, firm_id, client_id, source_preset, columns) values ({MX}, {FB}, {CB}, 'tally', '{}')$$,
  $$source_preset = source_preset$$, $$id = {MA}$$, $$id = {MN}$$,
  $$update public.mappings set firm_id = {FB} where id = {MA}$$),
('supplier_contacts', 'tenant', 'iud',
  $$firm_id = {FA}$$, $$firm_id = {FB}$$,
  $$insert into public.supplier_contacts (id, firm_id, client_id, name) values ({SN}, {FA}, {CA}, 'own')$$,
  $$insert into public.supplier_contacts (id, firm_id, client_id, name) values ({SX}, {FB}, {CB}, 'forged')$$,
  $$name = name$$, $$id = {SA}$$, $$id = {SN}$$,
  $$update public.supplier_contacts set firm_id = {FB} where id = {SA}$$),
('periods', 'tenant', 'iu',
  $$firm_id = {FA}$$, $$firm_id = {FB}$$,
  $$insert into public.periods (id, firm_id, client_id, tax_period, cycle) values ({PN}, {FA}, {CA}, '2026-10', 'monthly')$$,
  $$insert into public.periods (id, firm_id, client_id, tax_period, cycle) values ({PX}, {FB}, {CB}, '2026-10', 'monthly')$$,
  $$status = status$$, $$id = {PA}$$, $$id = {PN}$$,
  $$update public.periods set firm_id = {FB} where id = {PA}$$),
('import_batches', 'tenant', '',
  $$id = {IA}$$, $$id = {IB}$$,
  $$insert into public.import_batches (id, period_id, kind, source_fingerprint) values ({IN}, {PA}, 'register', 'fp-own')$$,
  $$insert into public.import_batches (id, period_id, kind, source_fingerprint) values ({IX}, {PB}, 'register', 'fp-forged')$$,
  $$kind = kind$$, $$id = {IA}$$, $$id = {IA}$$, null),
('documents', 'tenant', '',
  $$id = {DA}$$, $$id = {DB}$$,
  $$insert into public.documents (id, period_id, doc_type, current_version_id) values ({DN}, {PA}, 'b2b_invoice', {VA})$$,
  $$insert into public.documents (id, period_id, doc_type, current_version_id) values ({DX}, {PB}, 'b2b_invoice', {VB})$$,
  $$state = 'accepted'$$, $$id = {DA}$$, $$id = {DA}$$, null),
('document_versions', 'tenant', '',
  $$id = {VA}$$, $$id = {VB}$$,
  $$insert into public.document_versions (id, document_id, seq) values ({VN}, {DA}, 2)$$,
  $$insert into public.document_versions (id, document_id, seq) values ({VX}, {DB}, 2)$$,
  $$seq = seq$$, $$id = {VA}$$, $$id = {VA}$$, null),
('document_lines', 'tenant', '',
  $$id = {LA}$$, $$id = {LB}$$,
  $$insert into public.document_lines (id, version_id, side, taxable) values ({LN}, {VA}, 'books', 1)$$,
  $$insert into public.document_lines (id, version_id, side, taxable) values ({LX}, {VB}, 'books', 1)$$,
  $$taxable = taxable$$, $$id = {LA}$$, $$id = {LA}$$, null),
('exports', 'tenant', '',
  $$id = {EA}$$, $$id = {EB}$$,
  $$insert into public.exports (id, period_id, kind, content_hash) values ({EN}, {PA}, 'csv', 'hash-own')$$,
  $$insert into public.exports (id, period_id, kind, content_hash) values ({EX}, {PB}, 'csv', 'hash-forged')$$,
  $$kind = kind$$, $$id = {EA}$$, $$id = {EA}$$, null),
('tieout_inputs', 'tenant', 'iud',
  $$period_id = {PA}$$, $$period_id in ({PB}, {PB2})$$,
  $$insert into public.tieout_inputs (period_id, rule37a_amount) values ({PA2}, 1)$$,
  $$insert into public.tieout_inputs (period_id, rule37a_amount) values ({PB2}, 1)$$,
  $$rule37a_amount = rule37a_amount$$, $$period_id = {PA}$$, $$period_id = {PA2}$$,
  $$update public.tieout_inputs set period_id = {PB2} where period_id = {PA}$$),
('subscriptions', 'tenant', '',
  $$firm_id = {FA}$$, $$firm_id = {FB}$$,
  $$insert into public.subscriptions (firm_id) values ({FA})$$,
  $$insert into public.subscriptions (firm_id) values ({FB})$$,
  $$status = status$$, $$firm_id = {FA}$$, $$firm_id = {FA}$$, null),
('webhook_events', 'deny', '',
  $$event_id = 'evt_a'$$, $$event_id = 'evt_b'$$,
  $$insert into public.webhook_events (event_id, provider, payload_hash) values ('evt_own', 'razorpay', 'h')$$,
  $$insert into public.webhook_events (event_id, provider, payload_hash) values ('evt_forged', 'razorpay', 'h')$$,
  $$processed_at = now()$$, $$event_id = 'evt_a'$$, $$event_id = 'evt_a'$$, null),
('invites', 'tenant', 'id',
  $$id = {NA}$$, $$id = {NB}$$,
  $$insert into public.invites (id, firm_id, email, role, token_hash, expires_at) values ({NN}, {FA}, 'new@rls.invalid', 'staff', 'tok-own', now() + interval '7 days')$$,
  $$insert into public.invites (id, firm_id, email, role, token_hash, expires_at) values ({NX}, {FB}, 'forged@rls.invalid', 'admin', 'tok-forged', now() + interval '7 days')$$,
  $$email = email$$, $$id = {NA}$$, $$id = {NN}$$, null),
('deletion_log', 'deny', '',
  $$id = {GA}$$, $$id = {GB}$$,
  $$insert into public.deletion_log (id, firm_id_was, actor) values ({GN}, {FA}, 'forged')$$,
  $$insert into public.deletion_log (id, firm_id_was, actor) values ({GX}, {FB}, 'forged')$$,
  $$actor = actor$$, $$id = {GA}$$, $$id = {GA}$$, null),
('audit_events', 'tenant', '',
  $$tenant_id = {FA}$$, $$tenant_id = {FB}$$,
  $$insert into public.audit_events (id, tenant_id, subject_id, action, actor_kind, actor_name) values ({AEN}, {FA}, {DA}, 'approve', 'authenticated', 'forged')$$,
  $$insert into public.audit_events (id, tenant_id, subject_id, action, actor_kind, actor_name) values ({AEX}, {FB}, {DB}, 'approve', 'authenticated', 'forged')$$,
  $$reason = 'rewritten'$$, $$id = {AEA}$$, $$id = {AEA}$$, null),
('clocks', 'tenant', '',
  $$tenant_id = {FA}$$, $$tenant_id = {FB}$$,
  $$insert into public.clocks (id, tenant_id, subject_id, kind, fire_at) values ({KN}, {FA}, {DA}, 'deemed', now())$$,
  $$insert into public.clocks (id, tenant_id, subject_id, kind, fire_at) values ({KX}, {FB}, {DB}, 'deemed', now())$$,
  $$fired_at = now()$$, $$id = {KA}$$, $$id = {KA}$$, null);

update spec set
  a_pred = pg_temp.x(a_pred), b_pred = pg_temp.x(b_pred),
  ins_own = pg_temp.x(ins_own), ins_b = pg_temp.x(ins_b),
  upd_own = pg_temp.x(upd_own), del_own = pg_temp.x(del_own), hijack = pg_temp.x(hijack);

-- --------------------------------------------------------------------------
-- coverage: the table list is derived, not stated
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
  perform pg_temp.check(format('coverage:tables_derived_equals_tested n=%s [%s]', n, derived),
    derived is not distinct from tested,
    'derived [' || coalesce(derived, '') || '] tested [' || coalesce(tested, '') || ']');
end;
$$;

do $$
declare
  s record;
begin
  for s in select * from pg_temp.spec order by tbl loop
    perform pg_temp.check('coverage:' || s.tbl || ':rls_enabled',
      (select relrowsecurity from pg_class where oid = ('public.' || s.tbl)::regclass));
    perform pg_temp.check('coverage:' || s.tbl || ':seeded_both_firms',
      pg_temp.su_count(s.tbl, s.a_pred) >= 1 and pg_temp.su_count(s.tbl, s.b_pred) >= 1);
  end loop;
end;
$$;

-- --------------------------------------------------------------------------
-- grants: authenticated's table privileges equal the spec (s + ops), no
-- TRUNCATE anywhere; documents.state carries no column-level UPDATE
-- --------------------------------------------------------------------------

do $$
declare
  s record;
  want text;
  got  text;
begin
  for s in select * from pg_temp.spec order by tbl loop
    want := case when s.sel = 'tenant' then 's' else '' end || s.ops;
    got := concat(
      case when has_table_privilege('authenticated', 'public.' || s.tbl, 'SELECT') then 's' end,
      case when has_table_privilege('authenticated', 'public.' || s.tbl, 'INSERT') then 'i' end,
      case when has_table_privilege('authenticated', 'public.' || s.tbl, 'UPDATE') then 'u' end,
      case when has_table_privilege('authenticated', 'public.' || s.tbl, 'DELETE') then 'd' end,
      case when has_table_privilege('authenticated', 'public.' || s.tbl, 'TRUNCATE') then 't' end);
    perform pg_temp.check('grants:' || s.tbl || ':authenticated=' || coalesce(nullif(want, ''), '-'),
      got = want, 'got ' || coalesce(nullif(got, ''), '-'));
  end loop;
end;
$$;

select pg_temp.check('grants:documents.state:no_column_update',
  not has_column_privilege('authenticated', 'public.documents', 'state', 'UPDATE')
  and not has_column_privilege('anon', 'public.documents', 'state', 'UPDATE'));

-- --------------------------------------------------------------------------
-- read: A's admin sees exactly A's rows and none of B's; a user with no
-- firm sees nothing
-- --------------------------------------------------------------------------

do $$
declare
  s record;
  a1 uuid := pg_temp.u('A1');
  n1 uuid := pg_temp.u('N1');
begin
  for s in select * from pg_temp.spec order by tbl loop
    if s.sel = 'tenant' then
      perform pg_temp.expect('read:' || s.tbl || ':a_sees_own',
        pg_temp.count_as('authenticated', a1, s.tbl, s.a_pred),
        array['n:' || pg_temp.su_count(s.tbl, s.a_pred)]);
      perform pg_temp.expect('read:' || s.tbl || ':a_sees_zero_of_b',
        pg_temp.count_as('authenticated', a1, s.tbl, s.b_pred), array['n:0']);
      perform pg_temp.expect('read:' || s.tbl || ':a_sees_nothing_else',
        pg_temp.count_as('authenticated', a1, s.tbl, 'true'),
        array['n:' || pg_temp.su_count(s.tbl, s.a_pred)]);
      perform pg_temp.expect('read:' || s.tbl || ':no_firm_sees_zero',
        pg_temp.count_as('authenticated', n1, s.tbl, 'true'), array['n:0']);
    else
      perform pg_temp.expect('read:' || s.tbl || ':a_refused',
        pg_temp.count_as('authenticated', a1, s.tbl, 'true'), array['err:42501']);
      perform pg_temp.expect('read:' || s.tbl || ':no_firm_refused',
        pg_temp.count_as('authenticated', n1, s.tbl, 'true'), array['err:42501']);
    end if;
  end loop;
end;
$$;

-- admin-only gates inside firm A (05 §1): staff cannot see or issue invites,
-- cannot write members
select pg_temp.expect('read:invites:staff_sees_zero',
  pg_temp.count_as('authenticated', pg_temp.u('A2'), 'invites', 'true'), array['n:0']);
select pg_temp.expect('own:invites:staff_insert_refused',
  pg_temp.run_as('authenticated', pg_temp.u('A2'), (select ins_own from pg_temp.spec where tbl = 'invites')),
  array['err:42501']);
select pg_temp.expect('own:members:staff_update_touches_nothing',
  pg_temp.run_as('authenticated', pg_temp.u('A2'),
    pg_temp.x('update public.members set role = ''admin'' where user_id = {A3}')),
  array['ok:0']);

-- --------------------------------------------------------------------------
-- write_b / own / hijack
-- --------------------------------------------------------------------------

create temp table b_print (tbl text primary key, print text not null);
insert into b_print select tbl, pg_temp.su_print(tbl, b_pred) from pg_temp.spec;

do $$
declare
  s record;
  a1 uuid := pg_temp.u('A1');
begin
  for s in select * from pg_temp.spec order by tbl loop
    -- B's rows, as A
    perform pg_temp.expect('write_b:' || s.tbl || ':insert_refused',
      pg_temp.run_as('authenticated', a1, s.ins_b), array['err:42501']);
    perform pg_temp.expect('write_b:' || s.tbl || ':update_touches_nothing',
      pg_temp.run_as('authenticated', a1,
        format('update public.%I set %s where %s', s.tbl, s.set_expr, s.b_pred)),
      array[case when s.ops like '%u%' then 'ok:0' else 'err:42501' end]);
    perform pg_temp.expect('write_b:' || s.tbl || ':delete_touches_nothing',
      pg_temp.run_as('authenticated', a1,
        format('delete from public.%I where %s', s.tbl, s.b_pred)),
      array[case when s.ops like '%d%' then 'ok:0' else 'err:42501' end]);

    -- moving an own row into B
    if s.hijack is not null then
      perform pg_temp.expect('hijack:' || s.tbl || ':move_to_b_refused',
        pg_temp.run_as('authenticated', a1, s.hijack), array['err:42501']);
    end if;

    -- A's own rows: allowed exactly where granted, 42501 everywhere else
    perform pg_temp.expect('own:' || s.tbl || ':insert_' ||
        case when s.ops like '%i%' then 'allowed' else 'refused' end,
      pg_temp.run_as('authenticated', a1, s.ins_own),
      array[case when s.ops like '%i%' then 'ok:1' else 'err:42501' end]);
    perform pg_temp.expect('own:' || s.tbl || ':update_' ||
        case when s.ops like '%u%' then 'allowed' else 'refused' end,
      pg_temp.run_as('authenticated', a1,
        format('update public.%I set %s where %s', s.tbl, s.set_expr, s.upd_own)),
      array[case when s.ops like '%u%' then 'ok:1' else 'err:42501' end]);
    perform pg_temp.expect('own:' || s.tbl || ':delete_' ||
        case when s.ops like '%d%' then 'allowed' else 'refused' end,
      pg_temp.run_as('authenticated', a1,
        format('delete from public.%I where %s', s.tbl, s.del_own)),
      array[case when s.ops like '%d%' then 'ok:1' else 'err:42501' end]);
  end loop;
end;
$$;

-- B's rows are byte-identical after every attempt above
do $$
declare
  s record;
begin
  for s in select p.tbl, p.print, sp.b_pred from pg_temp.b_print p join pg_temp.spec sp using (tbl) order by p.tbl loop
    perform pg_temp.check('intact:' || s.tbl || ':b_rows_unchanged',
      pg_temp.su_print(s.tbl, s.b_pred) = s.print);
  end loop;
end;
$$;

-- --------------------------------------------------------------------------
-- anon: zero privileges, zero rows, every table
-- --------------------------------------------------------------------------

select pg_temp.check('anon:no_table_grants_in_public',
  not exists (select 1 from information_schema.role_table_grants
               where grantee = 'anon' and table_schema = 'public'));
select pg_temp.check('anon:no_column_grants_in_public',
  not exists (select 1 from information_schema.column_privileges
               where grantee = 'anon' and table_schema = 'public'));

do $$
declare
  s record;
  p text;
  held text;
begin
  for s in select * from pg_temp.spec order by tbl loop
    held := '';
    foreach p in array array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'] loop
      if has_table_privilege('anon', 'public.' || s.tbl, p) then
        held := held || p || ' ';
      end if;
    end loop;
    perform pg_temp.check('anon:' || s.tbl || ':zero_privileges', held = '', 'holds ' || held);
    perform pg_temp.expect('anon:' || s.tbl || ':zero_rows',
      pg_temp.count_as('anon', null, s.tbl, 'true'), array['err:42501']);
    perform pg_temp.expect('anon:' || s.tbl || ':insert_refused',
      pg_temp.run_as('anon', null, s.ins_own), array['err:42501']);
  end loop;
end;
$$;

rollback;
