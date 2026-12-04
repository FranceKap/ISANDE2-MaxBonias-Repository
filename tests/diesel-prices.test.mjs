import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { getDocumentProxy } from 'unpdf';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { database, staff, outsiderId } from './helpers/database.mjs';
import { DOE_NCR_PAGE, DoeFormatError, latestReport, listReports, parseDiesel, pdfLines } from '../supabase/functions/diesel-prices/doe.mjs';
import { createHandler } from '../supabase/functions/diesel-prices/handler.mjs';

const fixture = name => readFile(new URL(`./fixtures/${name}`, import.meta.url));
const REPORT_URL = 'https://d24qbtp4vooyzi.cloudfront.net/api/media/file/NCR%20LF%20Price%20Monitoring%2024-30%20November%202026.pdf?prefix=dev%2Fmedia';

// ---- DOE page and report parsing -------------------------------------------------

test('the newest weekly NCR report is found on the DOE page', async () => {
  const html = String(await fixture('doe-ncr-page.html'));
  const reports = listReports(html);
  assert.equal(reports.length, 14);
  assert.ok(reports.every(report => report.url.startsWith('https://d24qbtp4vooyzi.cloudfront.net/')));
  assert.deepEqual(reports.find(report => report.label === 'October 27 to November 2')?.weekStart, '2026-10-27');
  assert.deepEqual(latestReport(html), { url: REPORT_URL, label: 'November 24 to 30', weekStart: '2026-11-24' });
});

test('a week that starts in December but is listed under January belongs to the earlier year', () => {
  const html = `<table><tr><td><strong>2027</strong></td><td><ul><li value="1">January</li><li><ul>
    <li><a href="https://d24qbtp4vooyzi.cloudfront.net/api/media/file/a.pdf">December 29 to January 4</a></li>
    <li><a href="https://d24qbtp4vooyzi.cloudfront.net/api/media/file/b.pdf">January 5 to 11</a></li></ul></li></ul></td></tr>
    <tr><td><strong>2026</strong></td><td><ul><li value="1">December</li><li><ul>
    <li><a href="https://d24qbtp4vooyzi.cloudfront.net/api/media/file/c.pdf">December 22 to 28</a></li>
    <li><a href="https://evil.example/d.pdf">December 30 to 31</a></li></ul></li></ul></td></tr></table>`;
  assert.deepEqual(listReports(html).map(report => report.weekStart), ['2026-12-29', '2027-01-05', '2026-12-22']);
  assert.equal(latestReport(html).weekStart, '2027-01-05');
  assert.throws(() => latestReport('<p>No reports</p>'), DoeFormatError);
});

test('diesel range and common price are read from the real DOE report', async () => {
  const lines = await pdfLines(new Uint8Array(await fixture('doe-ncr-2026-11-24.pdf')), getDocumentProxy);
  assert.deepEqual(parseDiesel(lines), { weekStart: '2026-11-24', weekEnd: '2026-11-30', low: 78.2, high: 87.7, common: 84 });
  const withoutSummary = parseDiesel(lines.filter(line => !/^Diesel /.test(line)));
  assert.equal(withoutSummary.low, 78.2, 'city rows give the same overall low');
  assert.equal(withoutSummary.high, 87.7, 'city rows give the same overall high');
});

test('reports that cannot be read are rejected instead of guessed', () => {
  assert.throws(() => parseDiesel(['Diesel 78.20 87.70 84.00']), /week/);
  assert.throws(() => parseDiesel(['(For the week of November 24-30, 2026)', 'Gasoline 60.00 70.00 65.00']), /No diesel/);
  assert.throws(() => parseDiesel(['(For the week of November 24-30, 2026)', 'Diesel 90.00 80.00 85.00']), /valid range/);
  assert.deepEqual(parseDiesel(['(for the week of December 29 - January 4, 2027)', 'Diesel 70.00 80.00 75.00']),
    { weekStart: '2026-12-29', weekEnd: '2027-01-04', low: 70, high: 80, common: 75 });
});

// ---- Edge Function handler --------------------------------------------------------

