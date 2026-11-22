import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { database, staff, outsiderId } from './helpers/database.mjs';

let db, truckId, device;
before(async () => {
  db = await database({ extensions: { pgcrypto } });
  try {
    await db.exec(await readFile(new URL('../supabase/migrations/20261110104936_truck_gps.sql', import.meta.url), 'utf8'));
  } catch (error) { await db.close(); db = null; throw new Error(error.message); }
});
after(async () => { await db?.close(); });
beforeEach(async () => {
  await db.exec(`truncate public.gps_positions, public.gps_latest_positions, private.gps_device_secrets,
    private.gps_rate_limits, public.gps_assignments, public.gps_devices, public.trucks restart identity cascade;`);
  truckId = await saveTruck({ plate_number: 'abc-1234', name: 'Truck One', is_active: true });
  device = await pair({ identifier: 'phone-1', label: 'Driver phone', truck_id: truckId, driver_id: 1 });
  await db.exec(`update public.gps_assignments set started_at=clock_timestamp()-interval '1 hour'`);
});

async function saveTruck(truck) {
  return (await staff(db, 'select public.gps_save_truck($1::jsonb) as id', [JSON.stringify(truck)])).rows[0].id;
}
async function pair(values) {
  return (await staff(db, 'select public.gps_pair_device($1::jsonb) as result', [JSON.stringify(values)])).rows[0].result;
}
function fix(overrides = {}) {
  return { valid: true, recorded_at: new Date().toISOString(), latitude: 14.6, longitude: 121,
    speed_kmh: 27.78, bearing: 90, altitude_m: 10, accuracy_m: 5, battery_percent: 80, ...overrides };
}
async function ingest(point = fix(), identifier = 'phone-1', token = device.token) {
  await db.exec('set role service_role;');
  try {
    return (await db.query('select public.gps_ingest($1,$2,$3::jsonb) as result', [identifier, token, JSON.stringify(point)])).rows[0].result;
  } catch (error) { throw new Error(error.message); }
  finally { await db.exec('reset role;'); }
}
async function state() {
  return (await staff(db, 'select * from public.gps_truck_status where truck_id=$1', [truckId])).rows[0];
}
async function count() { return Number((await db.query('select count(*) from public.gps_positions')).rows[0].count); }

test('enrollment normalizes plates and exposes only one-time hashed private credentials', async () => {
  assert.equal((await db.query('select plate_number from public.trucks')).rows[0].plate_number, 'ABC1234');
  assert.match(device.token, /^[a-f0-9]{64}$/);
  const secret = (await db.query('select encode(token_hash,\'hex\') as hash from private.gps_device_secrets')).rows[0].hash;
  assert.equal(secret, createHash('sha256').update(device.token).digest('hex'));
  await assert.rejects(staff(db, 'select * from private.gps_device_secrets'), /permission/i);
  const columns = Object.keys((await staff(db, 'select * from public.gps_devices')).rows[0]);
  assert.ok(!columns.some(name => /token|secret|hash/.test(name)));
});

test('one active phone per truck and unique identifiers are enforced', async () => {
  await assert.rejects(pair({ identifier: 'phone-2', label: 'Other', truck_id: truckId }), /assigned|active|already/i);
  const other = await saveTruck({ plate_number: 'DEF1234', name: 'Other', is_active: true });
  await assert.rejects(pair({ identifier: 'phone-1', label: 'Other', truck_id: other }), /identifier|exists|already/i);
});

test('valid authenticated GPS is stored and becomes the latest truck state', async () => {
  const result = await ingest();
  assert.equal(result.status, 'saved');
  assert.equal(await count(), 1);
  const truck = await state();
  assert.equal(Number(truck.latitude), 14.6);
  assert.equal(Number(truck.speed_kmh), 27.78);
  assert.equal(truck.tracking_status, 'recent');
  assert.equal(Number(truck.assigned_driver_id), 1);
});

test('wrong device, wrong token and missing token cannot submit positions', async () => {
  for (const [identifier, token] of [['phone-2', device.token], ['phone-1', 'wrong'], ['phone-1', '']]) {
    assert.equal((await ingest(fix(), identifier, token)).status, 'unauthorized');
  }
  assert.equal(await count(), 0);
});

test('invalid fixes still require authorization and do not create history', async () => {
  assert.equal((await ingest({ valid: false }, 'phone-1', 'wrong')).status, 'unauthorized');
  assert.equal((await ingest({ valid: false })).status, 'ignored');
  assert.equal(await count(), 0);
});

