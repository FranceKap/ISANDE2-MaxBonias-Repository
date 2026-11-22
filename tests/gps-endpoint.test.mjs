import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { createHandler } from '../supabase/functions/gps-ingest/handler.mjs';

const base = 'https://example.supabase.co/functions/v1/gps-ingest';
const fields = { token: 'private-device-token', id: 'phone-1', lat: '0', lon: '0', timestamp: '1794268800' };
const request = (changes = {}, options) => new Request(`${base}?${new URLSearchParams({ ...fields, ...changes })}`, options);

function receiver(result = { status: 'saved' }) {
  const calls = [];
  const handle = createHandler({ ingest: async (...args) => {
    calls.push(args);
    if (result instanceof Error) throw result;
    return result;
  } });
  return { handle, calls };
}

test('GET normalizes zero coordinates, default knots and only approved telemetry', async () => {
  const { handle, calls } = receiver();
  const response = await handle(request({ speed: '10', bearing: '360', altitude: '-3', accuracy: '0', batt: '100', wifi: 'private-wifi', driverUniqueId: 'untrusted' }));
  assert.equal(response.status, 200);
  assert.deepEqual(calls, [['phone-1', 'private-device-token', {
    valid: true, recorded_at: '2026-11-10T00:00:00.000Z', latitude: 0, longitude: 0,
    speed_kmh: 18.52, bearing: 360, altitude_m: -3, accuracy_m: 0, battery_percent: 100,
  }]]);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), { status: 'saved' });
});

test('form POST merges Server URL token with body fix and aliases', async () => {
  const { handle, calls } = receiver();
  const response = await handle(new Request(`${base}?token=private-device-token`, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded; charset=UTF-8' },
    body: 'deviceid=phone-1&location=14.5%2C120.9&timestamp=2026-11-10+08%3A00%3A00&heading=90&speed=3&speedUnit=mps',
  }));
  assert.equal(response.status, 200);
  assert.equal(calls[0][2].recorded_at, '2026-11-10T08:00:00.000Z');
  assert.equal(calls[0][2].latitude, 14.5);
  assert.equal(calls[0][2].longitude, 120.9);
  assert.equal(calls[0][2].speed_kmh, 10.8);
  assert.equal(calls[0][2].bearing, 90);
});

test('token in the issued Server URL path authenticates a form POST', async () => {
  const token = 'a'.repeat(64);
  for (const url of [`${base}/${token}`, `https://example.supabase.co/gps-ingest/${token}`]) {
    const { handle, calls } = receiver();
    const response = await handle(new Request(url, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'id=68454377&lat=14.5&lon=120.9&timestamp=1794268800&batt=47',
    }));
    assert.equal(response.status, 200);
    assert.equal(calls[0][0], '68454377');
    assert.equal(calls[0][1], token);
    assert.equal(calls[0][2].battery_percent, 47);
  }
});

test('path token conflicting with a query token is rejected', async () => {
  const { handle, calls } = receiver();
  const response = await handle(new Request(`${base}/${'a'.repeat(64)}?token=other&id=phone-1&lat=0&lon=0&timestamp=1794268800`));
  assert.equal(response.status, 400);
  assert.equal(calls.length, 0);
});

for (const timestamp of ['1794268800', '1794268800000', '2026-11-10T00:00:00Z', '2026-11-10 00:00:00', '2026-11-10T08:00:00+08:00']) {
  test(`timestamp ${timestamp} is normalized explicitly in UTC`, async () => {
    const { handle, calls } = receiver();
    assert.equal((await handle(request({ timestamp }))).status, 200);
    assert.equal(calls[0][2].recorded_at, '2026-11-10T00:00:00.000Z');
  });
}

for (const timestamp of ['', 'yesterday', '2026-02-30T00:00:00Z', '2026-11-10T00:00:00', '2026-13-01 00:00:00', '2026-11-10T25:00:00Z', '2026-11-10T00:00:00+25:00', 'Infinity']) {
  test(`rejects malformed timestamp ${JSON.stringify(timestamp)}`, async () => {
    const { handle, calls } = receiver();
    assert.equal((await handle(request({ timestamp }))).status, 400);
    assert.equal(calls.length, 0);
  });
}

