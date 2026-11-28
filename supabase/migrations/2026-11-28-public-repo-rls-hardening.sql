-- ============================================================
-- Migration: Public-Repository RLS & Trigger Security Hardening
-- Run this ENTIRE script once in Supabase → SQL Editor.
-- Safe to run more than once (idempotent). Preserves 100% of existing data.
--
-- Why:
--   1. All application writes to profiles, projects, project_members, tasks,
--      comments, and notifications go through authenticated Next.js Server
--      Actions using the service_role key (browser clients only use SELECT
--      for Realtime subscriptions and read-only comment loading).
--      Revoking direct anon/authenticated write privileges closes every
--      direct PostgREST privilege-escalation and trigger-bypass vector.
--   2. Hardens underlying RLS policies and restrict_task_columns_for_non_owner
--      as defense-in-depth, and pins SET search_path = '' on all
--      SECURITY DEFINER functions.
-- ============================================================

-- 1. Revoke direct browser write privileges (SELECT + RLS preserved for Realtime)
revoke insert, update, delete on public.profiles from anon, authenticated;
revoke insert, update, delete on public.projects from anon, authenticated;
revoke insert, update, delete on public.project_members from anon, authenticated;
revoke insert, update, delete on public.tasks from anon, authenticated;
revoke insert, update, delete on public.comments from anon, authenticated;
revoke insert, update, delete on public.notifications from anon, authenticated;

-- 2. Drop legacy browser-write policies (defense-in-depth alongside REVOKE)
drop policy if exists "profiles_owner_insert" on public.profiles;
drop policy if exists "profiles_owner_update" on public.profiles;
drop policy if exists "projects_owner_insert" on public.projects;
drop policy if exists "projects_owner_update" on public.projects;
drop policy if exists "projects_owner_delete" on public.projects;
drop policy if exists "members_owner_insert" on public.project_members;
drop policy if exists "members_owner_delete" on public.project_members;
drop policy if exists "tasks_owner_insert" on public.tasks;
drop policy if exists "tasks_member_insert" on public.tasks;
drop policy if exists "tasks_owner_update" on public.tasks;
drop policy if exists "tasks_owner_delete" on public.tasks;
drop policy if exists "tasks_assignee_status_update" on public.tasks;
drop policy if exists "tasks_creator_update" on public.tasks;
drop policy if exists "tasks_creator_delete" on public.tasks;
drop policy if exists "comments_insert" on public.comments;
drop policy if exists "comments_update_own" on public.comments;
drop policy if exists "comments_delete_own" on public.comments;
drop policy if exists "notifications_update" on public.notifications;
drop policy if exists "notifications_insert_owner" on public.notifications;

-- 3. Harden SECURITY DEFINER trigger functions with SET search_path = ''
--    and guard created_by / due_date / due_reminder_sent_at on tasks.
create or replace function public.handle_updated_at()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create or replace function public.restrict_task_columns_for_non_owner()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller_is_owner boolean;
begin
  if auth.jwt() ->> 'role' = 'service_role' or auth.uid() is null then
    return new;
  end if;

  select is_owner into caller_is_owner
  from public.profiles
  where id = auth.uid() and is_active = true;

  if caller_is_owner = true then
    return new;
  end if;

  if old.created_by is distinct from new.created_by then
    raise exception 'Task creator cannot be changed.';
  end if;
  if old.assigned_to is distinct from new.assigned_to then
    raise exception 'Only the project owner can reassign tasks.';
  end if;
  if old.is_sequential is distinct from new.is_sequential then
    raise exception 'Only the project owner can change the sequential setting.';
  end if;
  if old.order_index is distinct from new.order_index then
    raise exception 'Only the project owner can reorder tasks.';
  end if;
  if old.parent_task_id is distinct from new.parent_task_id then
    raise exception 'Only the project owner can change task hierarchy.';
  end if;
  if old.project_id is distinct from new.project_id then
    raise exception 'Only the project owner can move tasks between projects.';
  end if;
  if old.due_reminder_sent_at is distinct from new.due_reminder_sent_at then
    raise exception 'Only the server can modify reminder timestamps.';
  end if;

  if old.created_by is not null and old.created_by = auth.uid() then
    return new;
  end if;

  if old.title is distinct from new.title then
    raise exception 'Only the project owner or task creator can edit task titles.';
  end if;
  if old.description is distinct from new.description then
    raise exception 'Only the project owner or task creator can edit task descriptions.';
  end if;
  if old.due_date is distinct from new.due_date then
    raise exception 'Only the project owner or task creator can change due dates.';
  end if;

  return new;
end;
$$;

create or replace function public.relock_downstream_sequential_tasks()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.status = 'completed' and new.status = 'pending' and old.is_sequential = true then
    -- Clear individual sign-offs on downstream shared sequential tasks first
    if to_regclass('public.task_assignees') is not null then
      update public.task_assignees
      set
        completed_at = null,
        completed_by = null
      where task_id in (
        select id from public.tasks
        where project_id = new.project_id
          and parent_task_id is not distinct from new.parent_task_id
          and is_sequential = true
          and order_index > new.order_index
      );
    end if;

    update public.tasks
    set
      status = 'pending',
      completed_at = null,
      completed_by = null
    where project_id = new.project_id
      and parent_task_id is not distinct from new.parent_task_id
      and is_sequential = true
      and order_index > new.order_index
      and status = 'completed';
  end if;

  return new;
end;
$$;

create or replace function public.enforce_sequential_lock_on_check()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  has_incomplete_predecessor boolean;
begin
  if old.status = 'pending' and new.status = 'completed' and new.is_sequential = true then
    select exists(
      select 1
      from public.tasks
      where project_id = new.project_id
        and parent_task_id is not distinct from new.parent_task_id
        and is_sequential = true
        and order_index < new.order_index
        and status = 'pending'
    ) into has_incomplete_predecessor;

    if has_incomplete_predecessor then
      raise exception 'Cannot complete this task: a prior sequential task is still pending.';
    end if;
  end if;

  return new;
end;
$$;

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, email, display_name)
  values (
    new.id,
    new.email,
    coalesce(new.raw_user_meta_data->>'display_name', split_part(new.email, '@', 1))
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

-- 4. Reload PostgREST schema cache
notify pgrst, 'reload schema';
