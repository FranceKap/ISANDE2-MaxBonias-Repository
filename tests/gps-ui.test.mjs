import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { JSDOM } from 'jsdom';

const root = new URL('../', import.meta.url);
const now = Date.parse('2026-11-10T04:00:00Z');
const token = 'a'.repeat(64);
const project = 'https://zthgjppxrhpcxwfxkwcf.supabase.co';
const truck = { id: 1, plate_number: 'ABC123', name: 'Delivery', is_active: true };
const device = { id: 4, identifier: 'phone-17', label: 'Work phone', truck_id: 1, driver_id: 9, enabled: true, assignment_id: 8 };
const current = { truck_id: 1, plate_number: 'ABC123', name: 'Delivery', is_active: true,
  device_id: 4, identifier: 'phone-17', device_label: 'Work phone', device_enabled: true,
  assigned_driver_id: 9, driver_name: 'Existing Driver', current_epoch_id: 8, latest_epoch_id: 8,
  latitude: 0, longitude: 0, recorded_at: '2026-11-10T03:59:00Z', received_at: '2026-11-10T03:59:10Z',
  speed_kmh: 12, bearing: 45, accuracy_m: 7, battery_percent: 80, tracking_status: 'recent' };
const point = (id, time) => ({ id, recorded_at: `2026-11-10T${time}Z`, latitude: 14 + id / 100, longitude: 121,
  speed_kmh: 10, bearing: 20, accuracy_m: 5, battery_percent: 75 });
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
async function settle() { for (let i = 0; i < 8; i++) await tick(); }
async function source(path) { try { return await readFile(new URL(path, root), 'utf8'); } catch (error) { if (error.code === 'ENOENT') return ''; throw error; } }

async function page(t, options = {}) {
  const name = options.dashboard ? 'dashboard' : 'tracking';
  const dom = new JSDOM(await source(`public/pages/${name}.html`), { url: `http://localhost/pages/${name}.html`, runScripts: 'outside-only', pretendToBeVisual: true });
  t.after(() => dom.window.close());
  const { window } = dom;
  window.Date.now = () => now;
  const tables = { profiles: [{ id: 'staff-user', role: options.role ?? 'admin' }],
    trucks: [{ ...truck }], gps_devices: [{ ...device }], drivers: [{ id: 9, employee_id: 'D-9', first_name: 'Existing', last_name: 'Driver', employment_status: 'active' }],
    gps_truck_status: [{ ...current }], fuel_settings: [{ id: true, usage_margin_pct: 15 }],
    diesel_prices: [{ id: 1, source: 'doe', week_start: '2026-11-24', week_end: '2026-11-30', price_low: 78.2, price_high: 87.7, price_common: 84 }], ...options.tables };
  const requests = [], calls = [], timeouts = new Map();
  let timerId = 0;
  window.setTimeout = (fn, delay) => { timeouts.set(++timerId, { fn, delay }); return timerId; };
  window.clearTimeout = id => timeouts.delete(id);
  if (options.leaflet) {
    window.SVGSVGElement.prototype.createSVGRect = () => ({});
    window.eval(await source('public/assets/vendor/leaflet/leaflet.js'));
  }
  const client = {
    supabaseUrl: options.project ?? project,
    auth: { getUser: async () => ({ data: { user: { id: 'staff-user' } }, error: null }) },
    from(table) {
      let single = false, start = 0, end = 499;
      const filters = [];
      const query = {
        select() { return query; }, eq(key, value) { filters.push([key, value]); return query; },
        is(key, value) { filters.push([key, value]); return query; },
        order() { return query; }, range(a, b) { start = a; end = b; return query; },
        maybeSingle() { single = true; return query; },
        async then(resolve, reject) {
          requests.push(table);
          try {
            const override = await options.read?.(table, requests);
            if (override) return resolve(override);
            if (!(table in tables)) throw new Error(`Unexpected service table: ${table}`);
            const rows = tables[table].filter(row => filters.every(([key, value]) => value === null ? row[key] == null : row[key] === value)).slice(start, end + 1);
            return resolve({ data: single ? rows[0] ?? null : structuredClone(rows), error: null });
          } catch (error) { return reject(error); }
        },
      };
      return query;
    },
    functions: { async invoke(name, args) {
      calls.push({ name: `function:${name}`, args: structuredClone(args) });
      return options.invoke ? options.invoke(name, args) : { data: { status: 'current' }, error: null };
    } },
    async rpc(name, args) {
      calls.push({ name, args: structuredClone(args) });
      if (options.rpc) return options.rpc(name, args, tables);
      if (name === 'gps_pair_device') return { data: { device_id: 4, epoch_id: 10, token }, error: null };
      if (name === 'gps_save_truck') return { data: 1, error: null };
      if (name === 'gps_disable_device') return { data: null, error: null };
      if (name === 'gps_get_route') return { data: { points: [], total_count: 0, next_offset: null, snapshot_id: 0, as_of: '2026-11-10T04:00:00Z' }, error: null };
      if (name === 'gps_fuel_estimate') return { data: { distance_km: 0, fuel_rate_km_per_l: null, estimated_liters: null }, error: null };
      throw new Error(`Unexpected service RPC: ${name}`);
    },
  };
  window.supabaseReady = Promise.resolve(client);
  let copied = '';
  Object.defineProperty(window.navigator, 'clipboard', { value: { writeText: async value => { copied = value; } } });
  for (const file of ['data-ui', 'gps-ui', options.dashboard ? 'gps-dashboard' : 'tracking']) {
    window.eval(await source(`public/assets/js/${file}.js`));
  }
  await settle();
  const doc = window.document;
  return { dom, window, doc, client, tables, calls, requests, timeouts, get copied() { return copied; },
    fill(id, value) { const el = doc.getElementById(id); assert.ok(el, `Missing field ${id}`); el.value = value; el.dispatchEvent(new window.Event('change', { bubbles: true })); },
    submit(id) { const el = doc.getElementById(id); assert.ok(el, `Missing form ${id}`); el.dispatchEvent(new window.Event('submit', { cancelable: true, bubbles: true })); },
    click(id) { const el = doc.getElementById(id); assert.ok(el, `Missing action ${id}`); el.click(); },
    async poll() { const item = [...timeouts].find(([, item]) => item.delay === 15000); assert.ok(item, '15-second refresh scheduled'); timeouts.delete(item[0]); await item[1].fn(); await settle(); },
  };
}

