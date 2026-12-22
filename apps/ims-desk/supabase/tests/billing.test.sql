-- SPDX-License-Identifier: Apache-2.0
-- Copyright 2026 Rajan Agarwal
-- supabase/tests/billing.test.sql — apply_subscription_event (S15, 0004).
--
-- Run by scripts/migration-probe/sql-tests.sh on the migration-probe
-- throwaway cluster (every migration applied, auth stub in place). Raises on
-- the first failed check (psql ON_ERROR_STOP) and prints one
-- `NOTICE:  PASS <check>` per check that holds. One transaction, rolled back.
--
-- Properties (packets/S15.md step 3):
--   fn:*        security definer, search_path pinned, EXECUTE for service_role
--               only — never authenticated, anon or PUBLIC
--   deny:*      a signed-in member cannot call it, even for their own firm
--   apply:*     the reducer's rules, identical to src/billing/razorpay.ts
--               `reduceSubscription`: applied, replay (by id and by payload
--               hash), stale, terminal, other_subscription, unknown_firm,
--               ignored; every outcome records the event once
--   domain:*    subscriptions.status is constrained to the modelled states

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
                       'got ' || coalesce(actual, '<null>') || ', allowed ' || array_to_string(allowed, '|'))
$$;

-- Evaluates `expr` as database role `r` (with JWT sub `uid` when given):
-- 'ok:<value>' or 'err:<sqlstate>'.
create function pg_temp.eval_as(r text, uid uuid, expr text) returns text
language plpgsql as $$
declare
  v text;
begin
  perform set_config('request.jwt.claim.sub', coalesce(uid::text, ''), true);
  execute format('set local role %I', r);
  execute 'select (' || expr || ')::text' into v;
  reset role;
  return 'ok:' || coalesce(v, '');
exception when others then
  return 'err:' || sqlstate;
end;
$$;

-- One event through the service role, the way the webhook route calls it.
create function pg_temp.ev(id text, hash text, firm uuid, sub text, st text, at_s int, pend_s int default null)
returns text language sql as $$
  select pg_temp.eval_as('service_role', null, format(
    'public.apply_subscription_event(%L, %L, %L::uuid, %L, %L, %L::timestamptz, %L::timestamptz)',
    id, hash, firm, sub, st,
    case when at_s is null then null else to_timestamp(1791799200 + at_s) end,
    case when pend_s is null then null else to_timestamp(1791799200 + pend_s) end))
$$;

create function pg_temp.status(firm uuid) returns text language sql as $$
  select coalesce((select razorpay_sub_id || '/' || status from public.subscriptions where firm_id = firm), '<none>')
$$;

-- --------------------------------------------------------------------------
-- seed: two firms, an admin in F1
-- --------------------------------------------------------------------------

insert into auth.users (id, email) values ('a0000000-0000-4000-8000-000000000001', 'admin@f1.test');
insert into public.firms (id, name) values
  ('f0000000-0000-4000-8000-000000000001', 'F1'),
  ('f0000000-0000-4000-8000-000000000002', 'F2');
insert into public.members (user_id, firm_id, role) values
  ('a0000000-0000-4000-8000-000000000001', 'f0000000-0000-4000-8000-000000000001', 'admin');

-- --------------------------------------------------------------------------
-- fn
-- --------------------------------------------------------------------------

do $$
declare
  sig constant text := 'public.apply_subscription_event(text,text,uuid,text,text,timestamptz,timestamptz)';
  f record;
begin
  select p.oid, p.prosecdef,
         exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c = 'search_path=""') as pinned
    into f from pg_proc p where p.oid = to_regprocedure(sig);
  perform pg_temp.check('fn:exists', f.oid is not null);
  perform pg_temp.check('fn:security_definer', f.prosecdef);
  perform pg_temp.check('fn:search_path_empty', f.pinned);
  perform pg_temp.check('fn:service_role_execute', has_function_privilege('service_role', f.oid, 'EXECUTE'));
  perform pg_temp.check('fn:authenticated_no_execute', not has_function_privilege('authenticated', f.oid, 'EXECUTE'));
  perform pg_temp.check('fn:anon_no_execute', not has_function_privilege('anon', f.oid, 'EXECUTE'));
  perform pg_temp.check('fn:public_no_execute',
    not exists (select 1 from aclexplode((select proacl from pg_proc where oid = f.oid)) a
                 where a.grantee = 0 and a.privilege_type = 'EXECUTE'));
end;
$$;

