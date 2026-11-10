-- Ordinary-workday driver pay. Forward-only: legacy trips/payroll are preserved.
-- Requires PostgreSQL 15+ (Supabase) for security-invoker views.
begin;

alter table public.pay_rates alter column rate type numeric(12,5);
alter table public.trips alter column rate type numeric(12,5);
alter table public.trips add column if not exists destination_area text
  check (destination_area in ('metro_manila', 'outside_metro'));
alter table public.trips add column if not exists entry_key uuid unique;
alter table public.payroll_records add column if not exists source_fingerprint text;
alter table public.payroll_records add column if not exists payment_version uuid not null default gen_random_uuid();
-- Rows already present at migration time keep their historical calculation mode,
-- regardless of their dates. Only newly generated runs use the new daily policy.
alter table public.payroll_periods add column if not exists calculation_mode text not null default 'legacy'
  check (calculation_mode in ('legacy', 'daily_v1'));
alter table public.payroll_periods alter column calculation_mode set default 'daily_v1';

create table if not exists public.driver_pay_policies (
  id bigint generated always as identity primary key,
  effective_from date not null unique,
  hourly_rate numeric(12,5) not null check (hourly_rate > 0),
  distance_rate numeric(12,5) not null check (distance_rate > 0),
  regular_hours numeric(5,2) not null check (regular_hours > 0 and regular_hours <= 24),
  overtime_multiplier numeric(6,4) not null check (overtime_multiplier >= 1),
  outside_premium numeric(6,4) not null check (outside_premium >= 0)
);

insert into public.driver_pay_policies
  (effective_from, hourly_rate, distance_rate, regular_hours, overtime_multiplier, outside_premium)
values ('2026-11-10', 94.375, 4, 8, 1.25, 0.10)
on conflict (effective_from) do nothing;

create table if not exists public.driver_workdays (
  driver_id bigint not null references public.drivers(id) on delete restrict,
  work_date date not null,
  policy_id bigint not null references public.driver_pay_policies(id) on delete restrict,
  hourly_rate numeric(12,5) not null,
  distance_rate numeric(12,5) not null,
  regular_hours numeric(5,2) not null,
  overtime_multiplier numeric(6,4) not null,
  outside_premium numeric(6,4) not null,
  primary key (driver_id, work_date)
);

alter table public.driver_pay_policies enable row level security;
alter table public.driver_workdays enable row level security;
drop policy if exists staff_select on public.driver_pay_policies;
create policy staff_select on public.driver_pay_policies for select to authenticated
  using (public.is_staff());
drop policy if exists staff_select on public.driver_workdays;
create policy staff_select on public.driver_workdays for select to authenticated
  using (public.is_staff());

-- Mutations go through checked transactional functions. RLS alone cannot protect
-- calculated columns from otherwise authorized staff updates.
revoke insert, update, delete, truncate, references, trigger on
  public.trips, public.payroll_records, public.payroll_periods, public.pay_rates,
  public.driver_pay_policies, public.driver_workdays, public.payroll_adjustments,
  public.cash_advances from authenticated, anon;
-- Prevent FK cascades/SET NULL actions from destroying paid history or attribution.
revoke delete on public.drivers from authenticated, anon;
revoke insert, update, delete on public.profiles from authenticated, anon;
grant select on public.drivers, public.profiles, public.trips, public.payroll_records,
  public.payroll_periods, public.pay_rates, public.driver_pay_policies,
  public.driver_workdays to authenticated;

