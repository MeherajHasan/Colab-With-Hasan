-- ============================================================
-- Migration: Project Meetings (Permanent Google Meet Link +
--            Scheduled Meetings + 1-Day-Before Email Reminders)
-- Run this ENTIRE script once in Supabase → SQL Editor.
-- Safe to run more than once (idempotent). Preserves 100% of existing data.
-- ============================================================

-- 1. Permanent (yet Owner-modifiable) Google Meet link per project
alter table public.projects
  add column if not exists meeting_link text;

-- 2. Scheduled meetings per project (status is derived dynamically from starts_at + duration_minutes)
create table if not exists public.project_meetings (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  topic text not null check (char_length(trim(topic)) between 1 and 200),
  notes text check (notes is null or char_length(notes) <= 1000),
  starts_at timestamptz not null,
  duration_minutes integer not null default 60 check (duration_minutes between 5 and 720),
  reminder_sent_at timestamptz,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_project_meetings_project_start
  on public.project_meetings(project_id, starts_at desc);

create index if not exists idx_project_meetings_pending_reminder
  on public.project_meetings(starts_at)
  where reminder_sent_at is null;

-- 3. Row Level Security on project_meetings
--    Read: project members & project owner (via get_my_project_ids()).
--    Writes: strictly server-only via service_role (enforces Owner-only scheduling & link validation).
alter table public.project_meetings enable row level security;

drop policy if exists "project_meetings_select" on public.project_meetings;
create policy "project_meetings_select" on public.project_meetings for select
using (project_id in (select public.get_my_project_ids()));

revoke all on public.project_meetings from public, anon, authenticated;
grant select on public.project_meetings to authenticated;
grant all on public.project_meetings to service_role;

-- 4. Allow meeting notification types cleanly (NOT VALID preserves any older rows)
alter table public.notifications drop constraint if exists notifications_type_check;
alter table public.notifications add constraint notifications_type_check
  check (type in (
    'task_assigned', 'task_reassigned', 'task_completed', 'task_reopened', 'task_updated',
    'new_comment', 'project_added', 'project_updated', 'task_due_soon',
    'meeting_scheduled', 'meeting_reminder', 'meeting_updated'
  )) not valid;

-- 5. Enable Supabase Realtime on project_meetings for live updates across collaborators
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'project_meetings'
  ) then
    alter publication supabase_realtime add table public.project_meetings;
  end if;
end $$;

-- 6. Reload PostgREST schema cache
notify pgrst, 'reload schema';
