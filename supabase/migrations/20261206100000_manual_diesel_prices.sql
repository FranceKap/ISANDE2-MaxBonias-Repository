begin;

-- Admins can set the diesel price themselves.
--
-- A manual price covers seven days from the date the admin chooses. For any
-- route, the newest price that has started by the route's date is used; when a
-- manual price and a DOE report start on the same day, the manual price wins.
-- A manual price that covers today also stops the automatic DOE check. Removing
-- a manual price falls back to DOE prices. Every change is in the audit log.

alter table public.diesel_prices add column if not exists source text not null default 'doe'
  check (source in ('doe', 'manual'));
alter table public.diesel_prices alter column source_url drop not null;
alter table public.diesel_prices add constraint diesel_prices_source_url_required
  check (source = 'manual' or source_url is not null);
alter table public.diesel_prices drop constraint if exists diesel_prices_region_week_start_key;
alter table public.diesel_prices add constraint diesel_prices_region_week_source_key unique (region, week_start, source);

drop trigger if exists audit_row on public.diesel_prices;
create trigger audit_row after insert or update or delete on public.diesel_prices
  for each row execute function public.audit_row();

create or replace function public.set_diesel_price(p_price jsonb) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  v_today date := (clock_timestamp() at time zone 'Asia/Manila')::date;
  v_start date; v_low numeric; v_high numeric; v_common numeric; v_id bigint;
begin
  if auth.uid() is null or not public.is_admin() then
    raise exception 'Only an admin can set diesel prices.' using errcode = '42501';
  end if;
  begin
    v_start := coalesce(nullif(p_price->>'week_start', '')::date, v_today);
    v_low := (p_price->>'price_low')::numeric;
    v_high := (p_price->>'price_high')::numeric;
    v_common := nullif(p_price->>'price_common', '')::numeric;
  exception when others then
    raise exception 'Enter prices as peso amounts per litre and a valid start date.' using errcode = '22023';
  end;
  if v_low is null or v_high is null or v_low <= 0 or v_high >= 300 or v_low > v_high then
    raise exception 'Enter a lowest and highest diesel price per litre, with the lowest not above the highest.' using errcode = '22023';
  end if;
  if v_common is not null and (v_common < v_low or v_common > v_high) then
    raise exception 'The typical price must be between the lowest and highest price.' using errcode = '22023';
  end if;
  if v_start > v_today + 31 or v_start < v_today - 366 then
    raise exception 'Choose a start date within the past year or the next month.' using errcode = '22023';
  end if;
  insert into public.diesel_prices (source, week_start, week_end, price_low, price_high, price_common, source_url)
  values ('manual', v_start, v_start + 6, round(v_low, 2), round(v_high, 2), round(v_common, 2), null)
  on conflict (region, week_start, source) do update set
    week_end = excluded.week_end, price_low = excluded.price_low, price_high = excluded.price_high,
    price_common = excluded.price_common, fetched_at = clock_timestamp()
  returning id into v_id;
  return v_id;
end $$;

create or replace function public.delete_diesel_price(p_id bigint) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or not public.is_admin() then
    raise exception 'Only an admin can remove diesel prices.' using errcode = '42501';
  end if;
  delete from public.diesel_prices where id = p_id and source = 'manual';
  if not found then raise exception 'Only a diesel price set by an admin can be removed.' using errcode = '22023'; end if;
end $$;

-- Same as 20261206090000_diesel_price_estimates, preferring a manual price over
-- a DOE report that starts on the same day, and saying which one was used.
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

  select * into v_price from public.diesel_prices where week_start <= p_date
    order by week_start desc, (source = 'manual') desc limit 1;
  if not found then
    select * into v_price from public.diesel_prices order by week_start desc, (source = 'manual') desc limit 1;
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
    'price_source', v_price.source,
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

revoke all on function public.set_diesel_price(jsonb), public.delete_diesel_price(bigint),
  public.gps_fuel_estimate(bigint, date) from public, anon, authenticated;
grant execute on function public.set_diesel_price(jsonb), public.delete_diesel_price(bigint),
  public.gps_fuel_estimate(bigint, date) to authenticated;

notify pgrst, 'reload schema';
commit;