test('duplicates are acknowledged once and conflicting same-time coordinates are rejected', async () => {
  const point = fix();
  assert.equal((await ingest(point)).status, 'saved');
  assert.equal((await ingest(point)).status, 'duplicate');
  assert.equal((await ingest({ ...point, latitude: 15 })).status, 'invalid');
  assert.equal(await count(), 1);
});

test('out-of-order buffered fixes fill history without rewinding the latest marker', async () => {
  const recent = fix({ recorded_at: new Date(Date.now() - 10000).toISOString(), latitude: 15 });
  await ingest(recent);
  await ingest(fix({ recorded_at: new Date(Date.now() - 60000).toISOString(), latitude: 14 }));
  assert.equal(await count(), 2);
  assert.equal(Number((await state()).latitude), 15);
});

test('rotation invalidates the old token and ignores pre-epoch buffered positions', async () => {
  const old = device;
  device = await pair({ device_id: old.device_id, identifier: 'phone-1', label: 'Driver phone', truck_id: truckId, driver_id: 1 });
  assert.notEqual(device.token, old.token);
  assert.equal((await ingest(fix(), 'phone-1', old.token)).status, 'unauthorized');
  assert.equal((await ingest(fix({ recorded_at: new Date(Date.now() - 60000).toISOString() }))).status, 'ignored');
  assert.equal(await count(), 0);
});

test('reassignment preserves the recorded truck/driver history', async () => {
  await ingest();
  const other = await saveTruck({ plate_number: 'DEF1234', name: 'Other', is_active: true });
  device = await pair({ device_id: device.device_id, identifier: 'phone-1', label: 'Moved', truck_id: other, driver_id: 2 });
  await ingest(fix({ recorded_at: new Date(Date.now() + 100).toISOString() }));
  const rows = (await db.query('select truck_id,driver_id from public.gps_positions order by id')).rows;
  assert.equal(Number(rows[0].truck_id), Number(truckId)); assert.equal(Number(rows[0].driver_id), 1);
  assert.equal(Number(rows[1].truck_id), Number(other)); assert.equal(Number(rows[1].driver_id), 2);
});

test('disabled devices and trucks reject new uploads', async () => {
  await staff(db, 'select public.gps_disable_device($1)', [device.device_id]);
  assert.equal((await ingest()).status, 'unauthorized');
  device = await pair({ device_id: device.device_id, identifier: 'phone-1', label: 'Enabled', truck_id: truckId });
  await saveTruck({ id: truckId, plate_number: 'ABC1234', name: 'Truck One', is_active: false });
  assert.equal((await ingest()).status, 'unauthorized');
  assert.equal((await state()).tracking_status, 'disabled');
});

test('stale GPS remains stale when received after an offline period', async () => {
  await ingest(fix({ recorded_at: new Date(Date.now() - 10 * 60000).toISOString() }));
  assert.equal((await state()).tracking_status, 'stale');
});

test('database rejects malformed bounds and future fixes even if the parser is bypassed', async () => {
  for (const point of [fix({ latitude: 91 }), fix({ longitude: -181 }), fix({ battery_percent: 101 }),
    fix({ speed_kmh: -1 }), fix({ accuracy_m: -1 }), fix({ latitude: null }),
    fix({ recorded_at: new Date(Date.now() + 10 * 60000).toISOString() }), fix({ recorded_at: 'bad' })]) {
    assert.equal((await ingest(point)).status, 'invalid');
  }
  await ingest(fix({ latitude: 0, longitude: 0 }));
  assert.equal(Number((await state()).latitude), 0);
});

test('expired buffered fixes are acknowledged without storage', async () => {
  assert.equal((await ingest(fix({ recorded_at: new Date(Date.now() - 31 * 86400000).toISOString() }))).status, 'ignored');
  assert.equal(await count(), 0);
});

// The rate limit counts per clock minute. Start throttling tests well away from a
// minute boundary so the counter cannot reset partway through a test.
async function awayFromMinuteEdge() {
  const second = new Date().getSeconds() + new Date().getMilliseconds() / 1000;
  if (second > 45) await new Promise(resolve => setTimeout(resolve, (60.2 - second) * 1000));
}

test('per-device throttling persists across retries', async () => {
  await awayFromMinuteEdge();
  const point = fix();
  await ingest(point);
  for (let i = 1; i < 120; i++) assert.equal((await ingest(point)).status, 'duplicate');
  assert.equal((await ingest(point)).status, 'rate_limited');
  assert.equal(await count(), 1);
});

