(() => {
  const ui = window.FleetDataUI;
  const tbody = document.querySelector('#payroll-table tbody');
  const status = document.querySelector('#payroll-message');
  const periodSelect = document.querySelector('#pay-period');
  const form = document.querySelector('#payroll-period-form');
  const startInput = document.querySelector('#period-start');
  const endInput = document.querySelector('#period-end');
  const generateButton = document.querySelector('#generate-payroll');
  const exportButton = document.querySelector('#export-payroll');
  const search = document.querySelector('#payroll-search');
  const statusFilter = document.querySelector('#payroll-status-filter');
  let client, periods = [], records = [], drivers = [], busy = true, needsReload = false;

  const selectedPeriod = () => periods.find(item => String(item.id) === periodSelect.value);
  const driver = id => drivers.find(item => String(item.id) === String(id));
  const name = id => { const d = driver(id); return d ? d.first_name + ' ' + d.last_name : 'Driver ' + id; };
  const visibleRecords = () => records.filter(record =>
    [name(record.driver_id), driver(record.driver_id)?.employee_id, record.status].join(' ').toLowerCase().includes(search.value.trim().toLowerCase())
    && (statusFilter.value === 'all' || record.status === statusFilter.value));

  function setBusy(value) {
    value = value || needsReload;
    busy = value;
    periodSelect.disabled = value;
    startInput.disabled = value; endInput.disabled = value;
    const period = selectedPeriod();
    generateButton.disabled = value || !client || Boolean(period && (period.status !== 'open'
      || period.calculation_mode === 'legacy' || period.start_date < '2026-11-10'));
    exportButton.disabled = value || !records.length;
    tbody.querySelectorAll('[data-pay]').forEach(button => { button.disabled = value; });
  }

  function render() {
    tbody.replaceChildren();
    if (needsReload) {
      ui.empty(tbody, 9, 'Reload this page to retrieve the saved payroll state.');
      for (const id of ['stat-total', 'stat-paid', 'stat-pending', 'stat-average', 'total-base', 'total-allowance', 'total-deduction', 'total-net']) {
        document.getElementById(id).textContent = '—';
      }
      for (const id of ['stat-total-note', 'stat-paid-note', 'stat-pending-note']) document.getElementById(id).textContent = 'Reload required';
      return;
    }
    for (const record of visibleRecords()) {
      const row = document.createElement('tr'); row.dataset.status = record.status;
      ui.cell(row, name(record.driver_id)); ui.cell(row, driver(record.driver_id)?.employee_id);
      ui.cell(row, record.total_trips + ' trips · ' + Number(record.total_distance_km) + ' km · ' + Number(record.total_hours) + ' h');
      for (const field of ['base_pay', 'allowance', 'deductions', 'net_pay']) ui.cell(row, ui.currency(record[field]), 'money-text');
      const badge = document.createElement('span'); badge.className = 'badge status-badge ' + (record.status === 'paid' ? 'success' : 'warning');
      badge.textContent = record.status === 'paid' ? 'Paid' : 'Pending'; ui.cell(row, '').append(badge);
      const action = ui.cell(row, '');
      if (record.status === 'paid') action.textContent = 'Settled';
      else {
        const button = document.createElement('button'); button.type = 'button'; button.className = 'btn-small';
        button.dataset.pay = record.id; button.textContent = 'Mark Paid'; button.disabled = busy; action.append(button);
      }
      tbody.append(row);
    }
    if (!tbody.children.length) ui.empty(tbody, 9, records.length ? 'No payroll matches your filters.' : 'No saved payroll for this period. Generate payroll from completed trips.');
    const sum = (field, list = records) => list.reduce((total, record) => total + Math.round(Number(record[field]) * 100), 0) / 100;
    const paid = records.filter(record => record.status === 'paid');
    const pending = records.filter(record => record.status === 'pending');
    document.querySelector('#stat-total').textContent = ui.currency(sum('net_pay'));
    document.querySelector('#stat-paid').textContent = ui.currency(sum('net_pay', paid));
    document.querySelector('#stat-pending').textContent = ui.currency(sum('net_pay', pending));
    document.querySelector('#stat-average').textContent = ui.currency(records.length ? sum('net_pay') / records.length : 0);
    const period = selectedPeriod();
    document.querySelector('#stat-total-note').textContent = records.length + ' drivers' + (period ? ' · ' + period.start_date + ' to ' + period.end_date : '');
    document.querySelector('#stat-paid-note').textContent = paid.length + ' drivers settled';
    document.querySelector('#stat-pending-note').textContent = pending.length + ' drivers awaiting payout';
    for (const [id, field] of [['base', 'base_pay'], ['allowance', 'allowance'], ['deduction', 'deductions'], ['net', 'net_pay']]) {
      document.querySelector('#total-' + id).textContent = ui.currency(sum(field));
    }
  }

  async function loadPeriods(preferredId) {
    periods = await ui.allRows(() => client.from('payroll_periods').select('*').order('start_date', { ascending: false }).order('id', { ascending: false }));
    periodSelect.replaceChildren();
    const placeholder = document.createElement('option'); placeholder.value = ''; placeholder.textContent = 'Choose a saved period'; periodSelect.append(placeholder);
    for (const period of periods) {
      const option = document.createElement('option'); option.value = period.id;
      option.textContent = period.start_date + ' to ' + period.end_date + ' · ' + period.status;
      periodSelect.append(option);
    }
    periodSelect.value = String(preferredId ?? periods[0]?.id ?? '');
  }

  async function loadRecords() {
    records = []; render();
    const period = selectedPeriod();
    if (!period) return;
    startInput.value = period.start_date; endInput.value = period.end_date;
    records = await ui.allRows(() => client.from('payroll_records').select('*').eq('payroll_period_id', period.id).order('id'));
    render();
  }

  function periodMessage() {
    const period = selectedPeriod();
    if (period && (period.calculation_mode === 'legacy' || period.start_date < '2026-11-10')) return 'Historical payroll is shown as saved. Pending payments can be recorded; past earnings are preserved.';
    if (period && period.status !== 'open') return 'This period is locked. Remaining pending payments can be recorded.';
    return 'Refresh pending payroll after trip changes. The first payment locks the period.';
  }

  periodSelect.addEventListener('change', async () => {
    if (busy) return;
    setBusy(true); ui.message(status, 'Loading payroll…');
    try { await loadRecords(); ui.message(status, periodMessage()); }
    catch (error) { records = []; render(); ui.message(status, error.message, true); }
    finally { setBusy(false); }
  });
  for (const input of [startInput, endInput]) input.addEventListener('change', () => {
    if (busy) return;
    const period = selectedPeriod();
    if (period && (period.start_date !== startInput.value || period.end_date !== endInput.value)) {
      periodSelect.value = ''; records = []; render();
    }
    setBusy(false);
    ui.message(status, 'Generate payroll for the entered date range, or select a saved period.');
  });
  search.addEventListener('input', render); statusFilter.addEventListener('change', render);

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy || generateButton.disabled || !client || !form.reportValidity()) return;
    setBusy(true); ui.message(status, 'Generating payroll from completed workdays…');
    let generated = false;
    try {
      const { data, error } = await client.rpc('generate_driver_payroll', { p_start: startInput.value, p_end: endInput.value });
      if (error) throw new Error(error.message);
      generated = true; await loadPeriods(data); await loadRecords();
      ui.message(status, 'Payroll saved. ' + periodMessage());
    } catch (error) {
      if (generated) { needsReload = true; records = []; render(); }
      ui.message(status, (generated ? 'Payroll saved, but reload failed. Reload this page. ' : '') + error.message, true);
    }
    finally { setBusy(false); }
  });

  tbody.addEventListener('click', async event => {
    const button = event.target.closest('[data-pay]');
    if (!button || busy) return;
    const selected = periodSelect.value;
    const reviewed = records.find(record => String(record.id) === button.dataset.pay);
    if (!reviewed) return;
    setBusy(true); ui.message(status, 'Recording payment…');
    let paid = false;
    try {
      const { error } = await client.rpc('pay_driver_payroll', {
        p_record_id: button.dataset.pay, p_expected_version: reviewed.payment_version, p_expected_net: reviewed.net_pay,
      });
      if (error) throw new Error(error.message);
      paid = true; await loadPeriods(selected); await loadRecords();
      ui.message(status, 'Payment recorded. ' + periodMessage());
    } catch (error) {
      if (paid) { needsReload = true; records = []; render(); }
      ui.message(status, (paid ? 'Payment recorded, but reload failed. Reload this page before continuing. ' : '') + error.message, true);
    }
    finally { setBusy(false); }
  });

  exportButton.addEventListener('click', () => {
    if (busy || !selectedPeriod()) return;
    const period = selectedPeriod();
    ui.csv('driver-payroll-' + period.start_date + '-to-' + period.end_date + '.csv', [
      ['Driver', 'Employee ID', 'Trips', 'Distance (km)', 'Hours', 'Base Pay', 'Allowance', 'Deductions', 'Net Pay', 'Status'],
      ...visibleRecords().map(record => [name(record.driver_id), driver(record.driver_id)?.employee_id,
        record.total_trips, Number(record.total_distance_km), Number(record.total_hours),
        ...['base_pay', 'allowance', 'deductions', 'net_pay'].map(field => Number(record[field]).toFixed(2)),
        record.status === 'paid' ? 'Paid' : 'Pending']),
    ]);
  });

  async function start() {
    setBusy(true); ui.message(status, 'Loading saved payroll…');
    startInput.value = ui.today(); endInput.value = ui.today();
    endInput.max = ui.today(); startInput.max = ui.today();
    try {
      client = await ui.requireClient();
      drivers = await ui.allRows(() => client.from('drivers').select('*').order('id'));
      await loadPeriods(); await loadRecords();
      setBusy(false); document.body.dataset.pageReady = 'true';
      ui.message(status, periods.length ? periodMessage() : 'No saved periods yet. Choose dates and generate payroll.');
    } catch (error) {
      client = null; records = []; render();
      ui.message(status, error.message, true);
    }
  }
  start();
})();
