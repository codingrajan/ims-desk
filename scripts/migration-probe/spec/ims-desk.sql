-- SPDX-License-Identifier: Apache-2.0
-- Copyright 2026 Rajan Agarwal
-- ===========================================================================
-- S0b spec assertions (docs/ims-desk/packets/S0b.md step 1).
--
-- Unlike the rows above, these are SPEC, not derived from the migration: the
-- expected values come from docs/ims-desk/04-architecture.md §4 and D-043 and
-- are literal on purpose. Each row prints expected=[every check name] and
-- actual=[the check names that hold]; PASS iff the two lists are equal, so a
-- FAIL row names exactly which checks are missing.
--
-- Nothing here may abort the script on a migration that lacks the object
-- under test (the red run must print every row): missing relations are probed
-- with to_regclass/to_regprocedure/information_schema, and the behavioural
-- calls go through pg_temp.probe_as, which turns any error into 'err:<state>'.
-- ===========================================================================

\set QUIET on

-- SHAPE — 04 §4 tables, typed lines, versions, the five document-table indexes.
with idx as (
  select c.relname as tbl, i.indisunique as uniq,
         array(
           select a.attname::text
           from unnest(i.indkey::int2[]) with ordinality as k(attnum, ord)
           join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.attnum
           order by k.ord
         ) as cols
  from pg_index i
  join pg_class c on c.oid = i.indrelid
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and i.indpred is null and i.indexprs is null
),
col as (
  select table_name::text as tbl, column_name::text as col, data_type::text as typ,
         is_nullable::text as nullable
  from information_schema.columns
  where table_schema = 'public'
),
checks(name, ok) as (
  values
    ('table:document_versions', to_regclass('public.document_versions') is not null),
    ('table:document_lines',    to_regclass('public.document_lines') is not null),
    ('table:webhook_events',    to_regclass('public.webhook_events') is not null),
    ('table:invites',           to_regclass('public.invites') is not null),
    ('table:deletion_log',      to_regclass('public.deletion_log') is not null),
    ('document_lines.rate:numeric',    exists (select 1 from col where tbl = 'document_lines' and col = 'rate' and typ = 'numeric')),
    ('document_lines.taxable:numeric', exists (select 1 from col where tbl = 'document_lines' and col = 'taxable' and typ = 'numeric')),
    ('document_lines.igst:numeric',    exists (select 1 from col where tbl = 'document_lines' and col = 'igst' and typ = 'numeric')),
    ('document_lines.cgst:numeric',    exists (select 1 from col where tbl = 'document_lines' and col = 'cgst' and typ = 'numeric')),
    ('document_lines.sgst:numeric',    exists (select 1 from col where tbl = 'document_lines' and col = 'sgst' and typ = 'numeric')),
    ('document_lines.cess:numeric',    exists (select 1 from col where tbl = 'document_lines' and col = 'cess' and typ = 'numeric')),
    ('document_lines:no_jsonb',        exists (select 1 from col where tbl = 'document_lines')
                                       and not exists (select 1 from col where tbl = 'document_lines' and typ = 'jsonb')),
    ('documents:no_books_ims_columns', not exists (select 1 from col where tbl = 'documents' and col in ('books', 'ims'))),
    ('documents.current_version_id:not_null',
       exists (select 1 from col where tbl = 'documents' and col = 'current_version_id' and nullable = 'NO')),
    ('documents.current_version_id:fk_document_versions',
       exists (
         select 1 from pg_constraint k
         where k.contype = 'f'
           and k.conrelid = to_regclass('public.documents')
           and k.confrelid = to_regclass('public.document_versions')
           and k.conkey = array[(select attnum from pg_attribute
                                  where attrelid = to_regclass('public.documents')
                                    and attname = 'current_version_id')]::int2[]
       )),
    ('document_versions.supersedes_version_id:present',
       exists (select 1 from col where tbl = 'document_versions' and col = 'supersedes_version_id')),
    ('index:documents(period_id,bucket)',
       exists (select 1 from idx where tbl = 'documents' and cols = array['period_id', 'bucket'])),
    ('index:documents(period_id,state)',
       exists (select 1 from idx where tbl = 'documents' and cols = array['period_id', 'state'])),
    ('index:documents(supplier_gstin,period_id)',
       exists (select 1 from idx where tbl = 'documents' and cols = array['supplier_gstin', 'period_id'])),
    ('index:document_versions(document_id,seq):unique',
       exists (select 1 from idx where tbl = 'document_versions' and uniq and cols = array['document_id', 'seq'])),
    ('index:document_lines(version_id)',
       exists (select 1 from idx where tbl = 'document_lines' and cols[1] = 'version_id'))
)
select
  'SHAPE' as assertion,
  case when bool_and(ok) then 'PASS' else 'FAIL' end as result,
  'expected=[' || string_agg(name, ',' order by name) || ']' as expected_list,
  'actual=[' || coalesce(string_agg(name, ',' order by name) filter (where ok), '') || ']' as actual_list
