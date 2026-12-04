import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { database, staff, save, outsiderId, staffId } from './helpers/database.mjs';

let db;
const migration = name => readFile(new URL(`../supabase/migrations/${name}`, import.meta.url), 'utf8');
before(async () => {
  db = await database({ extensions: { pgcrypto } });
  try {
    await db.exec(await migration('20261110104936_truck_gps.sql'));
    await db.exec(await migration('20261122090000_admin_manage_records.sql'));
    await db.exec(await migration('20261122120000_trip_trucks.sql'));
    await db.exec(await migration('20261122130000_audit_log_and_realtime.sql'));
    await db.exec(await migration('20261204170000_driver_deletion.sql'));
    await db.exec(await migration('20261205090000_archived_driver_fixes.sql'));
    await db.exec(await migration('20261205100000_phone_archiving.sql'));
    await db.exec(await migration('20261205110000_phone_driver_required.sql'));
    await db.exec(await migration('20261205120000_deletion_audit_entries.sql'));
  } catch (error) { await db.close(); db = null; throw new Error(error.message); }
});
after(async () => { await db?.close(); });
beforeEach(async () => {
  await db.exec(`truncate public.gps_positions, public.gps_latest_positions, private.gps_device_secrets,
    private.gps_rate_limits, public.gps_assignments, public.gps_devices, public.trucks,
    public.trips, public.driver_workdays restart identity cascade;
    delete from public.drivers where employee_id not in ('TEST-1','TEST-2');
    insert into public.driver_pay_policies (effective_from, hourly_rate, distance_rate, regular_hours, overtime_multiplier, outside_premium)
      select '2026-11-10', 94.375, 4, 8, 1.25, 0.10 where not exists (select 1 from public.driver_pay_policies);`);
});

const call = (sql, values = [], user) => staff(db, sql, values, user);
const saveDriver = (driver, user) => call('select public.save_driver($1::jsonb) as id', [JSON.stringify(driver)], user).then(r => r.rows[0].id);
const valid = { employee_id: 'emp-5500', first_name: ' Juan ', last_name: 'Dela Cruz', gender: 'Male',
  birth_date: '1990-05-01', date_of_hire: '2020-01-15', license_number: 'n01-90-005500', license_expiry: '2028-01-01' };

test('save_driver adds a driver with normalised values and edits it', async () => {
  const id = await saveDriver(valid);
  let row = (await call('select * from public.drivers where id=$1', [id])).rows[0];
  assert.equal(row.employee_id, 'EMP-5500');
  assert.equal(row.first_name, 'Juan');
  assert.equal(row.license_number, 'N01-90-005500');
  assert.equal(row.employment_status, 'active');
  await saveDriver({ ...valid, id, last_name: 'Santos', employment_status: 'on_leave' });
  row = (await call('select * from public.drivers where id=$1', [id])).rows[0];
  assert.equal(row.last_name, 'Santos');
  assert.equal(row.employment_status, 'on_leave');
});

test('save_driver rejects invalid input with readable messages', async () => {
  await assert.rejects(saveDriver({ ...valid, employee_id: '' }), /employee ID/);
  await assert.rejects(saveDriver({ ...valid, first_name: '' }), /first and last name/);
  await assert.rejects(saveDriver({ ...valid, gender: 'x' }), /gender/);
  await assert.rejects(saveDriver({ ...valid, date_of_hire: '2005-01-01' }), /at least 18/);
  await assert.rejects(saveDriver({ ...valid, birth_date: '2999-01-01' }), /future/);
  await assert.rejects(saveDriver({ ...valid, birth_date: 'not-a-date' }), /valid calendar dates/);
  await assert.rejects(saveDriver({ ...valid, employee_id: 'test-1' }), /already uses employee ID/);
  await assert.rejects(saveDriver(valid, outsiderId), /staff profile/);
});

test('an inactive driver can be archived by an admin only', async () => {
  const id = await saveDriver({ ...valid, employment_status: 'inactive' });
  await db.exec(`insert into public.profiles (id, username, role) values ('${outsiderId}', 'finance', 'finance')`);
  try {
    await assert.rejects(call('select public.delete_driver($1)', [id], outsiderId), /Only an admin/);
  } finally {
    await db.exec(`delete from public.profiles where id='${outsiderId}'`);
  }
  await call('select public.delete_driver($1)', [id], staffId);
  const row = (await call('select deleted_at from public.drivers where id=$1', [id])).rows[0];
  assert.ok(row.deleted_at, 'driver is soft-deleted with a deleted_at stamp');
  assert.equal((await call('select count(*)::int n from public.drivers where id=$1', [id])).rows[0].n, 1);
});

