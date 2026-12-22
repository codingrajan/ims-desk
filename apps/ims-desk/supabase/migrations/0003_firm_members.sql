-- SPDX-License-Identifier: Apache-2.0
-- Copyright 2026 Rajan Agarwal
-- IMS Desk — 0003: firm GSTIN, member invites, member removal.
--
-- Binding sources:
--   docs/ims-desk/packets/S12.md step 1        (only what 0001/0002 lack)
--   docs/ims-desk/04-architecture.md §4        ("Tenancy bootstrap": every later member
--                                               arrives through `invites` — token hash,
--                                               expiry, single accept — issued and revoked
--                                               admin-only under the `auth_role()` gate)
--   docs/ims-desk/05-security-privacy.md §1    (firm name/GSTIN and member invites are
--                                               admin-only), §2 (security definer, pinned
--                                               search_path, schema-qualified bodies)
--   DECISIONS.md D-043, D-047 (forward-only), D-051 (proven by
--   supabase/tests/members.test.sql on the migration-probe cluster).
--
-- Already in 0001 and NOT restated here: `auth_firm_id()`, `auth_role()`,
-- `create_firm(firm_name)`, the `invites` table and its admin-only policies.
--
-- `create_firm(name, gstin)` (S12 packet) is carried as `create_firm(firm_name)`
-- (0001, unchanged) + `set_firm_gstin(firm_gstin)` below. A two-argument
-- overload would make every one-argument call ambiguous in Postgres and would
-- collide with the one-argument form in the generated types; the migration
-- probe also stands over `create_firm(text)` by exact signature. GSTIN is a
-- firm setting (05 §1), so it gets its own admin-only setter.
--
-- Errors: 42501 no caller / no firm / not admin / invite not for this caller /
-- caller already in a firm; P0002 no such member or invite; 22023 bad input or
-- an expired / already-used invite; 23514 the change would leave the firm with
-- no admin.

-- ============================================================================
-- 1. Firm GSTIN
-- ============================================================================

