import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { database, staff, save, outsiderId, staffId } from './helpers/database.mjs';

let db;
const migration = name => readFile(new URL(`../supabase/migrations/${name}`, import.meta.url), 'utf8');
before(async () => {
  db = await database();
  try {
    await db.exec(await migration('20261122130000_audit_log_and_realtime.sql'));
    await db.exec(await migration('20261204170000_driver_deletion.sql'));
  } catch (error) { await db.close(); db = null; throw new Error(error.message); }
});
after(async () => { await db?.close(); });

const call = (sql, values = [], user = staffId) => staff(db, sql, values, user);
const insertDriver = (overrides = {}) => call(
  'insert into public.drivers (employee_id, first_name, last_name, employment_status) values ($1,$2,$3,$4) returning id',
  [overrides.employee_id ?? 'DEL-1', overrides.first_name ?? 'Old', overrides.last_name ?? 'Timer', overrides.employment_status ?? 'inactive'],
).then(r => r.rows[0].id);

test('delete_driver archives an inactive driver and records a full snapshot', async () => {
  const id = await insertDriver({ employee_id: 'DEL-1', first_name: 'Old', last_name: 'Timer' });
  await call('select public.delete_driver($1)', [id]);
  const row = (await call('select deleted_at, employment_status from public.drivers where id=$1', [id])).rows[0];
  assert.ok(row.deleted_at, 'deleted_at is set');
  assert.equal(row.employment_status, 'inactive');
  const deleted = (await call(
    `select changes from public.audit_log where table_name='drivers' and record_id=$1 and action='delete'`, [String(id)])).rows;
  assert.equal(deleted.length, 1, 'exactly one delete entry');
  assert.equal(deleted[0].changes.employee_id, 'DEL-1');
  assert.equal(deleted[0].changes.first_name, 'Old');
  assert.equal(deleted[0].changes.last_name, 'Timer');
  assert.equal(deleted[0].changes.trip_count, 0);
  assert.equal(Number(deleted[0].changes.distance_km), 0);
  assert.equal(Number(deleted[0].changes.net_pay), 0);
  const updates = (await call(
    `select changes from public.audit_log where table_name='drivers' and record_id=$1 and action='update'`, [String(id)])).rows;
  assert.ok(!updates.some(r => 'deleted_at' in r.changes), 'no redundant deleted_at update entry');
});

test('delete_driver refuses to archive an active or on-leave driver', async () => {
  const active = await insertDriver({ employee_id: 'DEL-2', employment_status: 'active' });
  await assert.rejects(call('select public.delete_driver($1)', [active]), /Set their status to Inactive/);
  const leave = await insertDriver({ employee_id: 'DEL-3', employment_status: 'on_leave' });
  await assert.rejects(call('select public.delete_driver($1)', [leave]), /Set their status to Inactive/);
});

test('delete_driver requires an admin', async () => {
  const id = await insertDriver({ employee_id: 'DEL-4' });
  await db.exec(`insert into public.profiles (id, username, role) values ('${outsiderId}', 'finance', 'finance')`);
  try {
    await assert.rejects(call('select public.delete_driver($1)', [id], outsiderId), /Only an admin/);
  } finally {
    await db.exec(`delete from public.profiles where id='${outsiderId}'`);
  }
  assert.equal((await call('select deleted_at from public.drivers where id=$1', [id])).rows[0].deleted_at, null);
});

test('an archived driver keeps their trips and the snapshot records totals', async () => {
  const id = await insertDriver({ employee_id: 'DEL-5', employment_status: 'active' });
  await save(db, { driver_id: id, distance_km: 25 });
  await call('update public.drivers set employment_status = $1 where id = $2', ['inactive', id]);
  await call('select public.delete_driver($1)', [id]);
  assert.equal((await call('select count(*)::int n from public.trips where driver_id=$1', [id])).rows[0].n, 1);
  const deleted = (await call(
    `select changes from public.audit_log where table_name='drivers' and record_id=$1 and action='delete'`, [String(id)])).rows[0];
  assert.equal(deleted.changes.trip_count, 1);
  assert.equal(Number(deleted.changes.distance_km), 25);
  assert.equal(Number(deleted.changes.net_pay), 0);
});

test('an archived driver is hidden from the visible roster query', async () => {
  const id = await insertDriver({ employee_id: 'DEL-6' });
  await call('select public.delete_driver($1)', [id]);
  assert.equal((await call('select count(*)::int n from public.drivers where id=$1', [id])).rows[0].n, 1, 'row retained');
  assert.equal((await call('select count(*)::int n from public.drivers where id=$1 and deleted_at is null', [id])).rows[0].n, 0, 'hidden from the visible list');
});