test('GPS table remains useful without Leaflet, preserves zero coordinates and escapes names', async t => {
  const p = await page(t, { tables: { gps_truck_status: [{ ...current, name: '<img src=x onerror=alert(1)>' }] } });
  assert.match(p.doc.querySelector('#gps-current-body')?.textContent ?? '', /ABC123.*<img src=x onerror=alert\(1\)>.*Existing Driver/s);
  assert.match(p.doc.querySelector('#gps-current-body').textContent, /0\.00000.*0\.00000.*Recent.*12.*7.*80/s);
  assert.equal(p.doc.querySelector('#gps-current-body img'), null);
  assert.match(p.doc.querySelector('#gps-map-message').textContent, /map.*unavailable/i);
});

test('queued old fixes, assignment mismatch, future and unknown status never appear recent', async t => {
  const rows = [
    { ...current, recorded_at: '2026-11-10T03:00:00Z' },
    { ...current, truck_id: 2, latest_epoch_id: 3 },
    { ...current, truck_id: 3, recorded_at: '2026-11-10T04:01:00Z' },
    { ...current, truck_id: 4, tracking_status: 'unexpected' },
    { ...current, truck_id: 5, tracking_status: 'disabled', is_active: false },
  ];
  const p = await page(t, { tables: { gps_truck_status: rows } });
  const text = p.doc.querySelector('#gps-current-body')?.textContent ?? '';
  assert.equal((text.match(/Stale/g) ?? []).length, 4);
  assert.match(text, /Disabled/);
});

test('staff can read locations but cannot access admin controls or mutation handlers', async t => {
  const p = await page(t, { role: 'manager' });
  assert.equal(p.doc.querySelector('#gps-admin')?.hidden, true);
  p.fill('device-identifier', 'unauthorized'); p.submit('device-form'); await settle();
  assert.equal(p.calls.length, 0);
  assert.match(p.doc.querySelector('#gps-current-body').textContent, /ABC123/);
});