for (const [speedUnit, expected] of [['kn', 18.52], ['knots', 18.52], ['kmh', 10], ['km/h', 10], ['mps', 36], ['m/s', 36], ['mph', 16.09344]]) {
  test(`speedUnit ${speedUnit} converts to km/h`, async () => {
    const { handle, calls } = receiver();
    assert.equal((await handle(request({ speed: '10', speedUnit }))).status, 200);
    assert.equal(calls[0][2].speed_kmh, expected);
  });
}

for (const [key, value] of [['lat', '90.1'], ['lon', '-180.1'], ['lat', 'NaN'], ['lon', 'Infinity'], ['lat', ''], ['lat', '0x10'], ['speed', '-1'], ['speed', '1e309'], ['accuracy', '-1'], ['batt', '101'], ['batt', '-0.1'], ['bearing', '360.1'], ['bearing', '-1'], ['valid', 'maybe'], ['speedUnit', 'furlongs']]) {
  test(`rejects invalid ${key}=${value}`, async () => {
    const { handle, calls } = receiver();
    assert.equal((await handle(request({ [key]: value }))).status, 400);
    assert.equal(calls.length, 0);
  });
}

for (const extra of ['&id=other', '&deviceid=other', '&lat=1', '&location=1,0', '&heading=45&bearing=90', '&token=other', '&timestamp=1794268801']) {
  test(`rejects conflicting duplicates or aliases ${extra}`, async () => {
    const { handle, calls } = receiver();
    assert.equal((await handle(new Request(`${request().url}${extra}`))).status, 400);
    assert.equal(calls.length, 0);
  });
}

test('equivalent duplicate numeric fields, aliases and timestamp formats are unambiguous', async () => {
  const { handle } = receiver();
  assert.equal((await handle(new Request(`${request().url}&deviceid=phone-1&lat=0.0&location=0,0&timestamp=2026-11-10T00%3A00%3A00Z`))).status, 200);
});

test('rejects query/body identifier or token conflicts', async () => {
  const { handle, calls } = receiver();
  const response = await handle(request({}, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'id=other&token=other' }));
  assert.equal(response.status, 400);
  assert.equal(calls.length, 0);
});

for (const missing of ['id', 'token']) {
  test(`missing ${missing} is generic unauthorized`, async () => {
    const { handle, calls } = receiver();
    const response = await handle(request({ [missing]: '' }));
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { error: 'Unauthorized' });
    assert.equal(calls.length, 0);
  });
}

for (const valid of ['false', '0']) {
  test(`valid=${valid} still requires database device/token authorization`, async () => {
    const { handle, calls } = receiver({ status: 'unauthorized' });
    const response = await handle(new Request(`${base}?token=private-device-token&id=phone-1&valid=${valid}`));
    assert.equal(response.status, 401);
    assert.equal(calls.length, 1);
    assert.equal(calls[0][2].valid, false);
    assert.equal(calls[0][2].recorded_at, null);
  });
}

for (const status of ['saved', 'duplicate', 'ignored']) {
  test(`database ${status} is acknowledged without exposing backend fields`, async () => {
    const { handle } = receiver({ status, secret: 'private-device-token', latitude: 14.5 });
    const response = await handle(request());
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status });
  });
}

test('database throttle returns bounded Retry-After', async () => {
  const { handle } = receiver({ status: 'rate_limited', retry_after: 17 });
  const response = await handle(request());
  assert.equal(response.status, 429);
  assert.equal(response.headers.get('retry-after'), '17');
  assert.deepEqual(await response.json(), { error: 'Too many requests' });
});

test('SQL invalid-data errors are sanitized to 400', async () => {
  const { handle } = receiver(Object.assign(new Error('private-device-token 14.5 payload'), { code: '22023' }));
  const response = await handle(request());
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: 'Invalid request' });
});

for (const result of [new Error('private-device-token payload'), null, { status: 'new_unknown_status' }]) {
  test(`unexpected backend result ${result?.status || typeof result} is sanitized to 503`, async () => {
    const { handle } = receiver(result);
    const response = await handle(request());
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: 'Service unavailable' });
  });
}

test('other methods return 405 with Allow and no database call', async () => {
  const { handle, calls } = receiver();
  const response = await handle(request({}, { method: 'PUT' }));
  assert.equal(response.status, 405);
  assert.equal(response.headers.get('allow'), 'GET, POST');
  assert.equal(calls.length, 0);
});

test('unsupported media returns 415', async () => {
  const { handle } = receiver();
  assert.equal((await handle(request({}, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }))).status, 415);
});