test('an active driver cannot be archived and keeps their trips', async () => {
  await save(db, { driver_id: 1 });
  await assert.rejects(call('select public.delete_driver(1)'), /Set their status to Inactive/);
  assert.equal((await call('select count(*)::int n from public.trips where driver_id=1')).rows[0].n, 1);
});

test('an archived driver frees their employee ID and cannot be edited back', async () => {
  const id = await saveDriver({ ...valid, employee_id: 'ARC-1', employment_status: 'inactive' });
  await assert.rejects(saveDriver({ ...valid, employee_id: 'arc-1' }), /already uses employee ID ARC-1/);
  await call('select public.delete_driver($1)', [id]);
  const reused = await saveDriver({ ...valid, employee_id: 'arc-1' });
  assert.notEqual(reused, id);
  assert.equal((await call('select employee_id from public.drivers where id=$1', [reused])).rows[0].employee_id, 'ARC-1');
  await assert.rejects(saveDriver({ ...valid, id, employee_id: 'ARC-9', employment_status: 'active' }), /Driver not found/);
  const archived = (await call('select employment_status, deleted_at from public.drivers where id=$1', [id])).rows[0];
  assert.equal(archived.employment_status, 'inactive');
  assert.ok(archived.deleted_at);
  await assert.rejects(db.query("insert into public.drivers (employee_id, first_name, last_name) values ('ARC-1','Dup','Row')"),
    /duplicate key|unique/, 'two roster drivers still cannot share an ID');
});

test('a phone cannot be enrolled or reassigned without an active driver', async () => {
  const truck = (await call(`select public.gps_save_truck('{"plate_number":"drv100","name":"Needs driver"}'::jsonb) as id`)).rows[0].id;
  const pair = device => call('select public.gps_pair_device($1::jsonb) as r', [JSON.stringify(device)]);
  await assert.rejects(pair({ identifier: 'phone-d', label: 'No driver', truck_id: truck }), /Choose the driver/);
  const inactive = await saveDriver({ ...valid, employee_id: 'INA-1', employment_status: 'inactive' });
  await assert.rejects(pair({ identifier: 'phone-d', label: 'Inactive', truck_id: truck, driver_id: inactive }), /active driver/);
  const ok = (await pair({ identifier: 'phone-d', label: 'With driver', truck_id: truck, driver_id: 1 })).rows[0].r;
  assert.equal((await call('select driver_id from public.gps_devices where id=$1', [ok.device_id])).rows[0].driver_id, 1);
  await assert.rejects(pair({ device_id: ok.device_id, identifier: 'phone-d', label: 'Cleared', truck_id: truck }), /Choose the driver/);
});

