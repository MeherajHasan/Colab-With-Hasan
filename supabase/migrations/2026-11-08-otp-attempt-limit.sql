-- OTP brute-force protection (run once in Supabase → SQL Editor).
-- A 6-digit code stops working after 5 wrong guesses; the user then requests a new one.

alter table public.otp_codes
  add column if not exists failed_attempts integer not null default 0;

-- Checks a code and records the attempt in one step. The user's active codes are
-- locked first, so many guesses sent at the same time are handled one after another
-- and can't slip past the limit.
-- Returns true (and marks the code used) when the code is right, false otherwise.
create or replace function public.consume_otp(
  p_user_id uuid,
  p_code_hash text,
  p_max_attempts integer default 5
)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_id uuid;
begin
  perform 1
    from public.otp_codes
   where user_id = p_user_id and used_at is null and expires_at > now()
   for update;

  select id into v_id
    from public.otp_codes
   where user_id = p_user_id
     and code_hash = p_code_hash
     and used_at is null
     and expires_at > now()
   order by created_at desc
   limit 1;

  if v_id is not null then
    update public.otp_codes set used_at = now() where id = v_id;
    return true;
  end if;

  update public.otp_codes
     set failed_attempts = failed_attempts + 1,
         used_at = case when failed_attempts + 1 >= p_max_attempts then now() else used_at end
   where user_id = p_user_id and used_at is null and expires_at > now();

  return false;
end;
$$;

-- Only the server (service role) may call it.
revoke all on function public.consume_otp(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.consume_otp(uuid, text, integer) to service_role;
