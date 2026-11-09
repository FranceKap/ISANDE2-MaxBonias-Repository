-- FleetFlow — trip-based payroll tracking
-- Migration 0002: seed data for pay period 2025-07-21 .. 2025-07-31.
-- Idempotent: safe to re-run (unique keys / guard clauses).
-- Does NOT touch auth.users or profiles; created_by / paid_by stay NULL.

-- Pay rates -------------------------------------------------------------
insert into public.pay_rates (pay_basis, rate, effective_from)
select v.pay_basis, v.rate, v.effective_from
from (values
  ('distance', 25.00::numeric(10,2), '2025-01-01'::date),
  ('hours',    700.00::numeric(10,2), '2025-01-01'::date)
) as v (pay_basis, rate, effective_from)
where not exists (select 1 from public.pay_rates);

-- Pay period ------------------------------------------------------------
insert into public.payroll_periods (start_date, end_date, status)
values ('2025-07-21', '2025-07-31', 'open')
on conflict (start_date, end_date) do nothing;

-- Drivers ---------------------------------------------------------------
insert into public.drivers
  (employee_id, first_name, last_name, birth_date, date_of_hire,
   gender, license_number, license_expiry, employment_status)
values
  ('EMP-4933', 'Cardo',   'Dalisay',    '1997-04-24', '2019-03-15', 'Male',   'N01-97-004933', '2026-12-21', 'active'),
  ('EMP-5121', 'Maricel', 'Santos',     '1992-08-09', '2016-06-01', 'Female', 'N02-92-005121', '2027-05-14', 'active'),
  ('EMP-5088', 'Ramon',   'Bautista',   '1988-01-30', '2014-02-17', 'Male',   'N03-88-005088', '2027-09-02', 'active'),
  ('EMP-5240', 'Liza',    'Mercado',    '1995-11-11', '2018-07-23', 'Female', 'N04-95-005240', '2026-06-30', 'active'),
  ('EMP-5302', 'Paolo',   'Reyes',      '1990-05-05', '2015-10-05', 'Male',   'N05-90-005302', '2028-01-19', 'active'),
  ('EMP-5367', 'Ana',     'Villanueva', '1999-02-14', '2021-04-12', 'Female', 'N06-99-005367', '2027-03-08', 'active'),
  ('EMP-5419', 'Mark',    'Lim',        '1986-12-03', '2012-08-20', 'Male',   'N07-86-005419', '2026-11-25', 'active'),
  ('EMP-5475', 'Jose',    'Garcia',     '1993-09-27', '2017-01-09', 'Male',   'N08-93-005475', '2028-07-07', 'active')
on conflict (employee_id) do nothing;

-- Trips, 2025-07-21 .. 2025-07-27 --------------------------------------
insert into public.trips
  (driver_id, trip_date, origin, destination, distance_km, hours,
   pay_basis, rate, total_pay, status)
select d.id, v.trip_date, v.origin, v.destination, v.distance_km, v.hours,
       v.pay_basis, v.rate, v.total_pay, 'completed'