const request = (method = 'POST', authorization = 'Bearer user-token') =>
  new Request('https://example.supabase.co/functions/v1/diesel-prices', { method, headers: authorization ? { authorization } : {} });

function deps(overrides = {}) {
  const calls = [];
  return { calls, deps: {
    checkDue: async authorization => { calls.push(['checkDue', authorization]); return true; },
    fetchText: async url => { calls.push(['fetchText', url]); return String(await fixture('doe-ncr-page.html')); },
    fetchBytes: async url => { calls.push(['fetchBytes', url]); return new Uint8Array(await fixture('doe-ncr-2026-11-24.pdf')); },
    readLines: bytes => pdfLines(bytes, getDocumentProxy),
    save: async report => { calls.push(['save', report]); return true; },
    ...overrides,
  } };
}

test('a due check reads the newest DOE report and saves its diesel prices', async () => {
  const { calls, deps: d } = deps();
  const response = await createHandler(d)(request());
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: 'updated', week_start: '2026-11-24', week_end: '2026-11-30' });
  assert.deepEqual(calls.map(call => call[0]), ['checkDue', 'fetchText', 'fetchBytes', 'save']);
  assert.equal(calls[0][1], 'Bearer user-token');
  assert.equal(calls[1][1], DOE_NCR_PAGE);
  assert.equal(calls[2][1], REPORT_URL);
  assert.deepEqual(calls[3][1], { week_start: '2026-11-24', week_end: '2026-11-30', price_low: 78.2, price_high: 87.7, price_common: 84, source_url: REPORT_URL });
  assert.equal(response.headers.get('access-control-allow-origin'), '*');
});

test('DOE is not contacted when prices are current, the caller is not staff or the request is wrong', async () => {
  let { calls, deps: d } = deps({ checkDue: async () => false });
  let response = await createHandler(d)(request());
  assert.deepEqual(await response.json(), { status: 'current' });
  assert.equal(calls.length, 0);

  ({ calls, deps: d } = deps({ checkDue: async () => { throw Object.assign(new Error('no'), { status: 403 }); } }));
  response = await createHandler(d)(request());
  assert.equal(response.status, 403);
  assert.equal(calls.length, 0);

  ({ deps: d } = deps());
  assert.equal((await createHandler(d)(request('POST', null))).status, 401);
  assert.equal((await createHandler(d)(request('GET'))).status, 405);
  assert.equal((await createHandler(d)(request('OPTIONS'))).status, 204);
});

test('a DOE failure is reported without saving anything', async () => {
  const logged = [];
  const { calls, deps: d } = deps({ fetchBytes: async () => { throw new Error('DOE responded 503'); }, log: (...args) => logged.push(args) });
  const response = await createHandler(d)(request());
  assert.equal(response.status, 502);
  assert.ok(!calls.some(call => call[0] === 'save'));
  assert.equal(logged.length, 1);
});

// ---- Database: prices, allowance and the route estimate ------------------------------

let db;
const migration = name => readFile(new URL(`../supabase/migrations/${name}`, import.meta.url), 'utf8');
before(async () => {
  db = await database({ extensions: { pgcrypto } });
  try {
    for (const name of ['20261122100000_staff_access.sql', '20261122130000_audit_log_and_realtime.sql', '20261110104936_truck_gps.sql',
      '20261122120000_trip_trucks.sql', '20261204160000_fuel_consumption.sql', '20261206090000_diesel_price_estimates.sql',
      '20261206100000_manual_diesel_prices.sql']) {
      await db.exec(await migration(name));
    }
  } catch (error) { await db?.close(); db = null; throw new Error(error.message); }
});
after(async () => { await db?.close(); });
beforeEach(async () => {
  await db.exec(`truncate public.gps_positions, public.gps_latest_positions, private.gps_device_secrets, private.gps_rate_limits,
    public.gps_assignments, public.gps_devices, public.trucks, private.diesel_price_checks restart identity cascade;
    delete from public.diesel_prices where week_start <> '2026-11-24' or source = 'manual';
    update public.fuel_settings set usage_margin_pct = 15;`);
});

