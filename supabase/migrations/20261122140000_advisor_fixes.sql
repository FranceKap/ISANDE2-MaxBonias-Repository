-- Security advisor clean-up. rls_auto_enable() is the event-trigger function
-- behind the project's "enable RLS on new tables" setting. Event triggers run
-- without EXECUTE, so browser roles do not need it.
do $$
begin
  if to_regprocedure('public.rls_auto_enable()') is not null then
    revoke all on function public.rls_auto_enable() from public, anon, authenticated;
  end if;
end $$;
