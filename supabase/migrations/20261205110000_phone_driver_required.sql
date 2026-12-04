begin;

-- A driver is now required whenever a phone is enrolled, reassigned or has its
-- URL rotated. Phones saved earlier without a driver keep working until their
-- next save, which must name one. Otherwise unchanged from
-- 20261205100000_phone_archiving.

create or replace function public.gps_pair_device(p_device jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  v_id bigint := nullif(p_device->>'device_id','')::bigint;
  v_identifier text := btrim(p_device->>'identifier');
  v_label text := btrim(p_device->>'label');
  v_truck bigint := (p_device->>'truck_id')::bigint;
  v_driver bigint := nullif(p_device->>'driver_id','')::bigint;
  v_epoch bigint; v_token text; v_now timestamptz;
begin
  perform private.gps_require_admin(); perform pg_advisory_xact_lock(814212,1);
  v_now := clock_timestamp();
  if v_identifier is null or v_identifier !~ '^[A-Za-z0-9_-]{1,100}$'
    or v_label is null or length(v_label) not between 1 and 100 then
    raise exception 'Enter the Traccar device identifier and a device label.' using errcode='22023';
  end if;
  if not exists(select 1 from public.trucks where id=v_truck and is_active) then
    raise exception 'Choose an active truck.' using errcode='22023';
  end if;
  if v_driver is null then
    raise exception 'Choose the driver who uses this phone.' using errcode='22023';
  end if;
  if not exists(select 1 from public.drivers where id=v_driver and employment_status='active' and deleted_at is null) then
    raise exception 'Choose an active driver.' using errcode='22023';
  end if;
  if exists(select 1 from public.gps_devices where truck_id=v_truck and enabled and (v_id is null or id<>v_id)) then
    raise exception 'That truck already has an active assigned phone. Disable it first.';
  end if;
  if exists(select 1 from public.gps_devices where identifier=v_identifier and deleted_at is null and (v_id is null or id<>v_id)) then
    raise exception 'That device identifier already exists. Select the existing device to rotate or reassign.';
  end if;
  if v_id is null then
    insert into public.gps_devices(identifier,label,truck_id,driver_id)
      values(v_identifier,v_label,v_truck,v_driver) returning id into v_id;
  else
    if not exists(select 1 from public.gps_devices where id=v_id and deleted_at is null) then raise exception 'Device not found.'; end if;
    update public.gps_assignments set ended_at=v_now where device_id=v_id and ended_at is null;
    update public.gps_devices set identifier=v_identifier,label=v_label,truck_id=v_truck,
      driver_id=v_driver,enabled=true,updated_at=v_now where id=v_id;
  end if;
  insert into public.gps_assignments(device_id,truck_id,driver_id,started_at)
    values(v_id,v_truck,v_driver,v_now) returning id into v_epoch;
  update public.gps_devices set assignment_id=v_epoch where id=v_id;
  v_token := encode(extensions.gen_random_bytes(32),'hex');
  insert into private.gps_device_secrets(device_id,token_hash) values(v_id,extensions.digest(v_token,'sha256'))
    on conflict(device_id) do update set token_hash=excluded.token_hash;
  return jsonb_build_object('device_id',v_id,'epoch_id',v_epoch,'token',v_token);
end $$;

notify pgrst, 'reload schema';
commit;
