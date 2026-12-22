-- SPDX-License-Identifier: Apache-2.0
-- Copyright 2026 Rajan Agarwal
-- supabase/tests/members.test.sql — firm GSTIN, invites, member removal (S12).
--
-- Run by scripts/migration-probe/sql-tests.sh on the migration-probe
-- throwaway cluster (every migration applied, auth stub in place). Raises on
-- the first failed check (psql ON_ERROR_STOP) and prints one
-- `NOTICE:  PASS <check>` per check that holds. One transaction, rolled back.
--
-- Properties (packets/S12.md step 1):
--   fn:*        every 0003 RPC is security definer, search_path pinned,
--               EXECUTE for authenticated only (never anon/PUBLIC)
--   gstin:*     firm GSTIN is admin-only and format-checked
--   invite:*    staff cannot invite; only a hash is stored
--   roster:*    list_members shows the caller's firm and nothing else
--   accept:*    wrong email, cross-firm, reused, expired and unknown tokens
--               are refused; the named invitee joins with the invited role
--   remove:*    admin-only, same firm; the last admin cannot be removed
--   last_admin:* the same invariant holds for direct DML on members, and the
--               firm cascade still deletes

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
  select pg_temp.check(name, actual like any (allowed),
                       'got ' || actual || ', allowed ' || array_to_string(allowed, '|'))
$$;

-- Evaluates `expr` (a scalar SQL expression) as `uid` through the
-- `authenticated` role, as a Supabase request would. 'ok:<value>' or
-- 'err:<sqlstate>'.
create function pg_temp.call_as(uid uuid, expr text) returns text
language plpgsql as $$
declare
  r text;
begin
  perform set_config('request.jwt.claim.sub', coalesce(uid::text, ''), true);
  set local role authenticated;
  execute 'select (' || expr || ')::text' into r;
  reset role;
  return 'ok:' || coalesce(r, '');
exception when others then
  return 'err:' || sqlstate;
end;
$$;

-- Runs `stmt` as `uid` through `authenticated`: 'ok:<rows>' or 'err:<sqlstate>'.
create function pg_temp.run_as(uid uuid, stmt text) returns text
language plpgsql as $$
declare
  n bigint;
begin
  perform set_config('request.jwt.claim.sub', coalesce(uid::text, ''), true);
  set local role authenticated;
  execute stmt;
  get diagnostics n = row_count;
  reset role;
  return 'ok:' || n;
exception when others then
  return 'err:' || sqlstate;
end;
$$;

create function pg_temp.u(t text) returns uuid
language sql as $$ select ('00000000-0000-4000-8000-' || lpad(t, 12, '0'))::uuid $$;

-- --------------------------------------------------------------------------
-- seed (as the superuser): firm A — admin a1, staff a2; firm B — admin b1;
-- x1, x2, x3 exist only as auth users.
-- --------------------------------------------------------------------------

insert into auth.users (id, email) values
  (pg_temp.u('a1'), 'a1@members.invalid'), (pg_temp.u('a2'), 'a2@members.invalid'),
  (pg_temp.u('b1'), 'b1@members.invalid'), (pg_temp.u('c1'), 'x1@members.invalid'),
  (pg_temp.u('c2'), 'x2@members.invalid'), (pg_temp.u('c3'), 'x3@members.invalid');
insert into public.firms (id, name) values (pg_temp.u('fa'), 'Firm A'), (pg_temp.u('fb'), 'Firm B');
insert into public.members (user_id, firm_id, role) values
  (pg_temp.u('a1'), pg_temp.u('fa'), 'admin'), (pg_temp.u('a2'), pg_temp.u('fa'), 'staff'),
  (pg_temp.u('b1'), pg_temp.u('fb'), 'admin');

-- --------------------------------------------------------------------------
-- fn: definer, pinned, execute grants
-- --------------------------------------------------------------------------

do $$
declare
  sig text;
  f   record;
begin
  foreach sig in array array[
    'public.set_firm_gstin(text)', 'public.list_members()', 'public.invite_member(text,text)',
    'public.accept_invite(text)', 'public.remove_member(uuid)'
  ] loop
    select p.oid, p.prosecdef,
           exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c = 'search_path=""') as pinned
      into f from pg_proc p where p.oid = to_regprocedure(sig);
    perform pg_temp.check('fn:' || sig || ':exists', f.oid is not null);
    perform pg_temp.check('fn:' || sig || ':security_definer', f.prosecdef);
    perform pg_temp.check('fn:' || sig || ':search_path_empty', f.pinned);
    perform pg_temp.check('fn:' || sig || ':authenticated_execute',
      has_function_privilege('authenticated', f.oid, 'EXECUTE'));
    perform pg_temp.check('fn:' || sig || ':anon_no_execute',
      not has_function_privilege('anon', f.oid, 'EXECUTE'));
  end loop;
end;
$$;

