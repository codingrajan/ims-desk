-- SPDX-License-Identifier: Apache-2.0
-- Copyright 2026 Rajan Agarwal
-- IMS Desk — 0004: apply a Razorpay subscription event (S15).
--
-- Binding sources:
--   docs/ims-desk/packets/S15.md step 3        (RPC only because the schema lacks one;
--                                               security definer, service-role only,
--                                               never `authenticated`)
--   docs/ims-desk/04-architecture.md §4        (`subscriptions`, `webhook_events` replay control)
--   docs/ims-desk/05-security-privacy.md §2, §8 (writes via the webhook route under the
--                                               service role; replay is a no-op)
--   DECISIONS.md D-043, D-047 (forward-only), D-051 (proven by
--   supabase/tests/billing.test.sql on the migration-probe cluster).
--
-- The status each event moves to is decided in TypeScript
-- (src/billing/razorpay.ts `parseWebhookEvent`); this function is the
-- database half of `reduceSubscription` and must agree with it:
--   replay     the event id, or an identical payload under another id, was
--              already recorded → nothing changes
--   ignored    an event outside the modelled set (status null) → recorded only
--   unknown_firm  no firm in the notes and no row holds this subscription id
--   other_subscription  the firm's row holds a different, live subscription
--   terminal   the row's subscription is cancelled/completed → absorbing
--   stale      older than the last applied event → out-of-order, dropped
--   applied    the row now carries the event's status
-- Every outcome except a raised error records the event in `webhook_events`,
-- in the same transaction as the state change.

-- ============================================================================
-- 1. Columns the reducer needs, and the status domain
-- ============================================================================

alter table subscriptions
  add column last_event_at timestamptz,
  add constraint subscriptions_status_check check (status in (
    'trialing', 'created', 'authenticated', 'active', 'pending', 'halted', 'cancelled', 'completed'
  ));

-- Replay under a re-labelled event id: the body is signed, the id header is
-- not, so an identical payload is a replay whatever id it arrives with.
create index webhook_events_payload_hash_idx on webhook_events (payload_hash);

-- ============================================================================
-- 2. apply_subscription_event
-- ============================================================================

create function apply_subscription_event(
  evt_id          text,
  evt_hash        text,
  evt_firm        uuid,
  evt_sub_id      text,
  evt_status      text,
  evt_at          timestamptz,
  evt_period_end  timestamptz
) returns text
language plpgsql security definer
set search_path = ''
as $$
declare
  firm uuid := evt_firm;
  cur  public.subscriptions%rowtype;
  outcome text;
begin
  if coalesce(evt_id, '') = '' or coalesce(evt_hash, '') = '' then
    raise exception 'apply_subscription_event: event id and payload hash are required' using errcode = '22023';
  end if;
  if evt_status is not null and (evt_status not in (
       'created', 'authenticated', 'active', 'pending', 'halted', 'cancelled', 'completed')
     or coalesce(evt_sub_id, '') = '' or evt_at is null) then
    raise exception 'apply_subscription_event: bad event' using errcode = '22023';
  end if;

  if exists (select 1 from public.webhook_events where payload_hash = evt_hash) then
    return 'replay';
  end if;
  insert into public.webhook_events (event_id, provider, payload_hash)
  values (evt_id, 'razorpay', evt_hash)
  on conflict (event_id) do nothing;
  if not found then
    return 'replay';
  end if;

  if evt_status is null then
    outcome := 'ignored';
  else
    if firm is null then
      select s.firm_id into firm from public.subscriptions s where s.razorpay_sub_id = evt_sub_id;
    end if;
    if firm is null or not exists (select 1 from public.firms where id = firm) then
      outcome := 'unknown_firm';
    else
      insert into public.subscriptions (firm_id) values (firm) on conflict (firm_id) do nothing;
      select * into cur from public.subscriptions where firm_id = firm for update;

      if cur.razorpay_sub_id is not null and cur.razorpay_sub_id <> evt_sub_id
         and cur.status not in ('cancelled', 'completed') then
        outcome := 'other_subscription';
      elsif cur.razorpay_sub_id = evt_sub_id and cur.status in ('cancelled', 'completed') then
        outcome := 'terminal';
      elsif cur.razorpay_sub_id = evt_sub_id and cur.last_event_at is not null
            and evt_at < cur.last_event_at then
        outcome := 'stale';
      else
        update public.subscriptions
           set razorpay_sub_id    = evt_sub_id,
               status             = evt_status,
               current_period_end = coalesce(evt_period_end, case
                                      when cur.razorpay_sub_id = evt_sub_id then cur.current_period_end end),
               last_event_at      = evt_at,
               updated_at         = now()
         where firm_id = firm;
        outcome := 'applied';
      end if;
    end if;
  end if;

  update public.webhook_events set processed_at = now() where event_id = evt_id;
  return outcome;
end;
$$;

-- ============================================================================
-- 3. Grants: the webhook route's service role only. Never `authenticated`,
-- never `anon`, never PUBLIC (Postgres grants EXECUTE to PUBLIC by default).
-- ============================================================================

revoke all on function apply_subscription_event(text, text, uuid, text, text, timestamptz, timestamptz)
  from public, anon, authenticated;
grant execute on function apply_subscription_event(text, text, uuid, text, text, timestamptz, timestamptz)
  to service_role;
