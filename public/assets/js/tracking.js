(() => {
  'use strict';
  const ui = window.FleetDataUI, gps = window.FleetGPS;
  const $ = id => document.getElementById(id);
  let client, admin = false, busy = false, metadataReady = false, trucks = [], devices = [], refreshCurrent;
  let secretGeneration = 0;
  let routeGeneration = 0, routeBusy = false, routePoints = [], routeTotal = 0, nextOffset = null, loadedSelection = '', routeSnapshot = null, routeAsOf = null;
  const routeMap = gps.map($('gps-route-map'), $('route-map-message'));
  const id = value => /^\d+$/.test(String(value)) && Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : null;
  const selection = () => `${$('route-truck').value}|${$('route-date').value}`;

  function clearSecret() {
    secretGeneration++;
    $('device-server-url').value = '';
    $('secret-device').textContent = '';
    $('device-secret').hidden = true;
    $('copy-secret-message').textContent = '';
  }
  $('clear-server-url').addEventListener('click', clearSecret);
  $('copy-server-url').addEventListener('click', async () => {
    const value = $('device-server-url').value;
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      if ($('device-server-url').value === value) ui.message($('copy-secret-message'), 'Server URL copied. Keep it private.');
    } catch {
      ui.message($('copy-secret-message'), 'Could not copy automatically. Select and copy the URL above.', true);
    }
  });
  document.addEventListener('visibilitychange', () => { if (document.hidden) clearSecret(); });
  window.addEventListener('pagehide', () => { clearSecret(); routeGeneration++; });

  function options(select, rows, label, placeholder) {
    const previous = select.value;
    select.replaceChildren(new Option(placeholder, ''));
    for (const row of rows) select.add(new Option(label(row), row.id));
    if ([...select.options].some(option => option.value === previous)) select.value = previous;
  }
  function lockForms(locked) {
    for (const field of $('gps-admin').querySelectorAll('form input,form select,form button')) field.disabled = locked || !admin || !metadataReady;
    $('device-identifier').readOnly = Boolean($('device-id').value);
    $('disable-device').disabled = locked || !admin || !metadataReady || !$('device-id').value;
    $('delete-device').disabled = locked || !admin || !metadataReady || !$('device-id').value;
    $('delete-truck').disabled = locked || !admin || !metadataReady || !$('truck-id').value;
  }
  function populateTruck() {
    const row = trucks.find(row => String(row.id) === $('truck-id').value);
    $('truck-plate').value = row?.plate_number ?? '';
    $('truck-name').value = row?.name ?? '';
    $('truck-fuel-rate').value = row?.fuel_rate_km_per_l ?? '';
    $('truck-active').checked = row ? row.is_active === true : true;
  }
  function populateDevice() {
    clearSecret();
    const row = devices.find(row => String(row.id) === $('device-id').value);
    $('device-identifier').value = row?.identifier ?? '';
    $('device-label').value = row?.label ?? '';
    $('device-truck').value = row?.truck_id ?? '';
    $('device-driver').value = row?.driver_id ?? '';
    lockForms(busy);
  }
  $('truck-id').addEventListener('change', () => { populateTruck(); lockForms(busy); });
  $('device-id').addEventListener('change', populateDevice);

  async function metadata() {
    const result = await Promise.all([
      ui.allRows(() => client.from('trucks').select('*').order('plate_number')),
      ui.allRows(() => client.from('gps_devices').select('*').is('deleted_at', null).order('identifier')),
      ui.allRows(() => client.from('drivers').select('id,employee_id,first_name,last_name,employment_status').is('deleted_at', null).order('last_name')),
      ui.allRows(() => client.from('fuel_settings').select('usage_margin_pct')),
      ui.allRows(() => client.from('diesel_prices').select('id,source,week_start,week_end,price_low,price_high,price_common').order('week_start', { ascending: false })),
    ]);
    $('fuel-margin').value = result[3][0]?.usage_margin_pct ?? 15;
    renderPrices(result[4]);
    [trucks, devices] = result;
    options($('truck-id'), trucks, row => `${row.plate_number} · ${row.name}${row.is_active ? '' : ' (disabled)'}`, 'Add a new truck');
    options($('route-truck'), trucks, row => `${row.plate_number} · ${row.name}`, 'Choose a truck');
    options($('device-truck'), trucks, row => `${row.plate_number} · ${row.name}${row.is_active ? '' : ' (disabled)'}`, 'Choose a truck');
    options($('device-id'), devices, row => `${row.identifier}${row.enabled ? '' : ' (disabled)'}`, 'Enroll a new phone');
    options($('device-driver'), result[2], row => `${row.first_name} ${row.last_name} (${row.employee_id})`, 'Choose a driver');
    $('device-body').replaceChildren();
    for (const row of devices) {
      const tr = document.createElement('tr');
      ui.cell(tr, row.identifier); ui.cell(tr, row.label);
      const truck = trucks.find(truck => String(truck.id) === String(row.truck_id));
      ui.cell(tr, truck ? `${truck.plate_number} · ${truck.name}` : 'Unassigned');
      const driver = result[2].find(driver => String(driver.id) === String(row.driver_id));
      ui.cell(tr, driver ? `${driver.first_name} ${driver.last_name}` : '—');
      ui.cell(tr, row.enabled ? 'Enabled' : 'Disabled'); $('device-body').append(tr);
    }
    if (!devices.length) ui.empty($('device-body'), 5, 'No phones enrolled.');
    metadataReady = true;
  }

  const manilaToday = () => new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
  function renderPrices(rows) {
    const body = $('diesel-price-body');
    body.replaceChildren();
    const sorted = [...rows].sort((a, b) => String(b.week_start).localeCompare(String(a.week_start)) || (a.source === 'manual' ? -1 : 1));
    for (const row of sorted.slice(0, 6)) {
      const tr = document.createElement('tr');
      ui.cell(tr, weekLabel(row.week_start, row.week_end));
      ui.cell(tr, `${perLitre(row.price_low)} – ${perLitre(row.price_high)}`);
      ui.cell(tr, row.price_common == null ? '—' : perLitre(row.price_common));
      ui.cell(tr, row.source === 'manual' ? 'Set by admin' : 'DOE');
      const action = ui.cell(tr, '');
      if (row.source === 'manual') {
        const remove = document.createElement('button');
        remove.type = 'button'; remove.className = 'gps-danger'; remove.textContent = 'Remove';
        remove.dataset.priceId = row.id;
        remove.addEventListener('click', () => removePrice(row));
        action.append(remove);
      }
      body.append(tr);
    }
    if (!sorted.length) ui.empty(body, 5, 'No diesel prices yet.');
    if (!$('diesel-start').value) $('diesel-start').value = manilaToday();
  }
  function removePrice(row) {
    if (!window.confirm(`Remove the diesel price you set for ${weekLabel(row.week_start, row.week_end)}?

Routes in that week will use DOE prices again.`)) return;
    void mutate(async () => {
      const { error } = await client.rpc('delete_diesel_price', { p_id: Number(row.id) });
      if (error) throw new ShownError(error.message || 'Could not remove the diesel price.');
    }, 'Diesel price removed. Routes in that week use DOE prices again.');
  }

  function perLitre(value) { return `₱${Number(value).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`; }
  function weekLabel(start, end) {
    const day = value => new Date(`${String(value).slice(0, 10)}T00:00:00Z`);
    const a = day(start), b = day(end);
    if (!Number.isFinite(a.getTime()) || !Number.isFinite(b.getTime())) return '';
    const month = date => date.toLocaleString('en-PH', { month: 'short', timeZone: 'UTC' });
    if (a.getUTCFullYear() !== b.getUTCFullYear()) return `${month(a)} ${a.getUTCDate()}, ${a.getUTCFullYear()} – ${month(b)} ${b.getUTCDate()}, ${b.getUTCFullYear()}`;
    return a.getUTCMonth() === b.getUTCMonth()
      ? `${month(a)} ${a.getUTCDate()}–${b.getUTCDate()}, ${b.getUTCFullYear()}`
      : `${month(a)} ${a.getUTCDate()} – ${month(b)} ${b.getUTCDate()}, ${b.getUTCFullYear()}`;
  }

  class ShownError extends Error {}
  async function mutate(operation, label) {
    if (!admin || busy || !metadataReady) return;
    clearSecret(); busy = true; lockForms(true);
    let committed = false;
    try {
      await operation(); committed = true;
      ui.message($('gps-admin-message'), label);
      try { await metadata(); await refreshCurrent?.(); }
      catch {
        metadataReady = false;
        ui.message($('gps-admin-message'), 'Change was accepted, but reload failed. Reload the page to review current assignments before another change.', true);
      }
    } catch (error) {
      if (!committed) clearSecret();
      if (error instanceof ShownError) { ui.message($('gps-admin-message'), error.message, true); return; }
      ui.message($('gps-admin-message'), 'Could not confirm the change. Reload to review the current truck/device state; rotate a phone credential if its URL was not received.', true);
    } finally { busy = false; lockForms(false); }
  }

  $('truck-form').addEventListener('submit', event => {
    event.preventDefault();
    void mutate(async () => {
      const truck = { plate_number: $('truck-plate').value.trim().toUpperCase(), name: $('truck-name').value.trim(), is_active: $('truck-active').checked };
      if ($('truck-id').value) truck.id = id($('truck-id').value);
      const fuelRaw = $('truck-fuel-rate').value.trim();
      if (fuelRaw !== '') {
        const fuelRate = Number(fuelRaw);
        if (!Number.isFinite(fuelRate) || fuelRate <= 0 || fuelRate > 100) throw new Error('Invalid form');
        truck.fuel_rate_km_per_l = fuelRate;
      }
      if (!truck.plate_number || !truck.name || (truck.id !== undefined && !truck.id)) throw new Error('Invalid form');
      const { data, error } = await client.rpc('gps_save_truck', { p_truck: truck });
      if (error || !id(data)) throw new Error('Unknown save result');
    }, 'Truck saved. Disabling a truck prevents further uploads.');
  });
  $('fuel-settings-form').addEventListener('submit', event => {
    event.preventDefault();
    void mutate(async () => {
      const margin = Number($('fuel-margin').value);
      if ($('fuel-margin').value.trim() === '' || !Number.isFinite(margin) || margin < 0 || margin > 50) {
        throw new ShownError('Enter a fuel usage allowance from 0 to 50 percent.');
      }
      const { error } = await client.rpc('set_fuel_usage_margin', { p_pct: margin });
      if (error) throw new ShownError(error.message || 'Could not save the fuel usage allowance.');
    }, 'Fuel usage allowance saved. Reload a route to see the new range.');
  });
  $('diesel-price-form').addEventListener('submit', event => {
    event.preventDefault();
    void mutate(async () => {
      const value = field => $(field).value.trim();
      const low = Number(value('diesel-low')), high = Number(value('diesel-high'));
      const common = value('diesel-common') === '' ? null : Number(value('diesel-common'));
      const start = value('diesel-start');
      const valid = n => Number.isFinite(n) && n > 0 && n < 300;
      if (value('diesel-low') === '' || value('diesel-high') === '' || !valid(low) || !valid(high) || low > high) {
        throw new ShownError('Enter a lowest and highest diesel price per litre, with the lowest not above the highest.');
      }
      if (common !== null && (!valid(common) || common < low || common > high)) {
        throw new ShownError('The typical price must be between the lowest and highest price.');
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) throw new ShownError('Choose the date the price applies from.');
      const { error } = await client.rpc('set_diesel_price', { p_price: { price_low: low, price_high: high, price_common: common, week_start: start } });
      if (error) throw new ShownError(error.message || 'Could not save the diesel price.');
    }, 'Diesel price saved. Routes from its start date use it instead of DOE prices.');
  });
  $('device-form').addEventListener('submit', event => {
    event.preventDefault();
    void mutate(async () => {
      const generation = secretGeneration;
      gps.serverURL(client.supabaseUrl);
      const device = { identifier: $('device-identifier').value.trim(), label: $('device-label').value.trim(),
        truck_id: id($('device-truck').value), driver_id: $('device-driver').value ? id($('device-driver').value) : null };
      if ($('device-id').value) device.device_id = id($('device-id').value);
      if (!device.driver_id) throw new ShownError('Choose the driver who uses this phone.');
      if (!device.identifier || !device.truck_id || (device.device_id !== undefined && !device.device_id)) throw new Error('Invalid form');
      const { data, error } = await client.rpc('gps_pair_device', { p_device: device });
      if (error) {
        const detail = String(error.message ?? '');
        throw new ShownError(/[a-f0-9]{64}/i.test(detail)
          ? 'Pairing failed. Reload to review the phone list; rotate the credential if the URL did not appear.'
          : detail || 'Pairing failed. Check the phone identifier, label and truck, then try again.');
      }
      if (!data || !id(data.device_id) || !id(data.epoch_id)) throw new Error('Unknown pairing result');
      const url = gps.serverURL(client.supabaseUrl, data.token);
      if (document.hidden || generation !== secretGeneration) throw new Error('Page hidden during pairing');
      $('device-server-url').value = url;
      $('secret-device').textContent = device.identifier;
      $('device-secret').hidden = false;
    }, 'Phone paired and credential rotated. Enter the one-time URL below in Traccar Client. Prior URLs stop working immediately.');
  });
  $('disable-device').addEventListener('click', () => {
    const deviceId = id($('device-id').value);
    if (!deviceId) return;
    void mutate(async () => {
      const { data, error } = await client.rpc('gps_disable_device', { p_device_id: deviceId });
      if (error || data !== null) throw new Error('Unknown disable result');
    }, 'Phone disabled. Its credential no longer accepts uploads.');
  });

  $('delete-truck').addEventListener('click', () => {
    const truckId = id($('truck-id').value);
    const truck = trucks.find(row => String(row.id) === String(truckId));
    if (!truckId || !truck) return;
    if (!window.confirm(`Delete truck ${truck.plate_number} · ${truck.name} permanently?

This cannot be undone. Trucks with phones or GPS history cannot be deleted; clear "Truck enabled" to disable them instead.`)) return;
    void mutate(async () => {
      const { error } = await client.rpc('gps_delete_truck', { p_id: truckId });
      if (error) throw new ShownError(error.message);
      $('truck-id').value = ''; populateTruck();
    }, `Truck ${truck.plate_number} deleted.`);
  });
  $('delete-device').addEventListener('click', () => {
    const deviceId = id($('device-id').value);
    const device = devices.find(row => String(row.id) === String(deviceId));
    if (!deviceId || !device) return;
    if (!window.confirm(`Delete phone ${device.identifier} · ${device.label}?

The phone stops uploading and leaves the phone list. Every route it recorded is kept and stays viewable under Recorded route.`)) return;
    void mutate(async () => {
      const { error } = await client.rpc('gps_delete_device', { p_id: deviceId });
      if (error) throw new ShownError(error.message);
      $('device-id').value = ''; populateDevice();
    }, `Phone ${device.identifier} deleted.`);
  });

  function routeSummary() {
    const gaps = Math.max(0, gps.segments(routePoints).length - 1);
    ui.message($('route-summary'), `${nextOffset !== null ? 'Partial route · ' : ''}${routePoints.length} of ${routeTotal} recorded points · ${gaps} gap${gaps === 1 ? '' : 's'} over five minutes. All times are Philippine time.`);
    $('route-more').hidden = nextOffset === null;
    $('route-more').disabled = routeBusy;
  }
  function renderRoute() {
    $('route-body').replaceChildren();
    for (const row of routePoints) {
      const tr = document.createElement('tr');
      ui.cell(tr, gps.time(row.recorded_at));
      ui.cell(tr, `${Number(row.latitude).toFixed(5)}, ${Number(row.longitude).toFixed(5)}`);
      ui.cell(tr, gps.number(row.speed_kmh, ' km/h')); ui.cell(tr, gps.number(row.accuracy_m, ' m'));
      ui.cell(tr, gps.number(row.battery_percent, '%')); $('route-body').append(tr);
    }
    if (!routePoints.length) ui.empty($('route-body'), 5, 'No recorded points for this truck and Philippine date.');
    routeMap.route(routePoints); routeSummary();
  }
  function resetRoute() {
    routeGeneration++; routeBusy = false; routePoints = []; routeTotal = 0; nextOffset = null; loadedSelection = ''; routeSnapshot = null; routeAsOf = null;
    $('route-body').replaceChildren(); routeMap.route([]); $('route-more').hidden = true;
    $('route-load').disabled = false; ui.message($('route-message'), 'Choose a truck and Philippine date, then load its recorded route.');
    $('route-summary').textContent = ''; $('fuel-summary').textContent = '';
  }
  $('route-truck').addEventListener('change', resetRoute); $('route-date').addEventListener('change', resetRoute);
  const format = value => Number(value).toLocaleString('en-PH', { maximumFractionDigits: 2 });
  const peso = value => `₱${Number(value).toLocaleString('en-PH', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;

  const finite = value => value != null && value !== '' && Number.isFinite(Number(value));
  let priceRefresh = null;
  function renderFuel(data, refreshFailed = false) {
    const el = $('fuel-summary');
    el.replaceChildren();
    const line = (text, className) => { const div = document.createElement('div'); div.textContent = text; if (className) div.className = className; el.append(div); return div; };
    const km = Number(data.distance_km);
    const rate = data.fuel_rate_km_per_l == null ? null : Number(data.fuel_rate_km_per_l);
    const litres = data.estimated_liters == null ? null : Number(data.estimated_liters);
    if (!Number.isFinite(km) || km < 0 || (rate !== null && (!Number.isFinite(rate) || rate <= 0))
      || (litres !== null && (!Number.isFinite(litres) || litres < 0))) return;
    if (rate === null || litres === null) {
      line(km > 0
        ? `Recorded GPS distance: ${format(km)} km. Add a fuel consumption rate (km/L) to this truck to estimate fuel used and its cost.`
        : 'No recorded GPS distance for this truck and Philippine date. Add a fuel consumption rate (km/L) to this truck to estimate fuel used and its cost.');
      return;
    }
    const margin = finite(data.usage_margin_pct) ? Number(data.usage_margin_pct) : null;
    const ranged = finite(data.liters_low) && finite(data.liters_high) && Number(data.liters_low) <= Number(data.liters_high);
    line(ranged
      ? `Expected fuel: ${format(data.liters_low)}–${format(data.liters_high)} L (about ${format(litres)} L) for ${format(km)} km at ${format(rate)} km/L${margin !== null ? `, allowing ±${format(margin)}% for traffic, idling and load` : ''}.`
      : `Estimated fuel: ${format(litres)} L over ${format(km)} km at ${format(rate)} km/L.`);
    const priced = finite(data.price_low) && finite(data.price_high);
    if (priced && finite(data.cost_low) && finite(data.cost_high)) {
      line(`Expected diesel cost: ${peso(data.cost_low)}–${peso(data.cost_high)}${finite(data.cost_typical) ? ` (typical ${peso(data.cost_typical)} at ${perLitre(data.price_common)}/L)` : ''}.`, 'gps-fuel-cost');
      const manual = data.price_source === 'manual';
      const note = line(manual
        ? `Diesel ${perLitre(data.price_low)}–${perLitre(data.price_high)}/L, set by an admin for ${weekLabel(data.price_week_start, data.price_week_end)}`
        : `Metro Manila diesel ${perLitre(data.price_low)}–${perLitre(data.price_high)}/L, DOE price monitoring for ${weekLabel(data.price_week_start, data.price_week_end)}`, 'gps-fuel-note');
      if (typeof data.price_source_url === 'string' && /^https:\/\//.test(data.price_source_url)) {
        note.append('. ');
        const link = document.createElement('a');
        link.href = data.price_source_url; link.target = '_blank'; link.rel = 'noopener noreferrer'; link.textContent = 'DOE report';
        note.append(link);
      }
      note.append(data.price_stale ? `. ${refreshFailed ? 'This week’s DOE prices could not be loaded yet; showing the latest available.' : 'Checking for this week’s DOE prices…'}` : '.');
    } else {
      line(refreshFailed || !data.price_stale ? 'Diesel prices from DOE are not available yet, so no cost range can be shown.' : 'Loading diesel prices from DOE…', 'gps-fuel-note');
    }
    line('Based on recorded GPS distance (fixes within 100 m accuracy); gaps are not counted.', 'gps-fuel-note');
  }
  async function fuelEstimate(truckId, date) {
    const { data, error } = await client.rpc('gps_fuel_estimate', { p_truck_id: truckId, p_date: date });
    if (error || !data || typeof data !== 'object') throw new Error('Unknown fuel response');
    return data;
  }
  function refreshPrices() {
    if (!priceRefresh) {
      priceRefresh = (async () => {
        if (typeof client.functions?.invoke !== 'function') return false;
        const { data, error } = await client.functions.invoke('diesel-prices', { method: 'POST', body: {} });
        return !error && data?.status === 'updated';
      })().catch(() => false);
    }
    return priceRefresh;
  }
  async function loadFuel(generation, chosen) {
    const truckId = id($('route-truck').value), date = $('route-date').value;
    const current = () => generation === routeGeneration && chosen === selection();
    let rendered = false;
    try {
      let data = await fuelEstimate(truckId, date);
      if (!current()) return;
      renderFuel(data); rendered = true;
      if (!data.price_stale || data.fuel_rate_km_per_l == null) return;
      const updated = await refreshPrices();
      if (!current()) return;
      if (updated) { data = await fuelEstimate(truckId, date); if (!current()) return; }
      renderFuel(data, !updated);
    } catch {
      if (current() && !rendered) $('fuel-summary').textContent = '';
    }
  }
  async function loadRoute(more) {
    if (!client || routeBusy || (more && (nextOffset === null || loadedSelection !== selection()))) return;
    const truckId = id($('route-truck').value), date = $('route-date').value;
    const dateTime = Date.parse(`${date}T00:00:00Z`);
    if (!truckId || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(dateTime) || new Date(dateTime).toISOString().slice(0, 10) !== date) {
      ui.message($('route-message'), 'Choose a truck and valid Philippine date.', true); return;
    }
    const generation = ++routeGeneration, chosen = selection(), offset = more ? nextOffset : 0;
    if (!more) { routePoints = []; nextOffset = null; routeTotal = 0; routeSnapshot = null; routeAsOf = null; renderRoute(); }
    routeBusy = true; $('route-load').disabled = true; $('route-more').disabled = true;
    ui.message($('route-message'), 'Loading recorded route…');
    try {
      const args = { p_truck_id: truckId, p_date: date, p_offset: offset };
      if (more) { args.p_snapshot_id = routeSnapshot; args.p_as_of = routeAsOf; }
      const { data, error } = await client.rpc('gps_get_route', args);
      if (generation !== routeGeneration || chosen !== selection()) return;
      if (error || !data || !Array.isArray(data.points) || data.points.length > 500 || !Number.isSafeInteger(data.total_count)
        || !Number.isSafeInteger(data.snapshot_id) || data.snapshot_id < 0 || !Number.isFinite(Date.parse(data.as_of))
        || (more && (data.snapshot_id !== routeSnapshot || Date.parse(data.as_of) !== Date.parse(routeAsOf) || data.total_count !== routeTotal))
        || data.total_count < offset + data.points.length || (data.next_offset !== null
          && (!Number.isSafeInteger(data.next_offset) || data.next_offset !== offset + data.points.length || data.next_offset <= offset || data.next_offset >= data.total_count))
        || data.points.some(point => !gps.coordinates(point) || !Number.isFinite(Date.parse(point.recorded_at)) || Date.parse(point.recorded_at) > Date.now())
        || (data.next_offset === null && data.total_count !== offset + data.points.length)) throw new Error('Unknown route response');
      const combined = more ? [...routePoints, ...data.points] : data.points;
      if (combined.some((point, index) => index && Date.parse(point.recorded_at) < Date.parse(combined[index - 1].recorded_at))) throw new Error('Unordered route');
      routePoints = combined; routeTotal = data.total_count; nextOffset = data.next_offset; loadedSelection = chosen; routeSnapshot = data.snapshot_id; routeAsOf = data.as_of;
      renderRoute(); ui.message($('route-message'), 'Recorded fixes only. Gaps are not joined; GPS is not evidence of work or payroll distance.');
      if (!more) void loadFuel(generation, chosen);
    } catch {
      if (generation === routeGeneration && chosen === selection()) ui.message($('route-message'), 'Could not load the route. Any partial points remain below; retry or reload the route.', true);
    } finally {
      if (generation === routeGeneration) { routeBusy = false; $('route-load').disabled = false; $('route-more').disabled = false; }
    }
  }
  $('route-form').addEventListener('submit', event => { event.preventDefault(); void loadRoute(false); });
  $('route-more').addEventListener('click', () => { void loadRoute(true); });
  $('route-date').value = ui.today();

  async function init() {
    lockForms(true);
    try {
      client = await ui.requireClient();
      refreshCurrent = gps.currentView(client);
      const auth = await client.auth.getUser();
      if (auth.error || !auth.data.user) throw new Error('No current user');
      const profile = await client.from('profiles').select('id,role').eq('id', auth.data.user.id).maybeSingle();
      if (profile.error || !profile.data) throw new Error('No staff profile');
      admin = profile.data.role === 'admin';
      await metadata(); $('gps-admin').hidden = !admin; lockForms(false);
      ui.message($('gps-page-message'), admin ? 'Admin access · Truck and phone changes are checked by the server.' : 'Staff access · Contact an administrator to manage trucks and phones.');
    } catch {
      metadataReady = false; lockForms(true);
      ui.message($('gps-page-message'), 'Could not load tracking setup. Check your staff access and connection, then reload.', true);
    }
  }
  void init();
})();
