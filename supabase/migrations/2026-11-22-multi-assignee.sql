-- ============================================================
-- Migration: Multi-Assignee Tasks (Model B — Individual Sign-Off)
-- Run this ENTIRE script once in Supabase → SQL Editor.
-- Safe to run more than once (idempotent). Preserves 100% of existing data.
-- ============================================================

-- 1. Join table for task assignees with per-assignee completion tracking
create table if not exists public.task_assignees (
  task_id uuid not null references public.tasks(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  assigned_at timestamptz not null default now(),
  completed_at timestamptz,
  completed_by uuid references public.profiles(id) on delete set null,
  primary key (task_id, user_id)
);

create index if not exists idx_task_assignees_user_id on public.task_assignees(user_id);
create index if not exists idx_task_assignees_task_id on public.task_assignees(task_id);

-- 2. Backfill every existing single-assignee task into task_assignees (zero data loss)
insert into public.task_assignees (task_id, user_id, assigned_at, completed_at, completed_by)
select
  id as task_id,
  assigned_to as user_id,
  created_at as assigned_at,
  case when status = 'completed' then coalesce(completed_at, updated_at, now()) else null end as completed_at,
  case when status = 'completed' then coalesce(completed_by, assigned_to) else null end as completed_by
from public.tasks
where assigned_to is not null
on conflict (task_id, user_id) do nothing;

-- 3. Security-definer helper: is the signed-in user an assignee of a given task?
create or replace function public.is_task_assignee(p_task_id uuid)
returns boolean as $$
  select exists (
    select 1 from public.task_assignees
    where task_id = p_task_id and user_id = auth.uid()
  )
  or exists (
    select 1 from public.tasks
    where id = p_task_id and assigned_to = auth.uid()
  );
$$ language sql stable security definer;

-- 4. Row Level Security on task_assignees
--    Read: project members & project owner (via get_my_project_ids()).
--    Writes: server-only via service_role (enforces Owner-only multi-assign & per-user sign-off).
alter table public.task_assignees enable row level security;

drop policy if exists "task_assignees_select" on public.task_assignees;
create policy "task_assignees_select" on public.task_assignees for select
using (
  task_id in (
    select t.id from public.tasks t
    where t.project_id in (select public.get_my_project_ids())
  )
);

revoke insert, update, delete on public.task_assignees from anon, authenticated;

-- 5. Update tasks & comments RLS policies to recognize multi-assignees
--    Note: Shared tasks (2+ assignees) must be signed off via the server action
--    so Model B individual sign-off cannot be bypassed via direct client updates.
drop policy if exists "tasks_assignee_status_update" on public.tasks;
create policy "tasks_assignee_status_update" on public.tasks for update
using (
  public.is_task_assignee(id)
  and (select count(*) from public.task_assignees ta where ta.task_id = id) <= 1
)
with check (
  public.is_task_assignee(id)
  and (select count(*) from public.task_assignees ta where ta.task_id = id) <= 1
);

drop policy if exists "comments_insert" on public.comments;
create policy "comments_insert" on public.comments for insert
with check (
  user_id = auth.uid()
  and (
    public.is_task_assignee(task_id)
    or exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_owner)
  )
);

-- 6. Update sequential re-lock trigger so downstream shared tasks also reset per-assignee sign-offs
create or replace function public.relock_downstream_sequential_tasks()
returns trigger as $$
begin
  if old.status = 'completed' and new.status = 'pending' and old.is_sequential = true then
    -- Clear individual sign-offs on downstream sequential tasks first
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

    -- Revert downstream sequential tasks to pending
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

-- 7. Enable Supabase Realtime on task_assignees for live per-member sign-off updates
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'task_assignees'
  ) then
    alter publication supabase_realtime add table public.task_assignees;
  end if;
end $$;

-- 8. Reload PostgREST schema cache
notify pgrst, 'reload schema';
