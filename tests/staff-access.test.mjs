import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { database, staff, staffId, outsiderId } from './helpers/database.mjs';

let db;
const managerId = '33333333-3333-4333-8333-333333333333';
before(async () => {
  db = await database();
  await db.exec(await readFile(new URL('../supabase/migrations/20261122100000_staff_access.sql', import.meta.url), 'utf8'));
  await db.exec(`insert into auth.users (id, email) values ('${managerId}', 'Manager@Example.test')`);
});
after(async () => { await db?.close(); });

const call = (sql, values = [], user = staffId) => staff(db, sql, values, user);
const grant = (email, name, role, user) => call('select public.grant_staff_access($1,$2,$3) as id', [email, name, role], user);

test('my_staff returns the active staff identity and nothing for outsiders', async () => {
  assert.deepEqual((await call('select public.my_staff() as s')).rows[0].s, { id: staffId, username: 'staff', role: 'admin' });
  assert.equal((await call('select public.my_staff() as s', [], outsiderId)).rows[0].s, null);
});

test('admin grants access by email (case-insensitive), the user gains data access, and revoking removes it', async () => {
  await grant(' manager@example.TEST ', 'Mara Manager', 'manager');
  assert.equal((await call('select public.my_staff() as s', [], managerId)).rows[0].s.role, 'manager');
  assert.equal((await call('select count(*)::int n from public.drivers', [], managerId)).rows[0].n, 2);
  const list = (await call('select * from public.list_staff()')).rows;
  assert.ok(list.some(r => r.email === 'Manager@Example.test' && r.role === 'manager' && r.active));
  assert.ok(list.some(r => r.email === 'other@example.test' && r.role === null && !r.active));

  await call('select public.revoke_staff_access($1)', [managerId]);
  assert.equal((await call('select public.my_staff() as s', [], managerId)).rows[0].s, null);
  assert.equal((await call('select count(*)::int n from public.drivers', [], managerId)).rows[0].n, 0);
  assert.equal((await call('select count(*)::int n from public.profiles where id=$1', [managerId])).rows[0].n, 1);

  await grant('manager@example.test', 'Mara Manager', 'finance');
  assert.equal((await call('select public.my_staff() as s', [], managerId)).rows[0].s.role, 'finance');
});

test('non-admins cannot manage staff, and admins cannot lock themselves out', async () => {
  await assert.rejects(grant('other@example.test', 'Other', 'admin', managerId), /Only an admin/);
  await assert.rejects(call('select * from public.list_staff()', [], managerId), /Only an admin/);
  await assert.rejects(call('select public.revoke_staff_access($1)', [staffId]), /your own access/);
  await assert.rejects(grant('staff@example.test', 'staff', 'manager'), /your own admin role/);
});

test('grant validates the email, role and display name', async () => {
  await assert.rejects(grant('nobody@example.test', 'Nobody', 'manager'), /No login exists/);
  await assert.rejects(grant('other@example.test', 'Other', 'owner'), /Admin, Manager or Finance/);
  await assert.rejects(grant('other@example.test', 'x', 'manager'), /display name/);
  await assert.rejects(grant('other@example.test', 'STAFF', 'manager'), /already used/);
});