test('admin enrolls existing driver and sees a copyable one-time server URL without storage', async t => {
  const p = await page(t);
  assert.equal(p.doc.querySelector('#gps-admin')?.hidden, false);
  p.fill('device-identifier', 'phone-new'); p.fill('device-label', 'Delivery phone');
  p.fill('device-truck', '1'); p.fill('device-driver', '9'); p.submit('device-form'); await settle();
  assert.deepEqual(p.calls[0], { name: 'gps_pair_device', args: { p_device: { identifier: 'phone-new', label: 'Delivery phone', truck_id: 1, driver_id: 9 } } });
  const expected = `${project}/functions/v1/gps-ingest/${token}`;
  assert.equal(p.doc.querySelector('#device-server-url').value, expected);
  assert.match(p.doc.querySelector('#secret-device').textContent, /phone-new/);
  p.click('copy-server-url'); await settle(); assert.equal(p.copied, expected);
  assert.equal(p.window.localStorage.length, 0); assert.equal(p.window.sessionStorage.length, 0);
  p.click('clear-server-url');
  assert.equal(p.doc.querySelector('#device-server-url').value, '');
  assert.equal(p.doc.querySelector('#device-secret').hidden, true);
});

test('new pairing failure clears the previous URL and sanitizes server errors', async t => {
  let attempts = 0;
  const p = await page(t, { rpc: async () => ++attempts === 1
    ? { data: { device_id: 4, epoch_id: 10, token }, error: null }
    : { data: null, error: { message: `conflict includes ${token}` } } });
  p.fill('device-identifier', 'phone'); p.fill('device-truck', '1'); p.fill('device-driver', '9'); p.submit('device-form'); await settle();
  assert.match(p.doc.querySelector('#device-server-url').value, /gps-ingest\/a{64}$/);
  p.submit('device-form'); await settle();
  assert.equal(p.doc.querySelector('#device-server-url').value, '');
  assert.match(p.doc.querySelector('#gps-admin-message').textContent, /failed|could not/i);
  assert.equal(p.doc.body.textContent.includes(token), false);
});

test('URL is cleared when page becomes hidden or page is left', async t => {
  const p = await page(t); p.fill('device-identifier', 'phone'); p.fill('device-truck', '1'); p.fill('device-driver', '9'); p.submit('device-form'); await settle();
  Object.defineProperty(p.doc, 'hidden', { configurable: true, value: true });
  p.doc.dispatchEvent(new p.window.Event('visibilitychange'));
  assert.equal(p.doc.querySelector('#device-server-url').value, '');
  Object.defineProperty(p.doc, 'hidden', { configurable: true, value: false });
  p.doc.dispatchEvent(new p.window.Event('visibilitychange')); await settle();
  p.submit('device-form'); await settle();
  p.window.dispatchEvent(new p.window.Event('pagehide'));
  assert.equal(p.doc.querySelector('#device-server-url').value, '');
});

test('unsafe project URL prevents enrollment and unknown pairing responses expose no secret', async t => {
  const p = await page(t, { project: 'https://attacker.example/path?bad=yes' });
  p.fill('device-identifier', 'phone'); p.fill('device-truck', '1'); p.fill('device-driver', '9'); p.submit('device-form'); await settle();
  assert.equal(p.calls.length, 0);
  assert.equal(p.doc.querySelector('#device-server-url').value, '');
  const q = await page(t, { rpc: async () => ({ data: { token }, error: null }) });
  q.fill('device-identifier', 'phone'); q.fill('device-truck', '1'); q.fill('device-driver', '9'); q.submit('device-form'); await settle();
  assert.equal(q.doc.querySelector('#device-server-url').value, '');
  assert.match(q.doc.querySelector('#gps-admin-message').textContent, /unknown|confirm|rotate/i);
});

test('admin updates/disables a truck and reassigns/rotates/disables existing device using exact RPCs', async t => {
  const p = await page(t);
  p.fill('truck-id', '1'); p.fill('truck-name', 'Renamed');
  p.doc.querySelector('#truck-active').checked = false; p.submit('truck-form'); await settle();
  assert.deepEqual(p.calls[0], { name: 'gps_save_truck', args: { p_truck: { id: 1, plate_number: 'ABC123', name: 'Renamed', is_active: false } } });
  p.fill('device-id', '4'); p.fill('device-truck', '1'); p.fill('device-driver', ''); p.submit('device-form'); await settle();
  assert.equal(p.calls.length, 1, 'no pairing call without a driver');
  assert.match(p.doc.querySelector('#gps-admin-message').textContent, /Choose the driver/);
  assert.equal(p.doc.querySelector('#device-driver').required, true);
  p.fill('device-driver', '9'); p.submit('device-form'); await settle();
  assert.deepEqual(p.calls[1], { name: 'gps_pair_device', args: { p_device: { device_id: 4, identifier: 'phone-17', label: 'Work phone', truck_id: 1, driver_id: 9 } } });
  p.click('disable-device'); await settle();
  assert.deepEqual(p.calls[2], { name: 'gps_disable_device', args: { p_device_id: 4 } });
  assert.equal(p.doc.querySelector('#device-server-url').value, '');
});

