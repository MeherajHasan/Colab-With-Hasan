-- Live profile updates (run once in Supabase → SQL Editor).
-- When someone changes their name or profile picture, other people's open pages refresh.
-- Each user only receives changes for profiles they can see (existing profiles_select policy).
do $$
begin
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'profiles') then
    alter publication supabase_realtime add table public.profiles;
  end if;
end $$;
