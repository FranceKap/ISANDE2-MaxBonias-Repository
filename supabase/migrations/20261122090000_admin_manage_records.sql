-- Admin management: add/edit drivers, and delete drivers, trucks and phones.
-- Logs and records are never deleted here: trips, payroll, cash advances,
-- workday pay snapshots, GPS assignments and positions stay intact. An item
-- that has any of that history cannot be deleted; deactivate it instead.
begin;

-- Validated create/update for drivers (staff). Returns the driver id.
create or replace function public.save_driver(p_driver jsonb) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  v_id bigint := nullif(p_driver->>'id', '')::bigint;
  v_employee text := upper(btrim(p_driver->>'employee_id'));
  v_first text := btrim(p_driver->>'first_name');
  v_last text := btrim(p_driver->>'last_name');
  v_gender text := nullif(btrim(coalesce(p_driver->>'gender', '')), '');
  v_license text := nullif(upper(btrim(coalesce(p_driver->>'license_number', ''))), '');
  v_status text := coalesce(nullif(p_driver->>'employment_status', ''), 'active');
  v_birth date; v_hire date; v_expiry date;
  v_today date := (statement_timestamp() at time zone 'Asia/Manila')::date;
begin
  if auth.uid() is null or not public.is_staff() then
    raise exception 'An authorized staff profile is required.' using errcode = '42501';
  end if;
  begin
    v_birth := nullif(p_driver->>'birth_date', '')::date;
    v_hire := nullif(p_driver->>'date_of_hire', '')::date;
    v_expiry := nullif(p_driver->>'license_expiry', '')::date;
  exception when others then
    raise exception 'Enter dates as valid calendar dates.' using errcode = '22023';
  end;
  if v_employee is null or v_employee !~ '^[A-Z0-9][A-Z0-9-]{1,29}$' then
    raise exception 'Enter an employee ID using letters, numbers and dashes (for example EMP-5500).' using errcode = '22023';
  end if;
  if v_first is null or length(v_first) not between 1 and 60 or v_last is null or length(v_last) not between 1 and 60 then
    raise exception 'Enter the driver''s first and last name.' using errcode = '22023';
  end if;
  if v_gender is not null and v_gender not in ('Male', 'Female', 'Other') then
    raise exception 'Choose Male, Female or Other for gender.' using errcode = '22023';
  end if;
  if v_license is not null and v_license !~ '^[A-Z0-9-]{4,30}$' then
    raise exception 'Enter a valid license number (letters, numbers and dashes).' using errcode = '22023';
  end if;
  if v_status not in ('active', 'on_leave', 'inactive') then
    raise exception 'Choose a valid employment status.' using errcode = '22023';
  end if;
  if v_birth is not null and v_birth > v_today then
    raise exception 'Birth date cannot be in the future.' using errcode = '22023';
  end if;
  if v_hire is not null and v_hire > v_today then
    raise exception 'Date of hire cannot be in the future.' using errcode = '22023';
  end if;
  if v_birth is not null and v_hire is not null and v_hire < (v_birth + interval '18 years')::date then
    raise exception 'A driver must be at least 18 years old on the date of hire.' using errcode = '22023';
  end if;
  if exists (select 1 from public.drivers where upper(employee_id) = v_employee and (v_id is null or id <> v_id)) then
    raise exception 'Another driver already uses employee ID %.', v_employee using errcode = '23505';
  end if;

  if v_id is null then
    insert into public.drivers (employee_id, first_name, last_name, birth_date, date_of_hire, gender,
      license_number, license_expiry, employment_status)
    values (v_employee, v_first, v_last, v_birth, v_hire, v_gender, v_license, v_expiry, v_status)
    returning id into v_id;
  else
    update public.drivers set employee_id = v_employee, first_name = v_first, last_name = v_last,
      birth_date = v_birth, date_of_hire = v_hire, gender = v_gender, license_number = v_license,
      license_expiry = v_expiry, employment_status = v_status
    where id = v_id;
    if not found then raise exception 'Driver not found.'; end if;
  end if;
  return v_id;
end $$;

-- Delete a driver that has no history (admin).
create or replace function public.delete_driver(p_id bigint) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or not public.is_admin() then
    raise exception 'Only an admin can delete drivers.' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(814212, 1);
  if not exists (select 1 from public.drivers where id = p_id) then raise exception 'Driver not found.'; end if;
  if exists (select 1 from public.trips where driver_id = p_id)
    or exists (select 1 from public.payroll_records where driver_id = p_id)
    or exists (select 1 from public.cash_advances where driver_id = p_id)
    or exists (select 1 from public.driver_workdays where driver_id = p_id)
    or exists (select 1 from public.gps_devices where driver_id = p_id)
    or exists (select 1 from public.gps_assignments where driver_id = p_id)
    or exists (select 1 from public.gps_positions where driver_id = p_id) then
    raise exception 'This driver has trips, payroll or GPS history, which must be kept. Set their status to Inactive instead.'
      using errcode = '23503';
  end if;
  delete from public.drivers where id = p_id;
end $$;

-- Delete a truck that has never had a phone or location history (admin).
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
  delete from public.trucks where id = p_id;
end $$;

-- Delete a phone that has never reported a location (admin).
-- Its setup-only assignments, credential and rate-limit rows are removed with it.
create or replace function public.gps_delete_device(p_id bigint) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.gps_require_admin(); perform pg_advisory_xact_lock(814212, 1);
  if not exists (select 1 from public.gps_devices where id = p_id) then raise exception 'Phone not found.'; end if;
  if exists (select 1 from public.gps_positions where device_id = p_id)
    or exists (select 1 from public.gps_latest_positions where device_id = p_id) then
    raise exception 'This phone has reported locations, which must be kept. Use "Disable selected phone" instead.'
      using errcode = '23503';
  end if;
  update public.gps_devices set assignment_id = null where id = p_id;
  delete from private.gps_rate_limits where device_id = p_id;
  delete from private.gps_device_secrets where device_id = p_id;
  delete from public.gps_assignments where device_id = p_id;
  delete from public.gps_devices where id = p_id;
end $$;

revoke all on function public.save_driver(jsonb), public.delete_driver(bigint),
  public.gps_delete_truck(bigint), public.gps_delete_device(bigint) from public, anon;
grant execute on function public.save_driver(jsonb), public.delete_driver(bigint),
  public.gps_delete_truck(bigint), public.gps_delete_device(bigint) to authenticated;
notify pgrst, 'reload schema';
commit;
