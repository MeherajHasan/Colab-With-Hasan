-- ============================================================
-- Migration: Multi-Select AI/ML Research Domains on Projects
-- Run this ENTIRE script once in Supabase → SQL Editor.
-- Safe to run more than once (idempotent). Preserves 100% of existing data.
-- ============================================================

-- 1. Add domains column (text array) + GIN index for fast containment queries
alter table public.projects
  add column if not exists domains text[] not null default '{}';

create index if not exists idx_projects_domains
  on public.projects using gin (domains);

-- 2. Reload PostgREST schema cache
notify pgrst, 'reload schema';
