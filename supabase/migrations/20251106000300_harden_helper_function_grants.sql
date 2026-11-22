-- Hardening from the Supabase security advisor:
-- is_staff() / is_admin() are SECURITY DEFINER helpers used only inside RLS
-- policies. They must stay executable by `authenticated` (policy evaluation
-- runs with the caller's privileges) but not by `anon` / PUBLIC, so anonymous
-- REST clients cannot probe auth state through /rest/v1/rpc/*.

revoke execute on function public.is_staff() from public;
revoke execute on function public.is_admin() from public;
revoke execute on function public.is_staff() from anon;
revoke execute on function public.is_admin() from anon;

grant execute on function public.is_staff()  to authenticated, service_role;
grant execute on function public.is_admin()  to authenticated, service_role;