select pg_temp.check('fn:members_keep_an_admin:no_api_execute',
  not has_function_privilege('authenticated', 'public.members_keep_an_admin()', 'EXECUTE')
  and not has_function_privilege('anon', 'public.members_keep_an_admin()', 'EXECUTE'));

-- --------------------------------------------------------------------------
-- gstin
-- --------------------------------------------------------------------------

select pg_temp.expect('gstin:staff_refused',
  pg_temp.run_as(pg_temp.u('a2'), $$select public.set_firm_gstin('07AABCS1234F1ZT')$$), array['err:42501']);
select pg_temp.expect('gstin:no_firm_refused',
  pg_temp.run_as(pg_temp.u('c1'), $$select public.set_firm_gstin('07AABCS1234F1ZT')$$), array['err:42501']);
select pg_temp.expect('gstin:bad_format_refused',
  pg_temp.run_as(pg_temp.u('a1'), $$select public.set_firm_gstin('NOT-A-GSTIN')$$), array['err:23514']);
select pg_temp.expect('gstin:admin_sets',
  pg_temp.run_as(pg_temp.u('a1'), $$select public.set_firm_gstin(' 07aabcs1234f1zt ')$$), array['ok:%']);
select pg_temp.check('gstin:stored_normalised_on_own_firm_only',
  (select gstin from public.firms where id = pg_temp.u('fa')) = '07AABCS1234F1ZT'
  and (select gstin from public.firms where id = pg_temp.u('fb')) is null);

-- --------------------------------------------------------------------------
-- invite
-- --------------------------------------------------------------------------

select pg_temp.expect('invite:staff_cannot_invite',
  pg_temp.call_as(pg_temp.u('a2'), $$public.invite_member('x1@members.invalid', 'staff')$$), array['err:42501']);
select pg_temp.check('invite:staff_attempt_left_no_row',
  not exists (select 1 from public.invites where email = 'x1@members.invalid'));
select pg_temp.expect('invite:no_firm_refused',
  pg_temp.call_as(pg_temp.u('c1'), $$public.invite_member('x2@members.invalid', 'staff')$$), array['err:42501']);
select pg_temp.expect('invite:bad_role_refused',
  pg_temp.call_as(pg_temp.u('a1'), $$public.invite_member('x1@members.invalid', 'owner')$$), array['err:22023']);
select pg_temp.expect('invite:bad_email_refused',
  pg_temp.call_as(pg_temp.u('a1'), $$public.invite_member('not-an-email', 'staff')$$), array['err:22023']);
select pg_temp.expect('invite:existing_member_refused',
  pg_temp.call_as(pg_temp.u('a1'), $$public.invite_member('A2@members.invalid', 'staff')$$), array['err:23505']);

create temp table tok (name text primary key, token text not null);

do $$
declare
  r text;
begin
  foreach r in array array['x1', 'x2', 'b1', 'x3'] loop
    insert into pg_temp.tok values (r, substr(
      pg_temp.call_as(pg_temp.u('a1'), format('public.invite_member(%L, %L)', r || '@members.invalid', 'staff')), 4));
  end loop;
end;
$$;

select pg_temp.check('invite:admin_gets_token',
  (select count(*) from pg_temp.tok where token ~ '^[0-9a-f]{48}$') = 4);
select pg_temp.check('invite:only_hash_stored',
  (select count(*) from public.invites i join pg_temp.tok t
     on i.token_hash = encode(extensions.digest(t.token, 'sha256'), 'hex')) = 4
  and not exists (select 1 from public.invites i join pg_temp.tok t on i.token_hash = t.token));

-- re-inviting replaces the pending invite: the old token dies
select pg_temp.expect('invite:reissue_ok',
  pg_temp.call_as(pg_temp.u('a1'), $$public.invite_member('x3@members.invalid', 'admin')$$), array['ok:%']);
select pg_temp.check('invite:reissue_replaces_pending',
  (select count(*) from public.invites where email = 'x3@members.invalid') = 1);

-- --------------------------------------------------------------------------
-- roster
-- --------------------------------------------------------------------------

select pg_temp.expect('roster:a_sees_own_two',
  pg_temp.call_as(pg_temp.u('a1'), $$(select string_agg(email || '=' || role, ',' order by email) from public.list_members())$$),
  array['ok:a1@members.invalid=admin,a2@members.invalid=staff']);
select pg_temp.expect('roster:b_sees_only_b',
  pg_temp.call_as(pg_temp.u('b1'), $$(select string_agg(email, ',') from public.list_members())$$),
  array['ok:b1@members.invalid']);
select pg_temp.expect('roster:no_firm_sees_none',
  pg_temp.call_as(pg_temp.u('c1'), $$(select count(*) from public.list_members())$$), array['ok:0']);

-- --------------------------------------------------------------------------
-- accept
-- --------------------------------------------------------------------------

select pg_temp.expect('accept:wrong_email_refused',
  pg_temp.call_as(pg_temp.u('c2'), format('public.accept_invite(%L)', (select token from pg_temp.tok where name = 'x1'))),
  array['err:42501']);
