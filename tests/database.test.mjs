import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { database, staff, outsiderId, save, pay } from './helpers/database.mjs';

let db;
before(async () => { db = await database(); });
after(async () => { await db?.close(); });
beforeEach(async () => {
  await db.exec(`truncate public.payroll_adjustments, public.cash_advances, public.payroll_records,
    public.payroll_periods, public.trips, public.driver_workdays restart identity;
    delete from public.driver_pay_policies where effective_from > '2026-11-10';`);
});

async function daily() {
  return (await staff(db, 'select * from public.driver_daily_pay order by driver_id, work_date')).rows;
}
async function generate(start = '2026-11-10', end = '2026-11-10') {
  return (await staff(db, 'select public.generate_driver_payroll($1::date,$2::date) as id', [start, end])).rows[0].id;
}
async function record() {
  return (await staff(db, 'select * from public.payroll_records order by id')).rows[0];
}

test('nine actual local hours include one overtime hour and retain rate precision', async () => {
  await save(db);
  const [day] = await daily();
  assert.equal(day.total_pay, '872.97');
  assert.equal(Number(day.regular_pay), 755);
  assert.equal(Number(day.overtime_pay), 117.96875);
  assert.equal(Number((await db.query('select rate from public.trips')).rows[0].rate), 94.375);
});

test('outside pay uses all kilometres, with a daily guarantee at short distances', async () => {
  const id = await save(db, { destination: 'Pampanga', destination_area: 'outside_metro', distance_km: 150 });
  assert.equal((await daily())[0].total_pay, '960.27');
  await save(db, { id, destination: 'Pampanga', destination_area: 'outside_metro', distance_km: 300 });
  assert.equal((await daily())[0].total_pay, '1200.00');
});

test('multiple trips share one daily overtime threshold and guarantee', async () => {
  await save(db, { destination_area: 'outside_metro', destination: 'Pampanga', distance_km: 80, hours: 4 });
  await save(db, { destination_area: 'outside_metro', destination: 'Tarlac', distance_km: 70, hours: 5 });
  const [day] = await daily();
  assert.equal(day.total_pay, '960.27');
  assert.equal(Number(day.total_trips), 2);
});

test('mixed-day guarantee is proportional and final rounding happens after aggregation', async () => {
  await save(db, { hours: 4 });
  await save(db, { destination_area: 'outside_metro', destination: 'Pampanga', distance_km: 100, hours: 5 });
  assert.equal((await daily())[0].total_pay, '921.47');
});

test('fractional and cancelled trips do not duplicate minimum pay', async () => {
  await save(db, { hours: 0.5 });
  await save(db, { hours: 0.5 });
  await save(db, { hours: 9, status: 'cancelled', destination_area: 'outside_metro' });
  assert.equal((await daily())[0].total_pay, '94.38');
});

test('invalid completed work, unknown areas and daily hours over 24 are rejected', async () => {
  for (const values of [{ hours: 0 }, { hours: -1 }, { destination_area: 'unknown' },
    { destination_area: 'outside_metro', distance_km: 0 }, { driver_id: 999 }, { origin: '  ' }]) {
    await assert.rejects(save(db, values));
  }
  await save(db, { hours: 20 });
  await assert.rejects(save(db, { hours: 5 }), /24/);
  assert.equal(Number((await daily())[0].total_hours), 20);
});

test('daily snapshots retain old rates when future policies change', async () => {
  await save(db);
  await db.exec(`insert into public.driver_pay_policies
    (effective_from,hourly_rate,distance_rate,regular_hours,overtime_multiplier,outside_premium)
    values ('2026-11-11',100,5,8,1.25,0.10);`);
  await save(db, { trip_date: '2026-11-11' });
  await save(db, { hours: 1 });
  const days = await daily();
  assert.equal(days[0].total_pay, '990.94');
  assert.equal(days[1].total_pay, '925.00');
});

test('generation persists totals, payment persists and paid work cannot change', async () => {
  const tripId = await save(db);
  await generate();
  const pending = await record();
  assert.equal(pending.base_pay, '872.97');
  assert.equal(pending.net_pay, '872.97');
  await pay(db, pending.id);
  await pay(db, pending.id);
  assert.equal((await record()).status, 'paid');
  assert.ok((await record()).paid_at);
  await assert.rejects(save(db, { id: tripId, hours: 8 }), /paid|locked/i);
  await assert.rejects(generate(), /paid|locked/i);
});

test('trip changes block stale payment until payroll is refreshed', async () => {
  const id = await save(db);
  await generate();
  const pending = await record();
  await save(db, { id, hours: 8 });
  await assert.rejects(pay(db, pending.id), /refresh|stale/i);
  await generate();
  assert.equal((await record()).base_pay, '755.00');
  await pay(db, pending.id);
});