test('declared oversized body and oversized query return 413', async () => {
  const { handle, calls } = receiver();
  assert.equal((await handle(request({ noise: 'x'.repeat(16384) }))).status, 413);
  assert.equal((await handle(request({}, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'content-length': '16385' }, body: 'id=phone-1' }))).status, 413);
  assert.equal(calls.length, 0);
});

test('streamed body limit counts actual bytes and cancels after limit', async () => {
  let cancelled = false;
  const body = new ReadableStream({ pull(controller) { controller.enqueue(new Uint8Array(4096).fill(120)); }, cancel() { cancelled = true; } });
  const { handle, calls } = receiver();
  const response = await handle(new Request(`${base}?token=private-device-token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body, duplex: 'half' }));
  assert.equal(response.status, 413);
  assert.equal(cancelled, true);
  assert.equal(calls.length, 0);
});

for (const body of ['id=phone-1&lat=%FF', 'id=phone-1&lat=%ZZ', new Uint8Array([0xc3, 0x28])]) {
  test('malformed form UTF-8 or percent encoding returns 400', async () => {
    const { handle, calls } = receiver();
    assert.equal((await handle(request({}, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body }))).status, 400);
    assert.equal(calls.length, 0);
  });
}

test('malformed query percent encoding returns 400', async () => {
  const { handle } = receiver();
  assert.equal((await handle(new Request(`${request().url}&noise=%FF`))).status, 400);
});

test('runtime entrypoint sends normalized RPC with service credentials and sanitizes REST failures', async () => {
  const originalDeno = globalThis.Deno, originalFetch = globalThis.fetch;
  let handler;
  const environment = { SUPABASE_URL: 'https://runtime.example/', SUPABASE_SERVICE_ROLE_KEY: 'runtime-service-secret' };
  const outgoing = [];
  let mode = 'saved';
  // Deno treats this entrypoint as an ES module; make Node use the same format
  // without changing the application's package type just for this runtime test.
  const entrypoint = new URL('../supabase/functions/gps-ingest/index.ts', import.meta.url).href;
  const hook = registerHooks({ load(url, context, nextLoad) {
    return nextLoad(url, url === entrypoint ? { ...context, format: 'module-typescript' } : context);
  } });
  globalThis.Deno = { env: { get: key => environment[key] }, serve: value => { handler = value; } };
  globalThis.fetch = async (url, options) => {
    outgoing.push({ url, options });
    if (mode === 'offline') throw new Error('runtime-service-secret payload');
    return mode === 'saved'
      ? Response.json({ status: 'saved' })
      : Response.json({ code: mode, message: 'runtime-service-secret payload', details: 'private-device-token' }, { status: 400 });
  };
  try {
    await import('../supabase/functions/gps-ingest/index.ts');
    assert.equal((await handler(request())).status, 200);
    assert.equal(outgoing[0].url, 'https://runtime.example/rest/v1/rpc/gps_ingest');
    assert.equal(outgoing[0].options.method, 'POST');
    assert.equal(outgoing[0].options.headers.apikey, 'runtime-service-secret');
    assert.equal(outgoing[0].options.headers.Authorization, 'Bearer runtime-service-secret');
    assert.deepEqual(JSON.parse(outgoing[0].options.body), {
      p_identifier: 'phone-1', p_token: 'private-device-token',
      p_fix: { valid: true, recorded_at: '2026-11-10T00:00:00.000Z', latitude: 0, longitude: 0, speed_kmh: null, bearing: null, altitude_m: null, accuracy_m: null, battery_percent: null },
    });
    assert.ok(outgoing[0].options.signal instanceof AbortSignal);
    mode = '22023';
    const invalid = await handler(request());
    assert.equal(invalid.status, 400);
    assert.deepEqual(await invalid.json(), { error: 'Invalid request' });
    mode = 'P0001';
    assert.equal((await handler(request())).status, 503);
    mode = 'offline';
    assert.equal((await handler(request())).status, 503);
    delete environment.SUPABASE_SERVICE_ROLE_KEY;
    const count = outgoing.length;
    assert.equal((await handler(request())).status, 503);
    assert.equal(outgoing.length, count);
  } finally {
    hook.deregister();
    globalThis.fetch = originalFetch;
    if (originalDeno === undefined) delete globalThis.Deno;
    else globalThis.Deno = originalDeno;
  }
});
