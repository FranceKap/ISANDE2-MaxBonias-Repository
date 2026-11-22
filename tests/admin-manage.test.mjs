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

test('a driver without history can be deleted by an admin only', async () => {
  const id = await saveDriver(valid);
  await db.exec(`insert into public.profiles (id, username, role) values ('${outsiderId}', 'finance', 'finance')`);
  try {
    await assert.rejects(call('select public.delete_driver($1)', [id], outsiderId), /Only an admin/);
  } finally {
    await db.exec(`delete from public.profiles where id='${outsiderId}'`);
  }
  await call('select public.delete_driver($1)', [id], staffId);
  assert.equal((await call('select count(*)::int n from public.drivers where id=$1', [id])).rows[0].n, 0);
});

test('a driver with trips cannot be deleted and keeps the trips', async () => {
  await save(db, { driver_id: 1 });
  await assert.rejects(call('select public.delete_driver(1)'), /Set their status to Inactive/);
  assert.equal((await call('select count(*)::int n from public.trips where driver_id=1')).rows[0].n, 1);
});

test('browser roles still cannot delete drivers or logs directly', async () => {
  await save(db, { driver_id: 1 });
  await assert.rejects(call('delete from public.drivers where id=2'), /permission denied/);
  await assert.rejects(call('delete from public.trips'), /permission denied/);
});

test('trucks and phones without history can be deleted; with history they are kept', async () => {
  const truck = (await call(`select public.gps_save_truck('{"plate_number":"abc123","name":"Spare"}'::jsonb) as id`)).rows[0].id;
  const paired = (await call('select public.gps_pair_device($1::jsonb) as r',
    [JSON.stringify({ identifier: 'phone-9', label: 'Spare phone', truck_id: truck })])).rows[0].r;
  await assert.rejects(call('select public.gps_delete_truck($1)', [truck]), /phones first/);
  await call('select public.gps_delete_device($1)', [paired.device_id]);
  await call('select public.gps_delete_truck($1)', [truck]);
  assert.equal((await call('select count(*)::int n from public.trucks')).rows[0].n, 0);

  const kept = (await call(`select public.gps_save_truck('{"plate_number":"xyz789","name":"Used"}'::jsonb) as id`)).rows[0].id;
  const phone = (await call('select public.gps_pair_device($1::jsonb) as r',
    [JSON.stringify({ identifier: 'phone-10', label: 'Used phone', truck_id: kept })])).rows[0].r;
  await db.exec(`insert into public.gps_positions (device_id, assignment_id, truck_id, recorded_at, latitude, longitude)
    select id, assignment_id, truck_id, now(), 14.5, 121 from public.gps_devices where id=${phone.device_id}`);
  await assert.rejects(call('select public.gps_delete_device($1)', [phone.device_id]), /Disable selected phone/);
  await assert.rejects(call('select public.gps_delete_truck($1)', [kept]), /phones first/);
  assert.equal((await call('select count(*)::int n from public.gps_positions')).rows[0].n, 1);
});
