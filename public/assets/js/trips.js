(() => {
  const ui = window.FleetDataUI;
  const form = document.querySelector('#trip-form');
  const tbody = document.querySelector('#trip-table tbody');
  const dailyBody = document.querySelector('#daily-pay-table tbody');
  const status = document.querySelector('#trip-message');
  const saveButton = document.querySelector('#save-trip');
  const exportButton = document.querySelector('#export-trips-btn');
  const search = document.querySelector('#trip-search');
  const fields = {
    driver_id: 'trip-driver', trip_date: 'trip-date', origin: 'trip-origin', destination: 'trip-destination',
    destination_area: 'trip-area', distance_km: 'trip-distance', hours: 'trip-hours', status: 'trip-status',
  };
  let client, trips = [], days = [], drivers = [], periods = [], policies = [], workdays = [], trucks = [], gpsDays = [];
  let trucksAvailable = false;
  const truckLabel = id => { const t = trucks.find(x => x.id === id); return t ? t.plate_number : ''; };
  const gpsKm = trip => gpsDays.find(d => d.truck_id === trip.truck_id && d.work_date === trip.trip_date)?.gps_km;
  let busy = true, editingId = null, entryKey;

  function describeRates() {
    const date = document.querySelector('#trip-date').value;
    const driverId = document.querySelector('#trip-driver').value;
    const policy = workdays.find(day => String(day.driver_id) === driverId && day.work_date === date)
      || policies.find(item => item.effective_from <= date);
    const summary = document.querySelector('#trip-rate-summary');
    if (!policy) { summary.textContent = 'No pay policy is available for this work date.'; return; }
    const precise = value => Number(value).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 5 });
    summary.textContent = `Saved rates for this date: ₱${precise(policy.hourly_rate)}/hour · ₱${precise(policy.distance_rate)}/km outside Metro Manila · overtime at ${Number(policy.overtime_multiplier)}× after ${Number(policy.regular_hours)} hours · outside guarantee premium ${Number(policy.outside_premium) * 100}%.`;
  }

  const driverName = id => {
    const driver = drivers.find(item => String(item.id) === String(id));
    return driver ? `${driver.first_name} ${driver.last_name}` : `Driver ${id}`;
  };
  const PAGE_SIZE = 25;
  let page = 0;
  const filterValue = id => document.getElementById(id).value;
  const visibleTrips = () => {
    const text = search.value.trim().toLowerCase();
    const from = filterValue('trip-from'), to = filterValue('trip-to'), state = filterValue('trip-filter-status');
    return trips.filter(trip => (!from || trip.trip_date >= from) && (!to || trip.trip_date <= to)
      && (!state || trip.status === state)
      && [trip.trip_date, driverName(trip.driver_id), trip.origin, trip.destination, trip.pay_basis, trip.status]
        .join(' ').toLowerCase().includes(text));
  };
  const locked = trip => !trip.destination_area || periods.some(period => period.status !== 'open'
    && trip.trip_date >= period.start_date && trip.trip_date <= period.end_date);

  function setBusy(value) {
    busy = value;
    form.querySelector('fieldset').disabled = value;
    saveButton.disabled = value;
    document.querySelector('#cancel-trip-edit').disabled = value;
    exportButton.disabled = value;
    tbody.querySelectorAll('[data-edit]').forEach(button => { button.disabled = value; });
  }

  function resetForm() {
    editingId = null; entryKey = window.crypto.randomUUID(); form.reset();
    document.querySelector('#trip-date').value = ui.today();
    document.querySelector('#trip-form-title').textContent = 'Log a trip';
    saveButton.textContent = 'Save trip';
    document.querySelector('#cancel-trip-edit').hidden = true;
    describeRates();
  }

  function renderTrips() {
    tbody.replaceChildren();
    const matches = visibleTrips();
    const pages = Math.max(1, Math.ceil(matches.length / PAGE_SIZE));
    page = Math.min(page, pages - 1);
    const first = page * PAGE_SIZE;
    document.querySelector('#trip-count').textContent = matches.length
      ? `Showing ${first + 1}–${Math.min(first + PAGE_SIZE, matches.length)} of ${matches.length} trips` : '';
    document.querySelector('#trip-page').textContent = `Page ${page + 1} of ${pages}`;
    document.querySelector('#trip-prev').disabled = page === 0;
    document.querySelector('#trip-next').disabled = page >= pages - 1;
    for (const trip of matches.slice(first, first + PAGE_SIZE)) {
      const row = document.createElement('tr');
      ui.cell(row, trip.trip_date); ui.cell(row, driverName(trip.driver_id));
      { const plate = truckLabel(trip.truck_id); const km = plate ? gpsKm(trip) : undefined;
        ui.cell(row, plate ? (km !== undefined ? `${plate} · ${Number(km).toLocaleString('en-PH')} km` : plate) : '—'); }
      ui.cell(row, `${trip.origin} → ${trip.destination}`); ui.cell(row, trip.distance_km);
      ui.cell(row, trip.hours);
      ui.cell(row, trip.pay_basis === 'distance' ? 'Distance' : 'Hours');
      ui.cell(row, ui.currency(trip.total_pay), 'money-text');
      { const label = trip.status.replaceAll('_', ' '); ui.cell(row, label.charAt(0).toUpperCase() + label.slice(1)); }
      const action = ui.cell(row, '');
      if (locked(trip)) action.textContent = 'Read-only';
      else {
        const button = document.createElement('button'); button.type = 'button'; button.className = 'edit-btn';
        button.textContent = 'Edit'; button.dataset.edit = trip.id; button.disabled = busy; action.append(button);
      }
      tbody.append(row);
    }
    if (!tbody.children.length) ui.empty(tbody, 10, 'No trips match your search.');
  }

  function renderDays() {
    dailyBody.replaceChildren();
    for (const day of days) {
      const row = document.createElement('tr');
      for (const value of [day.work_date, driverName(day.driver_id), day.total_hours,
        ui.currency(day.regular_pay), ui.currency(day.overtime_pay), ui.currency(day.distance_pay),
        ui.currency(day.guarantee_top_up), ui.currency(day.total_pay)]) ui.cell(row, value);
      dailyBody.append(row);
    }
    if (!days.length) ui.empty(dailyBody, 8, 'No completed workdays yet.');
  }

  async function reload() {
    [trips, days, periods, workdays, policies] = await Promise.all([
      ui.allRows(() => client.from('trips').select('*').order('trip_date', { ascending: false }).order('id', { ascending: false })),
      ui.allRows(() => client.from('driver_daily_pay').select('*').order('work_date', { ascending: false }).order('driver_id')),
      ui.allRows(() => client.from('payroll_periods').select('*').order('id')),
      ui.allRows(() => client.from('driver_workdays').select('*').order('work_date').order('driver_id')),
      ui.allRows(() => client.from('driver_pay_policies').select('*').order('effective_from', { ascending: false })),
    ]);
    if (trucksAvailable) {
      try {
        gpsDays = await ui.allRows(() => client.from('truck_daily_gps').select('*').order('work_date', { ascending: false }));
      } catch { gpsDays = []; }
    }
    renderTrips(); renderDays(); describeRates();
  }

  tbody.addEventListener('click', event => {
    const button = event.target.closest('[data-edit]');
    if (!button || busy) return;
    const trip = trips.find(item => String(item.id) === button.dataset.edit);
    editingId = trip.id;
    for (const [key, id] of Object.entries(fields)) document.getElementById(id).value = trip[key];
    document.querySelector('#trip-truck').value = trip.truck_id ?? '';
    document.querySelector('#trip-form-title').textContent = `Edit trip #${trip.id}`;
    saveButton.textContent = 'Save changes';
    document.querySelector('#cancel-trip-edit').hidden = false;
    ui.message(status, 'Editing a saved trip. Daily pay is recalculated when you save.');
    document.querySelector('#trip-driver').focus();
    describeRates();
  });
  document.querySelector('#trip-driver').addEventListener('change', describeRates);
  document.querySelector('#trip-date').addEventListener('change', describeRates);
  document.querySelector('#cancel-trip-edit').addEventListener('click', () => {
    resetForm(); ui.message(status, 'Edit cancelled.');
  });
  const refilter = () => { page = 0; renderTrips(); };
  search.addEventListener('input', refilter);
  for (const id of ['trip-from', 'trip-to', 'trip-filter-status']) document.getElementById(id).addEventListener('change', refilter);
  document.querySelector('#trip-clear-filters').addEventListener('click', () => {
    search.value = ''; for (const id of ['trip-from', 'trip-to', 'trip-filter-status']) document.getElementById(id).value = '';
    refilter();
  });
  document.querySelector('#trip-prev').addEventListener('click', () => { page -= 1; renderTrips(); });
  document.querySelector('#trip-next').addEventListener('click', () => { page += 1; renderTrips(); });
  exportButton.addEventListener('click', () => {
    if (busy) return;
    ui.csv('driver-trips.csv', [
      ['Date', 'Driver', 'Truck', 'Origin', 'Destination', 'Distance (km)', 'Hours', 'Pay basis', 'Trip earnings before daily adjustments', 'Status'],
      ...visibleTrips().map(trip => [trip.trip_date, driverName(trip.driver_id), truckLabel(trip.truck_id), trip.origin, trip.destination,
        Number(trip.distance_km), Number(trip.hours), trip.pay_basis, Number(trip.total_pay).toFixed(2), trip.status]),
    ]);
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy || !client || !form.reportValidity()) return;
    const payload = Object.fromEntries(Object.entries(fields).map(([key, id]) => [key, document.getElementById(id).value]));
    if (editingId) payload.id = editingId;
    else payload.entry_key = entryKey;
    setBusy(true); ui.message(status, 'Saving trip…');
    let saved = false;
    const truck = document.querySelector('#trip-truck').value;
    const previousTruck = editingId ? trips.find(item => item.id === editingId)?.truck_id ?? '' : '';
    try {
      const { data: tripId, error } = await client.rpc('save_driver_trip', { p_trip: payload });
      if (error) throw new Error(error.message);
      saved = true;
      if (trucksAvailable && String(truck) !== String(previousTruck)) {
        const linked = await client.rpc('set_trip_truck', { p_trip_id: tripId, p_truck_id: truck ? Number(truck) : null });
        if (linked.error) throw new Error(`The truck was not linked: ${linked.error.message}`);
      }
      resetForm(); await reload();
      ui.message(status, 'Trip saved. Daily pay is up to date. Refresh pending payroll before payment.');
    } catch (error) {
      ui.message(status, saved ? `Trip saved, but the list could not reload: ${error.message} Reload this page before entering it again.` : error.message, true);
    } finally { setBusy(false); }
  });

  async function start() {
    setBusy(true); resetForm(); ui.message(status, 'Loading saved trips…');
    try {
      client = await ui.requireClient();
      drivers = await ui.allRows(() => client.from('drivers').select('*').order('id'));
      const select = document.querySelector('#trip-driver');
      for (const driver of drivers.filter(item => item.employment_status === 'active')) {
        const option = document.createElement('option'); option.value = driver.id;
        option.textContent = `${driverName(driver.id)} · ${driver.employee_id}`; select.append(option);
      }
      try {
        trucks = await ui.allRows(() => client.from('trucks').select('id,plate_number,name,is_active').order('plate_number'));
        trucksAvailable = true;
        const truckSelect = document.querySelector('#trip-truck');
        for (const truck of trucks) {
          const option = new Option(`${truck.plate_number} · ${truck.name}${truck.is_active ? '' : ' (disabled)'}`, truck.id);
          option.disabled = !truck.is_active; truckSelect.append(option);
        }
        document.querySelector('#trip-truck-field').hidden = false;
      } catch { trucksAvailable = false; }
      await reload();
      setBusy(false); document.body.dataset.pageReady = 'true';
      ui.message(status, 'Saved trips loaded.');
    } catch (error) {
      ui.empty(tbody, 10, 'Trips could not be loaded.');
      ui.empty(dailyBody, 8, 'Daily pay could not be loaded.');
      ui.message(status, error.message, true);
    }
  }
  start();
})();
