-- ============================================================
-- THE WALL — Host Management, Recovery, Moderation and Retention
-- Migration 009
--
-- Additive migration:
--   - Preserves create_wall() and its return contract.
--   - Preserves participant RPCs and RLS restrictions.
--   - Adds host-only recovery and moderation RPCs.
--   - Adds a 30-day post-expiry/closure review period.
--   - Adds a cleanup function; scheduling is a separate step.
-- ============================================================

-- Harden the existing anonymous marker helper.
-- It needs extensions for gen_random_bytes().
alter function public._next_wall_marker(uuid)
  set search_path = pg_catalog, extensions;


-- ============================================================
-- 1. WALL LIFECYCLE AND RECOVERY COLUMNS
-- ============================================================
alter table public.walls
  add column if not exists closed_at timestamptz;

alter table public.walls
  add column if not exists host_recovery_key_hash text;

create unique index if not exists walls_host_recovery_key_hash_idx
  on public.walls (host_recovery_key_hash)
  where host_recovery_key_hash is not null;

create index if not exists walls_retention_lookup_idx
  on public.walls (expires_at, closed_at);


-- Legacy closed/expired Walls have no reliable historical
-- closure timestamp. Set closed_at to migration time.
-- An earlier expires_at remains authoritative and may mean that
-- some legacy Walls are already beyond their retention deadline.
update public.walls
set closed_at = now()
where status in ('closed', 'expired')
  and closed_at is null;


-- ============================================================
-- 2. RETENTION DEADLINE HELPER
--
-- Earliest terminal event + 30 days.
-- NULL means the Wall has no retention deadline yet.
-- ============================================================

create or replace function public._wall_retention_deadline(
  p_wall_id uuid
)
returns timestamptz
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  select
    case
      when w.expires_at is null
       and w.closed_at is null
      then null
      else
        least(
          coalesce(w.expires_at, 'infinity'::timestamptz),
          coalesce(w.closed_at, 'infinity'::timestamptz)
        ) + interval '30 days'
    end
  from public.walls w
  where w.id = p_wall_id;
$$;

revoke all
  on function public._wall_retention_deadline(uuid)
  from public, anon, authenticated;


-- ============================================================
-- 3. INTERNAL HOST AUTHORIZATION
--
-- Returns the Wall only if the current authenticated identity
-- is its creator and its retention deadline has not passed.
-- ============================================================

create or replace function public._assert_wall_host_access(
  p_wall_id uuid
)
returns public.walls
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_wall public.walls%rowtype;
  v_deadline timestamptz;
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;

  select *
  into v_wall
  from public.walls
  where id = p_wall_id;

  if not found then
    raise exception 'Wall not found';
  end if;

  if v_wall.creator_anonymous_id is distinct from auth.uid() then
    raise exception 'Host access denied';
  end if;

  v_deadline := public._wall_retention_deadline(p_wall_id);

  if v_deadline is not null and v_deadline <= now() then
    raise exception 'Wall retention period has ended';
  end if;

  return v_wall;
end;
$$;

revoke all
  on function public._assert_wall_host_access(uuid)
  from public, anon, authenticated;


-- ============================================================
-- 4. RECOVERY KEY ISSUANCE AND ROTATION
--
-- 32 random bytes = 256 bits of entropy.
-- Only SHA-256 hash is stored.
-- The plaintext key is returned once per issuance/rotation.
-- ============================================================

create or replace function public.rotate_wall_host_recovery_key(
  p_wall_id uuid
)
returns text
language plpgsql
security definer
set search_path = pg_catalog, public, extensions
as $$
declare
  v_wall public.walls%rowtype;
  v_key text;
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;

  select *
  into v_wall
  from public.walls
  where id = p_wall_id
  for update;

  if not found then
    raise exception 'Wall not found';
  end if;

  perform public._assert_wall_host_access(p_wall_id);

  v_key := encode(extensions.gen_random_bytes(32), 'hex');

  update public.walls
  set host_recovery_key_hash = encode(
    extensions.digest(v_key, 'sha256'),
    'hex'
  )
  where id = p_wall_id;

  return v_key;
