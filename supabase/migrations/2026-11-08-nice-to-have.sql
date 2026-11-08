-- "Nice to have" features (run once in Supabase → SQL Editor, before deploying this version).
-- Safe to run more than once.

-- ============================================================
-- 0. SECURITY FIX: signed-in users could edit their own profile row directly through the
--    Supabase API (including is_owner / is_active). The app only changes profiles from the
--    server with the service role, so browsers don't need UPDATE on profiles at all.
-- ============================================================
revoke insert, update, delete on public.profiles from anon, authenticated;

-- ============================================================
-- 1. Profile: affiliation + profile picture
-- ============================================================
alter table public.profiles add column if not exists affiliation text;
alter table public.profiles add column if not exists avatar_url text;

-- ============================================================
-- 2. Tasks: due date + "reminder already sent" marker
-- ============================================================
alter table public.tasks add column if not exists due_date date;
alter table public.tasks add column if not exists due_reminder_sent_at timestamptz;

-- ============================================================
-- 3. Task attachments (files live in the private "task-attachments" storage bucket)
-- ============================================================
create table if not exists public.task_attachments (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references public.tasks(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  uploaded_by uuid references public.profiles(id) on delete set null,
  file_name text not null check (char_length(file_name) between 1 and 255),
  storage_path text not null unique,
  size_bytes bigint not null check (size_bytes > 0 and size_bytes <= 10485760),
  mime_type text,
  created_at timestamptz not null default now()
);
create index if not exists task_attachments_task_idx on public.task_attachments(task_id);

alter table public.task_attachments enable row level security;
drop policy if exists "attachments_select" on public.task_attachments;
create policy "attachments_select" on public.task_attachments for select
using (project_id in (select public.get_my_project_ids()));
-- Writes only happen on the server (service role)
revoke insert, update, delete on public.task_attachments from anon, authenticated;

-- ============================================================
-- 4. Activity history per project
-- ============================================================
create table if not exists public.activity_log (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  actor_id uuid references public.profiles(id) on delete set null,
  action text not null,
  task_id uuid references public.tasks(id) on delete set null,
  summary text not null,
  created_at timestamptz not null default now()
);
create index if not exists activity_log_project_created_idx
  on public.activity_log(project_id, created_at desc);

alter table public.activity_log enable row level security;
drop policy if exists "activity_select" on public.activity_log;
create policy "activity_select" on public.activity_log for select
using (project_id in (select public.get_my_project_ids()));
revoke insert, update, delete on public.activity_log from anon, authenticated;

-- Live updates for the activity feed and attachments
do $$
begin
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'activity_log') then
    alter publication supabase_realtime add table public.activity_log;
  end if;
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'task_attachments') then
    alter publication supabase_realtime add table public.task_attachments;
  end if;
end $$;

-- ============================================================
-- 5. Notification types: add 'task_due_soon' (and 'project_added', used since earlier)
-- ============================================================
alter table public.notifications drop constraint if exists notifications_type_check;
-- NOT VALID: applies to new rows only, so any odd old row can't make this script fail
alter table public.notifications add constraint notifications_type_check
  check (type in (
    'task_assigned', 'task_reassigned', 'task_completed', 'task_reopened', 'task_updated',
    'new_comment', 'project_added', 'project_updated', 'task_due_soon'
  )) not valid;

-- ============================================================
-- 6. Storage buckets (size limits are enforced by Supabase itself)
-- ============================================================
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('avatars', 'avatars', true, 2097152, array['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

insert into storage.buckets (id, name, public, file_size_limit)
values ('task-attachments', 'task-attachments', false, 10485760)
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit;