test('cancelling all work clears generated base pay without losing adjustments', async () => {
  const id = await save(db);
  await generate();
  await db.exec('update public.payroll_records set allowance=50,deductions=20,net_pay=902.97');
  await save(db, { id, status: 'cancelled' });
  await generate();
  const row = await record();
  assert.equal(row.base_pay, '0.00');
  assert.equal(row.net_pay, '30.00');
  assert.equal(row.allowance, '50.00');
});

test('moving a trip invalidates both old and new driver totals', async () => {
  const id = await save(db);
  await generate();
  await save(db, { id, driver_id: 2 });
  await generate();
  const rows = (await staff(db, 'select driver_id,base_pay from public.payroll_records order by driver_id')).rows;
  assert.equal(rows.length, 1);
  assert.equal(Number(rows[0].driver_id), 2);
  assert.equal(rows[0].base_pay, '872.97');
});

test('overlapping periods and historical recomputation are rejected', async () => {
  await generate('2026-11-10', '2026-11-15');
  await assert.rejects(generate('2026-11-15', '2026-11-20'), /overlap/i);
  await assert.rejects(generate('2025-07-21', '2025-07-31'), /histor|policy/i);
  await assert.rejects(generate('2026-11-15', '2026-11-10'));
});

test('unauthorized users cannot read or mutate financial data', async () => {
  await assert.rejects(staff(db, `select public.save_driver_trip('{}'::jsonb)`, [], outsiderId), /staff|authorized/i);
  await assert.rejects(staff(db, `select public.generate_driver_payroll('2026-11-10','2026-11-10')`, [], outsiderId), /staff|authorized/i);
  const rows = await staff(db, 'select * from public.driver_pay_policies', [], outsiderId);
  assert.equal(rows.rows.length, 0);
  await assert.rejects(staff(db, 'insert into public.payroll_periods(start_date,end_date) values ($1,$1)', ['2026-11-10']), /permission/i);
  await save(db);
  await assert.rejects(staff(db, 'update public.trips set total_pay=1'), /permission/i);
  await generate();
  await assert.rejects(staff(db, `update public.payroll_records set status='paid'`), /permission/i);
});

test('first payment checks every driver before locking the entire period', async () => {
  await save(db);
  const other = await save(db, { driver_id: 2 });
  await generate();
  await save(db, { id: other, driver_id: 2, hours: 8 });
  const first = await record();
  await assert.rejects(pay(db, first.id), /refresh|stale/i);
  await generate();
  await pay(db, first.id);
});

test('a newly added driver requires a refresh before the first payment', async () => {
  await save(db);
  await generate();
  await save(db, { driver_id: 2 });
  const first = await record();
  await assert.rejects(pay(db, first.id), /refresh|stale/i);
});

test('anonymous callers cannot invoke payroll RPCs or internal helper functions', async () => {
  await db.exec('set role anon;');
  try {
    await assert.rejects(db.query(`select public.save_driver_trip('{}')`), /permission/i);
  } finally { await db.exec('reset role;'); }
  await assert.rejects(staff(db, 'select public.driver_pay_assert_staff()'), /permission/i);
});

test('legacy pending payroll is paid as saved and legacy trips stay read-only', async () => {
  await db.exec(`insert into public.trips(driver_id,trip_date,origin,destination,distance_km,hours,pay_basis,rate,total_pay)
    values (1,'2025-07-21','Manila','Pampanga',85,2.5,'distance',25,2125);
    insert into public.payroll_periods(start_date,end_date) values('2025-07-21','2025-07-31');
    insert into public.payroll_records(payroll_period_id,driver_id,base_pay,net_pay) values(1,1,2125,2125);`);
  const first = await record();
  await pay(db, first.id);
  assert.equal((await record()).net_pay, '2125.00');
  await assert.rejects(save(db, { id: 1 }), /historical/i);
});

test('retrying the same create request does not log the trip twice', async () => {
  const values = { entry_key: '33333333-3333-4333-8333-333333333333' };
  const first = await save(db, values);
  const retry = await save(db, values);
  assert.equal(retry, first);
  assert.equal(Number((await daily())[0].total_hours), 9);
});

test('changing an adjustment after generation blocks stale payment', async () => {
  await save(db); await generate();
  await db.exec('update public.payroll_records set allowance=10,net_pay=882.97');
  const row = await record();
  await assert.rejects(pay(db, row.id), /refresh|stale/i);
  await generate();
  assert.equal((await record()).net_pay, '882.97');
  await pay(db, row.id);
});

