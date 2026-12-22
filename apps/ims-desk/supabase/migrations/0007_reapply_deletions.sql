-- SPDX-License-Identifier: Apache-2.0
-- Copyright 2026 Rajan Agarwal
-- IMS Desk — 0007: re-applying a deletion after a restore (S25 item 3).
--
-- Binding sources:
--   docs/ims-desk/packets/S25.md item 3
--   docs/ims-desk/05-security-privacy.md §3 (deletion_log outlives the firm)
--   docs/ims-desk/06-ops-runbook.md §3 (the restore drill)
--   DECISIONS.md D-047 (forward-only), D-051 (proven on the migration-probe cluster).
--
-- A backup taken before a firm/period deletion still holds the deleted rows.
-- `deletion_log` outlives the firm, but a restore from a pre-deletion dump
-- overwrites `deletion_log` too, back to its pre-deletion state — so the
-- fact of the deletion, and the deleted rows, both come back. The runbook
-- step (06 §3) saves the live `deletion_log` before restoring and, after
-- restoring, re-applies every saved row whose `deleted_at` is later than the
-- dump's timestamp. This file adds the function that re-applies one row.
--
-- Contents:
--   1. delete_period (S25 item 3): row_counts now carries the period's own
--      id, so a saved `scope='period'` row names exactly what to re-delete.
--   2. reapply_deletion(firm_id_was, scope, row_counts): service-role only,
--      hard-deletes the firm cascade (or the one period, for scope='period')
--      WITHOUT the retention window check delete_firm/purge_expired_firm
--      apply, and WITHOUT writing a second deletion_log row — the caller
--      restores the saved row itself (the runbook step, not this function).

-- ============================================================================
-- 1. delete_period: row_counts carries period_id (needed by reapply_deletion
--    below to find the exact period a saved scope='period' row names; two
--    periods in the same firm can share a tax_period across clients, so
--    tax_period alone cannot re-identify one). Everything else unchanged
--    from 0006.
-- ============================================================================

create or replace function delete_period(target_period_id uuid, confirm_tax_period text) returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  caller       uuid := auth.uid();
  caller_firm  uuid := public.auth_firm_id();
  target       public.periods%rowtype;
  caller_email text;
  counts       jsonb;
begin
  if caller is null or caller_firm is null or public.auth_role() is distinct from 'admin' then
    raise exception 'delete_period: admin only' using errcode = '42501';
  end if;

  select * into target
    from public.periods
   where id = target_period_id and firm_id = caller_firm
   for update;
  if not found then
    raise exception 'delete_period: no such period in the caller''s firm' using errcode = 'P0002';
  end if;

  if confirm_tax_period is distinct from target.tax_period then
    raise exception 'delete_period: confirmation does not match the period''s tax_period'
      using errcode = '22023';
  end if;

  select u.email into caller_email from auth.users u where u.id = caller;

  counts := jsonb_build_object(
    'period_id',      target.id,
    'documents',      (select count(*) from public.documents where period_id = target.id),
    'import_batches', (select count(*) from public.import_batches where period_id = target.id),
    'exports',        (select count(*) from public.exports where period_id = target.id)
  );

  insert into public.audit_events (
    tenant_id, subject_id, action, from_state, to_state,
    actor_kind, actor_id, actor_name, actor_email, reason, meta
  ) values (
    caller_firm, target.id, 'ims:period_deleted', target.status, 'deleted',
    'authenticated', caller, coalesce(caller_email, caller::text), caller_email,
    'confirmed tax_period ' || target.tax_period,
    counts || jsonb_build_object('client_id', target.client_id, 'tax_period', target.tax_period)
  );

  insert into public.deletion_log (firm_id_was, actor, row_counts)
  values (
    caller_firm, caller::text,
    counts || jsonb_build_object('scope', 'period', 'tax_period', target.tax_period)
  );

  delete from public.periods where id = target.id;
end;
$$;

-- ============================================================================
-- 2. reapply_deletion: the restore-drill / runbook's second step.
-- ============================================================================

-- No caller checks beyond the grant below (service_role only — this runs
-- from the ops runbook / restore script, never from a request), no
-- retention-window check (the window already elapsed, or the firm's own
-- admin already confirmed, before the ORIGINAL deletion this re-applies),
-- and no deletion_log write (the runbook step restores the saved row itself,
-- so re-running this twice by mistake never mints a second one — it would
-- just find nothing left to delete).
create function reapply_deletion(firm_id_was uuid, scope text, row_counts jsonb) returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_period_id uuid;
  v_users     uuid[];
begin
  if scope = 'period' then
    v_period_id := nullif(row_counts->>'period_id', '')::uuid;
    if v_period_id is null then
      raise exception 'reapply_deletion: row_counts has no period_id for scope=period'
        using errcode = '22023';
    end if;
    -- periods → import_batches/documents/exports/tieout_inputs all cascade
    -- (0001), the same single statement delete_period itself uses.
    delete from public.periods
     where id = v_period_id and firm_id = reapply_deletion.firm_id_was;

  elsif scope in ('firm:admin', 'firm:retention') then
    v_users := array(
      select m.user_id from public.members m where m.firm_id = reapply_deletion.firm_id_was
    );
    -- Same order as delete_firm_cascade (0005/0006) and for the same reason:
    -- audit_events has no FK to firms (kernel schema frozen) so it is never
    -- reached by the cascade below; documents must go before firms because
    -- document_versions.source_batch_id → import_batches carries no ON
    -- DELETE action, so a firms cascade that reached import_batches while a
    -- version still named it would be refused (23503).
    delete from public.audit_events where tenant_id = reapply_deletion.firm_id_was;
    delete from public.documents
     where period_id in (
       select id from public.periods where firm_id = reapply_deletion.firm_id_was
     );
    delete from public.firms where id = reapply_deletion.firm_id_was;
    delete from auth.users u
     where u.id = any (v_users)
       and not exists (select 1 from public.members m where m.user_id = u.id);

  else
    raise exception 'reapply_deletion: unknown scope %', scope using errcode = '22023';
  end if;
end;
$$;

-- ============================================================================
-- 3. Grants
-- ============================================================================

revoke all on function reapply_deletion(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function reapply_deletion(uuid, text, jsonb) to service_role;
