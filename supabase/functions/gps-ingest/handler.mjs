import { parseRequest, ProtocolError } from './protocol.mjs';

function reply(status, body, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers: {
    'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store',
    'x-content-type-options': 'nosniff', ...headers,
  } });
}

export function createHandler({ ingest }) {
  return async request => {
    if (request.method !== 'GET' && request.method !== 'POST') return reply(405, { error: 'Method not allowed' }, { allow: 'GET, POST' });
    try {
      const { identifier, token, fix } = await parseRequest(request);
      // Authentication, throttling, replay boundaries and ordering are atomic in SQL,
      // including uploads with valid=false. Never acknowledge them locally.
      const result = await ingest(identifier, token, fix);
      switch (result?.status) {
        case 'saved': case 'duplicate': case 'ignored': return reply(200, { status: result.status });
        case 'unauthorized': return reply(401, { error: 'Unauthorized' });
        case 'rate_limited': {
          const retry = Number(result.retry_after);
          return reply(429, { error: 'Too many requests' }, { 'retry-after': String(Number.isFinite(retry) && retry > 0 ? Math.min(3600, Math.ceil(retry)) : 60) });
        }
        default: return reply(503, { error: 'Service unavailable' });
      }
    } catch (error) {
      // Error objects may contain credentials/coordinates; do not log or echo them.
      if (error instanceof ProtocolError) {
        const messages = { 400: 'Invalid request', 401: 'Unauthorized', 413: 'Request too large', 415: 'Unsupported media type' };
        return reply(error.status, { error: messages[error.status] || 'Invalid request' });
      }
      if (typeof error?.code === 'string' && /^22[A-Z0-9]{3}$/.test(error.code)) return reply(400, { error: 'Invalid request' });
      return reply(503, { error: 'Service unavailable' });
    }
  };
}
