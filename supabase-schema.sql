-- ============================================================
-- Task Collaboration App — Complete Database Setup
-- Run this ENTIRE file in Supabase SQL Editor in one go.
-- Expected result: "Success. No rows returned."
-- ============================================================

-- ============================================================
-- 1. TABLES
-- ============================================================

-- profiles: extends auth.users with app-specific fields
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null,
  display_name text not null default '',
  is_active boolean not null default true,
  is_owner boolean not null default false,
  created_at timestamptz not null default now()
);

-- projects
create table if not exists public.projects (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  description text,
  target_venue text not null check (target_venue in ('International Conferences', 'International Journals', 'A* Conferences', 'A* Conference', 'International Conference', 'Journal')),
  overleaf_link text not null,
  status text not null default 'Ongoing' check (status in ('Ongoing', 'Submitted', 'Accepted', 'Rejected', 'Revision', 'Published')),
  published_venue_name text,
  journal_tier text check (journal_tier in ('Q1', 'Q2', 'Q3', 'Q4')),
  publication_link text,
  owner_id uuid not null references public.profiles(id),
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Migration for existing database to support new venue names:
-- alter table public.projects drop constraint if exists projects_target_venue_check;
-- alter table public.projects add constraint projects_target_venue_check check (target_venue in ('International Conferences', 'International Journals', 'A* Conferences', 'A* Conference', 'International Conference', 'Journal'));
-- update public.projects set target_venue = 'International Journals' where target_venue = 'Journal';
-- update public.projects set target_venue = 'International Conferences' where target_venue = 'International Conference';
-- update public.projects set target_venue = 'A* Conferences' where target_venue = 'A* Conference';

-- Migration for existing database:
-- alter table public.projects add column if not exists journal_tier text check (journal_tier in ('Q1', 'Q2', 'Q3', 'Q4'));

create index if not exists idx_projects_target_venue on public.projects(target_venue);
create index if not exists idx_projects_journal_tier on public.projects(journal_tier);
create index if not exists idx_projects_status on public.projects(status);

-- project_members: join table for collaborators on projects
create table if not exists public.project_members (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  added_at timestamptz not null default now(),
  unique(project_id, user_id)
);

-- tasks
create table if not exists public.tasks (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  parent_task_id uuid references public.tasks(id) on delete cascade,
  assigned_to uuid references public.profiles(id),
  created_by uuid references public.profiles(id),
  title text not null,
  description text,
  is_sequential boolean not null default false,
  order_index integer not null,
  status text not null default 'pending' check (status in ('pending', 'completed')),
  completed_at timestamptz,
  completed_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_tasks_project_id on public.tasks(project_id);
create index if not exists idx_tasks_assigned_to on public.tasks(assigned_to);
create index if not exists idx_tasks_created_by on public.tasks(created_by);
create index if not exists idx_tasks_parent_task_id on public.tasks(parent_task_id);

-- comments
create table if not exists public.comments (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references public.tasks(id) on delete cascade,
  user_id uuid not null references public.profiles(id),
  body text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_comments_task_id on public.comments(task_id);

-- otp_codes (server-only — no client access)
create table if not exists public.otp_codes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  code_hash text not null,
  purpose text not null check (purpose in ('password_reset', 'invite_setup')),
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);

-- notifications (in-app + tracks email notifications)
create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  type text not null check (type in ('task_assigned', 'task_reassigned')),
  title text not null,
  message text,
  project_id uuid references public.projects(id) on delete cascade,
  task_id uuid references public.tasks(id) on delete set null,
  read_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists idx_notifications_user_id on public.notifications(user_id);
create index if not exists idx_notifications_read_at on public.notifications(read_at);


-- ============================================================
-- 2. AUTO-UPDATE updated_at TRIGGERS
-- ============================================================

create or replace function public.handle_updated_at()
returns trigger as $$
begin
  new.updated_at = now();
  return new;
end;
$$ language plpgsql security definer;

create trigger on_projects_updated
  before update on public.projects
  for each row execute function public.handle_updated_at();

create trigger on_tasks_updated
  before update on public.tasks
  for each row execute function public.handle_updated_at();

create trigger on_comments_updated
  before update on public.comments
  for each row execute function public.handle_updated_at();


-- ============================================================
-- 3. COLUMN-LEVEL WRITE RESTRICTION ON TASKS (security-critical)
-- A collaborator (non-owner) can only update: status, completed_at, completed_by.
-- Any attempt to change title, description, assigned_to, is_sequential, order_index,
-- or parent_task_id by a non-owner is rejected.
-- ============================================================

create or replace function public.restrict_task_columns_for_non_owner()
returns trigger as $$
declare
  caller_is_owner boolean;
begin
  -- Allow service_role or operations without a user JWT (backend admin)
  if auth.jwt() ->> 'role' = 'service_role' or auth.uid() is null then
    return new;
  end if;

  select is_owner into caller_is_owner
  from public.profiles
  where id = auth.uid();

  -- If caller is the Owner, allow all changes
  if caller_is_owner = true then
    return new;
  end if;

  -- If caller is the task creator, allow updating title and description only
  if old.created_by is not null and old.created_by = auth.uid() then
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
    return new;
  end if;

  -- Non-owner and non-creator: reject changes to protected columns
  if old.title is distinct from new.title then
    raise exception 'Only the project owner or task creator can edit task titles.';
  end if;

  if old.description is distinct from new.description then
    raise exception 'Only the project owner or task creator can edit task descriptions.';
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

  return new;
end;
$$ language plpgsql security definer;

create trigger enforce_task_column_restrictions
  before update on public.tasks
  for each row execute function public.restrict_task_columns_for_non_owner();


-- ============================================================
-- 4. SEQUENTIAL RE-LOCK TRIGGER (FR17)
-- When a task's status changes from 'completed' to 'pending',
-- all downstream sequential siblings (same project_id + parent_task_id
-- with higher order_index and is_sequential = true) revert to 'pending'.
-- ============================================================

create or replace function public.relock_downstream_sequential_tasks()
returns trigger as $$
begin
  -- Only act when status changes from 'completed' back to 'pending'
  if old.status = 'completed' and new.status = 'pending' and old.is_sequential = true then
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
$$ language plpgsql security definer;

create trigger cascade_relock_sequential_tasks
  after update on public.tasks
  for each row execute function public.relock_downstream_sequential_tasks();


-- ============================================================
-- 5. SEQUENTIAL LOCK ENFORCEMENT (server-side check)
-- Prevents checking a task if a prior sequential sibling is still pending.
-- This stops bypassing the UI lock via direct API calls.
-- ============================================================

create or replace function public.enforce_sequential_lock_on_check()
returns trigger as $$
declare
  has_incomplete_predecessor boolean;
begin
  -- Only act when status is changing from 'pending' to 'completed'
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
$$ language plpgsql security definer;

create trigger enforce_sequential_lock
  before update on public.tasks
  for each row execute function public.enforce_sequential_lock_on_check();


-- ============================================================
-- 6. ROW LEVEL SECURITY — enable on every table
-- ============================================================

alter table public.profiles enable row level security;
alter table public.projects enable row level security;
alter table public.project_members enable row level security;
alter table public.tasks enable row level security;
alter table public.comments enable row level security;
alter table public.otp_codes enable row level security;
alter table public.notifications enable row level security;


-- ============================================================
-- 6a. PROFILES RLS
-- ============================================================

-- Security definer helper functions to prevent RLS recursion
create or replace function public.is_owner()
returns boolean as $$
  select coalesce(
    (select is_owner from public.profiles where id = auth.uid()),
    false
  );
$$ language sql stable security definer;

create or replace function public.get_my_project_ids()
returns setof uuid as $$
  select project_id from public.project_members where user_id = auth.uid()
  union
  select id from public.projects where owner_id = auth.uid();
$$ language sql stable security definer;

-- Everyone can read their own profile, project members they collaborate with, or if they are Owner
create policy "profiles_select" on public.profiles for select
using (
  id = auth.uid()
  or public.is_owner()
  or id in (
    select pm.user_id from public.project_members pm
    where pm.project_id in (select public.get_my_project_ids())
  )
);

-- Only Owner can insert profiles (creating new users)
create policy "profiles_owner_insert" on public.profiles for insert
with check (
  exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_owner)
);

-- Owner can update any profile; users can update their own
create policy "profiles_owner_update" on public.profiles for update
using (
  id = auth.uid()
  or exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_owner)
);


