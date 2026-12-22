-- SPDX-License-Identifier: Apache-2.0
-- Copyright 2026 Rajan Agarwal
-- IMS Desk — 0002: the kernel transition RPC.
--
-- Binding sources:
--   docs/shared/kernel-approvals.md §3        (ims-desk override of the base machine)
--   docs/ims-desk/04-architecture.md §4       ("documents.state transitions only via
--                                              apply_action(doc_id, action, reason)")
--   docs/ims-desk/05-security-privacy.md §2   (security definer, pinned search_path,
--                                              tenancy re-checked inside the body)
--   DECISIONS.md D-031, D-043, D-047 (forward-only from here: this is the first
--   numbered migration after 0001), D-051 (proven by supabase/tests/*.sql on the
--   migration-probe cluster).
--
-- The gates are the ones src/kernel/machine.ts applies client-side, restated
-- here because the server must not trust the client:
--   - accept | reject | pend only; `deem` is the system clock's, not a caller's;
--   - accepted / rejected / deemed are decided: terminal for this version
--     (reopening is a new version, D-031 — ingest's job, not this function's);
--   - pending --pend--> is refused;
--   - excluded rows (excluded_rcm / excluded_import / excluded_isd) are not
--     actionable;
--   - reject and pend need a non-blank reason;
--   - a credit note may be pending for one tax period: a pend is refused when
--     any document in its `carried_from` chain was already pended.
-- Not here: the D-043 "in-IMS-unfiled is never bulk-accepted" gate. This
-- function acts on one row and cannot know it is part of a bulk selection;
-- the machine enforces it where the selection exists.
--
-- Errors: 42501 no caller / no firm; P0002 no such document in the caller's
-- firm (the same answer for another firm's id as for a missing one); 22023
-- bad action or missing reason; 55000 a gate refused the transition.

create function apply_action(doc_id uuid, action text, reason text) returns text
language plpgsql security definer
-- Pinned empty, every object schema-qualified (05 §2; the rule 0001 applies
-- to every security-definer function).
set search_path = ''
as $$
declare
  v_caller      uuid := auth.uid();
  v_firm        uuid := public.auth_firm_id();
  v_doc         public.documents%rowtype;
  v_to          text;
  v_audit       text;
  v_reason      text := nullif(btrim(reason), '');
  v_email       text;
  v_prior_pends integer;
begin
  if v_caller is null or v_firm is null then
    raise exception 'apply_action: no authenticated member' using errcode = '42501';
  end if;

  -- Tenancy inside the body (05 §2): the document's period must resolve to
  -- the caller's firm. Row-locked so two concurrent actions serialise.
  select d.* into v_doc
    from public.documents d
    join public.periods p on p.id = d.period_id
   where d.id = doc_id and p.firm_id = v_firm
   for update of d;
  if not found then
    raise exception 'apply_action: no such document in the caller''s firm' using errcode = 'P0002';
  end if;

  case action
    when 'accept' then v_to := 'accepted'; v_audit := 'approve';
    when 'reject' then v_to := 'rejected'; v_audit := 'reject';
    when 'pend'   then v_to := 'pending';  v_audit := 'return';
    else
      raise exception 'apply_action: unknown action %', action using errcode = '22023';
  end case;

  if v_doc.state in ('accepted', 'rejected', 'deemed') then
    raise exception 'apply_action: this version is already %; only a new version reopens it',
      v_doc.state using errcode = '55000';
  end if;
  if v_doc.state = 'pending' and action = 'pend' then
    raise exception 'apply_action: already pending' using errcode = '55000';
  end if;
  if v_doc.classification like 'excluded\_%' then
    raise exception 'apply_action: excluded rows (%) are not actionable',
      v_doc.classification using errcode = '55000';
  end if;
  if action in ('reject', 'pend') and v_reason is null then
    raise exception 'apply_action: a reason is required to %', action using errcode = '22023';
  end if;

  if action = 'pend' and v_doc.doc_type = 'credit_note' then
    with recursive chain (id) as (
      select v_doc.carried_from where v_doc.carried_from is not null
      union
      select d.carried_from
        from public.documents d
        join chain c on c.id = d.id
       where d.carried_from is not null
    )
    select count(*) into v_prior_pends
      from chain c
     where exists (select 1 from public.documents d where d.id = c.id and d.state = 'pending')
        or exists (select 1 from public.audit_events e
                    where e.subject_id = c.id and e.to_state = 'pending');
    if v_prior_pends >= 1 then
      raise exception 'apply_action: a credit note may be kept pending for one tax period only'
        using errcode = '55000';
    end if;
  end if;

  select u.email into v_email from auth.users u where u.id = v_caller;

  update public.documents
     set state = v_to,
         state_meta = v_doc.state_meta
                      || jsonb_build_object('version_id', v_doc.current_version_id),
         updated_at = now()
   where id = v_doc.id;

  -- Same transaction as the state change; seq and both hashes are the
  -- seal trigger's (0001), never this function's.
  insert into public.audit_events (
    tenant_id, subject_id, version_id, action, from_state, to_state,
    actor_kind, actor_id, actor_name, actor_email, reason
  ) values (
    v_firm, v_doc.id, v_doc.current_version_id, v_audit, v_doc.state, v_to,
    'authenticated', v_caller, coalesce(v_email, v_caller::text), v_email, v_reason
  );

  return v_to;
end;
$$;

revoke all on function apply_action(uuid, text, text) from public, anon;
grant execute on function apply_action(uuid, text, text) to authenticated;

-- documents.state has no direct client write path: 0001 grants no UPDATE on
-- documents at all; restated here as a revoke so the property does not rest
-- on an omission in another file.
revoke insert, update, delete on documents from anon, authenticated;

-- audit_events is append-only for every API role (kernel §4). 0001 revokes
-- UPDATE/DELETE from PUBLIC and grants the client roles nothing, but
-- Supabase's shipped default privileges grant ALL on new tables to
-- service_role, which would leave the cron/webhook role able to rewrite or
-- empty the log. Inserting stays open to it (the deemed clock writes events).
revoke update, delete, truncate on audit_events from anon, authenticated, service_role;