test('failed mutations keep visible errors across current-position refreshes', async t => {
  const p = await page(t, { rpc: async () => ({ data: null, error: { message: 'denied' } }) });
  p.fill('truck-plate', 'NEW123'); p.fill('truck-name', 'New'); p.submit('truck-form'); await settle();
  assert.match(p.doc.querySelector('#gps-admin-message').textContent, /failed|could not/i);
  await p.poll();
  assert.match(p.doc.querySelector('#gps-admin-message').textContent, /failed|could not/i);
  p.fill('device-id', '4'); p.click('disable-device'); await settle();
  assert.match(p.doc.querySelector('#gps-admin-message').textContent, /failed|could not/i);
});

test('unknown truck result is not reported as a confirmed save', async t => {
  const p = await page(t, { rpc: async () => ({ data: null, error: null }) });
  p.fill('truck-plate', 'NEW123'); p.fill('truck-name', 'New'); p.submit('truck-form'); await settle();
  assert.match(p.doc.querySelector('#gps-admin-message').textContent, /could not confirm/i);
});

test('history requests Philippine date with explicit load-more pagination and gap indication', async t => {
  const p = await page(t, { rpc: async (name, args) => {
    if (name === 'gps_fuel_estimate') return { data: { distance_km: 2.22, fuel_rate_km_per_l: 5, estimated_liters: 0.44 }, error: null };
    assert.equal(name, 'gps_get_route');
    return { data: args.p_offset === 0
      ? { points: [point(1, '03:00:00'), point(2, '03:01:00')], total_count: 3, next_offset: 2, snapshot_id: 3, as_of: '2026-11-10T04:00:00Z' }
      : { points: [point(3, '03:10:00')], total_count: 3, next_offset: null, snapshot_id: 3, as_of: '2026-11-10T04:00:00Z' }, error: null };
  } });
  p.fill('route-truck', '1'); p.fill('route-date', '2026-11-10'); p.submit('route-form'); await settle();
  assert.deepEqual(p.calls[0], { name: 'gps_get_route', args: { p_truck_id: 1, p_date: '2026-11-10', p_offset: 0 } });
  assert.deepEqual(p.calls[1], { name: 'gps_fuel_estimate', args: { p_truck_id: 1, p_date: '2026-11-10' } });
  assert.match(p.doc.querySelector('#route-summary').textContent, /partial.*2.*3/i);
  assert.equal(p.doc.querySelectorAll('#route-body tr').length, 2);
  p.click('route-more'); await settle();
  assert.equal(p.calls[2].args.p_offset, 2);
  assert.equal(p.calls[2].args.p_snapshot_id, 3);
  assert.equal(p.calls[2].args.p_as_of, '2026-11-10T04:00:00Z');
  assert.equal(p.doc.querySelectorAll('#route-body tr').length, 3);
  assert.match(p.doc.querySelector('#route-summary').textContent, /3.*3.*1.*gap/i);
  assert.equal(p.doc.querySelector('#route-more').hidden, true);
});

test('changing route selection ignores an older response and failed load-more retains partial indication', async t => {
  let resolveOld;
  const p = await page(t, { tables: { trucks: [truck, { ...truck, id: 2, plate_number: 'DEF456' }] }, rpc: async (name, args) => {
    if (args.p_truck_id === 1) return new Promise(resolve => { resolveOld = resolve; });
    return args.p_offset === 0 ? { data: { points: [point(8, '03:30:00')], total_count: 2, next_offset: 1, snapshot_id: 9, as_of: '2026-11-10T04:00:00Z' }, error: null }
      : { data: null, error: { message: 'offline' } };
  } });
  p.fill('route-truck', '1'); p.fill('route-date', '2026-11-10'); p.submit('route-form'); await settle();
  p.fill('route-truck', '2'); p.submit('route-form'); await settle();
  resolveOld({ data: { points: [point(1, '03:00:00')], total_count: 1, next_offset: null, snapshot_id: 1, as_of: '2026-11-10T04:00:00Z' }, error: null }); await settle();
  assert.match(p.doc.querySelector('#route-body').textContent, /14\.08000/);
  assert.doesNotMatch(p.doc.querySelector('#route-body').textContent, /14\.01000/);
  p.click('route-more'); await settle();
  assert.match(p.doc.querySelector('#route-summary').textContent, /partial/i);
  assert.match(p.doc.querySelector('#route-message').textContent, /failed|could not/i);
});