-- --------------------------------------------------------------------------
-- deny: authenticated (even F1's admin, for F1) and anon cannot call it
-- --------------------------------------------------------------------------

select pg_temp.expect('deny:authenticated_admin_own_firm',
  pg_temp.eval_as('authenticated', 'a0000000-0000-4000-8000-000000000001',
    $$public.apply_subscription_event('evt_x', 'h_x', 'f0000000-0000-4000-8000-000000000001'::uuid,
      'sub_x', 'active', now(), null)$$),
  array['err:42501']);
select pg_temp.expect('deny:anon',
  pg_temp.eval_as('anon', null,
    $$public.apply_subscription_event('evt_x', 'h_x', null, 'sub_x', 'active', now(), null)$$),
  array['err:42501']);
select pg_temp.check('deny:nothing_recorded',
  not exists (select 1 from public.webhook_events where event_id = 'evt_x')
  and pg_temp.status('f0000000-0000-4000-8000-000000000001') = '<none>');

-- --------------------------------------------------------------------------
-- apply
-- --------------------------------------------------------------------------

select pg_temp.expect('apply:first_event_creates_row',
  pg_temp.ev('e1', 'h1', 'f0000000-0000-4000-8000-000000000001', 'sub_1', 'authenticated', 0), array['ok:applied']);
select pg_temp.expect('apply:row', pg_temp.status('f0000000-0000-4000-8000-000000000001'), array['sub_1/authenticated']);
select pg_temp.expect('apply:activated',
  pg_temp.ev('e2', 'h2', 'f0000000-0000-4000-8000-000000000001', 'sub_1', 'active', 60, 60 + 2592000), array['ok:applied']);

select pg_temp.expect('apply:replay_same_id',
  pg_temp.ev('e2', 'h2', 'f0000000-0000-4000-8000-000000000001', 'sub_1', 'active', 60), array['ok:replay']);
select pg_temp.expect('apply:replay_same_payload_new_id',
  pg_temp.ev('e2_relabelled', 'h2', 'f0000000-0000-4000-8000-000000000001', 'sub_1', 'active', 60), array['ok:replay']);
select pg_temp.check('apply:replay_recorded_once',
  (select count(*) from public.webhook_events where payload_hash = 'h2') = 1
  and not exists (select 1 from public.webhook_events where event_id = 'e2_relabelled'));

-- Out of order: halted at +3600 lands, then an authenticated from +30 arrives late.
select pg_temp.expect('apply:halted',
  pg_temp.ev('e4', 'h4', 'f0000000-0000-4000-8000-000000000001', 'sub_1', 'halted', 3600), array['ok:applied']);
select pg_temp.expect('apply:late_event_stale',
  pg_temp.ev('e3', 'h3', 'f0000000-0000-4000-8000-000000000001', 'sub_1', 'active', 30), array['ok:stale']);
select pg_temp.expect('apply:stale_changed_nothing',
  pg_temp.status('f0000000-0000-4000-8000-000000000001'), array['sub_1/halted']);
select pg_temp.expect('apply:equal_time_applies',
  pg_temp.ev('e5', 'h5', 'f0000000-0000-4000-8000-000000000001', 'sub_1', 'active', 3600), array['ok:applied']);
select pg_temp.check('apply:period_end_kept_when_event_has_none',
  (select current_period_end from public.subscriptions
    where firm_id = 'f0000000-0000-4000-8000-000000000001') = to_timestamp(1791799200 + 60 + 2592000));

-- The firm-less event finds its firm through the subscription id.
select pg_temp.expect('apply:no_firm_note_found_by_sub_id',
  pg_temp.ev('e6', 'h6', null, 'sub_1', 'pending', 3700), array['ok:applied']);
select pg_temp.expect('apply:unknown_firm',
  pg_temp.ev('e7', 'h7', null, 'sub_nobody', 'active', 3700), array['ok:unknown_firm']);
select pg_temp.expect('apply:nonexistent_firm_is_unknown',
  pg_temp.ev('e7b', 'h7b', 'f0000000-0000-4000-8000-00000000dead', 'sub_z', 'active', 3700), array['ok:unknown_firm']);
select pg_temp.expect('apply:other_live_subscription',
  pg_temp.ev('e8', 'h8', 'f0000000-0000-4000-8000-000000000001', 'sub_2', 'active', 3800), array['ok:other_subscription']);

select pg_temp.expect('apply:cancelled',
  pg_temp.ev('e9', 'h9', 'f0000000-0000-4000-8000-000000000001', 'sub_1', 'cancelled', 4000), array['ok:applied']);
select pg_temp.expect('apply:terminal_absorbs_later_charge',
  pg_temp.ev('e10', 'h10', 'f0000000-0000-4000-8000-000000000001', 'sub_1', 'active', 5000), array['ok:terminal']);
select pg_temp.expect('apply:new_subscription_after_cancel',
  pg_temp.ev('e11', 'h11', 'f0000000-0000-4000-8000-000000000001', 'sub_2', 'active', 5100), array['ok:applied']);
select pg_temp.expect('apply:row_now_sub_2', pg_temp.status('f0000000-0000-4000-8000-000000000001'), array['sub_2/active']);

select pg_temp.expect('apply:unmodelled_event_ignored',
  pg_temp.ev('e12', 'h12', null, null, null, null), array['ok:ignored']);
select pg_temp.expect('apply:bad_status_refused',
  pg_temp.ev('e13', 'h13', 'f0000000-0000-4000-8000-000000000002', 'sub_3', 'paused', 0), array['err:22023']);
select pg_temp.expect('apply:missing_hash_refused',
  pg_temp.ev('e14', '', 'f0000000-0000-4000-8000-000000000002', 'sub_3', 'active', 0), array['err:22023']);
select pg_temp.check('apply:refused_events_not_recorded',
  not exists (select 1 from public.webhook_events where event_id in ('e13', 'e14')));
select pg_temp.check('apply:every_outcome_recorded_and_processed',
  (select count(*) from public.webhook_events
    where event_id in ('e1','e2','e3','e4','e5','e6','e7','e7b','e8','e9','e10','e11','e12')
      and processed_at is not null) = 13);
select pg_temp.expect('apply:other_firm_untouched', pg_temp.status('f0000000-0000-4000-8000-000000000002'), array['<none>']);

-- --------------------------------------------------------------------------
-- domain
-- --------------------------------------------------------------------------

do $$
begin
  begin
    insert into public.subscriptions (firm_id, status) values ('f0000000-0000-4000-8000-000000000002', 'paused');
    perform pg_temp.check('domain:status_check', false, 'paused accepted');
  exception when check_violation then
    perform pg_temp.check('domain:status_check', true);
  end;
end;
$$;

rollback;
