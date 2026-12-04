begin;

-- Phone deletion that keeps recorded routes.
--
-- A phone that has never reported a location is still removed outright. A phone
-- with history is archived instead: it is disabled, its credential is revoked,
-- its current assignment is closed and it leaves the phone list, while every
-- recorded position, assignment and the truck's route history stay intact.
-- An archived phone's Traccar identifier becomes free to enroll again.

alter table public.gps_devices add column if not exists deleted_at timestamptz;
alter table public.gps_devices add constraint gps_devices_archived_disabled
  check (deleted_at is null or not enabled);

alter table public.gps_devices drop constraint if exists gps_devices_identifier_key;
create unique index if not exists gps_devices_identifier_current_key
  on public.gps_devices (identifier) where deleted_at is null;

create or replace function public.gps_delete_device(p_id bigint) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_now timestamptz;
begin
  perform private.gps_require_admin(); perform pg_advisory_xact_lock(814212, 1);
  v_now := clock_timestamp();
  if not exists (select 1 from public.gps_devices where id = p_id and deleted_at is null) then
    raise exception 'Phone not found.';
  end if;
  delete from private.gps_rate_limits where device_id = p_id;
  delete from private.gps_device_secrets where device_id = p_id;
  if exists (select 1 from public.gps_positions where device_id = p_id)
    or exists (select 1 from public.gps_latest_positions where device_id = p_id) then
    -- Has reported locations: archive so the route history stays linked to it.
    update public.gps_assignments set ended_at = v_now where device_id = p_id and ended_at is null;
    update public.gps_devices set enabled = false, deleted_at = v_now, updated_at = v_now where id = p_id;
  else
    update public.gps_devices set assignment_id = null where id = p_id;
    delete from public.gps_assignments where device_id = p_id;
    delete from public.gps_devices where id = p_id;
  end if;
end $$;

create or replace function public.gps_disable_device(p_device_id bigint) returns void
language plpgsql security definer set search_path='' as $$
begin
  perform private.gps_require_admin(); perform pg_advisory_xact_lock(814212,1);
  update public.gps_devices set enabled=false,updated_at=clock_timestamp() where id=p_device_id and deleted_at is null;
  if not found then raise exception 'Device not found.'; end if;
  update public.gps_assignments set ended_at=clock_timestamp() where device_id=p_device_id and ended_at is null;
  delete from private.gps_device_secrets where device_id=p_device_id;
end $$;

-- Same as before, except archived phones cannot be reassigned and do not
-- reserve their identifier.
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
  if v_driver is not null and not exists(select 1 from public.drivers where id=v_driver and employment_status='active') then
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

-- Archived phones no longer block deleting a truck; the truck's own GPS
-- history check still keeps any truck that has recorded routes.
create or replace function public.gps_delete_truck(p_id bigint) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.gps_require_admin(); perform pg_advisory_xact_lock(814212, 1);
  if not exists (select 1 from public.trucks where id = p_id) then raise exception 'Truck not found.'; end if;
  if exists (select 1 from public.gps_devices where truck_id = p_id and deleted_at is null) then
    raise exception 'Delete or move this truck''s phones first.' using errcode = '23503';
  end if;
  if exists (select 1 from public.gps_assignments where truck_id = p_id)
    or exists (select 1 from public.gps_positions where truck_id = p_id) then
    raise exception 'This truck has GPS history, which must be kept. Clear "Truck enabled" and save to disable it instead.'
      using errcode = '23503';
  end if;
  if exists (select 1 from public.trips where truck_id = p_id) then
    raise exception 'This truck is linked to logged trips, which must be kept. Clear "Truck enabled" and save to disable it instead.'
      using errcode = '23503';
  end if;
  delete from public.trucks where id = p_id;
end $$;

-- Truck status ignores archived phones when choosing the truck's current phone.
create or replace view public.gps_truck_status with (security_invoker=true) as
select t.id as truck_id,t.plate_number,t.name,t.is_active,
  d.id as device_id,d.identifier,d.label as device_label,d.enabled as device_enabled,
  d.driver_id as assigned_driver_id,case when dr.id is not null then dr.first_name||' '||dr.last_name end as driver_name,
  d.assignment_id as current_epoch_id,p.assignment_id as latest_epoch_id,
  p.latitude,p.longitude,p.recorded_at,p.received_at,p.speed_kmh,p.bearing,p.accuracy_m,p.battery_percent,
  case when not t.is_active or (d.id is not null and not d.enabled) then 'disabled'
    when p.truck_id is null then 'never_reported'
    when d.enabled and d.assignment_id=p.assignment_id and p.recorded_at>=statement_timestamp()-interval '5 minutes'
      and p.recorded_at<=statement_timestamp() and p.received_at>=statement_timestamp()-interval '5 minutes' then 'recent'
    else 'stale' end as tracking_status
from public.trucks t
left join lateral(select * from public.gps_devices where truck_id=t.id and deleted_at is null
  order by enabled desc,updated_at desc,id desc limit 1) d on true
left join public.drivers dr on dr.id=d.driver_id
left join lateral (
  select candidate.* from (
    select l.* from public.gps_latest_positions l where l.truck_id=t.id
    union all
    (select h.truck_id,h.device_id,h.assignment_id,h.driver_id,h.recorded_at,h.received_at,
      h.latitude,h.longitude,h.speed_kmh,h.bearing,h.altitude_m,h.accuracy_m,h.battery_percent
    from public.gps_positions h where h.truck_id=t.id and h.recorded_at<=statement_timestamp()
      and exists(select 1 from public.gps_latest_positions l where l.truck_id=t.id and l.recorded_at>statement_timestamp())
    order by h.recorded_at desc,h.id desc limit 1)
  ) candidate where candidate.recorded_at<=statement_timestamp()
  order by candidate.recorded_at desc limit 1
) p on true;

notify pgrst, 'reload schema';
commit;
