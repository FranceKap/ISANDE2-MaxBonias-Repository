import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { database, staff, save, staffId } from './helpers/database.mjs';

let db;
const managerId = '33333333-3333-4333-8333-333333333333';
const migration = name => readFile(new URL(`../supabase/migrations/${name}`, import.meta.url), 'utf8');
before(async () => {
  db = await database();
  try {
    await db.exec(await migration('20261122100000_staff_access.sql'));
    await db.exec(await migration('20261122130000_audit_log_and_realtime.sql'));
  } catch (error) { await db.close(); db = null; throw new Error(error.message); }
  await db.exec(`insert into auth.users (id, email) values ('${managerId}', 'manager@example.test');
    insert into public.profiles (id, username, role) values ('${managerId}', 'Mara', 'manager');`);
});
after(async () => { await db?.close(); });

const call = (sql, values = [], user = staffId) => staff(db, sql, values, user);
const log = async () => (await call(`select actor, actor_name, table_name, record_id, action, changes
  from public.audit_log where table_name = 'trips' order by id`)).rows;

test('trip changes are logged with the staff member and only the changed fields', async () => {
  const id = await save(db, { hours: 5 });
  await save(db, { id, hours: 6 });
  await save(db, { id, hours: 6 }); // no change, no entry
  const rows = await log();
  assert.equal(rows.length, 2);
  assert.equal(rows[0].action, 'insert');
  assert.equal(rows[0].actor, staffId);
  assert.equal(rows[0].actor_name, 'staff');
  assert.equal(rows[0].record_id, String(id));
  assert.equal(rows[1].action, 'update');
  assert.deepEqual(rows[1].changes.hours.map(Number), [5, 6]);
  assert.ok(!('origin' in rows[1].changes), 'unchanged fields are not repeated');
});

test('only admins can read the log and nobody can change it from the app', async () => {
  assert.equal((await call('select count(*)::int n from public.audit_log', [], managerId)).rows[0].n, 0);
  assert.ok((await call('select count(*)::int n from public.audit_log')).rows[0].n > 0);
  await assert.rejects(call('delete from public.audit_log'), /permission denied/);
  await assert.rejects(call(`update public.audit_log set action = 'insert'`), /permission denied/);
  await assert.rejects(call(`insert into public.audit_log (table_name, action, changes) values ('x', 'insert', '{}')`), /permission denied/);
});
