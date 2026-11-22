import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { database, staff, save, staffId, outsiderId } from './helpers/database.mjs';

// The test database's "today" is fixed at 2026-11-20 (see helpers/database.mjs).
let db;
before(async () => { db = await database(); }); // includes the cash advance migration
after(async () => { await db?.close(); });

const call = (sql, values = [], user = staffId) => staff(db, sql, values, user);
const advance = values => call('select public.record_cash_advance($1::jsonb) as id', [JSON.stringify(values)]).then(r => r.rows[0].id);
const generate = () => call(`select public.generate_driver_payroll('2026-11-10','2026-11-20') as id`).then(r => r.rows[0].id);
const record = async () => (await call('select * from public.payroll_records where driver_id=1')).rows[0];
const advances = async () => (await call('select id, amount, payroll_period_id from public.cash_advances order by id')).rows;

test('advances are deducted oldest first within pay, carried over when they do not fit, and never double counted', async () => {
  await save(db, { driver_id: 1, trip_date: '2026-11-10', hours: 9 }); // 9 local hours = PHP 872.97
  const small = await advance({ driver_id: 1, amount: 500, date_given: '2026-11-12', notes: 'Fuel' });
  const large = await advance({ driver_id: 1, amount: 2000, date_given: '2026-11-13' });
  const period = await generate();
  let row = await record();
  assert.equal(Number(row.base_pay), 872.97);
  assert.equal(Number(row.deductions), 500);
  assert.equal(Number(row.net_pay), 372.97);
  let rows = await advances();
  assert.equal(rows.find(a => a.id === small).payroll_period_id, period);
  assert.equal(rows.find(a => a.id === large).payroll_period_id, null);

  await generate(); // regenerate: same result, no double deduction
  row = await record();
  assert.equal(Number(row.deductions), 500);

  // A paid period is locked; the outstanding advance stays for the next period.
  await call('select public.pay_driver_payroll($1,$2::uuid,$3::numeric)', [row.id, row.payment_version, row.net_pay]);
  rows = await advances();
  assert.equal(rows.find(a => a.id === large).payroll_period_id, null);
});

test('only undeducted advances can be removed', async () => {
  const rows = await advances();
  await assert.rejects(call('select public.delete_cash_advance($1)', [rows[0].id]), /already been deducted/);
  await call('select public.delete_cash_advance($1)', [rows[1].id]);
  assert.equal((await advances()).length, 1);
});

test('cash advance input is validated', async () => {
  await assert.rejects(advance({ driver_id: 1, amount: 0, date_given: '2026-11-12' }), /greater than zero/);
  await assert.rejects(advance({ driver_id: 1, amount: 10.005, date_given: '2026-11-12' }), /two decimal/);
  await assert.rejects(advance({ driver_id: 1, amount: 100, date_given: '2026-11-21' }), /future/);
  await assert.rejects(advance({ driver_id: 999, amount: 100, date_given: '2026-11-12' }), /active driver/);
  await assert.rejects(staff(db, `select public.record_cash_advance('{"driver_id":1,"amount":5,"date_given":"2026-11-12"}'::jsonb)`, [], outsiderId), /staff profile/);
});

test('admins add and remove future pay rates; current and past rates are kept', async () => {
  const policy = { effective_from: '2026-12-01', hourly_rate: 100, distance_rate: 4.5, regular_hours: 8, overtime_multiplier: 1.25, outside_premium: 0.1 };
  const id = (await call('select public.save_pay_policy($1::jsonb) as id', [JSON.stringify(policy)])).rows[0].id;
  await assert.rejects(call('select public.save_pay_policy($1::jsonb)', [JSON.stringify({ ...policy, effective_from: '2026-11-20' })]), /start after today/);
  await assert.rejects(call('select public.save_pay_policy($1::jsonb)', [JSON.stringify({ ...policy, effective_from: '2026-11-25' })]), /already starts on or after/);
  await assert.rejects(call('select public.save_pay_policy($1::jsonb)', [JSON.stringify({ ...policy, effective_from: '2027-01-01', overtime_multiplier: 0.5 })]), /Check the rates/);
  const current = (await call(`select id from public.driver_pay_policies where effective_from='2026-11-10'`)).rows[0].id;
  await assert.rejects(call('select public.delete_pay_policy($1)', [current]), /kept for history/);
  await call('select public.delete_pay_policy($1)', [id]);
  assert.equal((await call('select count(*)::int n from public.driver_pay_policies')).rows[0].n, 1);
});
