-- Audit log and live dashboard updates.
-- * Every insert, update and delete on business tables is recorded with who
--   made it and which fields changed. Only admins can read the log, and nobody
--   can change or delete it from the app.
-- * Business tables are added to the supabase_realtime publication so the
--   dashboard refreshes as soon as data changes (row-level security still applies).
begin;

create table if not exists public.audit_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default clock_timestamp(),
  actor uuid,
  actor_name text,
  table_name text not null,
  record_id text,
  action text not null check (action in ('insert', 'update', 'delete')),
  changes jsonb not null
);
create index if not exists audit_log_at_idx on public.audit_log(at desc, id desc);
create index if not exists audit_log_record_idx on public.audit_log(table_name, record_id);
alter table public.audit_log enable row level security;
revoke all on public.audit_log from public, anon, authenticated;
grant select on public.audit_log to authenticated;
drop policy if exists admin_select on public.audit_log;
create policy admin_select on public.audit_log for select to authenticated using ((select public.is_admin()));

create or replace function public.audit_row() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_old jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) end;
  v_new jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) end;
  v_changes jsonb;
  v_actor uuid := auth.uid();
begin
  if tg_op = 'UPDATE' then
    select coalesce(jsonb_object_agg(n.key, jsonb_build_array(v_old->n.key, n.value)), '{}'::jsonb) into v_changes
    from jsonb_each(v_new) n where n.value is distinct from v_old->n.key;
    if v_changes = '{}'::jsonb then return null; end if;
  else
    v_changes := coalesce(v_new, v_old);
  end if;
  insert into public.audit_log (actor, actor_name, table_name, record_id, action, changes)
  values (v_actor, (select username from public.profiles where id = v_actor), tg_table_name,
    coalesce(v_new, v_old)->>'id', lower(tg_op), v_changes);
  return null;
end $$;
revoke all on function public.audit_row() from public, anon, authenticated;

do $$
declare t text;
begin
  foreach t in array array['drivers', 'trips', 'payroll_periods', 'payroll_records', 'cash_advances',
    'driver_pay_policies', 'profiles', 'trucks', 'gps_devices']
  loop
    if to_regclass('public.' || t) is not null then
      execute format('drop trigger if exists audit_row on public.%I', t);
      execute format('create trigger audit_row after insert or update or delete on public.%I
        for each row execute function public.audit_row()', t);
    end if;
  end loop;
end $$;

-- Realtime (only where the Supabase publication exists).
do $$
declare t text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach t in array array['drivers', 'trips', 'payroll_records', 'cash_advances', 'gps_latest_positions', 'trucks']
    loop
      if to_regclass('public.' || t) is not null and not exists (select 1 from pg_publication_tables
        where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
        execute format('alter publication supabase_realtime add table public.%I', t);
      end if;
    end loop;
  end if;
end $$;

notify pgrst, 'reload schema';
commit;