const call = (sql, values = [], user) => staff(db, sql, values, user);
const estimate = (truckId, date) => call('select public.gps_fuel_estimate($1,$2) as r', [truckId, date]).then(r => r.rows[0].r);
async function truckWithRoute(rate) {
  const truck = (await call('select public.gps_save_truck($1::jsonb) as id',
    [JSON.stringify({ plate_number: 'DSL100', name: 'Diesel', fuel_rate_km_per_l: rate })])).rows[0].id;
  const phone = (await call('select public.gps_pair_device($1::jsonb) as r',
    [JSON.stringify({ identifier: 'phone-dsl', label: 'Diesel phone', truck_id: truck })])).rows[0].r;
  // 0.9 degrees of latitude ≈ 100 km of recorded driving on 25 November 2026.
  await db.exec(`insert into public.gps_positions (device_id, assignment_id, truck_id, recorded_at, latitude, longitude, accuracy_m)
    select id, assignment_id, truck_id, t, lat, 121, 5 from public.gps_devices,
      (values ('2026-11-25 08:00+08'::timestamptz, 14.0), ('2026-11-25 10:00+08', 14.9)) v(t, lat) where id=${phone.device_id}`);
  return truck;
}

test('the route estimate gives a litres range and a diesel cost range from the DOE week', async () => {
  const truck = await truckWithRoute(5);
  const r = await estimate(truck, '2026-11-25');
  const km = Number(r.distance_km);
  assert.ok(km > 99 && km < 101, `about 100 km recorded, got ${km}`);
  assert.equal(Number(r.estimated_liters), Math.round(km / 5 * 100) / 100);
  assert.equal(Number(r.usage_margin_pct), 15);
  assert.equal(Number(r.liters_low), Math.round(km / 5 * 0.85 * 100) / 100);
  assert.equal(Number(r.liters_high), Math.round(km / 5 * 1.15 * 100) / 100);
  assert.deepEqual([Number(r.price_low), Number(r.price_high), Number(r.price_common)], [78.2, 87.7, 84]);
  assert.equal(r.price_week_start, '2026-11-24');
  assert.equal(r.price_week_end, '2026-11-30');
  assert.equal(Number(r.cost_low), Math.round(Number(r.liters_low) * 78.2 * 100) / 100);
  assert.equal(Number(r.cost_high), Math.round(Number(r.liters_high) * 87.7 * 100) / 100);
  assert.equal(Number(r.cost_typical), Math.round(Number(r.estimated_liters) * 84 * 100) / 100);
  assert.ok(Number(r.cost_low) < Number(r.cost_typical) && Number(r.cost_typical) < Number(r.cost_high));
});

test('each route is priced with the DOE week it falls in', async () => {
  const truck = await truckWithRoute(5);
  await db.query(`insert into public.diesel_prices (week_start, week_end, price_low, price_high, price_common, source_url)
    values ('2026-11-17', '2026-11-23', 80, 90, 85, 'https://example.test/earlier.pdf')`);
  assert.equal(Number((await estimate(truck, '2026-11-25')).price_low), 78.2);
  assert.equal(Number((await estimate(truck, '2026-11-20')).price_low), 80);
  assert.equal(Number((await estimate(truck, '2026-11-01')).price_low), 78.2, 'before any report, the newest is used');
});

test('without a fuel rate or a price, no cost range is invented', async () => {
  const noRate = await truckWithRoute(null);
  let r = await estimate(noRate, '2026-11-25');
  assert.equal(r.estimated_liters, null);
  assert.equal(r.cost_low, null);
  await db.exec('truncate public.diesel_prices restart identity');
  try {
    await db.exec(`update public.trucks set fuel_rate_km_per_l = 5 where id = ${noRate}`);
    r = await estimate(noRate, '2026-11-25');
    assert.ok(Number(r.estimated_liters) > 0);
    assert.equal(r.price_low, null);
    assert.equal(r.cost_low, null);
    assert.equal(r.cost_typical, null);
    assert.equal(r.price_stale, true);
  } finally {
    await db.exec(`insert into public.diesel_prices (week_start, week_end, price_low, price_high, price_common, source_url)
      values ('2026-11-24', '2026-11-30', 78.20, 87.70, 84.00, '${REPORT_URL}')`);
  }
});

