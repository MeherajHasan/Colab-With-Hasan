-- ============================================================
-- Migration: Allow 'transcribe' feature in ai_usage_log (Optional)
-- Run in Supabase → SQL Editor. Safe to run more than once (idempotent).
-- Note: The app already falls back cleanly to 'ask' if not applied yet.
-- ============================================================

alter table public.ai_usage_log
  drop constraint if exists ai_usage_log_feature_check;

alter table public.ai_usage_log
  add constraint ai_usage_log_feature_check
  check (feature in ('ask', 'plan', 'catchup', 'comment_bot', 'digest', 'reindex', 'transcribe'));

notify pgrst, 'reload schema';
