
-- Migration 010: Least-privilege hardening
-- Scope: The Wall application tables in public.
--
-- Removes unnecessary direct table privileges from client roles.
-- Preserves RLS policies, table ownership and RPC permissions.

begin;

-- 1. Remove all direct table privileges from anon.
revoke all privileges on table
  public.bricks,
  public.comments,
  public.reactions,
  public.reports,
  public.wall_invites,
  public.wall_members,
  public.walls
from anon;

-- 2. Reset authenticated direct table privileges.
revoke all privileges on table
  public.bricks,
  public.comments,
  public.reactions,
  public.reports,
  public.wall_invites,
  public.wall_members,
  public.walls
from authenticated;

-- 3. Restore only privileges required by direct application access.
grant select, insert
  on table public.bricks
  to authenticated;

grant select
  on table public.comments
  to authenticated;

grant insert, update, delete
  on table public.reactions
  to authenticated;

-- 4. Remove unnecessary default structural privileges
-- for future tables created by postgres in public.
alter default privileges for role postgres in schema public
  revoke references, trigger, truncate, maintain
  on tables from anon, authenticated;

commit;