test('polling pauses hidden pages, never overlaps requests, and keeps last data marked after failure', async t => {
  let resolveRead, hold = false, fail = false;
  const p = await page(t, { read: async table => {
    if (table !== 'gps_truck_status') return;
    if (fail) return { data: null, error: { message: 'offline' } };
    if (hold) return new Promise(resolve => { resolveRead = resolve; });
  } });
  hold = true;
  const pending = p.poll(); await settle();
  assert.equal([...p.timeouts.values()].filter(item => item.delay === 15000).length, 0);
  const count = p.requests.length;
  Object.defineProperty(p.doc, 'hidden', { configurable: true, value: true });
  p.doc.dispatchEvent(new p.window.Event('visibilitychange'));
  Object.defineProperty(p.doc, 'hidden', { configurable: true, value: false });
  p.doc.dispatchEvent(new p.window.Event('visibilitychange')); await settle();
  assert.equal(p.requests.length, count);
  hold = false; resolveRead({ data: [{ ...current }], error: null }); await pending;
  fail = true; await p.poll();
  assert.match(p.doc.querySelector('#gps-current-message').textContent, /failed|could not/i);
  assert.match(p.doc.querySelector('#gps-current-body').textContent, /ABC123/);
  Object.defineProperty(p.doc, 'hidden', { configurable: true, value: true });
  p.doc.dispatchEvent(new p.window.Event('visibilitychange'));
  assert.equal([...p.timeouts.values()].filter(item => item.delay === 15000).length, 0);
});

test('dashboard fetches real truck status and provides tracking link and table fallback', async t => {
  const p = await page(t, { dashboard: true });
  assert.match(p.doc.querySelector('#gps-current-body')?.textContent ?? '', /ABC123.*Existing Driver/s);
  assert.ok(p.doc.querySelector('a[href="tracking.html"]'));
  assert.equal(p.doc.querySelector('iframe'), null);
});

test('late credential responses after a hidden/resumed page stay cleared', async t => {
  let resolvePair;
  const p = await page(t, { rpc: () => new Promise(resolve => { resolvePair = resolve; }) });
  p.fill('device-identifier', 'phone'); p.fill('device-truck', '1'); p.fill('device-driver', '9'); p.submit('device-form'); await settle();
  Object.defineProperty(p.doc, 'hidden', { configurable: true, value: true });
  p.doc.dispatchEvent(new p.window.Event('visibilitychange'));
  Object.defineProperty(p.doc, 'hidden', { configurable: true, value: false });
  p.doc.dispatchEvent(new p.window.Event('visibilitychange'));
  resolvePair({ data: { device_id: 4, epoch_id: 10, token }, error: null }); await settle();
  assert.equal(p.doc.querySelector('#device-server-url').value, '');
  assert.match(p.doc.querySelector('#gps-admin-message').textContent, /rotate/i);
});

test('a changed route snapshot is rejected without joining mismatched pages', async t => {
  const p = await page(t, { rpc: async (name, args) => ({ data: args.p_offset === 0
    ? { points: [point(1, '03:00:00')], total_count: 2, next_offset: 1, snapshot_id: 2, as_of: '2026-11-10T04:00:00Z' }
    : { points: [point(2, '03:01:00')], total_count: 2, next_offset: null, snapshot_id: 3, as_of: '2026-11-10T04:00:00Z' }, error: null }) });
  p.fill('route-truck', '1'); p.fill('route-date', '2026-11-10'); p.submit('route-form'); await settle();
  p.click('route-more'); await settle();
  assert.equal(p.doc.querySelectorAll('#route-body tr').length, 1);
  assert.match(p.doc.querySelector('#route-message').textContent, /could not/i);
  assert.match(p.doc.querySelector('#route-summary').textContent, /partial/i);
});

