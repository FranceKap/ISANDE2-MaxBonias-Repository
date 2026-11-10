import { test, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { database, save, staff, staffId } from './helpers/database.mjs';
import { page, waitFor, fill, submit } from './helpers/pages.mjs';

let db, dom;
before(async () => { db = await database(); });
after(async () => { await db?.close(); });
afterEach(() => { dom?.window.close(); dom = null; });
beforeEach(async () => {
  await db.exec(`truncate public.payroll_adjustments, public.cash_advances, public.payroll_records,
    public.payroll_periods, public.trips, public.driver_workdays restart identity;`);
});

async function open(name) {
  dom = await page(name, db);
  await waitFor(() => dom.window.document.querySelector('[data-page-ready="true"]'));
  return dom.window.document;
}

test('trips load an empty database without sample rows', async () => {
  const doc = await open('trips_log');
  assert.match(doc.querySelector('#trip-table tbody').textContent, /no trips/i);
  assert.doesNotMatch(doc.querySelector('#trip-table tbody').textContent, /2025|2,125/);
  assert.equal(doc.querySelector('#trip-driver').options.length, 3);
  assert.match(doc.querySelector('#trip-rate-summary').textContent, /94\.375/);
  assert.match(doc.querySelector('#trip-rate-summary').textContent, /4\.00/);
});

test('trip form saves to PostgreSQL, reloads and displays the daily guarantee', async () => {
  const doc = await open('trips_log');
  fill(dom, 'trip-driver', '1'); fill(dom, 'trip-date', '2026-11-10');
  fill(dom, 'trip-origin', 'Manila'); fill(dom, 'trip-destination', 'Pampanga');
  fill(dom, 'trip-area', 'outside_metro'); fill(dom, 'trip-distance', '150'); fill(dom, 'trip-hours', '9');
  fill(dom, 'trip-status', 'completed'); submit(dom, 'trip-form');
  await waitFor(() => /saved/i.test(doc.querySelector('#trip-message').textContent));
  assert.match(doc.querySelector('#daily-pay-table tbody').textContent, /960\.27/);
  dom.window.close();
  const reloaded = await open('trips_log');
  assert.match(reloaded.querySelector('#trip-table tbody').textContent, /Pampanga/);
  assert.match(reloaded.querySelector('#trip-table tbody').textContent, /600\.00/);
  assert.match(reloaded.querySelector('#daily-pay-table tbody').textContent, /960\.27/);
});

test('editing a saved trip changes payroll classification and supports cancellation', async () => {
  const id = await save(db);
  const doc = await open('trips_log');
  doc.querySelector('[data-edit]').click();
  fill(dom, 'trip-area', 'outside_metro'); fill(dom, 'trip-destination', 'Tarlac'); fill(dom, 'trip-distance', '300');
  submit(dom, 'trip-form');
  await waitFor(() => /saved/i.test(doc.querySelector('#trip-message').textContent));
  assert.equal((await staff(db, 'select pay_basis,total_pay from public.trips where id=$1', [id])).rows[0].total_pay, '1200.00');
  doc.querySelector('[data-edit]').click(); fill(dom, 'trip-status', 'cancelled'); submit(dom, 'trip-form');
  await waitFor(() => /no completed/i.test(doc.querySelector('#daily-pay-table tbody').textContent));
});

test('failed trip saves keep input and show the database error', async () => {
  await save(db, { hours: 20 });
  const doc = await open('trips_log');
  fill(dom, 'trip-driver', '1'); fill(dom, 'trip-date', '2026-11-10');
  fill(dom, 'trip-origin', 'Manila'); fill(dom, 'trip-destination', 'Makati');
  fill(dom, 'trip-distance', '20'); fill(dom, 'trip-hours', '5'); fill(dom, 'trip-status', 'completed');
  submit(dom, 'trip-form');
  await waitFor(() => /24/.test(doc.querySelector('#trip-message').textContent));
  assert.equal(doc.querySelector('#trip-hours').value, '5');
  assert.equal(doc.querySelector('#save-trip').disabled, false);
  assert.equal((await staff(db, 'select count(*) from public.trips')).rows[0].count, 1);
});

test('trip rendering and CSV preserve quotes while neutralizing spreadsheet formulas', async () => {
  await save(db, { origin: '=DANGER', destination: '<img src=x onerror=alert(1)> "quoted"' });
  const doc = await open('trips_log');
  assert.equal(doc.querySelector('#trip-table tbody img'), null);
  doc.querySelector('#export-trips-btn').click();
  assert.match(dom.exported, /"'=DANGER"/);
  assert.match(dom.exported, /""quoted""/);
  assert.doesNotMatch(dom.exported.split('\n')[0], /Action/);
});

test('payroll generates from completed days and payment survives reload', async () => {
  await save(db);
  const doc = await open('payroll');
  fill(dom, 'period-start', '2026-11-10'); fill(dom, 'period-end', '2026-11-10');
  submit(dom, 'payroll-period-form');
  await waitFor(() => doc.querySelector('[data-pay]'));
  assert.match(doc.querySelector('#stat-total').textContent, /872\.97/);
  doc.querySelector('[data-pay]').click();
  await waitFor(() => /paid/i.test(doc.querySelector('#payroll-table tbody .status-badge')?.textContent));
  dom.window.close();
  const reloaded = await open('payroll');
  assert.match(reloaded.querySelector('#stat-paid').textContent, /872\.97/);
  assert.equal(reloaded.querySelector('[data-pay]'), null);
  reloaded.querySelector('#export-payroll').click();
  assert.match(dom.exported, /872\.97/);
  assert.match(dom.exported, /Paid/);
});

test('payroll switches saved periods and exports only the selected period', async () => {
  await save(db);
  await save(db, { driver_id: 2, trip_date: '2026-11-11', hours: 8 });
  const first = (await staff(db, `select public.generate_driver_payroll('2026-11-10','2026-11-10') as id`)).rows[0].id;
  await staff(db, `select public.generate_driver_payroll('2026-11-11','2026-11-11')`);
  const doc = await open('payroll');
  assert.match(doc.querySelector('#stat-total').textContent, /755\.00/);
  fill(dom, 'pay-period', String(first));
  await waitFor(() => /872\.97/.test(doc.querySelector('#stat-total').textContent));
  assert.equal(doc.querySelector('#period-start').value, '2026-11-10');
  doc.querySelector('#export-payroll').click();
  assert.doesNotMatch(dom.exported, /Other Driver/);
});

test('stale payroll cannot be paid from the page and shows a refresh message', async () => {
  const id = await save(db);
  await staff(db, `select public.generate_driver_payroll('2026-11-10','2026-11-10')`);
  const doc = await open('payroll');
  await save(db, { id, hours: 8 });
  doc.querySelector('[data-pay]').click();
  await waitFor(() => /refresh/i.test(doc.querySelector('#payroll-message').textContent));
  assert.equal(doc.querySelector('[data-pay]').disabled, false);
  assert.equal((await staff(db, 'select status from public.payroll_records')).rows[0].status, 'pending');
});

test('a signed-in user without a staff profile sees an actionable access error', async () => {
  await db.exec(`delete from public.profiles where id='${staffId}'`);
  try {
    dom = await page('payroll', db);
    await waitFor(() => /staff profile/i.test(dom.window.document.querySelector('#payroll-message')?.textContent));
    assert.equal(dom.window.document.querySelector('#generate-payroll').disabled, true);
  } finally {
    await db.exec(`insert into public.profiles(id,username,role) values('${staffId}','staff','admin')`);
  }
});

test('payment rejects an amount regenerated by another tab after review', async () => {
  const id = await save(db);
  await staff(db, `select public.generate_driver_payroll('2026-11-10','2026-11-10')`);
  const doc = await open('payroll');
  await save(db, { id, hours: 8 });
  await staff(db, `select public.generate_driver_payroll('2026-11-10','2026-11-10')`);
  doc.querySelector('[data-pay]').click();
  await waitFor(() => /review/i.test(doc.querySelector('#payroll-message').textContent));
  assert.equal((await staff(db, 'select status from public.payroll_records')).rows[0].status, 'pending');
});

test('committed payment with a failed reload disables stale actions and export', async () => {
  await save(db);
  await staff(db, `select public.generate_driver_payroll('2026-11-10','2026-11-10')`);
  const doc = await open('payroll');
  const rpc = dom.client.rpc.bind(dom.client), from = dom.client.from.bind(dom.client);
  let committed = false;
  dom.client.rpc = async (...args) => { const response = await rpc(...args); committed = !response.error; return response; };
  dom.client.from = table => {
    if (committed && table === 'payroll_periods') throw new Error('Connection interrupted');
    return from(table);
  };
  doc.querySelector('[data-pay]').click();
  await waitFor(() => /reload failed/i.test(doc.querySelector('#payroll-message').textContent));
  assert.equal((await staff(db, 'select status from public.payroll_records')).rows[0].status, 'paid');
  assert.equal(doc.querySelector('#export-payroll').disabled, true);
  assert.equal(doc.querySelector('[data-pay]'), null);
  assert.equal(doc.querySelector('#generate-payroll').disabled, true);
});
