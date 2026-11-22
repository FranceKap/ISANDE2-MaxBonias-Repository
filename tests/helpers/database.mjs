import { PGlite } from '@electric-sql/pglite';
import { readFile } from 'node:fs/promises';

export const staffId = '11111111-1111-4111-8111-111111111111';
export const outsiderId = '22222222-2222-4222-8222-222222222222';

export async function database(options = {}) {
  const migrations = await Promise.all(['20251106000100_init_schema.sql', '20251106000300_harden_helper_function_grants.sql', '20261110103147_driver_pay.sql', '20261122110000_cash_advances_and_rates.sql']
    .map(name => readFile(new URL(`../../supabase/migrations/${name}`, import.meta.url), 'utf8')));
  const db = new PGlite(options);
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth;
    create table auth.users (id uuid primary key, email text, last_sign_in_at timestamptz);
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema public, auth to authenticated, anon;
    grant execute on function auth.uid() to authenticated, anon;
    -- Supabase grants browser roles table privileges by default; RLS/RPC
    -- restrictions must still work with these real platform defaults.
    alter default privileges in schema public grant all on tables to authenticated, anon, service_role;
    alter default privileges in schema public grant all on sequences to authenticated, anon, service_role;
  `);
  try {
    for (const migration of migrations) await db.exec(migration);
  } catch (error) {
    await db.close();
    throw new Error(error.message);
  }
  await db.exec(`
    create or replace function public.driver_pay_today() returns date language sql stable
      as $$ select '2026-11-20'::date $$;
    insert into auth.users values ('${staffId}', 'staff@example.test'), ('${outsiderId}', 'other@example.test');
    insert into public.profiles (id, username, role) values ('${staffId}', 'staff', 'admin');
    insert into public.drivers (employee_id, first_name, last_name) values
      ('TEST-1', 'Test', 'Driver'), ('TEST-2', 'Other', 'Driver');
  `);
  return db;
}

export async function staff(db, sql, values = [], user = staffId) {
  await db.exec(`set role authenticated; set request.jwt.claim.sub = '${user}';`);
  try {
    return await db.query(sql, values);
  } catch (error) {
    throw new Error(error.message);
  } finally {
    await db.exec('reset role;');
  }
}

export function trip(overrides = {}) {
  return {
    driver_id: 1, trip_date: '2026-11-10', origin: 'Manila', destination: 'Makati',
    destination_area: 'metro_manila', distance_km: 25, hours: 9, status: 'completed', ...overrides,
  };
}

export async function save(db, overrides = {}) {
  const result = await staff(db, 'select public.save_driver_trip($1::jsonb) as id', [JSON.stringify(trip(overrides))]);
  return result.rows[0].id;
}

export async function pay(db, id, reviewed) {
  const row = reviewed ?? (await staff(db, 'select * from public.payroll_records where id=$1', [id])).rows[0];
  return staff(db, 'select public.pay_driver_payroll($1,$2::uuid,$3::numeric)', [id, row.payment_version, row.net_pay]);
}