from (values
  -- Cardo Dalisay
  ('EMP-4933', '2025-07-21'::date, 'Manila',    'Pampanga',   85.00, 2.50, 'distance', 25.00, 2125.00),
  ('EMP-4933', '2025-07-21'::date, 'Pampanga',  'Tarlac',     66.00, 2.00, 'distance', 25.00, 1650.00),
  ('EMP-4933', '2025-07-22'::date, 'Tarlac',    'Baguio',    122.00, 4.00, 'distance', 25.00, 3050.00),
  ('EMP-4933', '2025-07-21'::date, 'Baguio',    'La Union',   69.00, 2.00, 'hours',    700.00, 1400.00),
  -- Maricel Santos
  ('EMP-5121', '2025-07-23'::date, 'Manila',    'Batangas',  105.00, 3.00, 'distance', 25.00, 2625.00),
  ('EMP-5121', '2025-07-24'::date, 'Batangas',  'Cavite',     73.00, 2.00, 'distance', 25.00, 1825.00),
  ('EMP-5121', '2025-07-26'::date, 'Cavite',    'Manila',     42.00, 1.50, 'distance', 25.00, 1050.00),
  -- Ramon Bautista
  ('EMP-5088', '2025-07-22'::date, 'La Union',  'Pangasinan', 50.00, 1.50, 'distance', 25.00, 1250.00),
  ('EMP-5088', '2025-07-23'::date, 'Pangasinan','Manila',    180.00, 6.00, 'hours',    700.00, 4200.00),
  ('EMP-5088', '2025-07-25'::date, 'Manila',    'Pampanga',   85.00, 2.50, 'distance', 25.00, 2125.00),
  -- Liza Mercado
  ('EMP-5240', '2025-07-24'::date, 'Manila',    'Laguna',     65.00, 2.00, 'distance', 25.00, 1625.00),
  ('EMP-5240', '2025-07-26'::date, 'Laguna',    'Batangas',   58.00, 1.50, 'distance', 25.00, 1450.00),
  -- Paolo Reyes
  ('EMP-5302', '2025-07-21'::date, 'Manila',    'Tarlac',    130.00, 4.00, 'distance', 25.00, 3250.00),
  ('EMP-5302', '2025-07-23'::date, 'Tarlac',    'Pangasinan', 95.00, 3.00, 'distance', 25.00, 2375.00),
  ('EMP-5302', '2025-07-25'::date, 'Pangasinan','Baguio',     88.00, 3.00, 'hours',    700.00, 2100.00),
  ('EMP-5302', '2025-07-27'::date, 'Baguio',    'Manila',    250.00, 7.50, 'distance', 25.00, 6250.00),
  -- Ana Villanueva
  ('EMP-5367', '2025-07-22'::date, 'Manila',    'Cavite',     38.00, 1.50, 'distance', 25.00,  950.00),
  ('EMP-5367', '2025-07-24'::date, 'Cavite',    'Laguna',     44.00, 1.50, 'distance', 25.00, 1100.00),
  -- Mark Lim
  ('EMP-5419', '2025-07-21'::date, 'Pampanga',  'Baguio',    148.00, 4.50, 'distance', 25.00, 3700.00),
  ('EMP-5419', '2025-07-23'::date, 'Baguio',    'La Union',   69.00, 2.00, 'hours',    700.00, 1400.00),
  ('EMP-5419', '2025-07-26'::date, 'La Union',  'Manila',    275.00, 8.00, 'distance', 25.00, 6875.00),
  -- Jose Garcia
  ('EMP-5475', '2025-07-22'::date, 'Manila',    'Batangas',  105.00, 3.00, 'distance', 25.00, 2625.00),
  ('EMP-5475', '2025-07-25'::date, 'Batangas',  'Quezon',     96.00, 3.00, 'distance', 25.00, 2400.00)
) as v (employee_id, trip_date, origin, destination, distance_km, hours,
        pay_basis, rate, total_pay)
join public.drivers d on d.employee_id = v.employee_id
where not exists (select 1 from public.trips);

-- Payroll records — totals derived from the trips above so they match exactly.
insert into public.payroll_records
  (payroll_period_id, driver_id, total_trips, total_distance_km, total_hours,
   base_pay, allowance, deductions, net_pay, status, paid_at)
select
  pp.id,
  d.id,
  count(t.id)::int,
  coalesce(sum(t.distance_km), 0)::numeric(10,2),
  coalesce(sum(t.hours), 0)::numeric(8,2),
  coalesce(sum(t.total_pay), 0)::numeric(10,2),
  a.allowance,
  a.deductions,
  (coalesce(sum(t.total_pay), 0) + a.allowance - a.deductions)::numeric(10,2),
  a.status,
  a.paid_at
from public.drivers d
join public.payroll_periods pp
  on pp.start_date = '2025-07-21'::date and pp.end_date = '2025-07-31'::date
join (values
  ('EMP-4933', 1000.00::numeric(10,2), 500.00::numeric(10,2), 'paid',    '2025-08-01 10:00:00+08'::timestamptz),
  ('EMP-5121',  800.00::numeric(10,2), 250.00::numeric(10,2), 'pending', null),
  ('EMP-5088', 1000.00::numeric(10,2), 500.00::numeric(10,2), 'pending', null),
  ('EMP-5240',  500.00::numeric(10,2), 250.00::numeric(10,2), 'paid',    '2025-08-01 10:05:00+08'::timestamptz),
  ('EMP-5302', 1500.00::numeric(10,2), 750.00::numeric(10,2), 'pending', null),
  ('EMP-5367',  500.00::numeric(10,2), 250.00::numeric(10,2), 'paid',    '2025-08-01 10:10:00+08'::timestamptz),
  ('EMP-5419', 1000.00::numeric(10,2), 500.00::numeric(10,2), 'pending', null),
  ('EMP-5475',  800.00::numeric(10,2), 250.00::numeric(10,2), 'paid',    '2025-08-01 10:15:00+08'::timestamptz)
) as a (employee_id, allowance, deductions, status, paid_at)
  on a.employee_id = d.employee_id
left join public.trips t
  on t.driver_id = d.id
 and t.trip_date between pp.start_date and pp.end_date
 and t.status = 'completed'
group by pp.id, d.id, a.allowance, a.deductions, a.status, a.paid_at
on conflict (payroll_period_id, driver_id) do nothing;
