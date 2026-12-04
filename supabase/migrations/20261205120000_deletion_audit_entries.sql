begin;

-- Every phone and driver deletion gets its own complete audit entry.
--
-- gps_delete_device now writes one 'delete' entry holding a snapshot of the
-- phone (identifier, label, truck, driver, how many fixes it recorded and when)
-- and whether it was archived with its routes kept or removed outright. The
-- generic row trigger's partial entries for that deletion (the archive flags,
-- the cleared assignment link, the raw row delete) are suppressed so the log
-- shows the deletion once. delete_driver's snapshot gains the same outcome line.

-- Same as 20261204170000_driver_deletion, plus a per-transaction skip marker
-- that lets a deletion routine record its own entry instead of the generic one.
create or replace function public.audit_row() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_old jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) end;
  v_new jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) end;
  v_changes jsonb;
  v_actor uuid := auth.uid();
begin
  if current_setting('fleetflow.audit_skip', true) = tg_table_name || ':' || (coalesce(v_new, v_old)->>'id') then
    return null;
  end if;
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

-- Same behaviour as 20261205100000_phone_archiving, plus its own audit entry.
create or replace function public.gps_delete_device(p_id bigint) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_now timestamptz;
  v_device public.gps_devices%rowtype;
  v_fixes bigint; v_first timestamptz; v_last timestamptz;
  v_archive boolean;
begin
  perform private.gps_require_admin(); perform pg_advisory_xact_lock(814212, 1);
  v_now := clock_timestamp();
  select * into v_device from public.gps_devices where id = p_id and deleted_at is null;
  if not found then raise exception 'Phone not found.'; end if;
  select count(*), min(recorded_at), max(recorded_at) into v_fixes, v_first, v_last
    from public.gps_positions where device_id = p_id;
  v_archive := v_fixes > 0 or exists (select 1 from public.gps_latest_positions where device_id = p_id);

  perform set_config('fleetflow.audit_skip', 'gps_devices:' || p_id, true);
  delete from private.gps_rate_limits where device_id = p_id;
  delete from private.gps_device_secrets where device_id = p_id;
  if v_archive then
    -- Has reported locations: archive so the route history stays linked to it.
    update public.gps_assignments set ended_at = v_now where device_id = p_id and ended_at is null;
    update public.gps_devices set enabled = false, deleted_at = v_now, updated_at = v_now where id = p_id;
  else
    update public.gps_devices set assignment_id = null where id = p_id;
    delete from public.gps_assignments where device_id = p_id;
    delete from public.gps_devices where id = p_id;
  end if;
  perform set_config('fleetflow.audit_skip', '', true);

  insert into public.audit_log (actor, actor_name, table_name, record_id, action, changes)
  values (
    auth.uid(),
    (select username from public.profiles where id = auth.uid()),
    'gps_devices',
    p_id::text,
    'delete',
    jsonb_build_object(
      'outcome', case when v_archive then 'Archived; recorded routes kept' else 'Removed; it never reported a location' end,
      'identifier', v_device.identifier,
      'label', v_device.label,
      'truck_id', v_device.truck_id,
      'truck_plate', (select plate_number from public.trucks where id = v_device.truck_id),
      'driver_id', v_device.driver_id,
      'driver_name', (select first_name || ' ' || last_name from public.drivers where id = v_device.driver_id),
      'was_enabled', v_device.enabled,
      'enrolled_at', v_device.created_at,
      'position_count', v_fixes,
      'first_fix_at', v_first,
      'last_fix_at', v_last
    )
  );
end $$;

-- Same as 20261204170000_driver_deletion, with an outcome line in the snapshot.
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
    jsonb_build_object('outcome', 'Archived; trips, payroll and GPS history kept') || to_jsonb(v_driver) || jsonb_build_object(
      'trip_count', (select count(*) from public.trips where driver_id = p_id),
      'distance_km', (select coalesce(sum(distance_km), 0) from public.trips where driver_id = p_id),
      'net_pay', (select coalesce(sum(net_pay), 0) from public.payroll_records where driver_id = p_id)
    )
  );
end $$;

revoke all on function public.gps_delete_device(bigint), public.delete_driver(bigint) from public, anon;
grant execute on function public.gps_delete_device(bigint), public.delete_driver(bigint) to authenticated;

notify pgrst, 'reload schema';
commit;
