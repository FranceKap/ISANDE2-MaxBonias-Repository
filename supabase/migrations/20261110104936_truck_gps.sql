-- Traccar GPS. Location ingestion is independent of payroll.
begin;
create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

create table public.trucks (
  id bigint generated always as identity primary key,
  plate_number text not null unique check (plate_number ~ '^[A-Z0-9]{3,20}$'),
  name text not null check (length(btrim(name)) between 1 and 100),
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);
create table public.gps_devices (
  id bigint generated always as identity primary key,
  identifier text not null unique check (identifier ~ '^[A-Za-z0-9_-]{1,100}$'),
  label text not null check (length(btrim(label)) between 1 and 100),
  truck_id bigint not null references public.trucks(id) on delete restrict,
  driver_id bigint references public.drivers(id) on delete restrict,
  enabled boolean not null default true,
  assignment_id bigint,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index gps_one_active_device_per_truck on public.gps_devices(truck_id) where enabled;
create index gps_devices_driver_idx on public.gps_devices(driver_id);

create table public.gps_assignments (
  id bigint generated always as identity primary key,
  device_id bigint not null references public.gps_devices(id) on delete restrict,
  truck_id bigint not null references public.trucks(id) on delete restrict,
  driver_id bigint references public.drivers(id) on delete restrict,
  started_at timestamptz not null default clock_timestamp(),
  ended_at timestamptz,
  check (ended_at is null or ended_at >= started_at)
);
alter table public.gps_devices add constraint gps_devices_assignment_fk
  foreign key(assignment_id) references public.gps_assignments(id) on delete restrict;
create index gps_assignments_device_idx on public.gps_assignments(device_id,started_at);
create index gps_assignments_truck_idx on public.gps_assignments(truck_id);
create index gps_assignments_driver_idx on public.gps_assignments(driver_id);

create table private.gps_device_secrets (
  device_id bigint primary key references public.gps_devices(id) on delete restrict,
  token_hash bytea not null check (octet_length(token_hash)=32)
);
create table private.gps_rate_limits (
  device_id bigint primary key references public.gps_devices(id) on delete restrict,
  minute_start timestamptz not null,
  requests integer not null check (requests > 0)
);

create table public.gps_positions (
  id bigint generated always as identity primary key,
  device_id bigint not null references public.gps_devices(id) on delete restrict,
  assignment_id bigint not null references public.gps_assignments(id) on delete restrict,
  truck_id bigint not null references public.trucks(id) on delete restrict,
  driver_id bigint references public.drivers(id) on delete restrict,
  recorded_at timestamptz not null,
  received_at timestamptz not null default clock_timestamp(),
  latitude double precision not null check (latitude between -90 and 90),
  longitude double precision not null check (longitude between -180 and 180),
  speed_kmh double precision check (speed_kmh >= 0 and speed_kmh < 'Infinity'::float8),
  bearing double precision check (bearing between 0 and 360),
  altitude_m double precision check (altitude_m > '-Infinity'::float8 and altitude_m < 'Infinity'::float8),
  accuracy_m double precision check (accuracy_m >= 0 and accuracy_m < 'Infinity'::float8),
  battery_percent double precision check (battery_percent between 0 and 100),
  unique(device_id,assignment_id,recorded_at)
);
create index gps_positions_truck_time_idx on public.gps_positions(truck_id,recorded_at,id);
create index gps_positions_time_idx on public.gps_positions(recorded_at);
create index gps_positions_assignment_idx on public.gps_positions(assignment_id);
create index gps_positions_driver_idx on public.gps_positions(driver_id);

create table public.gps_latest_positions (
  truck_id bigint primary key references public.trucks(id) on delete restrict,
  device_id bigint not null references public.gps_devices(id) on delete restrict,
  assignment_id bigint not null references public.gps_assignments(id) on delete restrict,
  driver_id bigint references public.drivers(id) on delete restrict,
  recorded_at timestamptz not null, received_at timestamptz not null,
  latitude double precision not null, longitude double precision not null,
  speed_kmh double precision, bearing double precision, altitude_m double precision,
  accuracy_m double precision, battery_percent double precision
);
create index gps_latest_device_idx on public.gps_latest_positions(device_id);
create index gps_latest_assignment_idx on public.gps_latest_positions(assignment_id);
create index gps_latest_driver_idx on public.gps_latest_positions(driver_id);

do $$ declare t text;
begin
  foreach t in array array['trucks','gps_devices','gps_assignments','gps_positions','gps_latest_positions'] loop
    execute format('alter table public.%I enable row level security',t);
    execute format('revoke all on public.%I from public,anon,authenticated',t);
    if t<>'gps_latest_positions' then
      execute format('revoke all on sequence %s from public,anon,authenticated',pg_get_serial_sequence('public.'||t,'id'));
    end if;
    execute format('grant select on public.%I to authenticated',t);
    execute format('create policy staff_select on public.%I for select to authenticated using ((select public.is_staff()))',t);
  end loop;
end $$;
alter table private.gps_device_secrets enable row level security;
alter table private.gps_rate_limits enable row level security;
revoke all on private.gps_device_secrets,private.gps_rate_limits from public,anon,authenticated;

create function private.gps_require_admin() returns void
language plpgsql security definer set search_path='' as $$
begin
  if auth.uid() is null or not public.is_admin() then
    raise exception 'An authorized admin profile is required.' using errcode='42501';
  end if;
end $$;

create function public.gps_save_truck(p_truck jsonb) returns bigint
language plpgsql security definer set search_path='' as $$
declare
  v_id bigint := nullif(p_truck->>'id','')::bigint;
  v_plate text := upper(regexp_replace(p_truck->>'plate_number','[\s-]','','g'));
  v_name text := btrim(p_truck->>'name');
  v_active boolean := coalesce((p_truck->>'is_active')::boolean,true);
begin
  perform private.gps_require_admin(); perform pg_advisory_xact_lock(814212,1);
  if v_plate is null or v_plate !~ '^[A-Z0-9]{3,20}$' or v_name is null or length(v_name) not between 1 and 100 then
    raise exception 'Enter a valid plate number and truck name.' using errcode='22023';
  end if;
  if v_id is null then
    insert into public.trucks(plate_number,name,is_active) values(v_plate,v_name,v_active) returning id into v_id;
  else
    update public.trucks set plate_number=v_plate,name=v_name,is_active=v_active where id=v_id;
    if not found then raise exception 'Truck not found.'; end if;
  end if;
  return v_id;
end $$;

create function public.gps_pair_device(p_device jsonb) returns jsonb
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
  if exists(select 1 from public.gps_devices where identifier=v_identifier and (v_id is null or id<>v_id)) then
    raise exception 'That device identifier already exists. Select the existing device to rotate or reassign.';
  end if;
  if v_id is null then
    insert into public.gps_devices(identifier,label,truck_id,driver_id)
      values(v_identifier,v_label,v_truck,v_driver) returning id into v_id;
  else
    if not exists(select 1 from public.gps_devices where id=v_id) then raise exception 'Device not found.'; end if;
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

create function public.gps_disable_device(p_device_id bigint) returns void
language plpgsql security definer set search_path='' as $$
begin
  perform private.gps_require_admin(); perform pg_advisory_xact_lock(814212,1);
  update public.gps_devices set enabled=false,updated_at=clock_timestamp() where id=p_device_id;
  if not found then raise exception 'Device not found.'; end if;
  update public.gps_assignments set ended_at=clock_timestamp() where device_id=p_device_id and ended_at is null;
  delete from private.gps_device_secrets where device_id=p_device_id;
end $$;

create function public.gps_ingest(p_identifier text,p_token text,p_fix jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  v_device public.gps_devices%rowtype; v_epoch public.gps_assignments%rowtype;
  v_now timestamptz; v_time timestamptz; v_minute timestamptz;
  v_count integer; v_existing public.gps_positions%rowtype;
  v_lat double precision; v_lon double precision; v_speed double precision;
  v_bearing double precision; v_altitude double precision; v_accuracy double precision; v_battery double precision;
begin
  perform pg_advisory_xact_lock(814212,1);
  v_now := clock_timestamp();
  select d.* into v_device from public.gps_devices d
    join private.gps_device_secrets s on s.device_id=d.id
    join public.trucks t on t.id=d.truck_id
    where d.identifier=p_identifier and d.enabled and t.is_active
      and p_token ~ '^[a-f0-9]{64}$' and s.token_hash=extensions.digest(p_token,'sha256');
  if not found then return jsonb_build_object('status','unauthorized'); end if;
  select * into v_epoch from public.gps_assignments where id=v_device.assignment_id and ended_at is null;
  if not found then return jsonb_build_object('status','unauthorized'); end if;
  v_minute := date_trunc('minute',v_now);
  insert into private.gps_rate_limits(device_id,minute_start,requests) values(v_device.id,v_minute,1)
    on conflict(device_id) do update set
      requests=case when gps_rate_limits.minute_start=excluded.minute_start then gps_rate_limits.requests+1 else 1 end,
      minute_start=excluded.minute_start returning requests into v_count;
  if v_count>120 then return jsonb_build_object('status','rate_limited','retry_after',greatest(1,ceil(extract(epoch from (v_minute+interval '1 minute'-v_now))))); end if;
  if p_fix->>'valid'='false' then return jsonb_build_object('status','ignored'); end if;
  -- Input errors return a status, rather than raising out of the transaction:
  -- rejecting a fix must not roll back the rate-limit attempt just recorded.
  begin
  if jsonb_typeof(p_fix) is distinct from 'object' then return jsonb_build_object('status','invalid'); end if;
  v_time := (p_fix->>'recorded_at')::timestamptz;
  v_lat := (p_fix->>'latitude')::double precision; v_lon := (p_fix->>'longitude')::double precision;
  v_speed := (p_fix->>'speed_kmh')::double precision; v_bearing := (p_fix->>'bearing')::double precision;
  v_altitude := (p_fix->>'altitude_m')::double precision; v_accuracy := (p_fix->>'accuracy_m')::double precision;
  v_battery := (p_fix->>'battery_percent')::double precision;
  if v_time is null or not isfinite(v_time) or v_time>v_now+interval '5 minutes'
    or v_lat is null or not(v_lat between -90 and 90) or v_lon is null or not(v_lon between -180 and 180)
    or (v_speed is not null and not(v_speed>=0 and v_speed<'Infinity'::float8))
    or (v_bearing is not null and not(v_bearing between 0 and 360))
    or (v_altitude is not null and not(v_altitude>'-Infinity'::float8 and v_altitude<'Infinity'::float8))
    or (v_accuracy is not null and not(v_accuracy>=0 and v_accuracy<'Infinity'::float8))
    or (v_battery is not null and not(v_battery between 0 and 100)) then
    return jsonb_build_object('status','invalid');
  end if;
  exception when data_exception then return jsonb_build_object('status','invalid');
  end;
  if v_time<v_now-interval '30 days' or v_time<v_epoch.started_at then
    return jsonb_build_object('status','ignored');
  end if;
  select * into v_existing from public.gps_positions where device_id=v_device.id
    and assignment_id=v_epoch.id and recorded_at=v_time;
  if found then
    if v_existing.latitude<>v_lat or v_existing.longitude<>v_lon then
      return jsonb_build_object('status','invalid');
    end if;
    update public.gps_latest_positions set received_at=v_now where truck_id=v_epoch.truck_id
      and assignment_id=v_epoch.id and recorded_at=v_time;
    return jsonb_build_object('status','duplicate');
  end if;
  insert into public.gps_positions(device_id,assignment_id,truck_id,driver_id,recorded_at,received_at,
    latitude,longitude,speed_kmh,bearing,altitude_m,accuracy_m,battery_percent)
  values(v_device.id,v_epoch.id,v_epoch.truck_id,v_epoch.driver_id,v_time,v_now,
    v_lat,v_lon,v_speed,v_bearing,v_altitude,v_accuracy,v_battery);
  insert into public.gps_latest_positions(truck_id,device_id,assignment_id,driver_id,recorded_at,received_at,
    latitude,longitude,speed_kmh,bearing,altitude_m,accuracy_m,battery_percent)
  values(v_epoch.truck_id,v_device.id,v_epoch.id,v_epoch.driver_id,v_time,v_now,
    v_lat,v_lon,v_speed,v_bearing,v_altitude,v_accuracy,v_battery)
  on conflict(truck_id) do update set device_id=excluded.device_id,assignment_id=excluded.assignment_id,
    driver_id=excluded.driver_id,recorded_at=excluded.recorded_at,received_at=excluded.received_at,
    latitude=excluded.latitude,longitude=excluded.longitude,speed_kmh=excluded.speed_kmh,bearing=excluded.bearing,
    altitude_m=excluded.altitude_m,accuracy_m=excluded.accuracy_m,battery_percent=excluded.battery_percent
  where gps_latest_positions.recorded_at<excluded.recorded_at;
  return jsonb_build_object('status','saved');
end $$;

create view public.gps_truck_status with (security_invoker=true) as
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
left join lateral(select * from public.gps_devices where truck_id=t.id order by enabled desc,updated_at desc,id desc limit 1) d on true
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
revoke all on public.gps_truck_status from public,anon,authenticated;
grant select on public.gps_truck_status to authenticated;

create function public.gps_get_route(p_truck_id bigint,p_date date,p_offset integer default 0,
  p_snapshot_id bigint default null,p_as_of timestamptz default null) returns jsonb
language plpgsql security definer set search_path='' as $$
declare v_start timestamptz; v_end timestamptz; v_count bigint; v_points jsonb;
  v_snapshot bigint; v_as_of timestamptz;
begin
  if auth.uid() is null or not public.is_staff() then raise exception 'An authorized staff profile is required.' using errcode='42501'; end if;
  if p_date is null or p_offset is null or p_offset<0 or (p_snapshot_id is not null and p_snapshot_id<0)
    or (p_as_of is not null and not isfinite(p_as_of)) then raise exception 'Invalid route date, snapshot or offset.' using errcode='22023'; end if;
  if not exists(select 1 from public.trucks where id=p_truck_id) then raise exception 'Truck not found.' using errcode='22023'; end if;
  v_start := p_date::timestamp at time zone 'Asia/Manila'; v_end := (p_date+1)::timestamp at time zone 'Asia/Manila';
  v_as_of := least(coalesce(p_as_of,statement_timestamp()),statement_timestamp());
  v_snapshot := coalesce(p_snapshot_id,(select coalesce(max(id),0) from public.gps_positions));
  select count(*) into v_count from public.gps_positions where truck_id=p_truck_id and recorded_at>=v_start and recorded_at<v_end
    and recorded_at<=v_as_of and id<=v_snapshot;
  select coalesce(jsonb_agg(to_jsonb(q) order by q.recorded_at,q.id),'[]'::jsonb) into v_points from (
    select id,recorded_at,latitude,longitude,speed_kmh,bearing,accuracy_m,battery_percent
    from public.gps_positions where truck_id=p_truck_id and recorded_at>=v_start and recorded_at<v_end
      and recorded_at<=v_as_of and id<=v_snapshot
    order by recorded_at,id limit 500 offset p_offset
  ) q;
  return jsonb_build_object('points',v_points,'total_count',v_count,'snapshot_id',v_snapshot,'as_of',v_as_of,
    'next_offset',case when p_offset::bigint+500<v_count then p_offset::bigint+500 else null end);
end $$;

create function private.gps_purge_history() returns bigint
language plpgsql security definer set search_path='' as $$
declare v_count bigint;
begin
  delete from public.gps_positions where recorded_at<clock_timestamp()-interval '30 days';
  get diagnostics v_count=row_count;
  return v_count;
end $$;

revoke all on function private.gps_require_admin(),private.gps_purge_history() from public,anon,authenticated;
revoke all on function public.gps_save_truck(jsonb),public.gps_pair_device(jsonb),public.gps_disable_device(bigint),
  public.gps_get_route(bigint,date,integer,bigint,timestamptz),public.gps_ingest(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.gps_save_truck(jsonb),public.gps_pair_device(jsonb),public.gps_disable_device(bigint),
  public.gps_get_route(bigint,date,integer,bigint,timestamptz) to authenticated;
grant execute on function public.gps_ingest(text,text,jsonb) to service_role;
notify pgrst,'reload schema';
commit;