test('all financial direct writes and policy mutation are denied to staff', async () => {
  await save(db); await generate();
  for (const sql of [
    'delete from public.trips', 'update public.driver_workdays set hourly_rate=1',
    'update public.driver_pay_policies set hourly_rate=1', 'delete from public.payroll_records',
    `update public.payroll_periods set status='open'`,
  ]) await assert.rejects(staff(db, sql), /permission/i);
});

test('payment is bound to the amount and version reviewed in the page', async () => {
  const id = await save(db); await generate();
  const reviewed = await record();
  await save(db, { id, hours: 8 }); await generate();
  await assert.rejects(pay(db, reviewed.id, reviewed), /review|changed/i);
  assert.equal((await record()).status, 'pending');
});

test('a negative driver net cannot strand a finalized period', async () => {
  await save(db); await save(db, { driver_id: 2 }); await generate();
  await db.exec('update public.payroll_records set deductions=1000,net_pay=-127.03 where driver_id=2');
  await generate();
  const first = await record();
  await assert.rejects(pay(db, first.id), /negative/i);
  assert.equal((await db.query('select status from public.payroll_periods')).rows[0].status, 'open');
});

test('cancelling the last work removes an unadjusted pending record', async () => {
  const id = await save(db); await generate(); await save(db, { id, status: 'cancelled' });
  await generate();
  assert.equal((await db.query('select * from public.payroll_records')).rows.length, 0);
  assert.equal((await db.query('select status from public.payroll_periods')).rows[0].status, 'open');
});

test('future completed work and unfinished payroll settlement are rejected', async () => {
  await assert.rejects(save(db, { trip_date: '2026-11-21' }), /future/i);
  await assert.rejects(generate('2026-11-21', '2026-11-21'), /future/i);
  await save(db, { trip_date: '2026-11-21', status: 'scheduled' });
  await db.exec(`insert into public.payroll_periods(start_date,end_date,calculation_mode)
      values('2026-11-21','2026-11-21','legacy');
    insert into public.payroll_records(payroll_period_id,driver_id,base_pay,net_pay) values(1,1,100,100);`);
  const row = await record();
  await assert.rejects(pay(db, row.id), /future/i);
});

test('browser deletes and adjustments cannot alter paid history through foreign keys', async () => {
  await db.exec(`insert into public.payroll_periods(start_date,end_date) values('2025-07-21','2025-07-31');
    insert into public.payroll_records(payroll_period_id,driver_id,base_pay,net_pay,status,paid_by)
      values(1,2,100,100,'paid','11111111-1111-4111-8111-111111111111');`);
  await assert.rejects(staff(db, 'delete from public.drivers where id=2'), /permission/i);
  await assert.rejects(staff(db, 'delete from public.profiles'), /permission/i);
  await assert.rejects(staff(db, `insert into public.payroll_adjustments(payroll_record_id,kind,type,amount)
    values(1,'allowance','meal',100)`), /permission/i);
  assert.equal((await db.query('select * from public.payroll_records')).rows.length, 1);
});

test('retrying a create with changed contents reports a conflict', async () => {
  const values = { entry_key: '33333333-3333-4333-8333-333333333333' };
  await save(db, values);
  await assert.rejects(save(db, { ...values, hours: 8 }), /retry|conflict|different/i);
});

test('legacy payroll dated after policy start remains preserved across migration', async () => {
  await db.exec(`insert into public.trips(driver_id,trip_date,origin,destination,hours,pay_basis,rate,total_pay)
      values(1,'2026-11-10','Manila','Pampanga',9,'hours',700,6300);
    insert into public.payroll_periods(start_date,end_date) values('2026-11-10','2026-11-10');
    insert into public.payroll_records(payroll_period_id,driver_id,base_pay,net_pay) values(1,1,6300,6300);
    alter table public.payroll_periods drop column calculation_mode;`);
  await db.exec(await readFile(new URL('../supabase/migrations/20261110103147_driver_pay.sql', import.meta.url), 'utf8'));
  await assert.rejects(generate(), /histor|legacy/i);
  const row = await record();
  assert.equal(row.net_pay, '6300.00');
  await pay(db, row.id);
  assert.equal((await record()).net_pay, '6300.00');
});

test('generation rejects unclassified legacy completed trips rather than ignoring them', async () => {
  await db.exec(`insert into public.trips(driver_id,trip_date,origin,destination,hours,pay_basis,rate,total_pay)
      values(1,'2026-11-10','Manila','Pampanga',9,'hours',700,6300);`);
  await assert.rejects(generate(), /legacy|histor/i);
});
