import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { database, staff, outsiderId } from './helpers/database.mjs';

let db;
const migration = name => readFile(new URL(`../supabase/migrations/${name}`, import.meta.url), 'utf8');
before(async () => {
  db = await database({ extensions: { pgcrypto } });
  try {
    await db.exec(await migration('20261110104936_truck_gps.sql'));
    await db.exec(await migration('20261122120000_trip_trucks.sql'));
    await db.exec(await migration('20261204160000_fuel_consumption.sql'));
  } catch (error) { await db.close(); db = null; throw new Error(error.message); }
});
after(async () => { await db?.close(); });
beforeEach(async () => {
  await db.exec(`truncate public.gps_positions, public.gps_latest_positions, private.gps_device_secrets,
    private.gps_rate_limits, public.gps_assignments, public.gps_devices, public.trucks restart identity cascade;`);
});

const call = (sql, values = [], user) => staff(db, sql, values, user);
const saveTruck = (truck, user) => call('select public.gps_save_truck($1::jsonb) as id', [JSON.stringify(truck)], user).then(r => r.rows[0].id);
const estimate = (truckId, date, user) => call('select public.gps_fuel_estimate($1,$2) as result', [truckId, date], user).then(r => r.rows[0].result);
const pair = truckId => call('select public.gps_pair_device($1::jsonb) as r',
  [JSON.stringify({ identifier: 'phone-fuel', label: 'Fuel phone', truck_id: truckId })]).then(r => r.rows[0].r);
const track = (device, rows) => db.exec(`insert into public.gps_positions (device_id, assignment_id, truck_id, recorded_at, latitude, longitude, accuracy_m)
  select id, assignment_id, truck_id, t, lat, 121, acc from public.gps_devices,
    (values ${rows}) v(t, lat, acc) where id=${device.device_id}`);

test('gps_save_truck stores, edits and clears the fuel rate', async () => {
  const id = await saveTruck({ plate_number: 'ABC123', name: 'Truck', fuel_rate_km_per_l: 5.5 });
  let row = (await call('select fuel_rate_km_per_l from public.trucks where id=$1', [id])).rows[0];
  assert.equal(Number(row.fuel_rate_km_per_l), 5.5);
  await saveTruck({ id, plate_number: 'ABC123', name: 'Truck', fuel_rate_km_per_l: '' });
  row = (await call('select fuel_rate_km_per_l from public.trucks where id=$1', [id])).rows[0];
  assert.equal(row.fuel_rate_km_per_l, null);
});

test('gps_save_truck rejects invalid fuel rates with readable messages', async () => {
  await assert.rejects(saveTruck({ plate_number: 'ABC123', name: 'Truck', fuel_rate_km_per_l: 0 }), /rate/i);
  await assert.rejects(saveTruck({ plate_number: 'ABC123', name: 'Truck', fuel_rate_km_per_l: -3 }), /rate/i);
  await assert.rejects(saveTruck({ plate_number: 'ABC123', name: 'Truck', fuel_rate_km_per_l: 101 }), /rate/i);
  await assert.rejects(saveTruck({ plate_number: 'ABC123', name: 'Truck', fuel_rate_km_per_l: 'abc' }), /rate/i);
});

test('gps_fuel_estimate divides recorded distance by the fuel rate', async () => {
  const truckId = await saveTruck({ plate_number: 'TRK100', name: 'Truck', fuel_rate_km_per_l: 5 });
  const device = await pair(truckId);
  await track(device, `('2026-11-12 08:00+08'::timestamptz, 14.50, 5), ('2026-11-12 08:10+08', 14.51, 5), ('2026-11-12 08:20+08', 14.52, 5)`);
  const result = await estimate(truckId, '2026-11-12');
  assert.equal(result.fuel_rate_km_per_l, 5);
  assert.ok(Math.abs(result.distance_km - 2.22) < 0.02, `distance ${result.distance_km}`);
  assert.ok(Math.abs(result.estimated_liters - 0.44) < 0.01, `litres ${result.estimated_liters}`);
});

test('gps_fuel_estimate reports distance but no litres when no rate is set', async () => {
  const truckId = await saveTruck({ plate_number: 'TRK200', name: 'Truck' });
  const device = await pair(truckId);
  await track(device, `('2026-11-12 08:00+08'::timestamptz, 14.50, 5), ('2026-11-12 08:10+08', 14.51, 5)`);
  const result = await estimate(truckId, '2026-11-12');
  assert.equal(result.fuel_rate_km_per_l, null);
  assert.equal(result.estimated_liters, null);
  assert.ok(Math.abs(result.distance_km - 1.11) < 0.02, `distance ${result.distance_km}`);
});

test('gps_fuel_estimate is staff-only and validates its inputs', async () => {
  const truckId = await saveTruck({ plate_number: 'TRK300', name: 'Truck', fuel_rate_km_per_l: 10 });
  await assert.rejects(estimate(truckId, '2026-11-12', outsiderId), /staff profile/);
  await assert.rejects(estimate(9999, '2026-11-12'), /Truck not found/);
  await assert.rejects(estimate(truckId, null), /Philippine date/);
});