-- Format only (15 chars: state code, PAN, entity, 'Z', check). The checksum is
-- the engine's (src/engine/gstin.ts); the database refuses the shapes that
-- can never be a GSTIN.
alter table firms add column gstin text
  check (gstin is null or gstin ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$');

create function set_firm_gstin(firm_gstin text) returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  caller_firm uuid := public.auth_firm_id();
begin
  if caller_firm is null or public.auth_role() is distinct from 'admin' then
    raise exception 'set_firm_gstin: admin only' using errcode = '42501';
  end if;
  update public.firms
     set gstin = nullif(upper(btrim(firm_gstin)), '')
   where id = caller_firm;
end;
$$;

-- ============================================================================
-- 2. Every firm keeps an admin
--
-- A firm with no admin can never invite, remove, bill or delete again. The
-- RPCs below check this, but 0001 also grants admins direct UPDATE/DELETE on
-- `members`, so the invariant lives on the table: any delete, demotion or
-- move of a firm's last admin is refused. The one exception is the firm
-- itself going away (the 05 §3 cascade): when the parent row is already
-- deleted, the cascade proceeds.
-- ============================================================================

create function members_keep_an_admin() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if old.role <> 'admin' then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  if tg_op = 'UPDATE' and new.role = 'admin' and new.firm_id = old.firm_id then
    return new;
  end if;
  -- Serialise concurrent removals of the firm's admins on the firm row; a
  -- firm that no longer exists is being cascaded away.
  perform 1 from public.firms where id = old.firm_id for update;
  if not found then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  if not exists (
    select 1 from public.members m
     where m.firm_id = old.firm_id and m.role = 'admin' and m.user_id <> old.user_id
  ) then
    raise exception 'members: a firm must keep at least one admin' using errcode = '23514';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

create trigger members_keep_an_admin
  before update or delete on members
  for each row execute function members_keep_an_admin();

-- ============================================================================
-- 3. Member RPCs
-- ============================================================================

-- The caller's firm roster with each member's email (auth.users is not
-- readable by the API roles). Any member may read it: the members table's own
-- select policy already shows the roster to every member of the firm.
create function list_members() returns table (user_id uuid, email text, role text)
language sql security definer stable
set search_path = ''
as $$
  select m.user_id, u.email, m.role
    from public.members m
    join auth.users u on u.id = m.user_id
   where m.firm_id = public.auth_firm_id()
   order by m.role, u.email
$$;

-- Admin-only. Returns the raw token once; only its sha256 is stored. Nothing
-- is sent from here — the admin hands the link over (05 §1; D-052: no mail
-- rail is active). A pending invite to the same email is replaced.
create function invite_member(invite_email text, invite_role text) returns text
language plpgsql security definer
set search_path = ''
as $$
declare
  caller_firm uuid := public.auth_firm_id();
  norm_email  text := lower(btrim(invite_email));
  token       text;
begin
  if caller_firm is null or public.auth_role() is distinct from 'admin' then
    raise exception 'invite_member: admin only' using errcode = '42501';
  end if;
  if invite_role is null or invite_role not in ('admin', 'staff') then
    raise exception 'invite_member: role must be admin or staff' using errcode = '22023';
  end if;
  if norm_email is null or norm_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'invite_member: a valid email is required' using errcode = '22023';
  end if;
  if exists (
    select 1 from public.members m join auth.users u on u.id = m.user_id
     where m.firm_id = caller_firm and lower(u.email) = norm_email
  ) then
    raise exception 'invite_member: already a member of this firm' using errcode = '23505';
  end if;

  delete from public.invites
   where firm_id = caller_firm and lower(email) = norm_email and accepted_at is null;

  token := encode(extensions.gen_random_bytes(24), 'hex');
  insert into public.invites (firm_id, email, role, token_hash, expires_at)
  values (caller_firm, norm_email, invite_role,
          encode(extensions.digest(token, 'sha256'), 'hex'), now() + interval '7 days');
  return token;
end;
$$;

-- Single accept, unexpired, by the user the invite names, who must not
-- already belong to a firm (one user = one firm: members.user_id is the
-- primary key). Returns the firm joined.
create function accept_invite(invite_token text) returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  caller       uuid := auth.uid();
  caller_email text;
  inv          public.invites%rowtype;
begin
  if caller is null then
    raise exception 'accept_invite: no authenticated caller' using errcode = '42501';
  end if;

  select * into inv
    from public.invites
   where token_hash = encode(extensions.digest(coalesce(invite_token, ''), 'sha256'), 'hex')
   for update;
  if not found then
    raise exception 'accept_invite: no such invite' using errcode = 'P0002';
  end if;
  if inv.accepted_at is not null then
    raise exception 'accept_invite: invite already used' using errcode = '22023';
  end if;
  if inv.expires_at <= now() then
    raise exception 'accept_invite: invite expired' using errcode = '22023';
  end if;

  select u.email into caller_email from auth.users u where u.id = caller;
  if caller_email is null or lower(caller_email) <> lower(inv.email) then
    raise exception 'accept_invite: invite is for a different email' using errcode = '42501';
  end if;
  if exists (select 1 from public.members where user_id = caller) then
    raise exception 'accept_invite: caller already belongs to a firm' using errcode = '42501';
  end if;

  insert into public.members (user_id, firm_id, role) values (caller, inv.firm_id, inv.role);
  update public.invites set accepted_at = now() where id = inv.id;
  return inv.firm_id;
end;
$$;

-- Admin-only, same firm. The last admin cannot be removed (also enforced by
-- the members_keep_an_admin trigger for direct deletes).
create function remove_member(target_user uuid) returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  caller_firm uuid := public.auth_firm_id();
  target      public.members%rowtype;
begin
  if caller_firm is null or public.auth_role() is distinct from 'admin' then
    raise exception 'remove_member: admin only' using errcode = '42501';
  end if;

  select * into target
    from public.members
   where user_id = target_user and firm_id = caller_firm;
  if not found then
    raise exception 'remove_member: no such member in the caller''s firm' using errcode = 'P0002';
  end if;
  if target.role = 'admin' and not exists (
    select 1 from public.members
     where firm_id = caller_firm and role = 'admin' and user_id <> target_user
  ) then
    raise exception 'remove_member: the last admin cannot be removed' using errcode = '23514';
  end if;

  delete from public.members where user_id = target_user and firm_id = caller_firm;
end;
$$;

-- ============================================================================
-- 4. Grants: `authenticated` EXECUTE only on the callable RPCs; the trigger
-- function is callable by nobody (a trigger fires without EXECUTE).
-- ============================================================================

revoke all on function set_firm_gstin(text) from public, anon;
grant execute on function set_firm_gstin(text) to authenticated;
revoke all on function list_members() from public, anon;
grant execute on function list_members() to authenticated;
revoke all on function invite_member(text, text) from public, anon;
grant execute on function invite_member(text, text) to authenticated;
revoke all on function accept_invite(text) from public, anon;
grant execute on function accept_invite(text) to authenticated;
revoke all on function remove_member(uuid) from public, anon;
grant execute on function remove_member(uuid) to authenticated;
revoke all on function members_keep_an_admin() from public, anon, authenticated;
