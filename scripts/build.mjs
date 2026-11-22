// Builds a static copy of the site in dist/ for any static host
// (Netlify, Vercel, Cloudflare Pages, GitHub Pages, an S3 bucket, ...).
//
// The browser reads its Supabase settings from /api/supabase-config. The dev
// server answers that from .env; for static hosting this script writes the
// same JSON to dist/api/supabase-config. Only the project URL and the
// publishable (browser) key are written; both are public by design.
//
// Values come from environment variables first, then .env:
//   SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY (or SUPABASE_ANON_KEY)
import { cp, mkdir, readFile, rm, writeFile, copyFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'dist');

async function fromDotEnv() {
  try {
    const values = {};
    for (const line of (await readFile(path.join(root, '.env'), 'utf8')).split(/\r?\n/)) {
      const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (!match || line.trim().startsWith('#')) continue;
      values[match[1]] = match[2].trim().replace(/^(['"])(.*)\1$/, '$2');
    }
    return values;
  } catch { return {}; }
}

const file = await fromDotEnv();
const pick = name => process.env[name] || file[name];
const url = (pick('SUPABASE_URL') || '').trim().replace(/\/rest\/v1\/?$/i, '').replace(/\/$/, '');
const key = pick('SUPABASE_PUBLISHABLE_KEY') || pick('SUPABASE_ANON_KEY');

if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(url) || !key) {
  console.error('Set SUPABASE_URL (https://<ref>.supabase.co) and SUPABASE_PUBLISHABLE_KEY in the environment or .env.');
  process.exit(1);
}
if (/^sb_secret_|service_role/i.test(key) || (() => {
  try { return JSON.parse(Buffer.from(key.split('.')[1], 'base64url')).role === 'service_role'; } catch { return false; }
})()) {
  console.error('Refusing to build: that is a secret/service-role key. Use the publishable (browser) key.');
  process.exit(1);
}

await rm(out, { recursive: true, force: true });
await cp(path.join(root, 'public'), out, { recursive: true });
await copyFile(path.join(out, 'Login.html'), path.join(out, 'index.html'));
await mkdir(path.join(out, 'api'), { recursive: true });
await writeFile(path.join(out, 'api', 'supabase-config'), JSON.stringify({ url, key }));
// Hosting hints: serve the config as JSON without caching, and add basic security headers.
await writeFile(path.join(out, '_headers'), `/api/supabase-config
  Content-Type: application/json; charset=utf-8
  Cache-Control: no-store

/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  X-Frame-Options: DENY
`);
console.log(`Built ${path.relative(root, out)}/ for ${url}`);