test('real Leaflet draws separate route polylines across a gap over five minutes', async t => {
  const p = await page(t, { leaflet: true, rpc: async () => ({ data: {
    points: [point(1, '03:00:00'), point(2, '03:05:00'), point(3, '03:11:00'), point(4, '03:12:00')],
    total_count: 4, next_offset: null, snapshot_id: 4, as_of: '2026-11-10T04:00:00Z',
  }, error: null }) });
  p.fill('route-truck', '1'); p.fill('route-date', '2026-11-10'); p.submit('route-form'); await settle();
  assert.doesNotMatch(p.doc.querySelector('#route-map-message').textContent, /unavailable/i);
  const paths = [...p.doc.querySelectorAll('#gps-route-map .leaflet-overlay-pane path')];
  assert.equal(paths.filter(path => path.getAttribute('fill') === 'none').length, 2);
  assert.equal(paths.filter(path => path.getAttribute('fill') !== 'none').length, 4);
  assert.equal(p.doc.querySelectorAll('#gps-current-map .leaflet-overlay-pane path').length, 1);
});

test('accepted pairing with failed metadata reload retains a clearable copyable URL and locks changes', async t => {
  let paired = false;
  const p = await page(t, { rpc: async () => { paired = true; return { data: { device_id: 4, epoch_id: 10, token }, error: null }; },
    read: async table => paired && table === 'gps_devices' ? { data: null, error: { message: 'offline' } } : undefined });
  p.fill('device-identifier', 'phone'); p.fill('device-truck', '1'); p.fill('device-driver', '9'); p.submit('device-form'); await settle();
  assert.match(p.doc.querySelector('#gps-admin-message').textContent, /accepted.*reload failed/i);
  assert.equal(p.doc.querySelector('#truck-plate').disabled, true);
  p.click('copy-server-url'); await settle();
  assert.equal(p.copied, `${project}/functions/v1/gps-ingest/${token}`);
  p.click('clear-server-url'); assert.equal(p.doc.querySelector('#device-server-url').value, '');
});

test('malformed returned credentials are never displayed as a usable URL', async t => {
  const p = await page(t, { rpc: async () => ({ data: { device_id: 4, epoch_id: 10, token: 'Z'.repeat(64) }, error: null }) });
  p.fill('device-identifier', 'phone'); p.fill('device-truck', '1'); p.fill('device-driver', '9'); p.submit('device-form'); await settle();
  assert.equal(p.doc.querySelector('#device-server-url').value, '');
  assert.match(p.doc.querySelector('#gps-admin-message').textContent, /could not confirm/i);
});

test('an empty subsequent current response clears old map markers as well as table rows', async t => {
  const p = await page(t, { leaflet: true });
  assert.equal(p.doc.querySelectorAll('#gps-current-map .leaflet-overlay-pane path').length, 1);
  p.tables.gps_truck_status = []; await p.poll();
  assert.equal(p.doc.querySelectorAll('#gps-current-map .leaflet-overlay-pane path').length, 0);
  assert.match(p.doc.querySelector('#gps-current-body').textContent, /no trucks/i);
});

test('admin saves a truck with an optional fuel rate and rejects a non-positive one', async t => {
  const p = await page(t);
  p.fill('truck-plate', 'NEW123'); p.fill('truck-name', 'New'); p.fill('truck-fuel-rate', '4.5'); p.submit('truck-form'); await settle();
  assert.deepEqual(p.calls[0], { name: 'gps_save_truck', args: { p_truck: { plate_number: 'NEW123', name: 'New', is_active: true, fuel_rate_km_per_l: 4.5 } } });
  p.fill('truck-plate', 'NEW124'); p.fill('truck-fuel-rate', '0'); p.submit('truck-form'); await settle();
  assert.equal(p.calls.length, 1, 'an invalid fuel rate must not reach the server');
});

test('route load renders estimated fuel and clears it when the selection changes', async t => {
  const p = await page(t, { rpc: async name => name === 'gps_fuel_estimate'
    ? { data: { distance_km: 61.7, fuel_rate_km_per_l: 5, estimated_liters: 12.34 }, error: null }
    : { data: { points: [point(1, '03:00:00')], total_count: 1, next_offset: null, snapshot_id: 1, as_of: '2026-11-10T04:00:00Z' }, error: null } });
  p.fill('route-truck', '1'); p.fill('route-date', '2026-11-10'); p.submit('route-form'); await settle();
  const fuel = p.doc.querySelector('#fuel-summary');
  assert.match(fuel.textContent, /Estimated fuel: 12\.34 L/);
  assert.match(fuel.textContent, /61\.7 km/);
  assert.match(fuel.textContent, /5 km\/L/);
  p.fill('route-truck', ''); await settle();
  assert.equal(p.doc.querySelector('#fuel-summary').textContent, '');
});