from checks;


-- NO_CLIENT_PERIOD_DELETE — no DELETE grant and no delete-capable policy on periods.
with checks(name, ok) as (
  values
    ('authenticated:no_delete_grant:periods',
       not has_table_privilege('authenticated', 'public.periods', 'DELETE')),
    ('periods:no_delete_policy',
       not exists (
         select 1 from pg_policy p
         where p.polrelid = 'public.periods'::regclass and p.polcmd in ('d', '*')
       ))
)
select
  'NO_CLIENT_PERIOD_DELETE' as assertion,
  case when bool_and(ok) then 'PASS' else 'FAIL' end as result,
  'expected=[' || string_agg(name, ',' order by name) || ']' as expected_list,
  'actual=[' || coalesce(string_agg(name, ',' order by name) filter (where ok), '') || ']' as actual_list
from checks;

-- WEBHOOK_EVENTS — event_id is the PK, RLS on, nothing granted to the API roles.
with checks(name, ok) as (
  values
    ('webhook_events:pk=event_id',
       coalesce((
         select array_agg(a.attname::text order by a.attname) = array['event_id']
         from pg_constraint k
         join pg_attribute a on a.attrelid = k.conrelid and a.attnum = any (k.conkey)
         where k.contype = 'p' and k.conrelid = to_regclass('public.webhook_events')
       ), false)),
    ('webhook_events:rls_enabled',
       coalesce((select relrowsecurity from pg_class
                 where oid = to_regclass('public.webhook_events')), false)),
    ('webhook_events:no_anon_authenticated_grants',
       to_regclass('public.webhook_events') is not null
       and not exists (
         select 1 from information_schema.role_table_grants g
         where g.table_schema = 'public' and g.table_name = 'webhook_events'
           and g.grantee in ('anon', 'authenticated')
       ))
)
select
  'WEBHOOK_EVENTS' as assertion,
  case when bool_and(ok) then 'PASS' else 'FAIL' end as result,
  'expected=[' || string_agg(name, ',' order by name) || ']' as expected_list,
  'actual=[' || coalesce(string_agg(name, ',' order by name) filter (where ok), '') || ']' as actual_list
from checks;

-- ---------------------------------------------------------------------------
-- Behavioural block: TENANCY and DELETE_PERIOD act as seeded members inside
-- one transaction that is rolled back. run.sh's auth.uid() stub reads
-- request.jwt.claim.sub, which probe_as sets before switching to the
-- `authenticated` role — the same two facts a Supabase request carries.
-- ---------------------------------------------------------------------------

begin;

create function pg_temp.probe_as(uid uuid, stmt text, a1 uuid, a2 text) returns text
language plpgsql as $probe$
declare
  r text;
begin
  perform set_config('request.jwt.claim.sub', coalesce(uid::text, ''), true);
  set local role authenticated;
  execute stmt into r using a1, a2;
  reset role;
  return 'ok:' || coalesce(r, '');
exception when others then
  return 'err:' || sqlstate;
end;
$probe$;

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-00000000a001', 'admin@probe.invalid'),
  ('00000000-0000-4000-8000-00000000a002', 'staff@probe.invalid'),
  ('00000000-0000-4000-8000-00000000a003', 'newcomer@probe.invalid');
insert into public.firms (id, name) values
  ('00000000-0000-4000-8000-00000000f001', 'Probe Firm');
insert into public.members (user_id, firm_id, role) values
  ('00000000-0000-4000-8000-00000000a001', '00000000-0000-4000-8000-00000000f001', 'admin'),
  ('00000000-0000-4000-8000-00000000a002', '00000000-0000-4000-8000-00000000f001', 'staff');
insert into public.clients (id, firm_id, name) values
  ('00000000-0000-4000-8000-00000000c001', '00000000-0000-4000-8000-00000000f001', 'Probe Client');
insert into public.periods (id, firm_id, client_id, tax_period, cycle) values
  ('00000000-0000-4000-8000-00000000e001', '00000000-0000-4000-8000-00000000f001',
   '00000000-0000-4000-8000-00000000c001', '2026-08', 'monthly');

-- TENANCY calls: a user with no firm mints one; a second mint is refused.
select pg_temp.probe_as('00000000-0000-4000-8000-00000000a003',
  'select public.create_firm($2)', null, 'Probe Newco') as cf_first \gset
select pg_temp.probe_as('00000000-0000-4000-8000-00000000a003',
  'select public.create_firm($2)', null, 'Probe Newco Again') as cf_second \gset
select count(*) as cf_admin_rows
from public.members m join public.firms f on f.id = m.firm_id
where m.user_id = '00000000-0000-4000-8000-00000000a003' and m.role = 'admin'
  and f.name = 'Probe Newco' \gset
select pg_temp.probe_as('00000000-0000-4000-8000-00000000a003',
  'insert into public.firms (name) values ($2) returning id', null, 'Probe Direct') as firm_direct \gset