end;
$$;

revoke all
  on function public.rotate_wall_host_recovery_key(uuid)
  from public, anon;

grant execute
  on function public.rotate_wall_host_recovery_key(uuid)
  to authenticated;


-- Issue a recovery key only when one does not already exist.
-- Use rotate_wall_host_recovery_key() to replace an existing key.

create or replace function public.issue_wall_host_recovery_key(
  p_wall_id uuid
)
returns text
language plpgsql
security definer
set search_path = pg_catalog, public, extensions
as $$
declare
  v_wall public.walls%rowtype;
  v_key text;
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;

  select *
  into v_wall
  from public.walls
  where id = p_wall_id
  for update;

  if not found then
    raise exception 'Wall not found';
  end if;

  perform public._assert_wall_host_access(p_wall_id);

  if v_wall.host_recovery_key_hash is not null then
    raise exception 'Recovery key already exists; use rotation to replace it';
  end if;

  v_key := encode(extensions.gen_random_bytes(32), 'hex');

  update public.walls
  set host_recovery_key_hash = encode(
    extensions.digest(v_key, 'sha256'),
    'hex'
  )
  where id = p_wall_id;

  return v_key;
end;
$$;

revoke all
  on function public.issue_wall_host_recovery_key(uuid)
  from public, anon;

grant execute
  on function public.issue_wall_host_recovery_key(uuid)
  to authenticated;


-- ============================================================
-- 5. RECOVER HOST ACCESS
--
-- A valid recovery key transfers creator authority to the
-- current anonymous Supabase identity.
--
-- The key remains reusable until rotated.
-- Creator membership is transferred while preserving its marker.
-- ============================================================

create or replace function public.recover_wall_host_access(
  p_recovery_key text
)
returns table (
  wall_id uuid,
  name text,
  description text,
  status text,
  expires_at timestamptz,
  closed_at timestamptz,
  retention_deadline timestamptz
)
language plpgsql
security definer
set search_path = pg_catalog, public, extensions
as $$
declare
  v_wall public.walls%rowtype;
  v_old_creator uuid;
  v_new_creator uuid;
  v_deadline timestamptz;
  v_old_member_id uuid;
  v_new_member_exists boolean;
  v_marker text;
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;

  v_new_creator := auth.uid();

  if p_recovery_key is null
     or p_recovery_key !~ '^[0-9a-fA-F]{64}$' then
    raise exception 'Recovery failed';
  end if;

  select *
  into v_wall
  from public.walls
  where host_recovery_key_hash = encode(
    extensions.digest(lower(trim(p_recovery_key)), 'sha256'),
    'hex'
  )
  for update;

  if not found then
    raise exception 'Recovery failed';
  end if;

  v_deadline := public._wall_retention_deadline(v_wall.id);

  if v_deadline is not null and v_deadline <= now() then
    raise exception 'Recovery failed';
  end if;

  v_old_creator := v_wall.creator_anonymous_id;

  if v_old_creator is distinct from v_new_creator then

    select wm.id
    into v_old_member_id
    from public.wall_members wm
    where wm.wall_id = v_wall.id
      and wm.anonymous_id = v_old_creator;

    select exists (
      select 1
      from public.wall_members wm
      where wm.wall_id = v_wall.id
        and wm.anonymous_id = v_new_creator
    )
    into v_new_member_exists;

    if v_new_member_exists then

      -- The new identity is already a member.
      -- Preserve that membership and remove the old creator membership.
      delete from public.wall_members
      where wall_id = v_wall.id
        and anonymous_id = v_old_creator;

    elsif v_old_member_id is not null then

      -- Transfer the original creator membership and marker.
      update public.wall_members
      set anonymous_id = v_new_creator
      where id = v_old_member_id;

    else

      -- Defensive recovery if the creator membership is missing.
      if (
        select count(*)
        from public.wall_members
        where wall_id = v_wall.id
      ) >= 100 then
        raise exception 'Wall is full';
      end if;

      v_marker := public._next_wall_marker(v_wall.id);

      insert into public.wall_members (
        wall_id,
        anonymous_id,
        display_marker
      )
      values (
        v_wall.id,
        v_new_creator,
        v_marker
      );

    end if;

    update public.walls
    set creator_anonymous_id = v_new_creator
    where id = v_wall.id;

  end if;

  return query
  select
    v_wall.id,
    v_wall.name,
    v_wall.description,
    v_wall.status,
    v_wall.expires_at,
    v_wall.closed_at,
    v_deadline;
