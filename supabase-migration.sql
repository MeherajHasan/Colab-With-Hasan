-- ============================================================
-- Migration: Add missing columns to live database
-- Run this in Supabase SQL Editor
-- ============================================================

-- 1. Add created_by column to tasks (if not already present)
alter table public.tasks
  add column if not exists created_by uuid references public.profiles(id);

create index if not exists idx_tasks_created_by on public.tasks(created_by);

-- 2. Add parent_comment_id column to comments (for threaded replies)
alter table public.comments
  add column if not exists parent_comment_id uuid references public.comments(id) on delete cascade;

create index if not exists idx_comments_parent_comment_id on public.comments(parent_comment_id);

-- 3. Add tasks_member_insert RLS policy (allows members to create tasks for themselves)
drop policy if exists "tasks_member_insert" on public.tasks;

create policy "tasks_member_insert" on public.tasks for insert
with check (
  assigned_to = auth.uid()
  and project_id in (select project_id from public.project_members where user_id = auth.uid())
);

-- 4. Add tasks_creator_update policy (task creator can edit their own tasks)
drop policy if exists "tasks_creator_update" on public.tasks;

create policy "tasks_creator_update" on public.tasks for update
using (created_by = auth.uid())
with check (created_by = auth.uid());

-- 5. Add tasks_creator_delete policy (task creator can delete their own tasks)
drop policy if exists "tasks_creator_delete" on public.tasks;

create policy "tasks_creator_delete" on public.tasks for delete
using (created_by = auth.uid());

-- 6. Update the column restriction trigger to allow task creator to edit title/description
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

-- 7. Update notification type constraint to include all notification types used by the app
-- First drop the old constraint
alter table public.notifications
  drop constraint if exists notifications_type_check;

-- Delete any rows with types not in the new allowed list
-- (these were previously blocked by old constraint or inserted via service_role)
delete from public.notifications
where type not in (
  'task_assigned',
  'task_reassigned',
  'task_completed',
  'task_reopened',
  'task_updated',
  'new_comment',
  'project_updated'
);

-- Now safely add the new constraint (all existing rows are valid)
alter table public.notifications
  add constraint notifications_type_check
  check (type in (
    'task_assigned',
    'task_reassigned',
    'task_completed',
    'task_reopened',
    'task_updated',
    'new_comment',
    'project_updated'
  ));

-- 8. Reload PostgREST schema cache so it picks up the new columns
notify pgrst, 'reload schema';