-- ============================================================
-- 6b. PROJECTS RLS
-- ============================================================

-- Owner sees all their projects; collaborators see projects they belong to
create policy "projects_select" on public.projects for select
using (
  owner_id = auth.uid()
  or id in (select project_id from public.project_members where user_id = auth.uid())
);

-- Only Owner can insert projects
create policy "projects_owner_insert" on public.projects for insert
with check (owner_id = auth.uid());

-- Only Owner can update projects
create policy "projects_owner_update" on public.projects for update
using (owner_id = auth.uid());

-- Only Owner can delete projects
create policy "projects_owner_delete" on public.projects for delete
using (owner_id = auth.uid());


-- ============================================================
-- 6c. PROJECT_MEMBERS RLS
-- ============================================================

-- Visible to anyone already on that project, or the project Owner
create policy "members_select" on public.project_members for select
using (
  user_id = auth.uid()
  or project_id in (select public.get_my_project_ids())
);

-- Only Owner can add members
create policy "members_owner_insert" on public.project_members for insert
with check (
  project_id in (select id from public.projects where owner_id = auth.uid())
);

-- Only Owner can remove members
create policy "members_owner_delete" on public.project_members for delete
using (
  project_id in (select id from public.projects where owner_id = auth.uid())
);


-- ============================================================
-- 6d. TASKS RLS
-- ============================================================