select pg_temp.expect('accept:cross_firm_refused',
  pg_temp.call_as(pg_temp.u('b1'), format('public.accept_invite(%L)', (select token from pg_temp.tok where name = 'b1'))),
  array['err:42501']);
select pg_temp.check('accept:cross_firm_left_b1_in_b',
  (select firm_id from public.members where user_id = pg_temp.u('b1')) = pg_temp.u('fb')
  and (select accepted_at from public.invites where email = 'b1@members.invalid') is null);
select pg_temp.expect('accept:unknown_token_refused',
  pg_temp.call_as(pg_temp.u('c1'), $$public.accept_invite('00')$$), array['err:P0002']);
select pg_temp.expect('accept:replaced_token_refused',
  pg_temp.call_as(pg_temp.u('c3'), format('public.accept_invite(%L)', (select token from pg_temp.tok where name = 'x3'))),
  array['err:P0002']);
select pg_temp.expect('accept:invitee_joins',
  pg_temp.call_as(pg_temp.u('c1'), format('public.accept_invite(%L)', (select token from pg_temp.tok where name = 'x1'))),
  array['ok:' || pg_temp.u('fa')]);
select pg_temp.check('accept:joined_with_invited_role',
  (select firm_id::text || ':' || role from public.members where user_id = pg_temp.u('c1')) = pg_temp.u('fa') || ':staff');
select pg_temp.expect('accept:second_use_refused',
  pg_temp.call_as(pg_temp.u('c1'), format('public.accept_invite(%L)', (select token from pg_temp.tok where name = 'x1'))),
  array['err:22023']);

update public.invites set expires_at = now() - interval '1 second' where email = 'x2@members.invalid';
select pg_temp.expect('accept:expired_refused',
  pg_temp.call_as(pg_temp.u('c2'), format('public.accept_invite(%L)', (select token from pg_temp.tok where name = 'x2'))),
  array['err:22023']);
select pg_temp.check('accept:expired_left_no_member',
  not exists (select 1 from public.members where user_id = pg_temp.u('c2')));

-- --------------------------------------------------------------------------
-- remove
-- --------------------------------------------------------------------------

select pg_temp.expect('remove:staff_cannot_remove',
  pg_temp.run_as(pg_temp.u('a2'), format('select public.remove_member(%L)', pg_temp.u('c1'))), array['err:42501']);
select pg_temp.expect('remove:other_firm_member_not_found',
  pg_temp.run_as(pg_temp.u('a1'), format('select public.remove_member(%L)', pg_temp.u('b1'))), array['err:P0002']);
select pg_temp.expect('remove:last_admin_refused',
  pg_temp.run_as(pg_temp.u('a1'), format('select public.remove_member(%L)', pg_temp.u('a1'))), array['err:23514']);
select pg_temp.check('remove:last_admin_still_admin',
  (select role from public.members where user_id = pg_temp.u('a1')) = 'admin');
select pg_temp.expect('remove:admin_removes_staff',
  pg_temp.run_as(pg_temp.u('a1'), format('select public.remove_member(%L)', pg_temp.u('c1'))), array['ok:%']);
select pg_temp.check('remove:staff_gone',
  not exists (select 1 from public.members where user_id = pg_temp.u('c1')));

-- --------------------------------------------------------------------------
-- last_admin: direct DML (0001 grants admins UPDATE/DELETE on members)
-- --------------------------------------------------------------------------

select pg_temp.expect('last_admin:direct_delete_refused',
  pg_temp.run_as(pg_temp.u('a1'), format('delete from public.members where user_id = %L', pg_temp.u('a1'))),
  array['err:23514']);
select pg_temp.expect('last_admin:direct_demotion_refused',
  pg_temp.run_as(pg_temp.u('a1'), format('update public.members set role = %L where user_id = %L', 'staff', pg_temp.u('a1'))),
  array['err:23514']);
select pg_temp.expect('last_admin:promote_staff',
  pg_temp.run_as(pg_temp.u('a1'), format('update public.members set role = %L where user_id = %L', 'admin', pg_temp.u('a2'))),
  array['ok:1']);
select pg_temp.expect('last_admin:with_second_admin_removal_ok',
  pg_temp.run_as(pg_temp.u('a2'), format('select public.remove_member(%L)', pg_temp.u('a1'))), array['ok:%']);
select pg_temp.check('last_admin:firm_a_keeps_one_admin',
  (select string_agg(user_id::text || ':' || role, ',') from public.members where firm_id = pg_temp.u('fa'))
    = pg_temp.u('a2') || ':admin');

-- the firm cascade (05 §3) is not blocked by the invariant
delete from public.firms where id = pg_temp.u('fb');
select pg_temp.check('last_admin:firm_cascade_deletes_last_admin',
  not exists (select 1 from public.members where user_id = pg_temp.u('b1')));

rollback;
