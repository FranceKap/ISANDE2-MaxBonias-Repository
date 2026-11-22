-- Link trips to trucks and compare logged distance with GPS distance.
-- * trips.truck_id is optional metadata. It never changes pay, so it is left
--   out of the payroll fingerprint and pending payroll does not go stale.
-- * truck_daily_gps sums the distance between consecutive GPS fixes per truck
--   per Philippine calendar day (fixes with accuracy worse than 100 m are skipped).
-- * A truck used on trips cannot be deleted.
begin;

alter table public.trips add column if not exists truck_id bigint references public.trucks(id) on delete restrict;
create index if not exists trips_truck_idx on public.trips(truck_id) where truck_id is not null;

create or replace function public.driver_pay_fingerprint(
  p_driver bigint, p_start date, p_end date, p_allowance numeric, p_deductions numeric
) returns text language sql stable security definer set search_path = '' as $$
  select md5(jsonb_build_object(
    'trips', (select coalesce(jsonb_agg(to_jsonb(t) - 'truck_id' order by t.id), '[]'::jsonb)
      from public.trips t where t.driver_id = p_driver and t.trip_date between p_start and p_end),
    'workdays', (select coalesce(jsonb_agg(to_jsonb(w) order by w.work_date), '[]'::jsonb)
      from public.driver_workdays w where w.driver_id = p_driver and w.work_date between p_start and p_end),
    'allowance', p_allowance::numeric(10,2), 'deductions', p_deductions::numeric(10,2)
  )::text);
$$;
revoke all on function public.driver_pay_fingerprint(bigint,date,date,numeric,numeric) from public, authenticated, anon;

create or replace function public.set_trip_truck(p_trip_id bigint, p_truck_id bigint) returns void
language plpgsql security definer set search_path = '' as $$
declare v_trip public.trips%rowtype;
begin
  perform public.driver_pay_assert_staff();
  perform pg_advisory_xact_lock(814211, 1);
  select * into v_trip from public.trips where id = p_trip_id;
  if not found then raise exception 'Trip not found.'; end if;
  if v_trip.destination_area is null then raise exception 'Historical trips are read-only.'; end if;
  perform public.driver_pay_assert_unlocked(v_trip.driver_id, v_trip.trip_date);
  if p_truck_id is not null and not exists (select 1 from public.trucks where id = p_truck_id and is_active) then
    raise exception 'Choose an enabled truck.' using errcode = '22023';
  end if;
  update public.trips set truck_id = p_truck_id where id = p_trip_id;
end $$;
revoke all on function public.set_trip_truck(bigint, bigint) from public, anon;
grant execute on function public.set_trip_truck(bigint, bigint) to authenticated;

create or replace view public.truck_daily_gps with (security_invoker = true) as
with fixes as (
  select truck_id, assignment_id, (recorded_at at time zone 'Asia/Manila')::date as work_date, latitude, longitude,
    lag(latitude) over w as prev_lat, lag(longitude) over w as prev_lon
  from public.gps_positions
  where accuracy_m is null or accuracy_m <= 100
  window w as (partition by truck_id, assignment_id, (recorded_at at time zone 'Asia/Manila')::date order by recorded_at, id)
)
select truck_id, work_date, count(*)::integer as fixes,
  round(coalesce(sum(case when prev_lat is null then 0 else
    2 * 6371.0088 * asin(least(1, sqrt(
      power(sin(radians(latitude - prev_lat) / 2), 2)
      + cos(radians(prev_lat)) * cos(radians(latitude)) * power(sin(radians(longitude - prev_lon) / 2), 2))))
  end), 0)::numeric, 2) as gps_km
from fixes group by truck_id, work_date;
grant select on public.truck_daily_gps to authenticated;
revoke all on public.truck_daily_gps from anon;

create or replace function public.gps_delete_truck(p_id bigint) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.gps_require_admin(); perform pg_advisory_xact_lock(814212, 1);
  if not exists (select 1 from public.trucks where id = p_id) then raise exception 'Truck not found.'; end if;
  if exists (select 1 from public.gps_devices where truck_id = p_id) then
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

notify pgrst, 'reload schema';
commit;
