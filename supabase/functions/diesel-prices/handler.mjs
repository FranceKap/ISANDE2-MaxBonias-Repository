import { DOE_NCR_PAGE, latestReport, parseDiesel } from './doe.mjs';

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, x-client-info, apikey, content-type',
  'access-control-allow-methods': 'POST, OPTIONS',
};

function reply(status, body) {
  return new Response(JSON.stringify(body), { status, headers: {
    'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...CORS,
  } });
}

// checkDue(authorization) -> boolean, throws { status: 401|403 } for a non-staff caller
// fetchText(url) -> string; fetchBytes(url) -> Uint8Array; readLines(bytes) -> string[]
// save(report) -> boolean (true when a new week was stored)
export function createHandler({ checkDue, fetchText, fetchBytes, readLines, save, log = () => {} }) {
  return async request => {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    if (request.method !== 'POST') return reply(405, { error: 'Method not allowed' });
    const authorization = request.headers.get('authorization');
    if (!authorization || !/^Bearer\s+\S+$/i.test(authorization)) return reply(401, { error: 'Unauthorized' });
    let due;
    try {
      due = await checkDue(authorization);
    } catch (error) {
      if (error?.status === 401 || error?.status === 403) return reply(error.status, { error: 'Unauthorized' });
      log('check failed', error);
      return reply(503, { error: 'Service unavailable' });
    }
    if (!due) return reply(200, { status: 'current' });
    try {
      const report = latestReport(await fetchText(DOE_NCR_PAGE));
      const diesel = parseDiesel(await readLines(await fetchBytes(report.url)));
      const stored = await save({
        week_start: diesel.weekStart, week_end: diesel.weekEnd, price_low: diesel.low, price_high: diesel.high,
        price_common: diesel.common, source_url: report.url,
      });
      return reply(200, { status: stored ? 'updated' : 'unchanged', week_start: diesel.weekStart, week_end: diesel.weekEnd });
    } catch (error) {
      log('DOE price update failed', error);
      return reply(502, { error: 'Could not read the latest DOE diesel prices' });
    }
  };
}
