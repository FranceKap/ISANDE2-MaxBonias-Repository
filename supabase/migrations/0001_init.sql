-- FleetFlow — trip-based payroll tracking
-- Migration 0001: schema, views, RLS, policies.
-- Target: Supabase project zthgjppxrhpcxwfxkwcf, schema public.
-- Idempotent: safe to re-run.

-- ---------------------------------------------------------------------------
-- 1. profiles — one row per Supabase Auth user (no email/password here)
-- ---------------------------------------------------------------------------
create table if not exists public.profiles (
  id          uuid primary key default gen_random_uuid()
                  references auth.users (id) on delete cascade,
  username    text not null unique,
  role        text not null check (role in ('admin', 'manager', 'finance')),
  language    text not null default 'en' check (language in ('en', 'fil')),
  created_at  timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- 2. drivers
-- ---------------------------------------------------------------------------
create table if not exists public.drivers (
  id                 bigint generated always as identity primary key,
  employee_id        text not null unique,
  first_name         text not null,
  last_name          text not null,
  birth_date         date,
  date_of_hire       date,
  gender             text,
  license_number     text,
  license_expiry     date,
  photo_url          text,
  employment_status  text not null default 'active'
                     check (employment_status in ('active', 'on_leave', 'inactive')),
  constraint drivers_hire_age_check check (
    birth_date is null
    or date_of_hire is null
    or date_of_hire >= (birth_date + interval '18 years')::date
  )
);

-- ---------------------------------------------------------------------------
-- 3. pay_rates — distance (PHP/km) or hours (PHP/hour)
-- ---------------------------------------------------------------------------
create table if not exists public.pay_rates (
  id             bigint generated always as identity primary key,
  pay_basis      text not null check (pay_basis in ('distance', 'hours')),
  rate           numeric(10,2) not null check (rate >= 0),
  effective_from date not null
);
create index if not exists pay_rates_basis_from_idx
  on public.pay_rates (pay_basis, effective_from desc);

-- ---------------------------------------------------------------------------
-- 4. payroll_periods
-- ---------------------------------------------------------------------------
create table if not exists public.payroll_periods (
  id          bigint generated always as identity primary key,
  start_date  date not null,
  end_date    date not null,
  status      text not null default 'open'
              check (status in ('open', 'finalized', 'paid')),
  created_at  timestamptz not null default now(),
  constraint payroll_periods_dates_check check (end_date >= start_date),
  constraint payroll_periods_range_key unique (start_date, end_date)
);

-- ---------------------------------------------------------------------------
-- 5. trips — rate is copied at logging time
-- ---------------------------------------------------------------------------
create table if not exists public.trips (
  id           bigint generated always as identity primary key,
  driver_id    bigint not null references public.drivers (id) on delete restrict,
  trip_date    date not null,
  origin       text not null,
  destination  text not null,
  distance_km  numeric(8,2) not null default 0 check (distance_km >= 0),
  hours        numeric(5,2) not null default 0 check (hours >= 0),
  pay_basis    text not null check (pay_basis in ('distance', 'hours')),
  rate         numeric(10,2) not null check (rate >= 0),
  total_pay    numeric(10,2) not null check (total_pay >= 0),
  status       text not null default 'completed'
               check (status in ('scheduled', 'in_progress', 'completed', 'cancelled')),
  created_by   uuid references public.profiles (id) on delete set null,
  created_at   timestamptz not null default now()
);
create index if not exists trips_driver_date_idx on public.trips (driver_id, trip_date);
create index if not exists trips_status_idx      on public.trips (status);
create index if not exists trips_created_by_idx  on public.trips (created_by);

-- ---------------------------------------------------------------------------
-- 6. cash_advances
-- ---------------------------------------------------------------------------
create table if not exists public.cash_advances (
  id                 bigint generated always as identity primary key,
  driver_id          bigint not null references public.drivers (id) on delete cascade,
  amount             numeric(10,2) not null check (amount > 0),
  date_given         date not null,
  notes              text,
  payroll_period_id  bigint references public.payroll_periods (id) on delete set null
);
create index if not exists cash_advances_driver_idx on public.cash_advances (driver_id);
create index if not exists cash_advances_period_idx on public.cash_advances (payroll_period_id);

-- ---------------------------------------------------------------------------
-- 7. payroll_records — one per (period, driver)
-- ---------------------------------------------------------------------------
create table if not exists public.payroll_records (
  id                 bigint generated always as identity primary key,
  payroll_period_id  bigint not null references public.payroll_periods (id) on delete cascade,
  driver_id          bigint not null references public.drivers (id) on delete cascade,
  total_trips        integer not null default 0 check (total_trips >= 0),
  total_distance_km  numeric(10,2) not null default 0 check (total_distance_km >= 0),
  total_hours        numeric(8,2) not null default 0 check (total_hours >= 0),
  base_pay           numeric(10,2) not null default 0 check (base_pay >= 0),
  allowance          numeric(10,2) not null default 0 check (allowance >= 0),
  deductions         numeric(10,2) not null default 0 check (deductions >= 0),
  net_pay            numeric(10,2) not null,
  status             text not null default 'pending'
                     check (status in ('pending', 'paid')),
  paid_at            timestamptz,
  paid_by            uuid references public.profiles (id) on delete set null,
  created_at         timestamptz not null default now(),
  constraint payroll_records_period_driver_key unique (payroll_period_id, driver_id),
  constraint payroll_records_net_check check (net_pay = base_pay + allowance - deductions)
);
create index if not exists payroll_records_period_idx on public.payroll_records (payroll_period_id);
create index if not exists payroll_records_driver_idx on public.payroll_records (driver_id);
create index if not exists payroll_records_status_idx on public.payroll_records (status);
create index if not exists payroll_records_paid_by_idx on public.payroll_records (paid_by);

-- ---------------------------------------------------------------------------
-- 8. payroll_adjustments
-- ---------------------------------------------------------------------------
create table if not exists public.payroll_adjustments (
  id                 bigint generated always as identity primary key,
  payroll_record_id  bigint not null references public.payroll_records (id) on delete cascade,
  kind               text not null check (kind in ('allowance', 'deduction')),
  type               text not null check (type in ('meal', 'cash_advance', 'sss', 'philhealth', 'pagibig', 'tax')),
  amount             numeric(10,2) not null check (amount > 0),
  notes              text
);
create index if not exists payroll_adjustments_record_idx
  on public.payroll_adjustments (payroll_record_id);

-- ---------------------------------------------------------------------------
-- Computed views (no stored age / totals / availability)
-- ---------------------------------------------------------------------------
-- NB: security_invoker is applied below, guarded, because it needs PG 15+.
create or replace view public.driver_summary as
select
  d.id,
  d.employee_id,
  d.first_name || ' ' || d.last_name                       as name,
  case
    when d.birth_date is null then null
    else date_part('year', age(current_date, d.birth_date))::int
  end                                                       as age,
  coalesce(t.total_trips, 0)::int                           as total_trips,
  coalesce(t.total_distance_km, 0)::numeric(10,2)           as total_distance_km,
  case
    when exists (
      select 1 from public.trips tr
      where tr.driver_id = d.id and tr.status = 'in_progress'
    ) then 'On Trip'
    when d.employment_status = 'inactive' then 'Inactive'
    when d.employment_status = 'on_leave' then 'On Leave'
    else 'Available'
  end                                                       as availability
from public.drivers d
left join (
  select
    tr.driver_id,
    count(*)               as total_trips,
    sum(tr.distance_km)    as total_distance_km
  from public.trips tr
  where tr.status = 'completed'
  group by tr.driver_id
) t on t.driver_id = d.id;

create or replace view public.payroll_summary as
select
  pr.payroll_period_id,
  sum(pr.net_pay)                                        as total_payroll,
  coalesce(sum(pr.net_pay) filter (where pr.status = 'paid'), 0)    as paid_out,
  coalesce(sum(pr.net_pay) filter (where pr.status = 'pending'), 0) as pending_payouts,
  avg(pr.net_pay)                                        as average_net_pay,
  count(*)::int                                          as driver_count
from public.payroll_records pr
group by pr.payroll_period_id;

-- Make both views obey the caller's RLS (requires PG 15+).
do $$
begin
  if current_setting('server_version_num')::int >= 150000 then
    execute 'alter view public.driver_summary  set (security_invoker = true)';
    execute 'alter view public.payroll_summary set (security_invoker = true)';
  else
    raise warning 'security_invoker unsupported on PG %; views run as owner', current_setting('server_version');
  end if;
end $$;

grant select on public.driver_summary, public.payroll_summary to authenticated;
revoke all   on public.driver_summary, public.payroll_summary from anon;

-- ---------------------------------------------------------------------------
-- Security: helpers + RLS
-- ---------------------------------------------------------------------------
create or replace function public.is_staff()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.profiles p
    where p.id = auth.uid()
      and p.role in ('admin', 'manager', 'finance')
  );
