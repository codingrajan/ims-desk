-- SPDX-License-Identifier: Apache-2.0
-- Copyright 2026 Rajan Agarwal
-- IMS Desk — 0005: firm deletion and the retention window (S17).
--
-- Binding sources:
--   docs/ims-desk/packets/S17.md step 3
--   docs/ims-desk/05-security-privacy.md §3  (life of account + 90-day read-only export window after
--                                            cancellation — trial lapse included, D-033 — then hard
--                                            delete cascading every firm-owned table; firm-initiated
--                                            deletion is admin-only and double-confirmed by typing the
--                                            firm name; one `deletion_log` row survives, counts only)
--   DECISIONS.md D-037 (the trial clock: first export or 45 days), D-043, D-047 (forward-only),
--   D-051 (proven by supabase/tests/retention.test.sql on the migration-probe cluster), D-052.
--
-- PENDING LEGAL REVIEW. The 90-day window, and treating a lapsed trial as a
-- cancellation, are the stance 05 §Judgment-1 sends to the CA/legal consult
-- that has not happened. Until it does this file takes the conservative
-- posture: nothing is purged before a full 90 days have passed, a firm in a
-- payment-issue state (pending/halted) is never in the window, and no job
-- calls `purge_expired_firm` — the function exists; scheduling it is a
-- separate, human-approved step.
--
-- Two entry points, one cascade:
--   delete_firm(target_firm_id, confirm_firm_name)   `authenticated`: the firm's own admin, any time,
--                                                    confirmation = the firm's exact name
--   purge_expired_firm(target_firm_id)               `service_role` only, and only once
--                                                    `retention_purge_due_at(firm) <= now()`
-- Privilege decides which caller reaches which path (the pattern 0004 uses);
-- the body never guesses the caller's role from a GUC.
--
-- Errors: 42501 not the firm's admin / no caller; P0002 no such firm (the
-- same answer for another firm's id as for a missing one); 22023 the
-- confirmation does not match; 55000 the retention window has not elapsed.

-- ============================================================================
-- 1. The window
-- ============================================================================

-- When the firm's data becomes due for hard delete, or null while it is not
-- in a post-cancellation window at all. Mirrors src/store/retention.ts
-- (`retentionWindow`) and src/billing/trial.ts (`trialState`):
--   active | authenticated        live subscription            → null
--   pending | halted              payment issue, not a cancel  → null
--   cancelled | completed         window opens at the last applied event
--   trialing | created | no row   trial clock (D-037): the first `export` audit event if it
--                                 falls inside 45 days of firms.created_at, else day 45;
--                                 the window opens when the trial ends (D-033)
-- due = window start + 90 days (pending legal review).
create function retention_purge_due_at(target_firm_id uuid) returns timestamptz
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

  if found and s.status in ('active', 'authenticated', 'pending', 'halted') then
    return null;
  elsif found and s.status in ('cancelled', 'completed') then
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
-- 2. The cascade (internal — no grant to any API role)
-- ============================================================================

-- Writes the deletion_log row FIRST, then removes every firm-owned row:
-- audit_events explicitly (keyed by tenant_id, no foreign key to firms —
-- the kernel schema is frozen), then the firms row, whose ON DELETE CASCADE
-- graph carries members, invites, subscriptions, clocks, clients → mappings,
-- supplier_contacts, periods → import_batches, documents → document_versions
-- → document_lines, exports, tieout_inputs. deletion_log has no foreign key
-- and is outside the cascade by design (05 §3). webhook_events carries no
-- firm column (event id + payload hash only) and is not firm-owned.
-- Returns the deletion_log row id.
create function delete_firm_cascade(target_firm_id uuid, requested_by text, scope text) returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  f       public.firms%rowtype;
  counts  jsonb;
  log_id  uuid;
begin
  select * into f from public.firms where id = target_firm_id for update;
  if not found then
    raise exception 'delete_firm: no such firm' using errcode = 'P0002';
  end if;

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

  insert into public.deletion_log (firm_id_was, firm_name_was, requested_by, row_counts)
  values (f.id, f.name, requested_by, counts || jsonb_build_object('scope', scope))
  returning id into log_id;

  delete from public.audit_events where tenant_id = f.id;
  -- Documents (→ versions → lines) before the firm: document_versions.
  -- source_batch_id references import_batches with no ON DELETE action, so
  -- a single firms-row cascade that reaches import_batches while a version
  -- still names it is refused (23503).
  delete from public.documents
   where period_id in (select id from public.periods where firm_id = f.id);
  delete from public.firms where id = f.id;

  return log_id;
end;
$$;

-- ============================================================================
-- 3. Entry points
-- ============================================================================

-- Firm-initiated (settings → "delete firm data", 05 §3): the caller must be
-- an admin OF THIS FIRM and must pass its exact name.
create function delete_firm(target_firm_id uuid, confirm_firm_name text) returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  caller       uuid := auth.uid();
  caller_firm  uuid := public.auth_firm_id();
  firm_name    text;
  caller_email text;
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

  select u.email into caller_email from auth.users u where u.id = caller;
  return public.delete_firm_cascade(caller_firm, coalesce(caller_email, caller::text), 'firm:admin');
end;
$$;

-- The retention job's path (service role only): refused until the firm's
-- 90-day window (pending legal review) has fully elapsed.
create function purge_expired_firm(target_firm_id uuid) returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  due timestamptz;
begin
  if not exists (select 1 from public.firms where id = target_firm_id) then
    raise exception 'purge_expired_firm: no such firm' using errcode = 'P0002';
  end if;
  due := public.retention_purge_due_at(target_firm_id);
  if due is null or due > now() then
    raise exception 'purge_expired_firm: retention window not elapsed (due %)', due
      using errcode = '55000';
  end if;
  return public.delete_firm_cascade(target_firm_id, 'system:retention', 'firm:retention');
end;
$$;

-- ============================================================================
-- 4. Grants (Postgres grants EXECUTE to PUBLIC by default; the probe's stub
-- also reproduces Supabase's default grant to anon/authenticated/service_role)
-- ============================================================================

revoke all on function retention_purge_due_at(uuid) from public, anon, authenticated;
grant execute on function retention_purge_due_at(uuid) to service_role;

revoke all on function delete_firm_cascade(uuid, text, text) from public, anon, authenticated, service_role;

revoke all on function delete_firm(uuid, text) from public, anon, service_role;
grant execute on function delete_firm(uuid, text) to authenticated;

revoke all on function purge_expired_firm(uuid) from public, anon, authenticated;
grant execute on function purge_expired_firm(uuid) to service_role;
