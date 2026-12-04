(() => {
  'use strict';
  const ui = window.FleetDataUI;
  const $ = id => document.getElementById(id);
  const PAGE = 100;
  const names = {
    drivers: 'Driver', trips: 'Trip', payroll_periods: 'Payroll period', payroll_records: 'Payroll record',
    cash_advances: 'Cash advance', driver_pay_policies: 'Pay rate', trucks: 'Truck', gps_devices: 'GPS phone', profiles: 'Staff access',
    diesel_prices: 'Diesel price', fuel_settings: 'Fuel settings',
  };
  const actions = { insert: ['Added', 'success'], update: ['Changed', 'info'], delete: ['Deleted', 'danger'] };
  const hidden = new Set(['payment_version', 'source_fingerprint', 'entry_key', 'updated_at', 'created_at']);
  const when = value => new Intl.DateTimeFormat('en-PH', { timeZone: 'Asia/Manila', year: 'numeric', month: 'short',
    day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit', hour12: true }).format(new Date(value));
  const show = value => value === null || value === undefined || value === '' ? '—' : typeof value === 'object' ? JSON.stringify(value) : String(value);
  const label = key => key.replaceAll('_', ' ');
  let client, rows = [], exhausted = false;

  function summary(entry) {
    const changes = entry.changes || {};
    if (entry.action === 'update') {
      return Object.entries(changes).filter(([key]) => !hidden.has(key))
        .map(([key, [before, after]]) => `${label(key)}: ${show(before)} → ${show(after)}`);
    }
    const pick = ['outcome', 'employee_id', 'first_name', 'last_name', 'trip_date', 'origin', 'destination', 'status', 'amount', 'date_given',
      'start_date', 'end_date', 'net_pay', 'effective_from', 'hourly_rate', 'plate_number', 'name', 'identifier', 'label', 'username', 'role', 'active',
      'trip_count', 'distance_km', 'license_number', 'gender', 'date_of_hire', 'birth_date', 'license_expiry',
      'truck_plate', 'driver_name', 'position_count', 'first_fix_at', 'last_fix_at',
      'source', 'week_start', 'week_end', 'price_low', 'price_high', 'price_common', 'usage_margin_pct'];
    return pick.filter(key => key in changes).map(key => `${label(key)}: ${key.endsWith('_at') && changes[key] ? when(changes[key]) : show(changes[key])}`);
  }

  function render() {
    const body = $('audit-body');
    body.replaceChildren();
    if (!rows.length) { ui.empty(body, 5, 'No changes match these filters.'); }
    for (const entry of rows) {
      const tr = document.createElement('tr');
      ui.cell(tr, when(entry.at));
      ui.cell(tr, entry.actor_name || (entry.actor ? 'Former staff' : 'System'));
      ui.cell(tr, `${names[entry.table_name] || entry.table_name}${entry.record_id ? ` #${entry.record_id}` : ''}`);
      const [text, tone] = actions[entry.action] || [entry.action, 'neutral'];
      const actionCell = ui.cell(tr, ''); const badge = document.createElement('span');
      badge.className = `badge ${tone}`; badge.textContent = text; actionCell.append(badge);
      const details = ui.cell(tr, ''); details.className = 'audit-details';
      const lines = summary(entry);
      if (!lines.length) details.textContent = '—';
      for (const line of lines) { const div = document.createElement('div'); div.textContent = line; details.append(div); }
      body.append(tr);
    }
    $('audit-count').textContent = rows.length ? `Showing ${rows.length} ${rows.length === 1 ? 'entry' : 'entries'}${exhausted ? '' : ' (newest first)'}` : '';
    $('audit-more').hidden = exhausted;
  }

  async function load(more = false) {
    let query = client.from('audit_log').select('*').order('at', { ascending: false }).order('id', { ascending: false }).limit(PAGE);
    if ($('audit-table').value) query = query.eq('table_name', $('audit-table').value);
    if ($('audit-action').value) query = query.eq('action', $('audit-action').value);
    if ($('audit-from').value) query = query.gte('at', `${$('audit-from').value}T00:00:00+08:00`);
    if ($('audit-to').value) query = query.lte('at', `${$('audit-to').value}T23:59:59.999+08:00`);
    if (more && rows.length) query = query.lt('id', rows[rows.length - 1].id);
    const { data, error } = await query;
    if (error) throw new Error(error.message);
    rows = more ? rows.concat(data) : data;
    exhausted = data.length < PAGE;
    render();
  }

  const reload = () => load().catch(error => ui.message($('audit-message'), error.message, true));
  for (const id of ['audit-table', 'audit-action', 'audit-from', 'audit-to']) $(id).addEventListener('change', reload);
  $('audit-more').addEventListener('click', () => load(true).catch(error => ui.message($('audit-message'), error.message, true)));

  ui.requireClient().then(async c => {
    client = c;
    if (!window.supabaseAuth?.isAdmin) {
      ui.empty($('audit-body'), 5, 'Only an admin can view the audit log.');
      ui.message($('audit-message'), 'Only an admin can view the audit log.', true);
      return;
    }
    await load();
    ui.message($('audit-message'), 'Changes are recorded automatically and cannot be edited or deleted.');
  }).catch(error => ui.message($('audit-message'), error.message, true));
})();