test('every phone and driver deletion gets exactly one complete audit entry', async () => {
  const lastId = async () => (await db.query('select coalesce(max(id), 0)::bigint n from public.audit_log')).rows[0].n;
  const since = async (from, table, record) => (await db.query(
    'select action, changes from public.audit_log where id > $1 and table_name = $2 and record_id = $3 order by id',
    [from, table, String(record)])).rows;
  const truck = (await call(`select public.gps_save_truck('{"plate_number":"aud100","name":"Audited"}'::jsonb) as id`)).rows[0].id;
  const pair = identifier => call('select public.gps_pair_device($1::jsonb) as r',
    [JSON.stringify({ identifier, label: 'Audit phone', truck_id: truck, driver_id: 1 })]).then(r => r.rows[0].r);

  const unused = await pair('phone-a1');
  let mark = await lastId();
  await call('select public.gps_delete_device($1)', [unused.device_id]);
  let entries = await since(mark, 'gps_devices', unused.device_id);
  assert.equal(entries.length, 1, 'one entry for a removed phone');
  assert.equal(entries[0].action, 'delete');
  assert.match(entries[0].changes.outcome, /Removed/);
  assert.equal(entries[0].changes.identifier, 'phone-a1');
  assert.equal(entries[0].changes.truck_plate, 'AUD100');
  assert.equal(entries[0].changes.driver_name, 'Test Driver');
  assert.equal(Number(entries[0].changes.position_count), 0);

  const used = await pair('phone-a2');
  await db.exec(`insert into public.gps_positions (device_id, assignment_id, truck_id, recorded_at, latitude, longitude)
    select id, assignment_id, truck_id, t, 14.5, 121 from public.gps_devices,
      (values ('2026-11-12 08:00+08'::timestamptz), ('2026-11-12 09:00+08')) v(t) where id=${used.device_id}`);
  mark = await lastId();
  await call('select public.gps_delete_device($1)', [used.device_id]);
  entries = await since(mark, 'gps_devices', used.device_id);
  assert.equal(entries.length, 1, 'archiving writes one entry, not the raw flag changes');
  assert.equal(entries[0].action, 'delete');
  assert.match(entries[0].changes.outcome, /Archived; recorded routes kept/);
  assert.equal(Number(entries[0].changes.position_count), 2);
  assert.equal(new Date(entries[0].changes.first_fix_at).toISOString(), '2026-11-12T00:00:00.000Z');
  assert.equal(new Date(entries[0].changes.last_fix_at).toISOString(), '2026-11-12T01:00:00.000Z');
  assert.equal(entries[0].changes.was_enabled, true);

  const later = await pair('phone-a3');
  mark = await lastId();
  await call('select public.gps_save_truck($1::jsonb)', [JSON.stringify({ id: truck, plate_number: 'AUD100', name: 'Renamed' })]);
  assert.equal((await since(mark, 'trucks', truck)).length, 1, 'ordinary changes are still logged');
  assert.ok(later.device_id);

  const driver = await saveDriver({ ...valid, employee_id: 'AUD-1', employment_status: 'inactive' });
  mark = await lastId();
  await call('select public.delete_driver($1)', [driver]);
  entries = await since(mark, 'drivers', driver);
  assert.equal(entries.length, 1, 'one entry for a deleted driver');
  assert.equal(entries[0].action, 'delete');
  assert.match(entries[0].changes.outcome, /Archived; trips, payroll and GPS history kept/);
  assert.equal(entries[0].changes.employee_id, 'AUD-1');
});

test('browser roles still cannot delete drivers or logs directly', async () => {
  await save(db, { driver_id: 1 });
  await assert.rejects(call('delete from public.drivers where id=2'), /permission denied/);
  await assert.rejects(call('delete from public.trips'), /permission denied/);
});

test('phones without history are removed; phones with history are archived and their routes kept', async () => {
  const truck = (await call(`select public.gps_save_truck('{"plate_number":"abc123","name":"Spare"}'::jsonb) as id`)).rows[0].id;
  const paired = (await call('select public.gps_pair_device($1::jsonb) as r',
    [JSON.stringify({ identifier: 'phone-9', label: 'Spare phone', truck_id: truck, driver_id: 1 })])).rows[0].r;
  await assert.rejects(call('select public.gps_delete_truck($1)', [truck]), /phones first/);
  await call('select public.gps_delete_device($1)', [paired.device_id]);
  await call('select public.gps_delete_truck($1)', [truck]);
  assert.equal((await call('select count(*)::int n from public.trucks')).rows[0].n, 0);

  const kept = (await call(`select public.gps_save_truck('{"plate_number":"xyz789","name":"Used"}'::jsonb) as id`)).rows[0].id;
  const phone = (await call('select public.gps_pair_device($1::jsonb) as r',
    [JSON.stringify({ identifier: 'phone-10', label: 'Used phone', truck_id: kept, driver_id: 1 })])).rows[0].r;
  await db.exec(`insert into public.gps_positions (device_id, assignment_id, truck_id, recorded_at, latitude, longitude)
    select id, assignment_id, truck_id, now(), 14.5, 121 from public.gps_devices where id=${phone.device_id}`);
  await assert.rejects(call('select public.gps_delete_truck($1)', [kept]), /phones first/);
  await call('select public.gps_delete_device($1)', [phone.device_id]);
  const archived = (await call('select enabled, deleted_at from public.gps_devices where id=$1', [phone.device_id])).rows[0];
  assert.equal(archived.enabled, false);
  assert.ok(archived.deleted_at, 'phone with history is archived, not removed');
  assert.equal((await call('select count(*)::int n from public.gps_positions')).rows[0].n, 1, 'route points kept');
  assert.equal((await call(`select (public.gps_get_route($1, (now() at time zone 'Asia/Manila')::date))->>'total_count' n`, [kept])).rows[0].n, '1',
    'route still loads for the truck');
  assert.equal((await db.query('select count(*)::int n from private.gps_device_secrets where device_id=$1', [phone.device_id])).rows[0].n, 0,
    'credential revoked');
  assert.equal((await call('select count(*)::int n from public.gps_assignments where device_id=$1 and ended_at is null', [phone.device_id])).rows[0].n, 0);
  await assert.rejects(call('select public.gps_delete_device($1)', [phone.device_id]), /Phone not found/);
  await assert.rejects(call('select public.gps_pair_device($1::jsonb)',
    [JSON.stringify({ device_id: phone.device_id, identifier: 'phone-10', label: 'Back', truck_id: kept, driver_id: 1 })]), /Device not found/);
  const reused = (await call('select public.gps_pair_device($1::jsonb) as r',
    [JSON.stringify({ identifier: 'phone-10', label: 'Replacement', truck_id: kept, driver_id: 1 })])).rows[0].r;
  assert.notEqual(reused.device_id, phone.device_id, 'identifier can be enrolled again');
  assert.equal((await call('select device_id from public.gps_truck_status where truck_id=$1', [kept])).rows[0].device_id, reused.device_id);
  await assert.rejects(call('select public.gps_delete_truck($1)', [kept]), /phones first/);
  await call('select public.gps_delete_device($1)', [reused.device_id]);
  await assert.rejects(call('select public.gps_delete_truck($1)', [kept]), /GPS history/);
});