test('admins set the usage allowance; others cannot', async () => {
  const truck = await truckWithRoute(5);
  await call('select public.set_fuel_usage_margin($1)', [20]);
  const r = await estimate(truck, '2026-11-25');
  assert.equal(Number(r.usage_margin_pct), 20);
  assert.equal(Number(r.liters_low), Math.round(Number(r.distance_km) / 5 * 0.8 * 100) / 100);
  await assert.rejects(call('select public.set_fuel_usage_margin($1)', [60]), /0 to 50/);
  await db.exec(`insert into public.profiles (id, username, role) values ('${outsiderId}', 'mgr', 'manager') on conflict (id) do update set role = 'manager'`);
  try {
    await assert.rejects(call('select public.set_fuel_usage_margin($1)', [10], outsiderId), /Only an admin/);
  } finally { await db.exec(`delete from public.profiles where id='${outsiderId}'`); }
  const logged = (await db.query(`select changes from public.audit_log where table_name = 'fuel_settings' order by id desc limit 1`)).rows[0];
  assert.deepEqual(logged.changes.usage_margin_pct.map(Number), [15, 20], 'allowance changes are audited');
});

test('a DOE check is due only when the price is out of date, at most every six hours', async () => {
  assert.equal((await call('select public.diesel_price_check_due() as due')).rows[0].due, true);
  assert.equal((await call('select public.diesel_price_check_due() as due')).rows[0].due, false, 'second visitor waits');
  await db.exec(`update private.diesel_price_checks set last_checked_at = now() - interval '7 hours'`);
  assert.equal((await call('select public.diesel_price_check_due() as due')).rows[0].due, true);
  await db.exec(`truncate private.diesel_price_checks;
    insert into public.diesel_prices (week_start, week_end, price_low, price_high, price_common, source_url)
    values ((now() at time zone 'Asia/Manila')::date - 1, (now() at time zone 'Asia/Manila')::date + 5, 70, 80, 75, 'https://example.test/current.pdf')`);
  assert.equal((await call('select public.diesel_price_check_due() as due')).rows[0].due, false, 'current week already stored');
  await assert.rejects(call('select public.diesel_price_check_due()', [], outsiderId), /staff profile/);
});

test('only the service role can store DOE prices, and a week is stored once', async () => {
  const report = JSON.stringify({ week_start: '2026-12-01', week_end: '2026-12-07', price_low: 76.5, price_high: 86.1, price_common: 82.3,
    source_url: 'https://d24qbtp4vooyzi.cloudfront.net/api/media/file/dec.pdf' });
  await assert.rejects(call('select public.diesel_price_save($1::jsonb)', [report]), /permission denied/);
  await assert.rejects(call(`insert into public.diesel_prices (week_start, week_end, price_low, price_high, source_url)
    values ('2026-12-01','2026-12-07',1,2,'https://x.test/a.pdf')`), /permission denied/);
  const service = async () => {
    await db.exec('set role service_role');
    try { return (await db.query('select public.diesel_price_save($1::jsonb) as saved', [report])).rows[0].saved; }
    finally { await db.exec('reset role'); }
  };
  assert.equal(await service(), true);
  assert.equal(await service(), false, 'the same week is not stored twice');
  assert.equal((await db.query(`select count(*)::int n from public.diesel_prices where week_start = '2026-12-01'`)).rows[0].n, 1);
  await assert.rejects(db.query(`insert into public.diesel_prices (week_start, week_end, price_low, price_high, price_common, source_url)
    values ('2026-12-08','2026-12-14',90,80,85,'https://x.test/b.pdf')`), /check/);
});

