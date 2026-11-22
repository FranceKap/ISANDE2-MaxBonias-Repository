-- Cash advances and pay-rate management.
-- * Staff record cash advances; an advance not yet deducted can be removed.
-- * Payroll generation deducts each driver's outstanding advances (oldest first)
--   as far as that period's pay allows; the rest carries over to a later period.
--   Net pay never goes negative because of an advance.
-- * Admins add future-dated pay policies; past policies are never changed.
begin;

create or replace function public.record_cash_advance(p_advance jsonb) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  v_driver bigint := nullif(p_advance->>'driver_id', '')::bigint;
  v_amount numeric;
  v_date date;
  v_notes text := nullif(btrim(coalesce(p_advance->>'notes', '')), '');
  v_id bigint;
begin
  perform public.driver_pay_assert_staff();
  begin
    v_amount := (p_advance->>'amount')::numeric;
    v_date := (p_advance->>'date_given')::date;
  exception when others then
    raise exception 'Enter a valid amount and date.' using errcode = '22023';
  end;
  if v_amount is null or v_amount <= 0 or v_amount > 1000000 or v_amount <> round(v_amount, 2) then
    raise exception 'Enter an amount greater than zero with at most two decimal places.' using errcode = '22023';
  end if;
  if v_date is null or v_date > public.driver_pay_today() then
    raise exception 'The date given cannot be in the future.' using errcode = '22023';
  end if;
  if v_notes is not null and length(v_notes) > 200 then
    raise exception 'Keep notes under 200 characters.' using errcode = '22023';
  end if;
  if not exists (select 1 from public.drivers where id = v_driver and employment_status <> 'inactive') then
    raise exception 'Choose an active driver.' using errcode = '22023';
  end if;
  insert into public.cash_advances (driver_id, amount, date_given, notes)
    values (v_driver, v_amount, v_date, v_notes) returning id into v_id;
  return v_id;
end $$;

create or replace function public.delete_cash_advance(p_id bigint) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.driver_pay_assert_staff();
  perform pg_advisory_xact_lock(814211, 1);
  if not exists (select 1 from public.cash_advances where id = p_id) then raise exception 'Cash advance not found.'; end if;
  if exists (select 1 from public.cash_advances where id = p_id and payroll_period_id is not null) then
    raise exception 'This advance has already been deducted in payroll and must be kept.' using errcode = '23503';
  end if;
  delete from public.cash_advances where id = p_id;
end $$;

create or replace function public.save_pay_policy(p_policy jsonb) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  v_from date; v_hourly numeric; v_distance numeric; v_regular numeric; v_ot numeric; v_premium numeric;
  v_id bigint;
begin
  if auth.uid() is null or not public.is_admin() then
    raise exception 'Only an admin can change pay rates.' using errcode = '42501';
  end if;
  begin
    v_from := (p_policy->>'effective_from')::date;
    v_hourly := (p_policy->>'hourly_rate')::numeric;
    v_distance := (p_policy->>'distance_rate')::numeric;
    v_regular := (p_policy->>'regular_hours')::numeric;
    v_ot := (p_policy->>'overtime_multiplier')::numeric;
    v_premium := (p_policy->>'outside_premium')::numeric;
  exception when others then
    raise exception 'Enter valid numbers and an effective date.' using errcode = '22023';
  end;
  if v_from is null or v_from <= public.driver_pay_today() then
    raise exception 'New rates must start after today. Past and current rates are kept for history.' using errcode = '22023';
  end if;
  if exists (select 1 from public.driver_pay_policies where effective_from >= v_from) then
    raise exception 'A rate already starts on or after that date. Remove it first or choose a later date.' using errcode = '22023';
  end if;
  if v_hourly is null or v_hourly <= 0 or v_hourly > 100000 or v_distance is null or v_distance <= 0 or v_distance > 100000
    or v_regular is null or v_regular <= 0 or v_regular > 24 or v_ot is null or v_ot < 1 or v_ot > 5
    or v_premium is null or v_premium < 0 or v_premium > 5 then
    raise exception 'Check the rates: hourly and per-km rates above zero, 1-24 regular hours, overtime multiplier of at least 1, premium of 0-500%%.'
      using errcode = '22023';
  end if;
  insert into public.driver_pay_policies (effective_from, hourly_rate, distance_rate, regular_hours, overtime_multiplier, outside_premium)
    values (v_from, v_hourly, v_distance, v_regular, v_ot, v_premium) returning id into v_id;
  return v_id;
end $$;

create or replace function public.delete_pay_policy(p_id bigint) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or not public.is_admin() then
    raise exception 'Only an admin can change pay rates.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.driver_pay_policies where id = p_id) then raise exception 'Pay rate not found.'; end if;
  if exists (select 1 from public.driver_pay_policies where id = p_id and effective_from <= public.driver_pay_today())
    or exists (select 1 from public.driver_workdays where policy_id = p_id) then
    raise exception 'This rate is already in effect or used by recorded workdays, so it is kept for history.' using errcode = '23503';
  end if;
  delete from public.driver_pay_policies where id = p_id;
end $$;

-- Payroll generation, unchanged except for automatic cash-advance deductions.
create or replace function public.generate_driver_payroll(p_start date, p_end date) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  v_period public.payroll_periods%rowtype;
  v_driver bigint;
  v_allowance numeric;
  v_deductions numeric;
  v_manual numeric;
  v_applied numeric;
  v_available numeric;
  v_advance record;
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

    -- Separate manually entered deductions from advances applied by a previous run,
    -- release those advances, then re-apply outstanding advances oldest first while
    -- they fit within this period's pay. Unapplied advances carry over.
    v_manual := greatest(v_deductions - coalesce((select sum(amount) from public.cash_advances
      where payroll_period_id = v_period.id and driver_id = v_driver), 0), 0);
    update public.cash_advances set payroll_period_id = null
      where payroll_period_id = v_period.id and driver_id = v_driver;
    v_applied := 0;
    v_available := v_totals.pay + v_allowance - v_manual;
    for v_advance in
      select id, amount from public.cash_advances
      where driver_id = v_driver and payroll_period_id is null and date_given <= p_end
      order by date_given, id
    loop
      exit when v_applied + v_advance.amount > v_available;
      update public.cash_advances set payroll_period_id = v_period.id where id = v_advance.id;
      v_applied := v_applied + v_advance.amount;
    end loop;
    v_deductions := v_manual + v_applied;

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
      deductions = excluded.deductions,
      net_pay = excluded.net_pay, source_fingerprint = excluded.source_fingerprint,
      payment_version = gen_random_uuid();
  end loop;
  return v_period.id;
end;
$$;

revoke all on function public.record_cash_advance(jsonb), public.delete_cash_advance(bigint),
  public.save_pay_policy(jsonb), public.delete_pay_policy(bigint) from public, anon;
grant execute on function public.record_cash_advance(jsonb), public.delete_cash_advance(bigint),
  public.save_pay_policy(jsonb), public.delete_pay_policy(bigint) to authenticated;
notify pgrst, 'reload schema';
commit;
