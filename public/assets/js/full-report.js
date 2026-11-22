(() => {
  'use strict';
  // "Generate full report": gathers every operational dataset for the chosen date
  // range and opens a self-contained, printable report in a new tab.
  // All values are HTML-escaped; nothing from the database is inserted as markup.
  const ui = window.FleetDataUI;
  const $ = id => document.getElementById(id);
  const LICENSE_WARNING_DAYS = 30;

  const esc = value => String(value ?? '—').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const peso = value => ui.currency(Number(value) || 0);
  const num = (value, digits = 1) => Number(value || 0).toLocaleString('en-PH', { maximumFractionDigits: digits });
  const title = text => String(text || '').replaceAll('_', ' ').replace(/^./, c => c.toUpperCase());
  const longDate = iso => iso ? new Intl.DateTimeFormat('en-PH', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' })
    .format(new Date(`${String(iso).slice(0, 10)}T00:00:00Z`)) : '—';
  const stamp = value => value ? new Intl.DateTimeFormat('en-PH', { timeZone: 'Asia/Manila', year: 'numeric', month: 'short',
    day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(value)) : '—';
  const sum = (rows, key) => rows.reduce((total, row) => total + Number(row[key] || 0), 0);

  function addDays(iso, days) {
    const date = new Date(`${iso}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
  }

  function table(headers, rows, { footer, numeric = [] } = {}) {
    if (!rows.length) return '<p class="empty">No records for this period.</p>';
    const cls = i => (numeric.includes(i) ? ' class="num"' : '');
    return `<table><thead><tr>${headers.map((h, i) => `<th${cls(i)}>${esc(h)}</th>`).join('')}</tr></thead>
      <tbody>${rows.map(r => `<tr>${r.map((c, i) => `<td${cls(i)}>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody>
      ${footer ? `<tfoot><tr>${footer.map((c, i) => `<td${cls(i)}>${esc(c)}</td>`).join('')}</tr></tfoot>` : ''}</table>`;
  }

  const kpi = (label, value, note = '') => `<div class="kpi"><span>${esc(label)}</span><strong>${esc(value)}</strong>${note ? `<small>${esc(note)}</small>` : ''}</div>`;

  async function gather(client, start, end) {
    const optional = promise => promise.catch(() => null);
    const [drivers, trips, daily, periods, advances, gps] = await Promise.all([
      ui.allRows(() => client.from('drivers').select('*').order('last_name')),
      ui.allRows(() => client.from('trips').select('id,driver_id,trip_date,origin,destination,destination_area,distance_km,hours,status,total_pay')
        .gte('trip_date', start).lte('trip_date', end).order('trip_date').order('id')),
      ui.allRows(() => client.from('driver_daily_pay').select('*').gte('work_date', start).lte('work_date', end).order('work_date')),
      ui.allRows(() => client.from('payroll_periods').select('*').lte('start_date', end).gte('end_date', start).order('start_date')),
      optional(ui.allRows(() => client.from('cash_advances').select('*').gte('date_given', start).lte('date_given', end).order('date_given'))),
      optional(ui.allRows(() => client.from('gps_truck_status').select('*').order('plate_number'))),
    ]);
    const periodIds = periods.map(p => p.id);
    const records = periodIds.length
      ? await ui.allRows(() => client.from('payroll_records').select('*').in('payroll_period_id', periodIds).order('id'))
      : [];
    return { drivers, trips, daily, periods, records, advances: advances || [], gps };
  }

  function build({ drivers, trips, daily, periods, records, advances, gps }, start, end) {
    const today = ui.today();
    const name = new Map(drivers.map(d => [d.id, `${d.first_name} ${d.last_name}`]));
    const driverName = id => name.get(id) || `Driver #${id}`;
    const completed = trips.filter(t => t.status === 'completed');
    // Legacy trips (no destination area) are not in driver_daily_pay; use their saved trip pay.
    const legacy = completed.filter(t => !t.destination_area);
    const legacyPay = sum(legacy, 'total_pay');
    const earnings = sum(daily, 'total_pay') + legacyPay;
    const km = sum(completed, 'distance_km'), hours = sum(completed, 'hours');
    const workdays = new Set(completed.map(t => `${t.driver_id}|${t.trip_date}`)).size;
    const activeDrivers = new Set(completed.map(t => t.driver_id)).size;

    // Driver performance
    const perf = new Map();
    for (const t of completed) {
      const p = perf.get(t.driver_id) || { trips: 0, km: 0, hours: 0, days: new Set(), pay: 0, outside: 0 };
      p.trips++; p.km += Number(t.distance_km || 0); p.hours += Number(t.hours || 0); p.days.add(t.trip_date);
      if (t.destination_area === 'outside_metro') p.outside++;
      perf.set(t.driver_id, p);
    }
    for (const d of daily) { const p = perf.get(d.driver_id); if (p) p.pay += Number(d.total_pay || 0); }
    for (const t of legacy) { const p = perf.get(t.driver_id); if (p) p.pay += Number(t.total_pay || 0); }
    const perfRows = [...perf.entries()].sort((a, b) => b[1].pay - a[1].pay).map(([id, p]) => [
      driverName(id), p.days.size, p.trips, p.outside, num(p.km), num(p.hours, 2),
      num(p.days.size ? p.hours / p.days.size : 0, 2), peso(p.pay), peso(p.days.size ? p.pay / p.days.size : 0),
    ]);

    // Daily pay breakdown
    const dailyRows = daily.map(d => [d.work_date, driverName(d.driver_id), d.total_trips, num(d.total_distance_km), num(d.total_hours, 2),
      peso(d.regular_pay), peso(d.overtime_pay), peso(d.distance_pay), peso(d.guarantee_top_up), peso(d.total_pay)]);

    // Trip log + breakdowns
    const statusCounts = {};
    for (const t of trips) statusCounts[t.status] = (statusCounts[t.status] || 0) + 1;
    const routes = new Map();
    for (const t of completed) {
      const key = `${t.origin} → ${t.destination}`;
      const r = routes.get(key) || { trips: 0, km: 0 }; r.trips++; r.km += Number(t.distance_km || 0); routes.set(key, r);
    }
    const topRoutes = [...routes.entries()].sort((a, b) => b[1].trips - a[1].trips || b[1].km - a[1].km).slice(0, 10)
      .map(([route, r]) => [route, r.trips, num(r.km), num(r.km / r.trips)]);
    const areaRows = ['metro_manila', 'outside_metro', null].map(area => {
      const rows = completed.filter(t => (t.destination_area ?? null) === area);
      return [area === 'metro_manila' ? 'Within Metro Manila' : area === 'outside_metro' ? 'Outside Metro Manila' : 'Unclassified (legacy)',
        rows.length, num(sum(rows, 'distance_km')), num(sum(rows, 'hours'), 2)];
    }).filter(r => r[1]);
    const tripRows = trips.map(t => [t.trip_date, driverName(t.driver_id), `${t.origin} → ${t.destination}`,
      t.destination_area === 'outside_metro' ? 'Outside Metro' : t.destination_area === 'metro_manila' ? 'Metro Manila' : '—',
      num(t.distance_km), num(t.hours, 2), title(t.status)]);

    // Payroll
    const periodLabel = new Map(periods.map(p => [p.id, `${p.start_date} – ${p.end_date}`]));
    const periodRows = periods.map(p => {
      const rs = records.filter(r => r.payroll_period_id === p.id);
      const paid = rs.filter(r => r.status === 'paid');
      return [periodLabel.get(p.id), title(p.status), rs.length, peso(sum(rs, 'base_pay')), peso(sum(rs, 'allowance')),
        peso(sum(rs, 'deductions')), peso(sum(rs, 'net_pay')), peso(sum(paid, 'net_pay')), peso(sum(rs, 'net_pay') - sum(paid, 'net_pay'))];
    });
    const recordRows = records.map(r => [periodLabel.get(r.payroll_period_id), driverName(r.driver_id), r.total_trips, num(r.total_distance_km),
      num(r.total_hours, 2), peso(r.base_pay), peso(r.allowance), peso(r.deductions), peso(r.net_pay), title(r.status), r.paid_at ? stamp(r.paid_at) : '—']);
    const paidTotal = sum(records.filter(r => r.status === 'paid'), 'net_pay');
    const netTotal = sum(records, 'net_pay');
    const advanceRows = advances.map(a => [a.date_given, driverName(a.driver_id), peso(a.amount),
      a.payroll_period_id ? (periodLabel.get(a.payroll_period_id) || `Period #${a.payroll_period_id}`) : 'Not yet deducted', a.notes || '—']);

    // Roster & compliance
    const soon = addDays(today, LICENSE_WARNING_DAYS);
    const licence = d => !d.license_expiry ? 'No expiry on file' : d.license_expiry < today ? 'EXPIRED'
      : d.license_expiry <= soon ? `Expires within ${LICENSE_WARNING_DAYS} days` : 'Valid';
    const rosterRows = drivers.map(d => [`${d.first_name} ${d.last_name}`, d.employee_id, title(d.employment_status),
      d.date_of_hire || '—', d.license_number || '—', d.license_expiry || '—', licence(d)]);
    const flags = drivers.filter(d => d.employment_status === 'active' && licence(d) !== 'Valid' && licence(d) !== 'No expiry on file');
    const idle = drivers.filter(d => d.employment_status === 'active' && !perf.has(d.id));
    const longDays = daily.filter(d => Number(d.total_hours) > 16);

    // Fleet
    const gpsStatus = row => window.FleetGPS ? window.FleetGPS.status(row) : (row.tracking_status || '—');
    const fleetRows = (gps || []).map(r => [`${r.plate_number} · ${r.name}`, r.driver_name || '—',
      r.identifier ? `${r.identifier}${r.device_label ? ` · ${r.device_label}` : ''}` : 'No phone',
      title(gpsStatus(r)), r.recorded_at ? stamp(r.recorded_at) : 'Never',
      r.battery_percent != null ? `${num(r.battery_percent, 0)}%` : '—']);

    const findings = [];
    if (flags.length) findings.push(`${flags.length} active driver license(s) expired or expiring within ${LICENSE_WARNING_DAYS} days: ${flags.map(d => `${d.first_name} ${d.last_name}`).join(', ')}.`);
    if (idle.length) findings.push(`${idle.length} active driver(s) had no completed trips in this period: ${idle.map(d => `${d.first_name} ${d.last_name}`).join(', ')}.`);
    if (longDays.length) findings.push(`${longDays.length} workday(s) exceeded 16 hours; review rest-period compliance.`);
    if (netTotal - paidTotal > 0.004) findings.push(`${peso(netTotal - paidTotal)} in payroll remains unpaid for periods overlapping this range.`);
    const unassigned = advances.filter(a => !a.payroll_period_id);
    if (unassigned.length) findings.push(`${unassigned.length} cash advance(s) totalling ${peso(sum(unassigned, 'amount'))} not yet deducted from payroll.`);
    if (gps) {
      const quiet = gps.filter(r => ['stale', 'never_reported'].includes(gpsStatus(r)));
      if (quiet.length) findings.push(`${quiet.length} truck(s) not currently reporting GPS: ${quiet.map(r => r.plate_number).join(', ')}.`);
    }
    if (!findings.length) findings.push('No compliance, payroll or tracking issues were found for this period.');

    const section = (n, heading, body) => `<section><h2><span>${n}</span>${esc(heading)}</h2>${body}</section>`;
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Max Bonias Operations Report ${esc(start)} to ${esc(end)}</title>
<style>
  *{box-sizing:border-box} body{font:13px/1.5 "Segoe UI",system-ui,sans-serif;color:#1c2a3a;margin:0;background:#eef2f7}
  .page{max-width:1100px;margin:24px auto;background:#fff;padding:48px 56px;box-shadow:0 2px 16px rgba(20,40,70,.08)}
  .actions{position:sticky;top:0;background:#0f2a4a;color:#fff;padding:10px 24px;display:flex;gap:12px;align-items:center;z-index:2}
  .actions button{font:600 13px inherit;padding:7px 16px;border:0;border-radius:6px;cursor:pointer;background:#fff;color:#0f2a4a}
  header{border-bottom:3px solid #1a5fb4;padding-bottom:18px;margin-bottom:24px}
  .brand{font-weight:800;color:#1a5fb4;letter-spacing:.08em;text-transform:uppercase;font-size:12px}
  h1{margin:6px 0 4px;font-size:28px} .meta{color:#5b6b80}
  h2{font-size:17px;margin:34px 0 12px;padding-bottom:6px;border-bottom:1px solid #dbe3ec;display:flex;gap:10px;align-items:center}
  h2 span{background:#1a5fb4;color:#fff;border-radius:50%;width:24px;height:24px;display:inline-flex;align-items:center;justify-content:center;font-size:12px}
  h3{font-size:14px;margin:20px 0 8px;color:#334a63}
  .kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:12px}
  .kpi{border:1px solid #dbe3ec;border-radius:8px;padding:12px 14px} .kpi span{display:block;font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:#5b6b80}
  .kpi strong{display:block;font-size:20px;margin-top:2px} .kpi small{color:#7a8899}
  table{width:100%;border-collapse:collapse;margin:6px 0 4px;font-size:12px}
  th{background:#f2f6fa;text-align:left;font-weight:700;color:#334a63;padding:7px 8px;border-bottom:1px solid #cfd9e4}
  td{padding:6px 8px;border-bottom:1px solid #e8eef4;vertical-align:top} tfoot td{font-weight:700;border-top:2px solid #cfd9e4;background:#fafcfe}
  .num{text-align:right;white-space:nowrap} .empty{color:#7a8899;font-style:italic}
  ul.findings{margin:0;padding-left:20px} ul.findings li{margin:4px 0}
  .two{display:grid;grid-template-columns:1fr 1fr;gap:24px}
  footer{margin-top:40px;padding-top:12px;border-top:1px solid #dbe3ec;color:#7a8899;font-size:11px}
  @media print{body{background:#fff}.actions{display:none}.page{box-shadow:none;margin:0;padding:0;max-width:none}
    section{break-inside:auto} h2{break-after:avoid} tr{break-inside:avoid} @page{size:A4 landscape;margin:14mm}}
</style></head><body>
<div class="actions"><button type="button" onclick="window.print()">Print / Save as PDF</button><span>Use your browser's print dialog and choose "Save as PDF" to keep a copy.</span></div>
<div class="page">
<header><div class="brand">Max Bonias · Trucking Operations</div><h1>Operations Report</h1>
<div class="meta">${esc(longDate(start))} – ${esc(longDate(end))} · Generated ${esc(stamp(new Date().toISOString()))} (Philippine time)</div></header>

${section(1, 'Executive summary', `<div class="kpis">
  ${kpi('Driver earnings', peso(earnings), legacy.length ? 'Daily pay + legacy trip pay' : 'Calculated daily pay')}
  ${kpi('Completed trips', num(completed.length, 0), `${trips.length} trips logged in total`)}
  ${kpi('Distance', `${num(km)} km`, `${num(completed.length ? km / completed.length : 0)} km per trip`)}
  ${kpi('Hours worked', num(hours, 2), `${workdays} driver-workdays`)}
  ${kpi('Active drivers', `${activeDrivers} of ${drivers.filter(d => d.employment_status === 'active').length}`, 'With completed trips')}
  ${kpi('Payroll (net)', peso(netTotal), `${periods.length} overlapping period(s)`)}
  ${kpi('Paid out', peso(paidTotal), `${records.filter(r => r.status === 'paid').length} of ${records.length} records`)}
  ${kpi('Trucks tracked', gps ? String(gps.length) : '—', gps ? `${gps.filter(r => gpsStatus(r) === 'recent').length} reporting now` : 'GPS unavailable')}
</div>
<h3>Key findings</h3><ul class="findings">${findings.map(f => `<li>${esc(f)}</li>`).join('')}</ul>`)}

${section(2, 'Driver performance', table(['Driver', 'Workdays', 'Trips', 'Outside Metro', 'Distance (km)', 'Hours', 'Avg hrs/day', 'Earnings', 'Avg pay/day'], perfRows,
  { numeric: [1, 2, 3, 4, 5, 6, 7, 8], footer: ['Total', workdays, completed.length, completed.filter(t => t.destination_area === 'outside_metro').length, num(km), num(hours, 2), '', peso(earnings), ''] }))}

${section(3, 'Trips & routes', `<div class="two"><div><h3>By destination area</h3>${table(['Area', 'Trips', 'Distance (km)', 'Hours'], areaRows, { numeric: [1, 2, 3] })}</div>
  <div><h3>By status (all logged trips)</h3>${table(['Status', 'Trips'], Object.entries(statusCounts).map(([s, n]) => [title(s), n]), { numeric: [1] })}</div></div>
  <h3>Top routes</h3>${table(['Route', 'Trips', 'Distance (km)', 'Avg km/trip'], topRoutes, { numeric: [1, 2, 3] })}`)}

${section(4, 'Daily pay breakdown', table(['Date', 'Driver', 'Trips', 'Km', 'Hours', 'Regular', 'Overtime', 'Distance pay', 'Guarantee top-up', 'Day total'], dailyRows,
  { numeric: [2, 3, 4, 5, 6, 7, 8, 9], footer: ['Total', '', sum(daily, 'total_trips'), num(sum(daily, 'total_distance_km')), num(sum(daily, 'total_hours'), 2),
    peso(sum(daily, 'regular_pay')), peso(sum(daily, 'overtime_pay')), peso(sum(daily, 'distance_pay')), peso(sum(daily, 'guarantee_top_up')), peso(sum(daily, 'total_pay'))] })
  + (legacy.length ? `<p class="empty">Plus ${esc(peso(legacyPay))} from ${legacy.length} legacy trip(s) recorded before daily pay rules, counted at their saved trip pay.</p>` : ''))}

${section(5, 'Payroll', `<h3>Payroll periods overlapping this range</h3>${table(['Period', 'Status', 'Drivers', 'Base pay', 'Allowances', 'Deductions', 'Net pay', 'Paid', 'Outstanding'], periodRows, { numeric: [2, 3, 4, 5, 6, 7, 8] })}
  <h3>Payroll records</h3>${table(['Period', 'Driver', 'Trips', 'Km', 'Hours', 'Base', 'Allowance', 'Deductions', 'Net', 'Status', 'Paid at'], recordRows,
    { numeric: [2, 3, 4, 5, 6, 7, 8], footer: ['Total', '', sum(records, 'total_trips'), num(sum(records, 'total_distance_km')), num(sum(records, 'total_hours'), 2),
      peso(sum(records, 'base_pay')), peso(sum(records, 'allowance')), peso(sum(records, 'deductions')), peso(netTotal), '', ''] })}
  <h3>Cash advances given in this range</h3>${table(['Date', 'Driver', 'Amount', 'Deducted in', 'Notes'], advanceRows, { numeric: [2] })}`)}

${section(6, 'Driver roster & compliance', table(['Driver', 'Employee ID', 'Employment', 'Hired', 'License no.', 'License expiry', 'License status'], rosterRows))}

${section(7, 'Fleet & GPS tracking', gps ? table(['Truck', 'Driver', 'Phone', 'GPS status', 'Last fix', 'Battery'], fleetRows) : '<p class="empty">GPS tracking data was unavailable when this report was generated.</p>')}

${section(8, 'Complete trip log', table(['Date', 'Driver', 'Route', 'Area', 'Km', 'Hours', 'Status'], tripRows, { numeric: [4, 5] }))}

<footer>Earnings use the saved daily pay calculation (driver_daily_pay), including overtime and outside-Metro guarantees; legacy trips without a destination area use their saved trip pay. Trip totals count completed trips only.
Payroll figures are as saved and are not recalculated. Figures reflect the database at the time of generation.</footer>
</div></body></html>`;
  }

  async function generate() {
    const button = $('report-full');
    const start = $('report-start').value, end = $('report-end').value;
    if (!start || !end || start > end) { ui.message($('report-message'), 'Choose a start date on or before the end date.', true); return; }
    // Open the tab synchronously so popup blockers allow it, then fill it in.
    const tab = window.open('', '_blank');
    if (!tab) { ui.message($('report-message'), 'Your browser blocked the report tab. Allow pop-ups for this site and try again.', true); return; }
    tab.document.write('<!doctype html><title>Preparing report…</title><p style="font:15px system-ui;padding:40px">Preparing the full report…</p>');
    button.disabled = true;
    ui.message($('report-message'), 'Generating the full report…');
    try {
      const client = await ui.requireClient();
      const html = build(await gather(client, start, end), start, end);
      tab.document.open(); tab.document.write(html); tab.document.close();
      ui.message($('report-message'), `Full report for ${start} to ${end} opened in a new tab.`);
    } catch (error) {
      tab.close();
      ui.message($('report-message'), `Could not generate the full report. ${error.message || ''}`.trim(), true);
    } finally {
      button.disabled = false;
    }
  }

  $('report-full')?.addEventListener('click', generate);
})();