create or replace view public.driver_daily_pay with (security_invoker = true) as
with hours_by_day as (
  select w.driver_id, w.work_date, w.hourly_rate, w.distance_rate,
    w.regular_hours, w.overtime_multiplier, w.outside_premium,
    count(t.id)::integer as total_trips,
    sum(t.distance_km) as total_distance_km,
    sum(t.hours) as total_hours,
    coalesce(sum(t.hours) filter (where t.destination_area = 'metro_manila'), 0) as local_hours,
    coalesce(sum(t.hours) filter (where t.destination_area = 'outside_metro'), 0) as outside_hours,
    coalesce(sum(t.distance_km) filter (where t.destination_area = 'outside_metro'), 0) as outside_distance_km
  from public.driver_workdays w
  join public.trips t on t.driver_id = w.driver_id and t.trip_date = w.work_date
    and t.status = 'completed' and t.destination_area is not null
  group by w.driver_id, w.work_date
), time_pay as (
  select h.*,
    least(total_hours, regular_hours) * hourly_rate as regular_pay,
    greatest(total_hours - regular_hours, 0) * hourly_rate * overtime_multiplier as overtime_pay,
    outside_distance_km * distance_rate as distance_pay
  from hours_by_day h
), shares as (
  select t.*,
    (regular_pay + overtime_pay) * local_hours / nullif(total_hours, 0) as local_pay,
    (regular_pay + overtime_pay) * outside_hours / nullif(total_hours, 0)
      * (1 + outside_premium) as outside_guarantee
  from time_pay t
)
select s.*,
  greatest(outside_guarantee - distance_pay, 0) as guarantee_top_up,
  round(local_pay + greatest(distance_pay, outside_guarantee), 2)::numeric(12,2) as total_pay
from shares s;
revoke all on public.driver_daily_pay from public, anon;
grant select on public.driver_daily_pay to authenticated;

-- Internal functions are deliberately not executable through the Data API.
create or replace function public.driver_pay_today() returns date
language sql stable set search_path = '' as $$
  select (statement_timestamp() at time zone 'Asia/Manila')::date;
$$;

create or replace function public.driver_pay_assert_staff() returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or not public.is_staff() then
    raise exception 'An authorized staff profile is required.' using errcode = '42501';
  end if;
end;
$$;

create or replace function public.driver_pay_assert_unlocked(p_driver bigint, p_date date)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if exists (
    select 1 from public.payroll_periods pp
    where p_date between pp.start_date and pp.end_date and (
      pp.status <> 'open' or exists (
        select 1 from public.payroll_records pr where pr.payroll_period_id = pp.id
          and pr.driver_id = p_driver and pr.status = 'paid'
      )
    )
  ) then
    raise exception 'This workday is locked by finalized or paid payroll.';
  end if;
end;
$$;

create or replace function public.driver_pay_fingerprint(
  p_driver bigint, p_start date, p_end date, p_allowance numeric, p_deductions numeric
) returns text language sql stable security definer set search_path = '' as $$
  select md5(jsonb_build_object(
    'trips', (select coalesce(jsonb_agg(to_jsonb(t) order by t.id), '[]'::jsonb)
      from public.trips t where t.driver_id = p_driver and t.trip_date between p_start and p_end),
    'workdays', (select coalesce(jsonb_agg(to_jsonb(w) order by w.work_date), '[]'::jsonb)
      from public.driver_workdays w where w.driver_id = p_driver and w.work_date between p_start and p_end),
    'allowance', p_allowance::numeric(10,2), 'deductions', p_deductions::numeric(10,2)
  )::text);
$$;

create or replace function public.save_driver_trip(p_trip jsonb) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  v_id bigint := nullif(p_trip->>'id', '')::bigint;
  v_driver bigint := (p_trip->>'driver_id')::bigint;
  v_date date := (p_trip->>'trip_date')::date;
  v_hours numeric := (p_trip->>'hours')::numeric;
  v_distance numeric := (p_trip->>'distance_km')::numeric;
  v_origin text := btrim(p_trip->>'origin');
  v_destination text := btrim(p_trip->>'destination');
  v_area text := p_trip->>'destination_area';
  v_status text := p_trip->>'status';
  v_old public.trips%rowtype;
  v_day public.driver_workdays%rowtype;
  v_policy public.driver_pay_policies%rowtype;
  v_rate numeric;
  v_entry_key uuid := nullif(p_trip->>'entry_key', '')::uuid;