-- DELETE_PERIOD calls: staff refused, admin with the wrong confirmation
-- refused, admin with the period's tax_period deletes it and writes an audit row.
select pg_temp.probe_as('00000000-0000-4000-8000-00000000a002',
  'select public.delete_period($1, $2)', '00000000-0000-4000-8000-00000000e001', '2026-08') as dp_staff \gset
select pg_temp.probe_as('00000000-0000-4000-8000-00000000a001',
  'select public.delete_period($1, $2)', '00000000-0000-4000-8000-00000000e001', '2026-07') as dp_wrong \gset
select count(*) as dp_present_after_refusals from public.periods
where id = '00000000-0000-4000-8000-00000000e001' \gset
select count(*) as dp_audit_before from public.audit_events
where subject_id = '00000000-0000-4000-8000-00000000e001' \gset
select pg_temp.probe_as('00000000-0000-4000-8000-00000000a001',
  'select public.delete_period($1, $2)', '00000000-0000-4000-8000-00000000e001', '2026-08') as dp_admin \gset
select
  (select count(*) from public.periods
    where id = '00000000-0000-4000-8000-00000000e001') as dp_present_after_admin,
  (select count(*) from public.audit_events
    where subject_id = '00000000-0000-4000-8000-00000000e001') as dp_audit_after,
  (select count(*) from public.audit_events
    where subject_id = '00000000-0000-4000-8000-00000000e001'
      and tenant_id = '00000000-0000-4000-8000-00000000f001'
      and actor_id = '00000000-0000-4000-8000-00000000a001') as dp_audit_by_admin \gset

rollback;

-- TENANCY
with fn as (
  select p.oid, p.prosecdef,
         exists (select 1 from unnest(coalesce(p.proconfig, '{}')) cfg where cfg like 'search_path=%') as pinned
  from pg_proc p
  where p.oid = to_regprocedure('public.create_firm(text)')
),
checks(name, ok) as (
  values
    ('authenticated:no_insert:firms',   not has_table_privilege('authenticated', 'public.firms', 'INSERT')),
    ('authenticated:no_insert:members', not has_table_privilege('authenticated', 'public.members', 'INSERT')),
    ('create_firm(text):exists',        exists (select 1 from fn)),
    ('create_firm:security_definer',    coalesce((select prosecdef from fn), false)),
    ('create_firm:search_path_pinned',  coalesce((select pinned from fn), false)),
    ('create_firm:anon_no_execute',     coalesce((select not has_function_privilege('anon', oid, 'EXECUTE') from fn), false)),
    ('create_firm:call_mints_firm_with_caller_admin',
       :'cf_first' like 'ok:%' and :'cf_admin_rows'::int = 1),
    ('create_firm:second_call_refused', :'cf_second' like 'err:%'),
    ('firms:direct_insert_refused',     :'firm_direct' like 'err:%')
)
select
  'TENANCY' as assertion,
  case when bool_and(ok) then 'PASS' else 'FAIL' end as result,
  'expected=[' || string_agg(name, ',' order by name) || ']' as expected_list,
  'actual=[' || coalesce(string_agg(name, ',' order by name) filter (where ok), '') || ']' as actual_list
from checks;

-- DELETE_PERIOD
with fn as (
  select p.oid, p.prosecdef,
         exists (select 1 from unnest(coalesce(p.proconfig, '{}')) cfg where cfg like 'search_path=%') as pinned
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = 'delete_period'
),
checks(name, ok) as (
  values
    ('delete_period:exists',             (select count(*) from fn) = 1),
    ('delete_period:security_definer',   coalesce((select bool_and(prosecdef) from fn), false)),
    ('delete_period:search_path_pinned', coalesce((select bool_and(pinned) from fn), false)),
    ('delete_period:anon_no_execute',    coalesce((select bool_and(not has_function_privilege('anon', oid, 'EXECUTE')) from fn), false)),
    ('delete_period:staff_refused',
       (select count(*) from fn) = 1 and :'dp_staff' like 'err:%'),
    ('delete_period:wrong_confirmation_refused',
       (select count(*) from fn) = 1 and :'dp_wrong' like 'err:%'),
    ('delete_period:refusals_leave_period', :'dp_present_after_refusals'::int = 1),
    ('delete_period:admin_confirmed_call_deletes',
       :'dp_admin' like 'ok:%' and :'dp_present_after_admin'::int = 0),
    ('delete_period:writes_audit_row_same_txn',
       :'dp_audit_after'::int = :'dp_audit_before'::int + 1 and :'dp_audit_by_admin'::int = 1)
)
select
  'DELETE_PERIOD' as assertion,
  case when bool_and(ok) then 'PASS' else 'FAIL' end as result,
  'expected=[' || string_agg(name, ',' order by name) || ']' as expected_list,
  'actual=[' || coalesce(string_agg(name, ',' order by name) filter (where ok), '') || ']' as actual_list
from checks;
