begin;

-- Expected fuel cost for a recorded route.
--
-- Weekly Metro Manila (NCR) diesel prices come from the Department of Energy's
-- price monitoring reports. The diesel-prices Edge Function reads the newest
-- report and saves its overall low, high and common price per litre here.
-- The route's estimated litres are widened by an allowance (default ±15%) for
-- traffic, idling and load, and priced at the week's low and high to give the
-- owner a range of what a fill-up for that route should cost.

create table public.diesel_prices (
  id bigint generated always as identity primary key,
  region text not null default 'NCR' check (region = 'NCR'),
  week_start date not null,
  week_end date not null check (week_end >= week_start and week_end <= week_start + 13),
  price_low numeric(7,2) not null,
  price_high numeric(7,2) not null,
  price_common numeric(7,2),
  source_url text not null unique check (source_url ~ '^https://'),
  fetched_at timestamptz not null default clock_timestamp(),
  check (price_low > 0 and price_low <= price_high and price_high < 300),
  check (price_common is null or price_common between price_low and price_high),
  unique (region, week_start)
);
alter table public.diesel_prices enable row level security;
revoke all on public.diesel_prices from public, anon, authenticated;
grant select on public.diesel_prices to authenticated;
create policy staff_select on public.diesel_prices for select to authenticated using ((select public.is_staff()));

-- When the Edge Function last looked for a new report (one row).
create table private.diesel_price_checks (
  id boolean primary key default true check (id),
  last_checked_at timestamptz not null
);
alter table private.diesel_price_checks enable row level security;
revoke all on private.diesel_price_checks from public, anon, authenticated;

-- Fuel estimate settings (one row). usage_margin_pct widens estimated litres.
create table public.fuel_settings (
  id boolean primary key default true check (id),
  usage_margin_pct numeric(4,1) not null default 15 check (usage_margin_pct between 0 and 50),
  updated_at timestamptz not null default now()
);
insert into public.fuel_settings (id) values (true) on conflict do nothing;
alter table public.fuel_settings enable row level security;
revoke all on public.fuel_settings from public, anon, authenticated;
grant select on public.fuel_settings to authenticated;
create policy staff_select on public.fuel_settings for select to authenticated using ((select public.is_staff()));
drop trigger if exists audit_row on public.fuel_settings;
create trigger audit_row after insert or update or delete on public.fuel_settings
  for each row execute function public.audit_row();

create or replace function public.set_fuel_usage_margin(p_pct numeric) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or not public.is_admin() then
    raise exception 'Only an admin can change fuel estimate settings.' using errcode = '42501';
  end if;
  if p_pct is null or p_pct < 0 or p_pct > 50 then
    raise exception 'Enter a fuel usage allowance from 0 to 50 percent.' using errcode = '22023';
  end if;
  update public.fuel_settings set usage_margin_pct = round(p_pct, 1), updated_at = clock_timestamp() where id;
end $$;

-- Called with the signed-in user's token before the Edge Function goes to DOE.
-- True when the stored price no longer covers today and nobody has checked in
-- the last six hours; marks the check so concurrent visitors do not repeat it.
create or replace function public.diesel_price_check_due() returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_today date := (clock_timestamp() at time zone 'Asia/Manila')::date;
  v_now timestamptz := clock_timestamp();
begin
  if auth.uid() is null or not public.is_staff() then
    raise exception 'An authorized staff profile is required.' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(814212, 2);
  if exists (select 1 from public.diesel_prices where week_end >= v_today) then return false; end if;
  if exists (select 1 from private.diesel_price_checks where last_checked_at > v_now - interval '6 hours') then
    return false;
  end if;
  insert into private.diesel_price_checks (id, last_checked_at) values (true, v_now)
    on conflict (id) do update set last_checked_at = excluded.last_checked_at;
  return true;
end $$;