test('trips can be linked to a truck without changing pay, and GPS distance is summed per day', async () => {
  const truck = (await call(`select public.gps_save_truck('{"plate_number":"trk100","name":"Linked"}'::jsonb) as id`)).rows[0].id;
  const tripId = await save(db, { trip_date: '2026-11-12' });
  const fingerprint = async () => (await db.query(`select public.driver_pay_fingerprint(1,'2026-11-10','2026-11-20',0,0) f`)).rows[0].f;
  const before = await fingerprint();
  await call('select public.set_trip_truck($1,$2)', [tripId, truck]);
  assert.equal((await call('select truck_id from public.trips where id=$1', [tripId])).rows[0].truck_id, truck);
  assert.equal(await fingerprint(), before, 'linking a truck must not make pending payroll stale');
  await assert.rejects(call('select public.set_trip_truck($1,$2)', [tripId, truck], outsiderId), /staff profile/);
  await assert.rejects(call('select public.gps_delete_truck($1)', [truck]), /linked to logged trips/);
  await db.query(`update public.trucks set is_active=false where id=$1`, [truck]);
  await assert.rejects(call('select public.set_trip_truck($1,$2)', [tripId, truck]), /enabled truck/);
  await call('select public.set_trip_truck($1,null)', [tripId]);

  const phone = (await call('select public.gps_pair_device($1::jsonb) as r',
    [JSON.stringify({ identifier: 'phone-gps', label: 'GPS phone', truck_id: (await call(`select public.gps_save_truck('{"plate_number":"trk200","name":"Moving"}'::jsonb) as id`)).rows[0].id, driver_id: 1 })])).rows[0].r;
  await db.exec(`insert into public.gps_positions (device_id, assignment_id, truck_id, recorded_at, latitude, longitude, accuracy_m)
    select id, assignment_id, truck_id, t, lat, 121, acc from public.gps_devices,
      (values ('2026-11-12 08:00+08'::timestamptz, 14.50, 5), ('2026-11-12 08:10+08', 14.51, 5),
              ('2026-11-12 08:15+08', 14.90, 900), ('2026-11-12 08:20+08', 14.52, 5)) v(t, lat, acc)
    where id=${phone.device_id}`);
  const day = (await call(`select work_date::text, fixes, gps_km::float km from public.truck_daily_gps`)).rows;
  assert.equal(day.length, 1);
  assert.equal(day[0].work_date, '2026-11-12');
  assert.equal(day[0].fixes, 3, 'the inaccurate fix is skipped');
  assert.ok(Math.abs(day[0].km - 2.22) < 0.02, `expected about 2.22 km, got ${day[0].km}`);
});