test('staff may read GPS but only admins manage and only server role may ingest', async () => {
  await assert.rejects(staff(db, `select public.gps_ingest('phone-1','x','{}')`), /permission/i);
  await assert.rejects(staff(db, `insert into public.gps_positions default values`), /permission/i);
  await assert.rejects(staff(db, `update public.gps_devices set enabled=true`), /permission/i);
  await assert.rejects(staff(db, `select public.gps_save_truck('{}')`, [], outsiderId), /admin|authorized/i);
  await db.exec(`insert into public.profiles(id,username,role) values('${outsiderId}','finance','finance')`);
  try {
    assert.equal((await staff(db, 'select * from public.trucks', [], outsiderId)).rows.length, 1);
    await assert.rejects(staff(db, `select public.gps_disable_device($1)`, [device.device_id], outsiderId), /admin/i);
  } finally { await db.exec(`delete from public.profiles where id='${outsiderId}'`); }
});

test('routes use Philippine date bounds and return bounded ordered pages', async () => {
  await db.query(`insert into public.gps_positions(device_id,assignment_id,truck_id,driver_id,recorded_at,received_at,latitude,longitude)
    select $1,$2,$3,1,'2026-11-09T16:00:00Z'::timestamptz + i*interval '1 second',now(),14.6,121
    from generate_series(0,500) i`, [device.device_id, device.epoch_id, truckId]);
  const first = (await staff(db, 'select public.gps_get_route($1,$2,0) as result', [truckId, '2026-11-10'])).rows[0].result;
  assert.equal(first.points.length, 500); assert.equal(first.total_count, 501); assert.equal(first.next_offset, 500);
  const next = (await staff(db, 'select public.gps_get_route($1,$2,500) as result', [truckId, '2026-11-10'])).rows[0].result;
  assert.equal(next.points.length, 1); assert.equal(next.next_offset, null);
});

test('retention deletes old history while preserving latest metadata and payroll', async () => {
  await ingest();
  await db.exec(`update public.gps_positions set recorded_at=now()-interval '31 days';`);
  await db.exec('select private.gps_purge_history()');
  assert.equal(await count(), 0);
  assert.equal(Number((await state()).latitude), 14.6);
  assert.equal((await db.query('select count(*) from public.drivers')).rows[0].count, 2);
});

test('authenticated invalid/conflicting fixes still consume the device rate limit', async () => {
  await awayFromMinuteEdge();
  const point = fix(); await ingest(point);
  await db.exec('update private.gps_rate_limits set requests=119');
  assert.equal((await ingest({ ...point, latitude: 15 })).status, 'invalid');
  assert.equal((await ingest({ ...point, latitude: 15 })).status, 'rate_limited');
});

test('anonymous roles cannot reset GPS identity sequences', async () => {
  await db.exec('set role anon;');
  try { await assert.rejects(db.query(`select setval('public.trucks_id_seq',99)`), /permission/i); }
  finally { await db.exec('reset role;'); }
});

test('small future skew preserves the eligible current marker and route', async () => {
  await ingest(fix({ latitude: 14 }));
  await ingest(fix({ recorded_at: new Date(Date.now()+120000).toISOString(), latitude: 15 }));
  assert.equal(Number((await state()).latitude), 14);
  const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const route = (await staff(db, 'select public.gps_get_route($1,$2,0) as result', [truckId,date])).rows[0].result;
  assert.equal(route.total_count,1);
  assert.equal(Number(route.points[0].latitude),14);
});

test('route continuations freeze concurrent buffered inserts and accept their own offsets', async () => {
  await db.query(`insert into public.gps_positions(device_id,assignment_id,truck_id,recorded_at,latitude,longitude)
    select $1,$2,$3,'2026-11-09T17:00:00Z'::timestamptz+i*interval '1 second',14.6,121
    from generate_series(0,500) i`, [device.device_id,device.epoch_id,truckId]);
  const first = (await staff(db,'select public.gps_get_route($1,$2,0) as result',[truckId,'2026-11-10'])).rows[0].result;
  await db.query(`insert into public.gps_positions(device_id,assignment_id,truck_id,recorded_at,latitude,longitude)
    values($1,$2,$3,'2026-11-09T16:30:00Z',14.5,121)`,[device.device_id,device.epoch_id,truckId]);
  const next = (await staff(db,'select public.gps_get_route($1,$2,500,$3,$4) as result',
    [truckId,'2026-11-10',first.snapshot_id,first.as_of])).rows[0].result;
  assert.equal(next.total_count,501);
  const ids=[...first.points,...next.points].map(point=>point.id);
  assert.equal(new Set(ids).size,501);
  const empty = (await staff(db,'select public.gps_get_route($1,$2,100500) as result',[truckId,'2026-11-10'])).rows[0].result;
  assert.equal(empty.points.length,0);
});
