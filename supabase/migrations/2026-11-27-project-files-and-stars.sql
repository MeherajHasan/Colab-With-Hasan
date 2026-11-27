-- ============================================================
-- Migration: Project-Level Files & Starred Task Attachment Highlights
-- Run this ENTIRE script once in Supabase → SQL Editor.
-- Safe to run more than once (idempotent). Preserves 100% of existing data.
-- ============================================================

-- 1. Add Owner-controlled highlight/star columns to existing task_attachments
alter table public.task_attachments
  add column if not exists is_starred boolean not null default false,
  add column if not exists starred_at timestamptz,
  add column if not exists starred_by uuid references public.profiles(id) on delete set null;

create index if not exists idx_task_attachments_project_starred
  on public.task_attachments(project_id, starred_at desc)
  where is_starred = true;

-- 2. Direct project-level files attached to a project's Description / Overview
--    Reuses the existing private "task-attachments" storage bucket under
--    `${projectId}/_project/${uuid}-${safeName}` (10 MB max per file).
create table if not exists public.project_files (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  uploaded_by uuid references public.profiles(id) on delete set null,
  file_name text not null check (char_length(file_name) between 1 and 255),
  storage_path text not null unique,
  size_bytes bigint not null check (size_bytes > 0 and size_bytes <= 10485760),
  mime_type text,
  created_at timestamptz not null default now()
);

create index if not exists idx_project_files_project_created
  on public.project_files(project_id, created_at desc);

-- 3. Row Level Security on project_files
--    Read: Owner or active members of non-archived projects (via hardened get_my_project_ids()).
--    Writes: strictly server-only via service_role (enforces Owner-only uploads & deletes).
alter table public.project_files enable row level security;

drop policy if exists "project_files_select" on public.project_files;
create policy "project_files_select" on public.project_files for select
using (
  public.is_owner()
  or project_id in (select public.get_my_project_ids())
);

revoke all on public.project_files from public, anon, authenticated;
grant select on public.project_files to authenticated;
grant all on public.project_files to service_role;

-- 4. Close direct PostgREST task-deletion bypass & add trigger-level star protection:
--    All task deletions route through server action `deleteTask` (service_role), which checks
--    archived status, membership, and prevents non-owners from cascade-deleting starred attachments.
revoke delete on public.tasks from anon, authenticated;

create or replace function public.protect_starred_attachment_delete()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.is_starred = true
     and coalesce(auth.jwt() ->> 'role', '') <> 'service_role'
     and not public.is_owner() then
    raise exception 'Starred attachments can only be deleted by the Principal.';
  end if;
  return old;
end;
$$;

drop trigger if exists trg_protect_starred_attachment_delete on public.task_attachments;
create trigger trg_protect_starred_attachment_delete
  before delete on public.task_attachments
  for each row
  execute function public.protect_starred_attachment_delete();

-- 5. Align task-scoped RAG search (`match_project_chunks`) so project-level files
--    (source_type = 'attachment' and task_id is null) are also discoverable during task-scoped Lumi queries.
create or replace function public.match_project_chunks(
  p_project_id uuid,
  p_query_text text,
  p_query_embedding vector(768) default null,
  p_match_count integer default 8,
  p_task_id uuid default null
)
returns table (
  id uuid,
  project_id uuid,
  source_type text,
  source_id uuid,
  task_id uuid,
  source_label text,
  chunk_index integer,
  content text,
  score double precision
)
language sql
stable
set search_path = public, extensions
as $$
  with params as (
    select least(greatest(coalesce(p_match_count, 8), 1), 32) as lim
  ),
  allowed_project as (
    select id
    from public.projects
    where id = p_project_id
      and archived_at is null
      and coalesce(ai_enabled, true) = true
  ),
  vector_ranked as (
    select
      c.id,
      row_number() over (order by c.embedding <=> p_query_embedding) as v_rank
    from public.ai_document_chunks c
    join allowed_project ap on ap.id = c.project_id
    where (
        p_task_id is null
        or c.task_id = p_task_id
        or (c.source_type = 'attachment' and c.task_id is null)
      )
      and p_query_embedding is not null
      and c.embedding is not null
    order by c.embedding <=> p_query_embedding
    limit (select greatest(lim * 3, 24) from params)
  ),
  fts_query as (
    select websearch_to_tsquery('english', coalesce(nullif(trim(p_query_text), ''), '')) as q
  ),
  fts_ranked as (
    select
      c.id,
      row_number() over (order by ts_rank_cd(c.content_tsv, f.q) desc, c.updated_at desc) as f_rank
    from public.ai_document_chunks c
    join allowed_project ap on ap.id = c.project_id
    cross join fts_query f
    where (
        p_task_id is null
        or c.task_id = p_task_id
        or (c.source_type = 'attachment' and c.task_id is null)
      )
      and f.q is not null
      and c.content_tsv @@ f.q
    order by ts_rank_cd(c.content_tsv, f.q) desc, c.updated_at desc
    limit (select greatest(lim * 3, 24) from params)
  ),
  combined as (
    select
      coalesce(v.id, f.id) as id,
      coalesce(1.0 / (60.0 + v.v_rank), 0.0) + coalesce(1.0 / (60.0 + f.f_rank), 0.0) as rrf_score
    from vector_ranked v
    full outer join fts_ranked f on v.id = f.id
  )
  select
    c.id,
    c.project_id,
    c.source_type,
    c.source_id,
    c.task_id,
    c.source_label,
    c.chunk_index,
    c.content,
    cb.rrf_score as score
  from combined cb
  join public.ai_document_chunks c on c.id = cb.id
  order by cb.rrf_score desc, c.updated_at desc
  limit (select lim from params);
$$;

revoke all on function public.match_project_chunks(uuid, text, vector, integer, uuid) from public, anon, authenticated;
grant execute on function public.match_project_chunks(uuid, text, vector, integer, uuid) to service_role;

-- 6. Enable Supabase Realtime on project_files for instant cross-tab updates
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'project_files'
  ) then
    alter publication supabase_realtime add table public.project_files;
  end if;
end $$;

-- 7. Reload PostgREST schema cache
notify pgrst, 'reload schema';
