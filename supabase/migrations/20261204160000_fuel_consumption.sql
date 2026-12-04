begin;

-- Estimated fuel consumption: each truck gets an optional fuel-consumption rate
-- (kilometres per litre). The recorded GPS distance for a Philippine work date
-- is divided by that rate to estimate how much fuel the truck used.
alter table public.trucks add column fuel_rate_km_per_l numeric
  constraint trucks_fuel_rate_range check (fuel_rate_km_per_l is null or (fuel_rate_km_per_l > 0 and fuel_rate_km_per_l <= 100));

-- Extend the truck-save routine to accept and validate the new rate.
create or replace function public.gps_save_truck(p_truck jsonb) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  v_id bigint := nullif(p_truck->>'id','')::bigint;
  v_plate text := upper(regexp_replace(p_truck->>'plate_number','[\s-]','','g'));
  v_name text := btrim(p_truck->>'name');
  v_active boolean := coalesce((p_truck->>'is_active')::boolean,true);
  v_fuel numeric;
begin
  perform private.gps_require_admin(); perform pg_advisory_xact_lock(814212,1);
  if v_plate is null or v_plate !~ '^[A-Z0-9]{3,20}$' or v_name is null or length(v_name) not between 1 and 100 then
    raise exception 'Enter a valid plate number and truck name.' using errcode='22023';
  end if;
  begin
    v_fuel := nullif(btrim(coalesce(p_truck->>'fuel_rate_km_per_l','')),'')::numeric;
  exception when others then
    raise exception 'Enter the fuel consumption rate as a number of kilometres per litre.' using errcode='22023';
  end;
  if v_fuel is not null and not (v_fuel > 0 and v_fuel <= 100) then
    raise exception 'Enter a fuel consumption rate greater than 0 and at most 100 km per litre.' using errcode='22023';
  end if;
  if v_id is null then
    insert into public.trucks(plate_number,name,is_active,fuel_rate_km_per_l)
      values(v_plate,v_name,v_active,v_fuel) returning id into v_id;
  else
    update public.trucks set plate_number=v_plate,name=v_name,is_active=v_active,fuel_rate_km_per_l=v_fuel
      where id=v_id;
    if not found then raise exception 'Truck not found.'; end if;
  end if;
  return v_id;
end $$;

-- Estimate the fuel a truck used on one Philippine date from its recorded GPS
-- distance (from public.truck_daily_gps) and its fuel-consumption rate.
create or replace function public.gps_fuel_estimate(p_truck_id bigint, p_date date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_rate numeric;
  v_km numeric;
  v_liters numeric;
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
  if v_rate is null then
    return jsonb_build_object('distance_km', round(v_km, 2), 'fuel_rate_km_per_l', null, 'estimated_liters', null);
  end if;
  v_liters := round((v_km / v_rate)::numeric, 2);
  return jsonb_build_object('distance_km', round(v_km, 2), 'fuel_rate_km_per_l', v_rate, 'estimated_liters', v_liters);
end $$;

revoke all on function public.gps_fuel_estimate(bigint, date) from public, anon;
grant execute on function public.gps_fuel_estimate(bigint, date) to authenticated;

notify pgrst, 'reload schema';
commit;