$$;

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.profiles p
    where p.id = auth.uid()
      and p.role = 'admin'
  );
$$;

revoke all on function public.is_staff() from public;
revoke all on function public.is_admin() from public;
grant execute on function public.is_staff() to authenticated;
grant execute on function public.is_admin() to authenticated;

do $$
declare
  t text;
begin
  foreach t in array array[
    'profiles', 'drivers', 'pay_rates', 'payroll_periods',
    'trips', 'cash_advances', 'payroll_records', 'payroll_adjustments'
  ] loop
    execute format('alter table public.%I enable row level security', t);

    execute format('drop policy if exists staff_select on public.%I', t);
    execute format(
      'create policy staff_select on public.%I for select to authenticated using (public.is_staff())', t);

    execute format('drop policy if exists staff_insert on public.%I', t);
    execute format(
      'create policy staff_insert on public.%I for insert to authenticated with check (public.is_staff())', t);

    execute format('drop policy if exists staff_update on public.%I', t);
    execute format(
      'create policy staff_update on public.%I for update to authenticated using (public.is_staff()) with check (public.is_staff())', t);

    execute format('drop policy if exists admin_delete on public.%I', t);
    execute format(
      'create policy admin_delete on public.%I for delete to authenticated using (public.is_admin())', t);
  end loop;
end $$;
