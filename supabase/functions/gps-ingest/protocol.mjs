// OsmAnd query/form protocol: https://www.traccar.org/osmand/
const MAX_BYTES = 16 * 1024;
const recognized = new Set(['token', 'id', 'deviceid', 'lat', 'lon', 'location', 'timestamp', 'valid', 'speed', 'speedUnit', 'bearing', 'heading', 'altitude', 'accuracy', 'batt']);
const numeric = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

export class ProtocolError extends Error {
  constructor(status = 400) {
    super('Invalid request');
    this.status = status;
  }
}

function number(value, minimum = -Infinity, maximum = Infinity) {
  const text = value.trim();
  if (!numeric.test(text)) throw new ProtocolError();
  const parsed = Number(text);
  if (!Number.isFinite(parsed) || parsed < minimum || parsed > maximum) throw new ProtocolError();
  return parsed;
}

// Date-only / timezone-less ISO strings are intentionally not locale-parsed.
function timestamp(value) {
  if (/^\d+$/.test(value)) {
    const epoch = Number(value);
    const milliseconds = epoch < 100_000_000_000 ? epoch * 1000 : epoch;
    if (!Number.isSafeInteger(milliseconds) || !Number.isFinite(new Date(milliseconds).getTime())) throw new ProtocolError();
    return new Date(milliseconds).toISOString();
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:?\d{2})| (\d{2}):(\d{2}):(\d{2}))$/.exec(value);
  if (!match) throw new ProtocolError();
  const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
  const hour = Number(match[4] ?? match[9]), minute = Number(match[5] ?? match[10]), second = Number(match[6] ?? match[11]);
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, second, Number((match[7] || '').padEnd(3, '0').slice(0, 3)));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day || date.getUTCHours() !== hour || date.getUTCMinutes() !== minute || date.getUTCSeconds() !== second) throw new ProtocolError();
  if (match[8] && match[8] !== 'Z') {
    const offset = match[8].replace(':', '');
    const offsetHours = Number(offset.slice(1, 3)), offsetMinutes = Number(offset.slice(3));
    if (offsetHours > 23 || offsetMinutes > 59) throw new ProtocolError();
    date.setTime(date.getTime() - (offset[0] === '+' ? 1 : -1) * (offsetHours * 60 + offsetMinutes) * 60_000);
  }
  return date.toISOString();
}

function parseForm(text, fields) {
  try {
    for (const pair of text.split('&')) {
      if (!pair) continue;
      const separator = pair.indexOf('=');
      const key = decodeURIComponent((separator < 0 ? pair : pair.slice(0, separator)).replace(/\+/g, ' '));
      const value = decodeURIComponent((separator < 0 ? '' : pair.slice(separator + 1)).replace(/\+/g, ' '));
      if (recognized.has(key)) {
        if (!fields.has(key)) fields.set(key, []);
        fields.get(key).push(value);
      }
    }
  } catch {
    throw new ProtocolError();
  }
}

async function bodyText(request) {
  const length = request.headers.get('content-length');
  if (length && (!/^\d+$/.test(length) || Number(length) > MAX_BYTES)) throw new ProtocolError(Number(length) > MAX_BYTES ? 413 : 400);
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BYTES) {
        // Do not await cancellation: an untrusted underlying source can delay it.
        void reader.cancel().catch(() => {});
        throw new ProtocolError(413);
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch (error) {
    if (error instanceof ProtocolError) throw error;
    throw new ProtocolError();
  } finally {
    reader.releaseLock();
  }
}

function one(fields, keys, normalize = value => value) {
  const values = keys.flatMap(key => fields.get(key) || []).map(normalize);
  if (!values.length) return null;
  if (values.some(value => value !== values[0])) throw new ProtocolError();
  return values[0];
}

export async function parseRequest(request) {
  if (new TextEncoder().encode(request.url).byteLength > MAX_BYTES) throw new ProtocolError(413);
  const fields = new Map();
  const url = new URL(request.url);
  parseForm(url.search.slice(1), fields);
  // The Server URL issued to phones carries the device token as the final path
  // segment (/gps-ingest/<token>), because some Traccar clients replace the query.
  const pathToken = /\/gps-ingest\/([^/]+)\/?$/.exec(url.pathname);
  if (pathToken) {
    let value;
    try { value = decodeURIComponent(pathToken[1]); } catch { throw new ProtocolError(); }
    fields.set('token', [...(fields.get('token') || []), value]);
  }
  if (request.method === 'POST') {
    const mediaType = (request.headers.get('content-type') || '').split(';', 1)[0].trim().toLowerCase();
    if (mediaType !== 'application/x-www-form-urlencoded') throw new ProtocolError(415);
    parseForm(await bodyText(request), fields);
  }

  const identifier = one(fields, ['id', 'deviceid']);
  const token = one(fields, ['token']);
  if (!identifier || !token || identifier.length > 256 || token.length > 256 || /[\s\u0000-\u001f\u007f]/.test(identifier + token)) throw new ProtocolError(401);
  const valid = one(fields, ['valid'], value => {
    if (value === 'true' || value === '1') return true;
    if (value === 'false' || value === '0') return false;
    throw new ProtocolError();
  }) ?? true;
  const recorded_at = one(fields, ['timestamp'], timestamp);
  let latitude = one(fields, ['lat'], value => number(value, -90, 90));
  let longitude = one(fields, ['lon'], value => number(value, -180, 180));
  const locations = fields.get('location') || [];
  for (const location of locations) {
    const coordinates = location.split(',');
    if (coordinates.length !== 2) throw new ProtocolError();
    const lat = number(coordinates[0], -90, 90), lon = number(coordinates[1], -180, 180);
    if ((latitude !== null && latitude !== lat) || (longitude !== null && longitude !== lon)) throw new ProtocolError();
    latitude = lat;
    longitude = lon;
  }
  if (valid && (recorded_at === null || latitude === null || longitude === null)) throw new ProtocolError();
  // The documented Traccar server units are kn (default), kmh, mps and mph.
  // Accept their human-readable spellings in explicit speedUnit parameters.
  const units = new Map([['kn', 1.852], ['knot', 1.852], ['knots', 1.852], ['kmh', 1], ['km/h', 1], ['mps', 3.6], ['m/s', 3.6], ['mph', 1.609344]]);
  const speedUnit = one(fields, ['speedUnit'], value => value.toLowerCase());
  if (speedUnit !== null && !units.has(speedUnit)) throw new ProtocolError();
  const speed = one(fields, ['speed'], value => number(value, 0));
  const speed_kmh = speed === null ? null : speed * units.get(speedUnit ?? 'kn');
  if (speed_kmh !== null && !Number.isFinite(speed_kmh)) throw new ProtocolError();
  return { identifier, token, fix: {
    valid, recorded_at, latitude, longitude, speed_kmh,
    bearing: one(fields, ['bearing', 'heading'], value => number(value, 0, 360)),
    altitude_m: one(fields, ['altitude'], value => number(value)),
    accuracy_m: one(fields, ['accuracy'], value => number(value, 0)),
    battery_percent: one(fields, ['batt'], value => number(value, 0, 100)),
  } };
}
