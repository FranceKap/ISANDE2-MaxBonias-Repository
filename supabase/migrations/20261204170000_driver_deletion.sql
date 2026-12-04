begin;

-- Soft-delete marker for drivers. NULL means the driver is still on the roster.
alter table public.drivers add column if not exists deleted_at timestamptz;

-- Archive a driver instead of hard-deleting. Every foreign key (trips, payroll,
-- cash advances, GPS history) stays intact, the driver is hidden from the roster,
-- and a full snapshot is written to the audit log for record-keeping.
create or replace function public.delete_driver(p_id bigint) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_driver public.drivers%rowtype;
begin
  if auth.uid() is null or not public.is_admin() then
    raise exception 'Only an admin can delete drivers.' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(814212, 1);
  select * into v_driver from public.drivers where id = p_id;
  if not found or v_driver.deleted_at is not null then
    raise exception 'Driver not found.';
  end if;
  if v_driver.employment_status <> 'inactive' then
    raise exception 'Only inactive drivers can be deleted. Set their status to Inactive first.'
      using errcode = '23503';
  end if;
  update public.drivers set deleted_at = clock_timestamp() where id = p_id;
  insert into public.audit_log (actor, actor_name, table_name, record_id, action, changes)
  values (
    auth.uid(),
    (select username from public.profiles where id = auth.uid()),
    'drivers',
    p_id::text,
    'delete',
    to_jsonb(v_driver) || jsonb_build_object(
      'trip_count', (select count(*) from public.trips where driver_id = p_id),
      'distance_km', (select coalesce(sum(distance_km), 0) from public.trips where driver_id = p_id),
      'net_pay', (select coalesce(sum(net_pay), 0) from public.payroll_records where driver_id = p_id)
    )
  );
end $$;

-- The soft-delete above only flips deleted_at. Suppress the near-empty "Changed
-- deleted_at" audit entry the generic trigger would otherwise emit, since
-- delete_driver already records its own full snapshot as action = 'delete'.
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
    if v_changes - 'deleted_at' = '{}'::jsonb then return null; end if;
  else
    v_changes := coalesce(v_new, v_old);
  end if;
  insert into public.audit_log (actor, actor_name, table_name, record_id, action, changes)
  values (v_actor, (select username from public.profiles where id = v_actor), tg_table_name,
    coalesce(v_new, v_old)->>'id', lower(tg_op), v_changes);
  return null;
end $$;
revoke all on function public.audit_row() from public, anon, authenticated;

revoke all on function public.delete_driver(bigint) from public, anon;
grant execute on function public.delete_driver(bigint) to authenticated;

notify pgrst, 'reload schema';
commit;