test('fuel estimate without a rate shows distance and a setup hint', async t => {
  const p = await page(t, { rpc: async name => name === 'gps_fuel_estimate'
    ? { data: { distance_km: 61.7, fuel_rate_km_per_l: null, estimated_liters: null }, error: null }
    : { data: { points: [point(1, '03:00:00')], total_count: 1, next_offset: null, snapshot_id: 1, as_of: '2026-11-10T04:00:00Z' }, error: null } });
  p.fill('route-truck', '1'); p.fill('route-date', '2026-11-10'); p.submit('route-form'); await settle();
  const fuel = p.doc.querySelector('#fuel-summary').textContent;
  assert.match(fuel, /Recorded GPS distance: 61\.7 km/);
  assert.match(fuel, /fuel consumption rate/i);
  assert.doesNotMatch(fuel, /Estimated fuel/);
});

const routeData = { data: { points: [point(1, '03:00:00')], total_count: 1, next_offset: null, snapshot_id: 1, as_of: '2026-11-10T04:00:00Z' }, error: null };
const priced = { distance_km: 100, fuel_rate_km_per_l: 5, estimated_liters: 20, liters_low: 17, liters_high: 23, usage_margin_pct: 15,
  price_low: 78.2, price_high: 87.7, price_common: 84, price_week_start: '2026-11-24', price_week_end: '2026-11-30',
  price_source_url: 'https://d24qbtp4vooyzi.cloudfront.net/api/media/file/report.pdf', price_stale: false,
  cost_low: 1329.4, cost_high: 2017.1, cost_typical: 1680 };

test('route shows an expected litres range and diesel cost range from DOE prices', async t => {
  const p = await page(t, { rpc: async name => name === 'gps_fuel_estimate' ? { data: priced, error: null } : routeData });
  p.fill('route-truck', '1'); p.fill('route-date', '2026-11-25'); p.submit('route-form'); await settle();
  const fuel = p.doc.querySelector('#fuel-summary');
  assert.match(fuel.textContent, /Expected fuel: 17–23 L \(about 20 L\) for 100 km at 5 km\/L, allowing ±15%/);
  assert.match(fuel.textContent, /Expected diesel cost: ₱1,329–₱2,017 \(typical ₱1,680 at ₱84\.00\/L\)/);
  assert.match(fuel.textContent, /Metro Manila diesel ₱78\.20–₱87\.70\/L, DOE price monitoring for Nov 24–30, 2026/);
  const link = fuel.querySelector('a');
  assert.equal(link.href, priced.price_source_url);
  assert.equal(link.rel, 'noopener noreferrer');
  assert.ok(!p.calls.some(call => call.name === 'function:diesel-prices'), 'current prices need no DOE check');
});

test('out-of-date prices trigger one DOE check and the estimate reloads with the new week', async t => {
  let estimates = 0;
  const p = await page(t, {
    rpc: async name => {
      if (name !== 'gps_fuel_estimate') return routeData;
      estimates++;
      return { data: estimates === 1 ? { ...priced, price_stale: true }
        : { ...priced, price_low: 76, price_high: 86, price_week_start: '2026-12-01', price_week_end: '2026-12-07' }, error: null };
    },
    invoke: async () => ({ data: { status: 'updated' }, error: null }),
  });
  p.fill('route-truck', '1'); p.fill('route-date', '2026-12-02'); p.submit('route-form'); await settle();
  assert.equal(p.calls.filter(call => call.name === 'function:diesel-prices').length, 1);
  assert.equal(estimates, 2);
  assert.match(p.doc.querySelector('#fuel-summary').textContent, /₱76\.00–₱86\.00\/L, DOE price monitoring for Dec 1–7, 2026/);
  p.fill('route-date', '2026-12-03'); p.submit('route-form'); await settle();
  assert.equal(p.calls.filter(call => call.name === 'function:diesel-prices').length, 1, 'checked once per page visit');
});

test('if DOE cannot be reached the last known week is shown and labelled', async t => {
  const p = await page(t, {
    rpc: async name => name === 'gps_fuel_estimate' ? { data: { ...priced, price_stale: true }, error: null } : routeData,
    invoke: async () => ({ data: null, error: { message: 'Could not read the latest DOE diesel prices' } }),
  });
  p.fill('route-truck', '1'); p.fill('route-date', '2026-12-02'); p.submit('route-form'); await settle();
  const fuel = p.doc.querySelector('#fuel-summary').textContent;
  assert.match(fuel, /Expected diesel cost: ₱1,329–₱2,017/);
  assert.match(fuel, /could not be loaded yet; showing the latest available/);
});

