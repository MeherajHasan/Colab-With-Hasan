-- ============================================================
-- Migration: Lumi AI — Hybrid RAG (pgvector + FTS), Usage Quotas,
--            Per-Project AI Privacy Toggle, and @lumi Comment Flag
-- Run this ENTIRE script once in Supabase → SQL Editor.
-- Safe to run more than once (idempotent). Preserves 100% of existing data.
-- ============================================================

-- 1. Enable pgvector extension (built into Supabase for free)
create extension if not exists vector;

-- 2. Per-project AI privacy toggle (default enabled; Owner can disable for sensitive manuscripts)
alter table public.projects
  add column if not exists ai_enabled boolean not null default true;

-- 3. Mark AI-authored replies in task comments so UI renders Lumi's avatar & badge
alter table public.comments
  add column if not exists is_ai boolean not null default false;

-- Prevent collaborators from spoofing is_ai = true or editing Lumi replies via direct PostgREST writes
drop policy if exists "comments_insert" on public.comments;
create policy "comments_insert" on public.comments for insert
with check (
  user_id = auth.uid()
  and is_ai = false
  and (
    public.is_task_assignee(task_id)
    or exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_owner)
  )
);

drop policy if exists "comments_update_own" on public.comments;
create policy "comments_update_own" on public.comments for update
using (user_id = auth.uid() and is_ai = false)
with check (user_id = auth.uid() and is_ai = false);

-- 4. Hybrid RAG chunks table (scoped strictly to project_id)
create table if not exists public.ai_document_chunks (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  source_type text not null check (source_type in ('task', 'comment', 'attachment')),
  source_id uuid not null,
  task_id uuid references public.tasks(id) on delete cascade,
  source_label text not null,
  chunk_index integer not null default 0,
  content text not null,
  content_tsv tsvector generated always as (
    to_tsvector('english', coalesce(source_label, '') || ' ' || content)
  ) stored,
  embedding vector(768),
  updated_at timestamptz not null default now(),
  unique (source_type, source_id, chunk_index)
);

create index if not exists idx_ai_chunks_project_id
  on public.ai_document_chunks(project_id);
create index if not exists idx_ai_chunks_source
  on public.ai_document_chunks(source_type, source_id);
create index if not exists idx_ai_chunks_task_id
  on public.ai_document_chunks(task_id);
create index if not exists idx_ai_chunks_tsv
  on public.ai_document_chunks using gin(content_tsv);

-- HNSW cosine index for fast semantic retrieval (nullable embeddings supported)
do $$
begin
  if not exists (
    select 1 from pg_indexes
    where schemaname = 'public' and indexname = 'idx_ai_chunks_embedding'
  ) then
    create index idx_ai_chunks_embedding
      on public.ai_document_chunks
      using hnsw (embedding vector_cosine_ops);
  end if;
exception when others then
  -- Fallback cleanly if HNSW is unavailable on an older pgvector build
  null;
end $$;

alter table public.ai_document_chunks enable row level security;

drop policy if exists "ai_chunks_select" on public.ai_document_chunks;
-- Server-only RAG table: all reads & writes happen via service_role after strict auth/membership/ai_enabled checks
revoke all on public.ai_document_chunks from public, anon, authenticated;
grant all on public.ai_document_chunks to service_role;

-- 5. Per-user daily AI usage log (protects free-tier API quotas)
create table if not exists public.ai_usage_log (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  project_id uuid references public.projects(id) on delete set null,
  feature text not null check (feature in ('ask', 'plan', 'catchup', 'comment_bot', 'digest', 'reindex')),
  provider text not null check (provider in ('gemini', 'groq', 'deterministic')),
  created_at timestamptz not null default now()
);

create index if not exists idx_ai_usage_user_created
  on public.ai_usage_log(user_id, created_at desc);

alter table public.ai_usage_log enable row level security;

drop policy if exists "ai_usage_select" on public.ai_usage_log;
create policy "ai_usage_select" on public.ai_usage_log for select
using (user_id = auth.uid() or public.is_owner());

revoke all on public.ai_usage_log from public, anon, authenticated;
grant select on public.ai_usage_log to authenticated;
grant all on public.ai_usage_log to service_role;

-- 6. Hybrid Reciprocal Rank Fusion (RRF) search RPC — strictly scoped to p_project_id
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
  vector_ranked as (
    select
      c.id,
      row_number() over (order by c.embedding <=> p_query_embedding) as v_rank
    from public.ai_document_chunks c
    where c.project_id = p_project_id
      and (p_task_id is null or c.task_id = p_task_id)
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
    cross join fts_query f
    where c.project_id = p_project_id
      and (p_task_id is null or c.task_id = p_task_id)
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

-- Server-only RPC: revoke default PUBLIC execute as well as anon/authenticated
revoke all on function public.match_project_chunks(uuid, text, vector, integer, uuid) from public, anon, authenticated;
grant execute on function public.match_project_chunks(uuid, text, vector, integer, uuid) to service_role;

-- 6b. Workspace-wide Hybrid RRF search RPC (strictly scoped to caller's authorized p_project_ids)
create or replace function public.match_workspace_chunks(
  p_project_ids uuid[],
  p_query_text text,
  p_query_embedding vector(768) default null,
  p_match_count integer default 10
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
    select least(greatest(coalesce(p_match_count, 10), 1), 32) as lim
  ),
  vector_ranked as (
    select
      c.id,
      row_number() over (order by c.embedding <=> p_query_embedding) as v_rank
    from public.ai_document_chunks c
    where c.project_id = any(p_project_ids)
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
    cross join fts_query f
    where c.project_id = any(p_project_ids)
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

revoke all on function public.match_workspace_chunks(uuid[], text, vector, integer) from public, anon, authenticated;
grant execute on function public.match_workspace_chunks(uuid[], text, vector, integer) to service_role;

-- 7. Atomic daily-digest claim table (prevents duplicate morning brief emails on concurrent cron runs)
create table if not exists public.ai_daily_digests (
  owner_id uuid not null references public.profiles(id) on delete cascade,
  digest_date date not null,
  created_at timestamptz not null default now(),
  primary key (owner_id, digest_date)
);

alter table public.ai_daily_digests enable row level security;
revoke all on public.ai_daily_digests from public, anon, authenticated;
grant all on public.ai_daily_digests to service_role;

-- 8. Reload PostgREST schema cache
notify pgrst, 'reload schema';
