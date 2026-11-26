-- ============================================================
-- Migration: Cross-Project Privacy & RLS Isolation Hardening
-- Run this ENTIRE script once in Supabase → SQL Editor.
-- Safe to run more than once (idempotent). Preserves 100% of existing data.
-- ============================================================

-- 1. Harden SECURITY DEFINER RLS helper functions:
--    - Pin search_path = '' (schema-qualified queries)
--    - Require active profile (`is_active = true`) so deactivated accounts lose RLS access immediately
--    - Exclude archived projects (`archived_at is not null`) from collaborator `get_my_project_ids()`
create or replace function public.is_owner()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select p.is_owner and p.is_active from public.profiles p where p.id = auth.uid()),
    false
  );
$$;

create or replace function public.get_my_project_ids()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select pm.project_id
  from public.project_members pm
  join public.projects pr on pr.id = pm.project_id
  join public.profiles u on u.id = auth.uid()
  where pm.user_id = auth.uid()
    and u.is_active = true
    and pr.archived_at is null
  union
  select pr.id
  from public.projects pr
  join public.profiles u on u.id = auth.uid()
  where pr.owner_id = auth.uid()
    and u.is_active = true;
$$;

create or replace function public.is_task_assignee(p_task_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.profiles u
    where u.id = auth.uid() and u.is_active = true
  )
  and (
    exists (
      select 1 from public.task_assignees ta
      where ta.task_id = p_task_id and ta.user_id = auth.uid()
    )
    or exists (
      select 1 from public.tasks t
      where t.id = p_task_id and t.assigned_to = auth.uid()
    )
  );
$$;

-- 2. Align core SELECT policies with hardened get_my_project_ids() so collaborators
--    and deactivated accounts cannot read unassigned or archived projects directly via PostgREST.
drop policy if exists "projects_select" on public.projects;
create policy "projects_select" on public.projects for select
using (
  public.is_owner()
  or id in (select public.get_my_project_ids())
);

drop policy if exists "tasks_select" on public.tasks;
create policy "tasks_select" on public.tasks for select
using (
  public.is_owner()
  or project_id in (select public.get_my_project_ids())
);

drop policy if exists "comments_select" on public.comments;
create policy "comments_select" on public.comments for select
using (
  public.is_owner()
  or exists (
    select 1 from public.tasks t
    where t.id = comments.task_id
      and t.project_id in (select public.get_my_project_ids())
  )
);

-- 3. Tighten post-removal task & comment write policies so removed collaborators
--    cannot insert, update, or delete tasks/comments inside projects they no longer belong to.
drop policy if exists "tasks_assignee_status_update" on public.tasks;
create policy "tasks_assignee_status_update" on public.tasks for update
using (
  public.is_task_assignee(id)
  and project_id in (select public.get_my_project_ids())
  and (select count(*) from public.task_assignees ta where ta.task_id = id) <= 1
)
with check (
  public.is_task_assignee(id)
  and project_id in (select public.get_my_project_ids())
  and (select count(*) from public.task_assignees ta where ta.task_id = id) <= 1
);

drop policy if exists "comments_insert" on public.comments;
create policy "comments_insert" on public.comments for insert
with check (
  user_id = auth.uid()
  and coalesce(is_ai, false) = false
  and exists (
    select 1 from public.tasks t
    where t.id = comments.task_id
      and t.project_id in (select public.get_my_project_ids())
  )
  and (
    public.is_owner()
    or public.is_task_assignee(task_id)
  )
);

drop policy if exists "tasks_creator_update" on public.tasks;
create policy "tasks_creator_update" on public.tasks for update
using (
  created_by = auth.uid()
  and project_id in (select public.get_my_project_ids())
);

drop policy if exists "tasks_creator_delete" on public.tasks;
create policy "tasks_creator_delete" on public.tasks for delete
using (
  created_by = auth.uid()
  and project_id in (select public.get_my_project_ids())
);

drop policy if exists "comments_update_own" on public.comments;
create policy "comments_update_own" on public.comments for update
using (
  user_id = auth.uid()
  and coalesce(is_ai, false) = false
  and exists (
    select 1 from public.tasks t
    where t.id = comments.task_id
      and t.project_id in (select public.get_my_project_ids())
  )
);

drop policy if exists "comments_delete_own" on public.comments;
create policy "comments_delete_own" on public.comments for delete
using (
  user_id = auth.uid()
  and exists (
    select 1 from public.tasks t
    where t.id = comments.task_id
      and t.project_id in (select public.get_my_project_ids())
  )
);

-- 4. Defense-in-depth inside hybrid RAG RPCs: enforce p.archived_at is null and p.ai_enabled = true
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
    where (p_task_id is null or c.task_id = p_task_id)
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
    where (p_task_id is null or c.task_id = p_task_id)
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
  allowed_projects as (
    select id
    from public.projects
    where id = any(p_project_ids)
      and archived_at is null
      and coalesce(ai_enabled, true) = true
  ),
  vector_ranked as (
    select
      c.id,
      row_number() over (order by c.embedding <=> p_query_embedding) as v_rank
    from public.ai_document_chunks c
    join allowed_projects ap on ap.id = c.project_id
    where p_query_embedding is not null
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
    join allowed_projects ap on ap.id = c.project_id
    cross join fts_query f
    where f.q is not null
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

-- 5. Reload PostgREST schema cache
notify pgrst, 'reload schema';
