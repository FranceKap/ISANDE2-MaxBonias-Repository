(() => {
  'use strict';
  // Reports: driver performance over a date range (from completed trips and the
  // driver_daily_pay view) and the saved payroll history (payroll_summary view).
  const ui = window.FleetDataUI;
  const $ = id => document.getElementById(id);
  const num = (value, digits = 1) => Number(value || 0).toLocaleString('en-PH', { maximumFractionDigits: digits });
  let client, lastRows = [], lastRange = null;

  function defaultRange() {
    const today = ui.today();
    const start = new Date(`${today}T00:00:00Z`);
    start.setUTCDate(start.getUTCDate() - 89);
    return { start: start.toISOString().slice(0, 10), end: today };
  }

  async function runReport(start, end) {
    ui.message($('report-message'), 'Loading report…');
    const [drivers, trips, daily] = await Promise.all([
      ui.allRows(() => client.from('drivers').select('id,employee_id,first_name,last_name').order('id')),
      ui.allRows(() => client.from('trips').select('id,driver_id,trip_date,distance_km,hours,destination_area,total_pay')
        .eq('status', 'completed').gte('trip_date', start).lte('trip_date', end).order('id')),
      ui.allRows(() => client.from('driver_daily_pay').select('driver_id,work_date,total_pay')
        .gte('work_date', start).lte('work_date', end).order('work_date')),
    ]);

    const byDriver = new Map(drivers.map(d => [d.id, {
      name: `${d.first_name} ${d.last_name}`, employee: d.employee_id,
      days: new Set(), trips: 0, km: 0, hours: 0, pay: 0,
    }]));
    for (const t of trips) {
      const row = byDriver.get(t.driver_id); if (!row) continue;
      row.trips++; row.km += Number(t.distance_km || 0); row.hours += Number(t.hours || 0); row.days.add(t.trip_date);
      // Legacy trips (no destination area) are not in driver_daily_pay; use their saved trip pay.
      if (!t.destination_area) row.pay += Number(t.total_pay || 0);
    }
    for (const d of daily) { const row = byDriver.get(d.driver_id); if (row) row.pay += Number(d.total_pay || 0); }

    const rows = [...byDriver.values()].filter(r => r.trips).sort((a, b) => b.pay - a.pay || b.trips - a.trips);
    lastRows = rows; lastRange = { start, end };

    const body = $('report-driver-body');
    body.replaceChildren();
    if (!rows.length) ui.empty(body, 7, 'No completed trips in this date range.');
    for (const r of rows) {
      const tr = document.createElement('tr');
      ui.cell(tr, r.name); ui.cell(tr, r.employee); ui.cell(tr, String(r.days.size));
      ui.cell(tr, String(r.trips)); ui.cell(tr, num(r.km)); ui.cell(tr, num(r.hours, 2)); ui.cell(tr, ui.currency(r.pay));
      body.append(tr);
    }

    const total = key => rows.reduce((sum, r) => sum + r[key], 0);
    $('report-earnings').textContent = ui.currency(total('pay'));
    $('report-trips').textContent = num(total('trips'), 0);
    $('report-days').textContent = `${rows.length} ${rows.length === 1 ? 'driver' : 'drivers'} active`;
    $('report-distance').textContent = num(total('km'));
    $('report-hours').textContent = num(total('hours'), 2);
    ui.message($('report-message'), `Showing completed trips from ${start} to ${end}.`);
  }

  async function payrollHistory() {
    const [periods, summary] = await Promise.all([
      ui.allRows(() => client.from('payroll_periods').select('id,start_date,end_date,status').order('end_date', { ascending: false })),
      ui.allRows(() => client.from('payroll_summary').select('*').order('payroll_period_id')),
    ]);
    const totals = new Map(summary.map(s => [s.payroll_period_id, s]));
    const body = $('report-payroll-body');
    body.replaceChildren();
    if (!periods.length) { ui.empty(body, 6, 'No payroll periods saved yet.'); return; }
    for (const p of periods) {
      const s = totals.get(p.id) || {};
      const tr = document.createElement('tr');
      ui.cell(tr, `${p.start_date} – ${p.end_date}`);
      ui.cell(tr, p.status.charAt(0).toUpperCase() + p.status.slice(1));
      ui.cell(tr, String(s.driver_count ?? 0));
      ui.cell(tr, ui.currency(s.total_payroll ?? 0));
      ui.cell(tr, ui.currency(s.paid_out ?? 0));
      ui.cell(tr, ui.currency(s.pending_payouts ?? 0));
      body.append(tr);
    }
  }

  function fail(error) {
    ui.message($('report-message'), `Could not load the report. ${error.message || ''}`.trim(), true);
  }

  $('report-form').addEventListener('submit', event => {
    event.preventDefault();
    const start = $('report-start').value, end = $('report-end').value;
    if (!start || !end || start > end) { ui.message($('report-message'), 'Choose a start date on or before the end date.', true); return; }
    runReport(start, end).catch(fail);
  });

  $('report-export').addEventListener('click', () => {
    if (!lastRange) return;
    ui.csv(`driver-report-${lastRange.start}-to-${lastRange.end}.csv`, [
      ['Driver', 'Employee ID', 'Workdays', 'Trips', 'Distance (km)', 'Hours', 'Earnings (PHP)'],
      ...lastRows.map(r => [r.name, r.employee, r.days.size, r.trips, r.km.toFixed(2), r.hours.toFixed(2), r.pay.toFixed(2)]),
    ]);
  });

  const range = defaultRange();
  $('report-start').value = range.start; $('report-end').value = range.end;
  ui.requireClient().then(c => { client = c; return Promise.all([runReport(range.start, range.end), payrollHistory()]); }).catch(fail);
})();
