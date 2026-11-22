revoke execute on function public.is_staff() from public;
revoke execute on function public.is_admin() from public;
revoke execute on function public.is_staff() from anon;
revoke execute on function public.is_admin() from anon;

grant execute on function public.is_staff()  to authenticated, service_role;
grant execute on function public.is_admin()  to authenticated, service_role;