-- Visible to any project member or the project Owner
create policy "tasks_select" on public.tasks for select
using (
  project_id in (select project_id from public.project_members where user_id = auth.uid())
  or project_id in (select id from public.projects where owner_id = auth.uid())
);

-- Owner can insert tasks
create policy "tasks_owner_insert" on public.tasks for insert
with check (
  project_id in (select id from public.projects where owner_id = auth.uid())
);

-- Project members can insert tasks for themselves in their assigned projects
create policy "tasks_member_insert" on public.tasks for insert
with check (
  assigned_to = auth.uid()
  and project_id in (select project_id from public.project_members where user_id = auth.uid())
);

-- Owner can update any task
create policy "tasks_owner_update" on public.tasks for update
using (
  project_id in (select id from public.projects where owner_id = auth.uid())
);

-- Owner can delete tasks
create policy "tasks_owner_delete" on public.tasks for delete
using (
  project_id in (select id from public.projects where owner_id = auth.uid())
);

-- Collaborators may ONLY update status/completed_at/completed_by on their own assigned tasks
-- (column-level restriction is enforced by the trigger above)
create policy "tasks_assignee_status_update" on public.tasks for update
using (assigned_to = auth.uid())
with check (assigned_to = auth.uid());

-- Task creator can update their own tasks (column restriction enforced by trigger)
create policy "tasks_creator_update" on public.tasks for update
using (created_by = auth.uid())
with check (created_by = auth.uid());

-- Task creator can delete their own tasks
create policy "tasks_creator_delete" on public.tasks for delete
using (created_by = auth.uid());


-- ============================================================
-- 6e. COMMENTS RLS
-- ============================================================

-- Visible to project members
create policy "comments_select" on public.comments for select
using (
  task_id in (
    select t.id from public.tasks t
    where t.project_id in (select project_id from public.project_members where user_id = auth.uid())
       or t.project_id in (select id from public.projects where owner_id = auth.uid())
  )
);

-- Only assigned user or Owner can insert comments on a task
create policy "comments_insert" on public.comments for insert
with check (
  user_id = auth.uid()
  and (
    task_id in (select id from public.tasks where assigned_to = auth.uid())
    or exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_owner)
  )
);

-- Comment author can update their own comment
create policy "comments_update_own" on public.comments for update
using (user_id = auth.uid());

-- Comment author can delete their own comment
create policy "comments_delete_own" on public.comments for delete
using (user_id = auth.uid());


-- ============================================================
-- 6f. OTP_CODES — NO client access at all (server-only via service role)
-- ============================================================

-- No select/insert/update/delete policies for anon or authenticated.
-- The table has RLS enabled but no policies = no client access.
-- Server Actions use the service role key which bypasses RLS.

revoke all on public.otp_codes from anon, authenticated;


-- ============================================================
-- 6g. NOTIFICATIONS RLS
-- ============================================================

-- Users can only see their own notifications
create policy "notifications_select" on public.notifications for select
using (user_id = auth.uid());

-- Users can update their own notifications (marking as read)
create policy "notifications_update" on public.notifications for update
using (user_id = auth.uid());

-- Owner can insert notifications (for assignment emails)
create policy "notifications_insert_owner" on public.notifications for insert
with check (
  exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_owner)
);


-- ============================================================
-- 7. HELPER: Auto-create profile row when a new auth user is created
-- This ensures profiles table stays in sync with auth.users
-- ============================================================

create or replace function public.handle_new_user()
returns trigger as $$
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
$$ language plpgsql security definer;

-- Trigger on auth.users to auto-create profile
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();