begin
  perform public.driver_pay_assert_staff();
  -- One lock serializes financial mutations for this single-admin application.
  -- Save, generation and payment all take it before reading financial state.
  perform pg_advisory_xact_lock(814211, 1);
  if v_id is null and v_entry_key is not null then
    select * into v_old from public.trips where entry_key = v_entry_key;
    if found then
      if row(v_old.driver_id,v_old.trip_date,v_old.hours,v_old.distance_km,v_old.origin,
        v_old.destination,v_old.destination_area,v_old.status) is distinct from
        row(v_driver,v_date,v_hours,v_distance,v_origin,v_destination,v_area,v_status) then
        raise exception 'Retry conflict: this request was saved with different details. Reload the trip list and edit that saved trip.';
      end if;
      return v_old.id;
    end if;
  end if;
  if v_driver is null or v_date is null or coalesce(v_origin, '') = ''
    or coalesce(v_destination, '') = '' or length(v_origin) > 200 or length(v_destination) > 200
    or v_area is null or v_area not in ('metro_manila', 'outside_metro')
    or v_status is null or v_status not in ('scheduled', 'in_progress', 'completed', 'cancelled')
    or v_hours is null or v_hours::text in ('NaN', 'Infinity', '-Infinity')
    or v_distance is null or v_distance::text in ('NaN', 'Infinity', '-Infinity')
    or v_hours < 0 or v_hours > 24 or v_distance < 0 or v_distance > 999999
    or v_hours <> round(v_hours, 2) or v_distance <> round(v_distance, 2) then
    raise exception 'Enter a valid driver, date, route, area, status, distance and hours (up to two decimal places).';
  end if;
  if v_date < '2026-11-10'::date then
    raise exception 'Historical trips are read-only; this pay policy starts November 10, 2026.';
  end if;
  if v_status = 'completed' and (v_hours <= 0 or (v_area = 'outside_metro' and v_distance <= 0)) then
    raise exception 'Completed trips require working hours and outside trips require positive distance.';
  end if;
  if v_status = 'completed' and v_date > public.driver_pay_today() then
    raise exception 'Future work cannot be marked completed. Use Scheduled until the work date.';
  end if;
  if not exists (select 1 from public.drivers where id = v_driver and employment_status = 'active') then
    raise exception 'Choose an active driver.';
  end if;
  if v_id is not null then
    select * into v_old from public.trips where id = v_id;
    if not found then raise exception 'Trip not found.'; end if;
    if v_old.destination_area is null then raise exception 'Historical trips are read-only.'; end if;
    perform public.driver_pay_assert_unlocked(v_old.driver_id, v_old.trip_date);
  end if;
  perform public.driver_pay_assert_unlocked(v_driver, v_date);
  select * into v_day from public.driver_workdays where driver_id = v_driver and work_date = v_date;
  if not found then
    select * into v_policy from public.driver_pay_policies where effective_from <= v_date
      order by effective_from desc limit 1;
    if not found then raise exception 'No pay policy exists for this work date.'; end if;
    insert into public.driver_workdays
      (driver_id, work_date, policy_id, hourly_rate, distance_rate, regular_hours, overtime_multiplier, outside_premium)
    values (v_driver, v_date, v_policy.id, v_policy.hourly_rate, v_policy.distance_rate,
      v_policy.regular_hours, v_policy.overtime_multiplier, v_policy.outside_premium)
    returning * into v_day;
  end if;
  v_rate := case when v_area = 'outside_metro' then v_day.distance_rate else v_day.hourly_rate end;
  if v_status = 'completed' and v_hours + coalesce((select sum(hours) from public.trips
    where driver_id = v_driver and trip_date = v_date and status = 'completed'
      and (v_id is null or id <> v_id)), 0) > 24 then
    raise exception 'A driver cannot have more than 24 working hours in one day.';
  end if;
  if v_id is null then
    insert into public.trips (driver_id, trip_date, origin, destination, destination_area,
      distance_km, hours, pay_basis, rate, total_pay, status, created_by, entry_key)
    values (v_driver, v_date, v_origin, v_destination, v_area, v_distance, v_hours,
      case when v_area = 'outside_metro' then 'distance' else 'hours' end,
      v_rate, case when v_status = 'completed' then round(v_rate *
        case when v_area = 'outside_metro' then v_distance else v_hours end, 2) else 0 end,
      v_status, auth.uid(), v_entry_key) returning id into v_id;
  else
    update public.trips set driver_id = v_driver, trip_date = v_date, origin = v_origin,
      destination = v_destination, destination_area = v_area, distance_km = v_distance, hours = v_hours,
      pay_basis = case when v_area = 'outside_metro' then 'distance' else 'hours' end,
      rate = v_rate, total_pay = case when v_status = 'completed' then round(v_rate *
        case when v_area = 'outside_metro' then v_distance else v_hours end, 2) else 0 end,
      status = v_status where id = v_id;
  end if;
  return v_id;
