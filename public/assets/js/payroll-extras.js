(() => {
  'use strict';
  // Payroll page extras: cash advances, pay rates and printable payslips.
  const ui = window.FleetDataUI;
  const $ = id => document.getElementById(id);
  const esc = value => String(value ?? '—').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const peso = value => ui.currency(Number(value) || 0);
  const num = (value, digits = 2) => Number(value || 0).toLocaleString('en-PH', { maximumFractionDigits: digits });
  const longDate = iso => new Intl.DateTimeFormat('en-PH', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' })
    .format(new Date(`${String(iso).slice(0, 10)}T00:00:00Z`));
  let client, drivers = [], periods = [];
  const driverName = id => { const d = drivers.find(x => x.id === id); return d ? `${d.first_name} ${d.last_name}` : `Driver #${id}`; };
  const periodLabel = id => { const p = periods.find(x => x.id === id); return p ? `${p.start_date} – ${p.end_date}` : `Period #${id}`; };

  // ---------- Cash advances ----------
  async function loadAdvances() {
    const rows = await ui.allRows(() => client.from('cash_advances').select('*').order('date_given', { ascending: false }).order('id', { ascending: false }));
    const body = $('advance-body');
    body.replaceChildren();
    if (!rows.length) { ui.empty(body, 6, 'No cash advances recorded.'); return; }
    for (const a of rows) {
      const tr = document.createElement('tr');
      ui.cell(tr, a.date_given); ui.cell(tr, driverName(a.driver_id)); ui.cell(tr, peso(a.amount)); ui.cell(tr, a.notes || '—');
      const where = ui.cell(tr, '');
      const badge = document.createElement('span');
      badge.className = `badge ${a.payroll_period_id ? 'success' : 'warning'}`;
      badge.textContent = a.payroll_period_id ? periodLabel(a.payroll_period_id) : 'Outstanding';
      where.append(badge);
      const action = ui.cell(tr, '');
      if (!a.payroll_period_id) {
        const remove = document.createElement('button');
        remove.type = 'button'; remove.className = 'btn-small'; remove.textContent = 'Remove';
        remove.addEventListener('click', async () => {
          if (!window.confirm(`Remove the ${peso(a.amount)} advance to ${driverName(a.driver_id)} on ${a.date_given}?\n\nOnly use this for an entry made by mistake. This cannot be undone.`)) return;
          remove.disabled = true;
          const { error } = await client.rpc('delete_cash_advance', { p_id: a.id });
          if (error) { remove.disabled = false; ui.message($('advance-message'), error.message, true); return; }
          ui.message($('advance-message'), 'Advance removed.');
          await loadAdvances();
        });
        action.append(remove);
      } else {
        action.textContent = 'Deducted';
      }
      body.append(tr);
    }
  }

  $('advance-form').addEventListener('submit', async event => {
    event.preventDefault();
    const button = $('advance-form').querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      const { error } = await client.rpc('record_cash_advance', { p_advance: {
        driver_id: Number($('advance-driver').value), amount: $('advance-amount').value,
        date_given: $('advance-date').value, notes: $('advance-notes').value.trim(),
      } });
      if (error) throw new Error(error.message);
      const who = $('advance-driver').selectedOptions[0]?.textContent || 'the driver';
      const amount = peso($('advance-amount').value);
      $('advance-form').reset(); $('advance-date').value = ui.today();
      ui.message($('advance-message'), `${amount} advance recorded for ${who}. It will be deducted the next time payroll is generated or refreshed.`);
      await loadAdvances();
    } catch (error) {
      ui.message($('advance-message'), error.message, true);
    } finally { button.disabled = false; }
  });

  // ---------- Pay rates ----------
  async function loadRates() {
    const rows = await ui.allRows(() => client.from('driver_pay_policies').select('*').order('effective_from', { ascending: false }));
    const today = ui.today();
    const current = rows.find(r => r.effective_from <= today);
    const body = $('rate-body');
    body.replaceChildren();
    if (!rows.length) { ui.empty(body, 8, 'No pay rates configured.'); return; }
    for (const r of rows) {
      const tr = document.createElement('tr');
      ui.cell(tr, r.effective_from); ui.cell(tr, `${peso(r.hourly_rate)} / hr`); ui.cell(tr, `${peso(r.distance_rate)} / km`);
      ui.cell(tr, num(r.regular_hours)); ui.cell(tr, `${num(r.overtime_multiplier, 4)}×`); ui.cell(tr, `${num(Number(r.outside_premium) * 100)}%`);
      const status = r.effective_from > today ? 'Scheduled' : r === current ? 'In effect' : 'Past';
      const sc = ui.cell(tr, ''); const badge = document.createElement('span');
      badge.className = `badge ${status === 'In effect' ? 'success' : status === 'Scheduled' ? 'info' : 'neutral'}`; badge.textContent = status; sc.append(badge);
      const action = ui.cell(tr, '');
      if (status === 'Scheduled' && window.supabaseAuth?.isAdmin) {
        const remove = document.createElement('button');
        remove.type = 'button'; remove.className = 'btn-small'; remove.textContent = 'Cancel';
        remove.addEventListener('click', async () => {
          if (!window.confirm(`Cancel the rate scheduled for ${r.effective_from}?`)) return;
          const { error } = await client.rpc('delete_pay_policy', { p_id: r.id });
          if (error) { ui.message($('rate-message'), error.message, true); return; }
          ui.message($('rate-message'), 'Scheduled rate cancelled.');
          await loadRates();
        });
        action.append(remove);
      }
      body.append(tr);
    }
    // Pre-fill the form with the latest rate so a change only needs the new numbers.
    const latest = rows[0];
    if (latest && !$('rate-hourly').value) {
      $('rate-hourly').value = latest.hourly_rate; $('rate-distance').value = latest.distance_rate;
      $('rate-regular').value = latest.regular_hours; $('rate-ot').value = latest.overtime_multiplier;
      $('rate-premium').value = Number(latest.outside_premium) * 100;
    }
  }

  $('rate-form').addEventListener('submit', async event => {
    event.preventDefault();
    const button = $('rate-form').querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      const { error } = await client.rpc('save_pay_policy', { p_policy: {
        effective_from: $('rate-from').value, hourly_rate: $('rate-hourly').value, distance_rate: $('rate-distance').value,
        regular_hours: $('rate-regular').value, overtime_multiplier: $('rate-ot').value,
        outside_premium: String(Number($('rate-premium').value) / 100),
      } });
      if (error) throw new Error(error.message);
      ui.message($('rate-message'), `New rate scheduled from ${$('rate-from').value}. Workdays from that date will use it.`);
      $('rate-from').value = '';
      await loadRates();
    } catch (error) {
      ui.message($('rate-message'), error.message, true);
    } finally { button.disabled = false; }
  });

  // ---------- Payslips ----------
  async function printPayslips() {
    const periodId = Number($('pay-period').value);
    if (!periodId) { ui.message($('payroll-message'), 'Select a saved pay period first, then print payslips.', true); return; }
    const tab = window.open('', '_blank');
    if (!tab) { ui.message($('payroll-message'), 'Your browser blocked the payslip tab. Allow pop-ups for this site and try again.', true); return; }
    tab.document.write('<!doctype html><title>Preparing payslips…</title><p style="font:15px system-ui;padding:40px">Preparing payslips…</p>');
    try {
      const { data: period, error } = await client.from('payroll_periods').select('*').eq('id', periodId).single();
      if (error) throw new Error(error.message);
      const [records, daily, trips, advances] = await Promise.all([
        ui.allRows(() => client.from('payroll_records').select('*').eq('payroll_period_id', periodId).order('id')),
        ui.allRows(() => client.from('driver_daily_pay').select('*').gte('work_date', period.start_date).lte('work_date', period.end_date).order('work_date')),
        ui.allRows(() => client.from('trips').select('driver_id,trip_date,origin,destination,distance_km,hours,total_pay,destination_area,status')
          .eq('status', 'completed').gte('trip_date', period.start_date).lte('trip_date', period.end_date).order('trip_date').order('id')),
        ui.allRows(() => client.from('cash_advances').select('*').eq('payroll_period_id', periodId).order('date_given')),
      ]);
      if (!records.length) throw new Error('This period has no payroll records yet. Generate payroll first.');
      const slips = records.sort((a, b) => driverName(a.driver_id).localeCompare(driverName(b.driver_id))).map(r => {
        const d = drivers.find(x => x.id === r.driver_id) || {};
        const days = daily.filter(x => x.driver_id === r.driver_id);
        const legacy = trips.filter(t => t.driver_id === r.driver_id && !t.destination_area);
        const adv = advances.filter(a => a.driver_id === r.driver_id);
        const advTotal = adv.reduce((s, a) => s + Number(a.amount), 0);
        const other = Number(r.deductions) - advTotal;
        const earnRows = days.map(x => `<tr><td>${esc(x.work_date)}</td><td class="n">${esc(x.total_trips)}</td><td class="n">${esc(num(x.total_distance_km, 1))}</td><td class="n">${esc(num(x.total_hours))}</td><td class="n">${esc(peso(x.total_pay))}</td></tr>`)
          .concat(legacy.map(t => `<tr><td>${esc(t.trip_date)}</td><td class="n">1</td><td class="n">${esc(num(t.distance_km, 1))}</td><td class="n">${esc(num(t.hours))}</td><td class="n">${esc(peso(t.total_pay))}</td></tr>`)).join('');
        return `<article class="slip">
          <header><div><div class="brand">Max Bonias · Trucking</div><h1>Payslip</h1></div>
            <div class="right"><strong>${esc(longDate(period.start_date))} – ${esc(longDate(period.end_date))}</strong><br>Status: ${esc(r.status === 'paid' ? 'Paid' : 'Pending')}${r.paid_at ? ` · ${esc(new Date(r.paid_at).toLocaleDateString('en-PH'))}` : ''}</div></header>
          <div class="who"><div><span>Driver</span><strong>${esc(driverName(r.driver_id))}</strong></div><div><span>Employee ID</span><strong>${esc(d.employee_id)}</strong></div>
            <div><span>Trips</span><strong>${esc(r.total_trips)}</strong></div><div><span>Distance</span><strong>${esc(num(r.total_distance_km, 1))} km</strong></div><div><span>Hours</span><strong>${esc(num(r.total_hours))}</strong></div></div>
          <h2>Earnings by workday</h2>
          <table><thead><tr><th>Date</th><th class="n">Trips</th><th class="n">Km</th><th class="n">Hours</th><th class="n">Pay</th></tr></thead><tbody>${earnRows || '<tr><td colspan="5">No workdays in this period.</td></tr>'}</tbody></table>
          <table class="sum"><tbody>
            <tr><td>Base pay</td><td class="n">${esc(peso(r.base_pay))}</td></tr>
            <tr><td>Allowances</td><td class="n">${esc(peso(r.allowance))}</td></tr>
            ${adv.map(a => `<tr><td>Less: cash advance ${esc(a.date_given)}${a.notes ? ` (${esc(a.notes)})` : ''}</td><td class="n">−${esc(peso(a.amount))}</td></tr>`).join('')}
            ${other > 0.004 ? `<tr><td>Less: other deductions</td><td class="n">−${esc(peso(other))}</td></tr>` : ''}
            <tr class="net"><td>Net pay</td><td class="n">${esc(peso(r.net_pay))}</td></tr></tbody></table>
          <footer><div>Received by: ______________________</div><div>Date: ______________</div></footer>
        </article>`;
      }).join('');
      tab.document.open();
      tab.document.write(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Payslips ${esc(period.start_date)} to ${esc(period.end_date)}</title><style>
        body{font:13px/1.45 "Segoe UI",system-ui,sans-serif;color:#1c2a3a;margin:0;background:#eef2f7}
        .bar{position:sticky;top:0;background:#0f2a4a;color:#fff;padding:10px 24px;display:flex;gap:12px;align-items:center}
        .bar button{font:600 13px inherit;padding:7px 16px;border:0;border-radius:6px;background:#fff;color:#0f2a4a;cursor:pointer}
        .slip{background:#fff;max-width:760px;margin:20px auto;padding:32px 40px;box-shadow:0 2px 12px rgba(20,40,70,.08);break-after:page}
        header{display:flex;justify-content:space-between;border-bottom:3px solid #1a5fb4;padding-bottom:12px}
        .brand{font-weight:800;color:#1a5fb4;letter-spacing:.08em;text-transform:uppercase;font-size:11px} h1{margin:2px 0 0;font-size:24px}
        .right{text-align:right;color:#475569} .who{display:grid;grid-template-columns:repeat(5,1fr);gap:10px;margin:16px 0}
        .who span{display:block;font-size:10px;text-transform:uppercase;color:#64748b;letter-spacing:.06em}
        h2{font-size:13px;margin:16px 0 6px;color:#334a63} table{width:100%;border-collapse:collapse}
        th,td{padding:5px 8px;border-bottom:1px solid #e5ebf2;text-align:left} th{background:#f2f6fa;font-size:11px}
        .n{text-align:right;white-space:nowrap} .sum{margin-top:14px;width:55%;margin-left:auto}
        .net td{font-weight:800;font-size:15px;border-top:2px solid #1c2a3a;border-bottom:0}
        footer{display:flex;justify-content:space-between;margin-top:36px;color:#475569}
        @media print{body{background:#fff}.bar{display:none}.slip{box-shadow:none;margin:0 auto}@page{size:A4;margin:14mm}}
      </style></head><body><div class="bar"><button onclick="window.print()">Print / Save as PDF</button><span>${records.length} payslip(s) · one per page when printed</span></div>${slips}</body></html>`);
      tab.document.close();
      ui.message($('payroll-message'), `${records.length} payslip(s) opened in a new tab.`);
    } catch (error) {
      tab.close();
      ui.message($('payroll-message'), `Could not prepare payslips. ${error.message || ''}`.trim(), true);
    }
  }
  $('print-payslips').addEventListener('click', printPayslips);

  ui.requireClient().then(async c => {
    client = c;
    [drivers, periods] = await Promise.all([
      ui.allRows(() => client.from('drivers').select('id,employee_id,first_name,last_name,employment_status').order('last_name')),
      ui.allRows(() => client.from('payroll_periods').select('id,start_date,end_date').order('start_date')),
    ]);
    for (const d of drivers.filter(x => x.employment_status !== 'inactive')) $('advance-driver').add(new Option(`${d.first_name} ${d.last_name} (${d.employee_id})`, d.id));
    $('advance-date').value = ui.today(); $('advance-date').max = ui.today();
    await Promise.all([loadAdvances(), loadRates()]);
  }).catch(error => {
    ui.message($('advance-message'), error.message, true);
    ui.message($('rate-message'), error.message, true);
  });
})();