end;
$$;

revoke all
  on function public.recover_wall_host_access(text)
  from public, anon;

grant execute
  on function public.recover_wall_host_access(text)
  to authenticated;


-- ============================================================
-- 6. HOST WALL OVERVIEW
-- ============================================================

create or replace function public.get_wall_host_overview(
  p_wall_id uuid
)
returns table (
  wall_id uuid,
  name text,
  description text,
  status text,
  created_at timestamptz,
  expires_at timestamptz,
  closed_at timestamptz,
  retention_deadline timestamptz
)
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_wall public.walls%rowtype;
begin
  v_wall := public._assert_wall_host_access(p_wall_id);

  return query
  select
    v_wall.id,
    v_wall.name,
    v_wall.description,
    v_wall.status,
    v_wall.created_at,
    v_wall.expires_at,
    v_wall.closed_at,
    public._wall_retention_deadline(v_wall.id);
end;
$$;

revoke all
  on function public.get_wall_host_overview(uuid)
  from public, anon;

grant execute
  on function public.get_wall_host_overview(uuid)
  to authenticated;


-- ============================================================
-- 7. HOST CONTENT RETRIEVAL
--
-- Includes active AND hidden content.
-- Does not expose anonymous_id values.
-- ============================================================

create or replace function public.get_wall_host_bricks(
  p_wall_id uuid
)
returns table (
  id uuid,
  content text,
  category text,
  created_at timestamptz,
  status text,
  wall_display_marker text,
  comment_count bigint
)
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  perform public._assert_wall_host_access(p_wall_id);

  return query
  select
    b.id,
    b.content,
    b.category,
    b.created_at,
    b.status,
    b.wall_display_marker,
    (
      select count(*)
      from public.comments c
      where c.brick_id = b.id
    )
  from public.bricks b
  where b.wall_id = p_wall_id
  order by b.created_at desc, b.id;
end;
$$;

revoke all
  on function public.get_wall_host_bricks(uuid)
  from public, anon;

grant execute
  on function public.get_wall_host_bricks(uuid)
  to authenticated;


create or replace function public.get_wall_host_comments(
  p_wall_id uuid
)
returns table (
  id uuid,
  brick_id uuid,
  content text,
  created_at timestamptz,
  status text,
  wall_display_marker text
)
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  perform public._assert_wall_host_access(p_wall_id);

  return query
  select
    c.id,
    c.brick_id,
    c.content,
    c.created_at,
    c.status,
    c.wall_display_marker
  from public.comments c
  join public.bricks b
    on b.id = c.brick_id
  where b.wall_id = p_wall_id
  order by c.created_at asc, c.id;
end;
$$;

revoke all
  on function public.get_wall_host_comments(uuid)
  from public, anon;

grant execute
  on function public.get_wall_host_comments(uuid)
  to authenticated;


-- ============================================================
-- 8. MODERATION AUDIT TABLE
-- ============================================================

create table if not exists public.wall_moderation_events (
  id uuid primary key default gen_random_uuid(),

  wall_id uuid not null
    references public.walls(id)
    on delete cascade,

  target_type text not null
    check (target_type in ('brick', 'comment')),

  target_id uuid not null,

  action text not null
    check (action in ('hidden', 'restored')),

  actor_anonymous_id uuid not null,

  created_at timestamptz not null default now()
);

create index if not exists wall_moderation_events_wall_created_idx
  on public.wall_moderation_events (wall_id, created_at desc);