end;
$$;

create or replace function public.generate_driver_payroll(p_start date, p_end date) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  v_period public.payroll_periods%rowtype;
  v_driver bigint;
  v_allowance numeric;
  v_deductions numeric;
  v_totals record;
begin
  perform public.driver_pay_assert_staff();
  perform pg_advisory_xact_lock(814211, 1);
  if p_start is null or p_end is null or p_end < p_start then raise exception 'Choose a valid date range.'; end if;
  if p_start < '2026-11-10'::date then
    raise exception 'Historical payroll is preserved; new policy generation starts November 10, 2026.';
  end if;
  if p_end > public.driver_pay_today() then raise exception 'A payroll period cannot end in the future.'; end if;
  select * into v_period from public.payroll_periods where start_date = p_start and end_date = p_end;
  if found then
    if v_period.calculation_mode = 'legacy' then raise exception 'Legacy payroll is preserved and cannot be regenerated.'; end if;
    if v_period.status <> 'open' or exists (select 1 from public.payroll_records
      where payroll_period_id = v_period.id and status = 'paid') then
      raise exception 'This period contains finalized or paid payroll and is locked.';
    end if;
  else
    if exists (select 1 from public.payroll_periods where start_date <= p_end and end_date >= p_start) then
      raise exception 'This date range overlaps an existing payroll period. Select that period instead.';
    end if;
    insert into public.payroll_periods (start_date, end_date) values (p_start, p_end) returning * into v_period;
  end if;
  if exists (select 1 from public.trips where trip_date between p_start and p_end
    and status = 'completed' and destination_area is null) then
    raise exception 'This range contains unclassified legacy completed trips. Preserve historical payroll and review these entries before creating a new run.';
  end if;
  for v_driver in
    select driver_id from public.driver_daily_pay where work_date between p_start and p_end
    union select driver_id from public.payroll_records where payroll_period_id = v_period.id
  loop
    select coalesce(sum(total_trips),0)::integer as trips, coalesce(sum(total_distance_km),0) as km,
      coalesce(sum(total_hours),0) as hours, coalesce(sum(total_pay),0) as pay
    into v_totals from public.driver_daily_pay where driver_id = v_driver and work_date between p_start and p_end;
    select allowance, deductions into v_allowance, v_deductions from public.payroll_records
      where payroll_period_id = v_period.id and driver_id = v_driver;
    v_allowance := coalesce(v_allowance, 0); v_deductions := coalesce(v_deductions, 0);
    if v_totals.trips = 0 and v_allowance = 0 and v_deductions = 0 then
      delete from public.payroll_records where payroll_period_id = v_period.id and driver_id = v_driver;
      continue;
    end if;
    insert into public.payroll_records
      (payroll_period_id, driver_id, total_trips, total_distance_km, total_hours,
       base_pay, allowance, deductions, net_pay, source_fingerprint)
    values (v_period.id, v_driver, v_totals.trips, v_totals.km, v_totals.hours, v_totals.pay,
      v_allowance, v_deductions, v_totals.pay + v_allowance - v_deductions,
      public.driver_pay_fingerprint(v_driver, p_start, p_end, v_allowance, v_deductions))
    on conflict (payroll_period_id, driver_id) do update set
      total_trips = excluded.total_trips, total_distance_km = excluded.total_distance_km,
      total_hours = excluded.total_hours, base_pay = excluded.base_pay,
      net_pay = excluded.net_pay, source_fingerprint = excluded.source_fingerprint,
      payment_version = gen_random_uuid();
  end loop;
  return v_period.id;
