import { getDocumentProxy } from 'npm:unpdf@2.2.3';
import { createHandler } from './handler.mjs';
import { pdfLines } from './doe.mjs';

const MAX_PDF_BYTES = 5 * 1024 * 1024;
const projectUrl = () => {
  const url = Deno.env.get('SUPABASE_URL');
  if (!url) throw new Error('Backend unavailable');
  return url.replace(/\/$/, '');
};

async function rpc(name: string, body: unknown, authorization: string, apikey: string) {
  const response = await fetch(`${projectUrl()}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', apikey, Authorization: authorization },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  if (response.status === 401 || response.status === 403) throw Object.assign(new Error('Unauthorized'), { status: response.status });
  if (!response.ok) {
    const failure = await response.json().catch(() => null);
    if (failure?.code === '42501') throw Object.assign(new Error('Unauthorized'), { status: 403 });
    throw new Error(`RPC ${name} failed with ${response.status}`);
  }
  return await response.json();
}

async function download(url: string) {
  const response = await fetch(url, { headers: { 'user-agent': 'FleetFlow diesel price check' }, signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`DOE responded ${response.status}`);
  const length = Number(response.headers.get('content-length'));
  if (length > MAX_PDF_BYTES) throw new Error('DOE file too large');
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength > MAX_PDF_BYTES) throw new Error('DOE file too large');
  return bytes;
}

Deno.serve(createHandler({
  checkDue: authorization => rpc('diesel_price_check_due', {}, authorization, Deno.env.get('SUPABASE_ANON_KEY') ?? ''),
  fetchText: async url => new TextDecoder().decode(await download(url)),
  fetchBytes: download,
  readLines: bytes => pdfLines(bytes, getDocumentProxy),
  save: report => {
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    if (!serviceKey) throw new Error('Backend unavailable');
    return rpc('diesel_price_save', { p_report: report }, `Bearer ${serviceKey}`, serviceKey);
  },
  log: (message, error) => console.error(message, error instanceof Error ? error.message : error),
}));