test('without any DOE price only the litres range is shown', async t => {
  const p = await page(t, { rpc: async name => name === 'gps_fuel_estimate'
    ? { data: { ...priced, price_low: null, price_high: null, price_common: null, cost_low: null, cost_high: null, cost_typical: null, price_stale: false }, error: null }
    : routeData });
  p.fill('route-truck', '1'); p.fill('route-date', '2026-11-25'); p.submit('route-form'); await settle();
  const fuel = p.doc.querySelector('#fuel-summary').textContent;
  assert.match(fuel, /Expected fuel: 17–23 L/);
  assert.doesNotMatch(fuel, /Expected diesel cost/);
  assert.match(fuel, /not available yet/);
});

test('admin saves the fuel usage allowance and invalid values never reach the server', async t => {
  const p = await page(t, { rpc: async () => ({ data: null, error: null }) });
  assert.equal(p.doc.querySelector('#fuel-margin').value, '15');
  p.fill('fuel-margin', '20'); p.submit('fuel-settings-form'); await settle();
  assert.deepEqual(p.calls[0], { name: 'set_fuel_usage_margin', args: { p_pct: 20 } });
  assert.match(p.doc.querySelector('#gps-admin-message').textContent, /allowance saved/i);
  p.fill('fuel-margin', '75'); p.submit('fuel-settings-form'); await settle();
  assert.equal(p.calls.length, 1);
  assert.match(p.doc.querySelector('#gps-admin-message').textContent, /0 to 50/);
});

test('admin sets a diesel price, sees recent prices and can remove a manual one', async t => {
  const p = await page(t, {
    rpc: async () => ({ data: 5, error: null }),
    tables: { diesel_prices: [
      { id: 1, source: 'doe', week_start: '2026-11-24', week_end: '2026-11-30', price_low: 78.2, price_high: 87.7, price_common: 84 },
      { id: 2, source: 'manual', week_start: '2026-12-01', week_end: '2026-12-07', price_low: 80, price_high: 85, price_common: null },
    ] },
  });
  const rows = [...p.doc.querySelectorAll('#diesel-price-body tr')].map(tr => tr.textContent);
  assert.match(rows[0], /Dec 1–7, 2026.*₱80\.00 – ₱85\.00.*—.*Set by admin.*Remove/);
  assert.match(rows[1], /Nov 24–30, 2026.*₱78\.20 – ₱87\.70.*₱84\.00.*DOE/);
  assert.doesNotMatch(rows[1], /Remove/);
  assert.match(p.doc.querySelector('#diesel-start').value, /^\d{4}-\d{2}-\d{2}$/);

  p.fill('diesel-low', '79.5'); p.fill('diesel-high', '86'); p.fill('diesel-common', '83'); p.fill('diesel-start', '2026-12-08');
  p.submit('diesel-price-form'); await settle();
  assert.deepEqual(p.calls[0], { name: 'set_diesel_price', args: { p_price: { price_low: 79.5, price_high: 86, price_common: 83, week_start: '2026-12-08' } } });
  assert.match(p.doc.querySelector('#gps-admin-message').textContent, /Diesel price saved/);

  p.fill('diesel-low', '90'); p.fill('diesel-high', '80'); p.submit('diesel-price-form'); await settle();
  assert.equal(p.calls.length, 1, 'an invalid range never reaches the server');
  assert.match(p.doc.querySelector('#gps-admin-message').textContent, /lowest not above the highest/);

  p.window.confirm = () => true;
  p.doc.querySelector('#diesel-price-body button').click(); await settle();
  assert.deepEqual(p.calls[1], { name: 'delete_diesel_price', args: { p_id: 2 } });
});

test('a route priced with an admin-set price says so', async t => {
  const p = await page(t, { rpc: async name => name === 'gps_fuel_estimate'
    ? { data: { ...priced, price_source: 'manual', price_source_url: null, price_low: 80, price_high: 85 }, error: null } : routeData });
  p.fill('route-truck', '1'); p.fill('route-date', '2026-11-25'); p.submit('route-form'); await settle();
  const fuel = p.doc.querySelector('#fuel-summary');
  assert.match(fuel.textContent, /Diesel ₱80\.00–₱85\.00\/L, set by an admin for Nov 24–30, 2026/);
  assert.equal(fuel.querySelector('a'), null);
});

