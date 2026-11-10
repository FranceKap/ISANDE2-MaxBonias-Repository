import { createHandler } from './handler.mjs';

// Runtime secrets stay inside the function. Phones only send device credentials.
async function ingest(identifier: string, token: string, fix: Record<string, unknown>) {
  const projectUrl = Deno.env.get('SUPABASE_URL');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!projectUrl || !serviceKey) throw new Error('Backend unavailable');
  const response = await fetch(`${projectUrl.replace(/\/$/, '')}/rest/v1/rpc/gps_ingest`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', apikey: serviceKey, Authorization: `Bearer ${serviceKey}` },
    body: JSON.stringify({ p_identifier: identifier, p_token: token, p_fix: fix }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    const failure = await response.json().catch(() => null);
    const error = new Error('Backend unavailable') as Error & { code?: string };
    // Discard PostgREST message/details/hint, which may include sensitive inputs.
    if (typeof failure?.code === 'string' && /^22[A-Z0-9]{3}$/.test(failure.code)) error.code = failure.code;
    throw error;
  }
  return await response.json();
}

Deno.serve(createHandler({ ingest }));