test('an admin-set diesel price is used instead of DOE from its start date, and can be removed', async () => {
  const truck = await truckWithRoute(5);
  const id = (await call('select public.set_diesel_price($1::jsonb) as id',
    [JSON.stringify({ price_low: 70, price_high: 75, price_common: 72.5, week_start: '2026-11-24' })])).rows[0].id;
  let r = await estimate(truck, '2026-11-25');
  assert.equal(r.price_source, 'manual', 'manual wins over DOE for the same week');
  assert.deepEqual([Number(r.price_low), Number(r.price_high), Number(r.price_common)], [70, 75, 72.5]);
  assert.equal(r.price_week_end, '2026-11-30', 'covers seven days');
  assert.equal(Number(r.cost_low), Math.round(Number(r.liters_low) * 70 * 100) / 100);

  await call('select public.set_diesel_price($1::jsonb)', [JSON.stringify({ price_low: 71, price_high: 76, week_start: '2026-11-24' })]);
  r = await estimate(truck, '2026-11-25');
  assert.equal(Number(r.price_low), 71, 'saving the same start date edits the price');
  assert.equal(r.price_common, null);
  assert.equal(r.cost_typical, null);
  assert.equal((await db.query(`select count(*)::int n from public.diesel_prices where source='manual'`)).rows[0].n, 1);

  const doe = (await db.query(`select id from public.diesel_prices where source='doe'`)).rows[0].id;
  await assert.rejects(call('select public.delete_diesel_price($1)', [doe]), /set by an admin/);
  await call('select public.delete_diesel_price($1)', [id]);
  r = await estimate(truck, '2026-11-25');
  assert.equal(r.price_source, 'doe', 'back to DOE prices');
  assert.equal(Number(r.price_low), 78.2);

  const audit = (await db.query(`select action from public.audit_log where table_name='diesel_prices' and record_id=$1 order by id`, [String(id)])).rows;
  assert.deepEqual(audit.map(row => row.action), ['insert', 'update', 'delete'], 'every manual price change is audited');
});

test('a manual price covering today stops the DOE check', async () => {
  assert.equal((await call('select public.diesel_price_check_due() as due')).rows[0].due, true);
  await db.exec('truncate private.diesel_price_checks');
  await call('select public.set_diesel_price($1::jsonb)', [JSON.stringify({ price_low: 80, price_high: 85 })]);
  assert.equal((await call('select public.diesel_price_check_due() as due')).rows[0].due, false);
});

test('manual diesel prices are validated and limited to admins', async () => {
  const set = (price, user) => call('select public.set_diesel_price($1::jsonb)', [JSON.stringify(price)], user);
  await assert.rejects(set({ price_low: 90, price_high: 80 }), /lowest not above the highest/);
  await assert.rejects(set({ price_low: 0, price_high: 80 }), /lowest not above the highest/);
  await assert.rejects(set({ price_low: 80, price_high: 90, price_common: 95 }), /between the lowest and highest/);
  await assert.rejects(set({ price_low: 'abc', price_high: 90 }), /peso amounts/);
  await assert.rejects(set({ price_low: 80, price_high: 90, week_start: '2020-01-01' }), /within the past year/);
  await db.exec(`insert into public.profiles (id, username, role) values ('${outsiderId}', 'mgr', 'manager') on conflict (id) do update set role = 'manager'`);
  try {
    await assert.rejects(set({ price_low: 80, price_high: 90 }, outsiderId), /Only an admin/);
    await assert.rejects(call('select public.delete_diesel_price(1)', [], outsiderId), /Only an admin/);
  } finally { await db.exec(`delete from public.profiles where id='${outsiderId}'`); }
});

test('DOE reports still save alongside manual prices for the same week', async () => {
  await call('select public.set_diesel_price($1::jsonb)', [JSON.stringify({ price_low: 80, price_high: 85, week_start: '2026-12-01' })]);
  await db.exec('set role service_role');
  try {
    const saved = (await db.query('select public.diesel_price_save($1::jsonb) as saved', [JSON.stringify({ week_start: '2026-12-01', week_end: '2026-12-07',
      price_low: 76.5, price_high: 86.1, price_common: 82.3, source_url: 'https://d24qbtp4vooyzi.cloudfront.net/api/media/file/dec-b.pdf' })])).rows[0].saved;
    assert.equal(saved, true);
  } finally { await db.exec('reset role'); }
  assert.deepEqual((await db.query(`select source from public.diesel_prices where week_start='2026-12-01' order by source`)).rows.map(r => r.source), ['doe', 'manual']);
});