alter table public.wall_moderation_events
  enable row level security;

revoke all
  on public.wall_moderation_events
  from anon, authenticated;


-- ============================================================
-- 9. HIDE / RESTORE WALL CONTENT
--
-- Only the creator can moderate content.
-- Permanent deletion is not exposed through this RPC.
-- ============================================================

create or replace function public.moderate_wall_content(
  p_wall_id uuid,
  p_target_type text,
  p_target_id uuid,
  p_action text
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_wall public.walls%rowtype;
  v_new_status text;
  v_rows integer;
  v_exists boolean;
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;

  if p_target_type is null
   or p_target_type not in ('brick', 'comment') then
    raise exception 'Invalid moderation target';
  end if;

  if p_action is null
   or p_action not in ('hide', 'restore') then
    raise exception 'Invalid moderation action';
  end if;

  -- Lock the Wall so cleanup cannot race this operation.
  select *
  into v_wall
  from public.walls
  where id = p_wall_id
  for update;

  if not found then
    raise exception 'Wall not found';
  end if;

  perform public._assert_wall_host_access(p_wall_id);

  v_new_status :=
    case
      when p_action = 'hide' then 'hidden'
      else 'active'
    end;

  if p_target_type = 'brick' then

    update public.bricks
    set status = v_new_status
    where id = p_target_id
      and wall_id = p_wall_id
      and status is distinct from v_new_status;

    get diagnostics v_rows = row_count;

    if v_rows = 0 then
      select exists (
        select 1
        from public.bricks
        where id = p_target_id
          and wall_id = p_wall_id
          and status = v_new_status
      )
      into v_exists;

      if not v_exists then
        raise exception 'Brick not found';
      end if;

      return true;
    end if;

  else

    update public.comments c
    set status = v_new_status
    from public.bricks b
    where c.id = p_target_id
      and c.brick_id = b.id
      and b.wall_id = p_wall_id
      and c.status is distinct from v_new_status;

    get diagnostics v_rows = row_count;

    if v_rows = 0 then
      select exists (
        select 1
        from public.comments c
        join public.bricks b
          on b.id = c.brick_id
        where c.id = p_target_id
          and b.wall_id = p_wall_id
          and c.status = v_new_status
      )
      into v_exists;

      if not v_exists then
        raise exception 'Comment not found';
      end if;

      return true;
    end if;

  end if;

  insert into public.wall_moderation_events (
    wall_id,
    target_type,
    target_id,
    action,
    actor_anonymous_id
  )
  values (
    p_wall_id,
    p_target_type,
    p_target_id,
    case
      when p_action = 'hide' then 'hidden'
      else 'restored'
    end,
    auth.uid()
  );

  return true;
end;
$$;

revoke all
  on function public.moderate_wall_content(uuid, text, uuid, text)
  from public, anon;

grant execute
  on function public.moderate_wall_content(uuid, text, uuid, text)
  to authenticated;


-- ============================================================
-- 10. HOST MODERATION AUDIT RETRIEVAL
-- ============================================================

create or replace function public.get_wall_moderation_events(
  p_wall_id uuid
)
returns table (
  id uuid,
  target_type text,
  target_id uuid,
  action text,
  created_at timestamptz
)
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  perform public._assert_wall_host_access(p_wall_id);

  return query
  select
    e.id,
    e.target_type,
    e.target_id,
    e.action,
    e.created_at
  from public.wall_moderation_events e
  where e.wall_id = p_wall_id
  order by e.created_at desc, e.id;
end;
$$;

revoke all
  on function public.get_wall_moderation_events(uuid)
  from public, anon;

grant execute
  on function public.get_wall_moderation_events(uuid)
  to authenticated;


-- ============================================================
-- 11. UPDATE WALL SETTINGS — PREVENT EXPIRY REVIVAL
-- ============================================================

create or replace function public.update_wall_settings(
  p_wall_id uuid,
  p_name text,
  p_description text default null,
  p_access_mode text default null,
  p_expires_at timestamptz default null
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_wall public.walls%rowtype;
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;

  select *
  into v_wall
  from public.walls
  where id = p_wall_id
  for update;

  if not found then
    raise exception 'Wall not found';
  end if;

  if v_wall.creator_anonymous_id is distinct from auth.uid() then
    raise exception 'Only the Wall creator can change settings';
  end if;

  if v_wall.status <> 'active'
     or (
       v_wall.expires_at is not null
       and v_wall.expires_at <= now()
     ) then
    raise exception 'Wall is no longer active';
  end if;

  if p_name is null
     or char_length(trim(p_name)) < 1
     or char_length(p_name) > 80 then
    raise exception 'Wall name must be between 1 and 80 characters';
  end if;

  if p_description is not null
     and char_length(p_description) > 280 then
    raise exception 'Wall description must be 280 characters or fewer';
  end if;

  if p_access_mode is not null
     and p_access_mode not in ('link', 'code') then
    raise exception 'Invalid access mode';
  end if;

  if p_access_mode is not null
     and p_access_mode <> v_wall.access_mode then
    raise exception 'Access mode cannot be changed with update_wall_settings';
  end if;

  if p_expires_at is not null
     and p_expires_at <= now() then
    raise exception 'Expiry must be in the future';
  end if;

  update public.walls
  set
    name = trim(p_name),
    description = nullif(trim(p_description), ''),
    expires_at = p_expires_at
  where id = p_wall_id;

  update public.wall_invites
  set expires_at = p_expires_at
  where wall_id = p_wall_id
    and status = 'active';

  return true;
end;
$$;

revoke all
  on function public.update_wall_settings(uuid, text, text, text, timestamptz)
  from public, anon;

grant execute
  on function public.update_wall_settings(uuid, text, text, text, timestamptz)
  to authenticated;


-- ============================================================
-- 12. CLOSE WALL — RECORD CLOSURE TIME
-- ============================================================

create or replace function public.close_wall(
  p_wall_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_wall public.walls%rowtype;
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;

  select *
  into v_wall
  from public.walls
  where id = p_wall_id
  for update;

  if not found then
    raise exception 'Wall not found';
  end if;

  if v_wall.creator_anonymous_id is distinct from auth.uid() then
    raise exception 'Only the Wall creator can close this Wall';
  end if;

  if v_wall.status <> 'active' then
    raise exception 'Wall is no longer active';
  end if;

  if v_wall.expires_at is not null
     and v_wall.expires_at <= now() then
    raise exception 'Wall has expired';
  end if;

  update public.walls
  set
    status = 'closed',
    closed_at = coalesce(closed_at, now())
  where id = p_wall_id;

  update public.wall_invites
  set
    status = 'revoked',
    revoked_at = now()
  where wall_id = p_wall_id
    and status = 'active';

  return true;
end;
$$;

revoke all
  on function public.close_wall(uuid)
  from public, anon;

grant execute
  on function public.close_wall(uuid)
  to authenticated;


-- ============================================================
-- 13. AUTOMATED RETENTION CLEANUP
--
-- Delete Walls whose earliest terminal event was at least
-- 30 days ago. Cascades remove private content and audit data.
--
-- This function is NOT scheduled by this migration.
-- Schedule only after manual testing.
-- ============================================================

create or replace function public.cleanup_expired_walls()
returns integer
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_deleted integer;
begin
  delete from public.walls w
  where (
    case
      when w.expires_at is null
       and w.closed_at is null
      then null
      else
        least(
          coalesce(w.expires_at, 'infinity'::timestamptz),
          coalesce(w.closed_at, 'infinity'::timestamptz)
        ) + interval '30 days'
    end
  ) <= now();

  get diagnostics v_deleted = row_count;

  return v_deleted;
end;
$$;

revoke all
  on function public.cleanup_expired_walls()
  from public, anon, authenticated;

-- pg_cron scheduling will be configured separately after testing.


-- ============================================================
-- END MIGRATION 009
-- ============================================================
