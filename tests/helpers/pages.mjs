import { JSDOM } from 'jsdom';
import { readFile } from 'node:fs/promises';
import { staff, staffId } from './database.mjs';

// Only the remote HTTP boundary is replaced. Page code, forms, database queries,
// RLS and financial RPCs execute for real against the test PostgreSQL database.
export function clientFor(db) {
  return {
    auth: { getUser: async () => ({ data: { user: { id: staffId } }, error: null }) },
    from(table) {
      if (!['drivers', 'profiles', 'trips', 'driver_daily_pay', 'driver_pay_policies', 'driver_workdays', 'payroll_records', 'payroll_periods'].includes(table)) {
        throw new Error(`Unexpected table ${table}`);
      }
      const filters = [], values = [], orders = [];
      let fields = '*', first = 0, last = 999, single = false;
      const identifier = name => {
        if (!/^[a-z_]+$/.test(name)) throw new Error(`Invalid column ${name}`);
        return `t.${name}`;
      };
      const builder = {
        select(value = '*') { fields = value; return builder; },
        eq(name, value) { values.push(value); filters.push(`${identifier(name)} = $${values.length}`); return builder; },
        gte(name, value) { values.push(value); filters.push(`${identifier(name)} >= $${values.length}`); return builder; },
        lte(name, value) { values.push(value); filters.push(`${identifier(name)} <= $${values.length}`); return builder; },
        order(name, options = {}) { orders.push(`${identifier(name)} ${options.ascending === false ? 'desc' : 'asc'}`); return builder; },
        range(start, end) { first = start; last = end; return builder; },
        limit(count) { last = count - 1; return builder; },
        maybeSingle() { single = true; return builder; },
        async then(resolve, reject) {
          try {
            let selection = fields.includes('drivers(') ? 't.*, to_jsonb(d) as drivers' : fields;
            if (selection !== '*' && !selection.includes('to_jsonb')) selection = selection.split(',').map(name => identifier(name.trim())).join(',');
            const join = fields.includes('drivers(') ? ' left join public.drivers d on d.id = t.driver_id' : '';
            const result = await staff(db, `select ${selection} from public.${table} t${join}
              ${filters.length ? `where ${filters.join(' and ')}` : ''}
              ${orders.length ? `order by ${orders.join(', ')}` : ''} limit ${last - first + 1} offset ${first}`, values);
            for (const row of result.rows) {
              for (const field of result.fields) {
                if (row[field.name] instanceof Date) row[field.name] = field.dataTypeID === 1082
                  ? row[field.name].toISOString().slice(0, 10) : row[field.name].toISOString();
              }
            }
            return resolve({ data: single ? result.rows[0] ?? null : result.rows, error: null });
          } catch (error) { return resolve({ data: null, error: { message: error.message } }); }
        },
      };
      return builder;
    },
    async rpc(name, args) {
      const calls = {
        save_driver_trip: ['select public.save_driver_trip($1::jsonb) as value', [JSON.stringify(args.p_trip)]],
        generate_driver_payroll: ['select public.generate_driver_payroll($1::date,$2::date) as value', [args.p_start, args.p_end]],
        pay_driver_payroll: ['select public.pay_driver_payroll($1::bigint,$2::uuid,$3::numeric) as value',
          [args.p_record_id, args.p_expected_version, args.p_expected_net]],
      };
      try {
        if (!calls[name]) throw new Error(`Unexpected RPC ${name}`);
        const result = await staff(db, ...calls[name]);
        return { data: result.rows[0].value, error: null };
      } catch (error) { return { data: null, error: { message: error.message } }; }
    },
  };
}

export async function page(name, db) {
  const html = await readFile(new URL(`../../public/pages/${name}.html`, import.meta.url), 'utf8');
  const dom = new JSDOM(html, { url: `http://localhost/pages/${name}.html`, runScripts: 'outside-only' });
  dom.client = clientFor(db);
  dom.window.supabaseReady = Promise.resolve(dom.client);
  dom.window.URL.createObjectURL = () => 'blob:test';
  dom.window.URL.revokeObjectURL = () => {};
  dom.window.HTMLAnchorElement.prototype.click = function () { dom.download = this.download; };
  dom.window.Blob = class { constructor(parts) { dom.exported = parts.join(''); } };
  for (const script of ['data-ui', name === 'trips_log' ? 'trips' : 'payroll']) {
    dom.window.eval(await readFile(new URL(`../../public/assets/js/${script}.js`, import.meta.url), 'utf8'));
  }
  return dom;
}

export async function waitFor(check) {
  const until = Date.now() + 5000;
  while (!check()) {
    if (Date.now() > until) throw new Error('Timed out waiting for page state');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

export function fill(dom, id, value) {
  const field = dom.window.document.getElementById(id);
  if (!field) throw new Error(`Missing field ${id}`);
  field.value = value;
  field.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
}

export function submit(dom, id) {
  const form = dom.window.document.getElementById(id);
  if (!form) throw new Error(`Missing form ${id}`);
  form.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
}