end;
$$;

drop function if exists public.pay_driver_payroll(bigint);
create or replace function public.pay_driver_payroll(
  p_record_id bigint, p_expected_version uuid, p_expected_net numeric
) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_record public.payroll_records%rowtype;
  v_period public.payroll_periods%rowtype;
begin
  perform public.driver_pay_assert_staff();
  perform pg_advisory_xact_lock(814211, 1);
  select * into v_record from public.payroll_records where id = p_record_id for update;
  if not found then raise exception 'Payroll record not found.'; end if;
  if v_record.status = 'paid' then return; end if;
  if p_expected_version is distinct from v_record.payment_version
    or p_expected_net is distinct from v_record.net_pay then
    raise exception 'Payroll changed since you reviewed it. Reload and review the saved amount before payment.';
  end if;
  select * into v_period from public.payroll_periods where id = v_record.payroll_period_id;
  if v_period.end_date > public.driver_pay_today() then raise exception 'A future-ended period cannot be settled yet.'; end if;
  -- Legacy pending records are paid as saved; never silently recompute history.
  if v_period.calculation_mode = 'daily_v1' and v_period.start_date >= '2026-11-10'::date and (exists (
    select 1 from public.payroll_records pr where pr.payroll_period_id = v_period.id
      and pr.status = 'pending' and (pr.source_fingerprint is null
        or pr.source_fingerprint <> public.driver_pay_fingerprint(pr.driver_id,
          v_period.start_date, v_period.end_date, pr.allowance, pr.deductions))
  ) or exists (
    select 1 from public.driver_daily_pay d
    where d.work_date between v_period.start_date and v_period.end_date
      and not exists (select 1 from public.payroll_records pr
        where pr.payroll_period_id = v_period.id and pr.driver_id = d.driver_id)
  )) then
    raise exception 'Payroll is stale. Refresh this period before marking it paid.';
  end if;
  if exists (select 1 from public.payroll_records where payroll_period_id = v_period.id
    and status = 'pending' and net_pay < 0) then
    raise exception 'Negative net pay must be resolved for every driver before payment.';
  end if;
  update public.payroll_records set status = 'paid', paid_at = now(), paid_by = auth.uid() where id = p_record_id;
  -- Lock the entire period after the first payment, so remaining records cannot
  -- be regenerated and paid amounts never drift from the completed pay run.
  update public.payroll_periods set status = case when exists (
    select 1 from public.payroll_records where payroll_period_id = v_period.id and status = 'pending'
  ) then 'finalized' else 'paid' end where id = v_period.id;
end;
$$;

revoke all on function public.driver_pay_assert_staff() from public, authenticated, anon;
revoke all on function public.driver_pay_today() from public, authenticated, anon;
revoke all on function public.driver_pay_assert_unlocked(bigint,date) from public, authenticated, anon;
revoke all on function public.driver_pay_fingerprint(bigint,date,date,numeric,numeric) from public, authenticated, anon;
revoke all on function public.save_driver_trip(jsonb) from public, anon;
revoke all on function public.generate_driver_payroll(date,date) from public, anon;
revoke all on function public.pay_driver_payroll(bigint,uuid,numeric) from public, anon;
grant execute on function public.save_driver_trip(jsonb) to authenticated;
grant execute on function public.generate_driver_payroll(date,date) to authenticated;
grant execute on function public.pay_driver_payroll(bigint,uuid,numeric) to authenticated;

notify pgrst, 'reload schema';
commit;