-- Called by the Edge Function with the service role to store a parsed report.
create or replace function public.diesel_price_save(p_report jsonb) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_id bigint;
begin
  insert into public.diesel_prices (week_start, week_end, price_low, price_high, price_common, source_url)
  values ((p_report->>'week_start')::date, (p_report->>'week_end')::date,
    (p_report->>'price_low')::numeric, (p_report->>'price_high')::numeric,
    nullif(p_report->>'price_common', '')::numeric, p_report->>'source_url')
  on conflict do nothing
  returning id into v_id;
  return v_id is not null;
end $$;

-- Same as 20261204160000_fuel_consumption, plus a litres range and a cost range.
create or replace function public.gps_fuel_estimate(p_truck_id bigint, p_date date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_rate numeric; v_km numeric; v_liters numeric;
  v_margin numeric; v_low_l numeric; v_high_l numeric;
  v_price public.diesel_prices%rowtype;
  v_today date := (statement_timestamp() at time zone 'Asia/Manila')::date;
  v_stale boolean;
begin
  if auth.uid() is null or not public.is_staff() then
    raise exception 'An authorized staff profile is required.' using errcode='42501';
  end if;
  if p_date is null then
    raise exception 'Choose a Philippine date.' using errcode='22023';
  end if;
  select fuel_rate_km_per_l into v_rate from public.trucks where id = p_truck_id;
  if not found then raise exception 'Truck not found.' using errcode='22023'; end if;
  select gps_km into v_km from public.truck_daily_gps where truck_id = p_truck_id and work_date = p_date;
  v_km := coalesce(v_km, 0);
  select usage_margin_pct into v_margin from public.fuel_settings where id;
  v_margin := coalesce(v_margin, 15);

  -- The report for the route's week, else the closest earlier one, else the newest.
  select * into v_price from public.diesel_prices where week_start <= p_date order by week_start desc limit 1;
  if not found then
    select * into v_price from public.diesel_prices order by week_start desc limit 1;
  end if;
  v_stale := not exists (select 1 from public.diesel_prices where week_end >= v_today);

  if v_rate is not null then
    v_liters := round(v_km / v_rate, 2);
    v_low_l := round(v_km / v_rate * (1 - v_margin / 100), 2);
    v_high_l := round(v_km / v_rate * (1 + v_margin / 100), 2);
  end if;

  return jsonb_build_object(
    'distance_km', round(v_km, 2),
    'fuel_rate_km_per_l', v_rate,
    'estimated_liters', v_liters,
    'liters_low', v_low_l,
    'liters_high', v_high_l,
    'usage_margin_pct', v_margin,
    'price_low', v_price.price_low,
    'price_high', v_price.price_high,
    'price_common', v_price.price_common,
    'price_week_start', v_price.week_start,
    'price_week_end', v_price.week_end,
    'price_source_url', v_price.source_url,
    'price_stale', v_stale,
    'cost_low', case when v_low_l is not null and v_price.id is not null then round(v_low_l * v_price.price_low, 2) end,
    'cost_high', case when v_high_l is not null and v_price.id is not null then round(v_high_l * v_price.price_high, 2) end,
    'cost_typical', case when v_liters is not null and v_price.price_common is not null then round(v_liters * v_price.price_common, 2) end
  );
end $$;

revoke all on function public.set_fuel_usage_margin(numeric), public.diesel_price_check_due(),
  public.diesel_price_save(jsonb), public.gps_fuel_estimate(bigint, date) from public, anon, authenticated;
grant execute on function public.set_fuel_usage_margin(numeric), public.diesel_price_check_due(),
  public.gps_fuel_estimate(bigint, date) to authenticated;
grant execute on function public.diesel_price_save(jsonb) to service_role;

-- Week of 24-30 November 2026, from DOE's NCR price monitoring report, so
-- estimates work before the first automatic check.
insert into public.diesel_prices (week_start, week_end, price_low, price_high, price_common, source_url)
values ('2026-11-24', '2026-11-30', 78.20, 87.70, 84.00,
  'https://d24qbtp4vooyzi.cloudfront.net/api/media/file/NCR%20LF%20Price%20Monitoring%2024-30%20November%202026.pdf?prefix=dev%2Fmedia')
on conflict do nothing;

notify pgrst, 'reload schema';
commit;
