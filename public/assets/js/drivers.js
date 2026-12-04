(() => {
  const ui = window.FleetDataUI;

  const rosterBody = document.querySelector('#driver-roster-body');
  const rosterMessage = document.querySelector('#driver-roster-message');
  const rosterSearch = document.querySelector('#driver-roster-search');
  const rosterRefresh = document.querySelector('#driver-roster-refresh');
  const profileMessage = document.querySelector('#driver-profile-message');

  const detailId = new URLSearchParams(window.location.search).get('id');

  const escapeHtml = value => String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

  const initialsOf = driver => ((driver.first_name?.[0] || '') + (driver.last_name?.[0] || '')).toUpperCase();
  const fullName = driver => `${driver.first_name || ''} ${driver.last_name || ''}`.trim();

  function ageOf(birthDate) {
    if (!birthDate) return null;
    const born = new Date(`${String(birthDate).slice(0, 10)}T00:00:00`);
    if (Number.isNaN(born.getTime())) return null;
    const today = new Date();
    let age = today.getFullYear() - born.getFullYear();
    const beforeBirthday = today.getMonth() < born.getMonth()
      || (today.getMonth() === born.getMonth() && today.getDate() < born.getDate());
    if (beforeBirthday) age -= 1;
    return age;
  }

  function formatDate(value) {
    if (!value) return '—';
    const text = String(value).slice(0, 10);
    const [year, month, day] = text.split('-');
    return year && month && day ? `${month}/${day}/${year}` : text;
  }

  function daysUntil(value) {
    if (!value) return null;
    const target = new Date(`${String(value).slice(0, 10)}T00:00:00`);
    if (Number.isNaN(target.getTime())) return null;
    return Math.ceil((target - new Date()) / 86400000);
  }

  function licenseBadgeHtml(expiry) {
    const days = daysUntil(expiry);
    if (days === null) return '';
    if (days < 0) return ' <span class="badge danger">Expired</span>';
    if (days <= 30) return ' <span class="badge warning">Approaching</span>';
    return '';
  }

  function statusOf(driver, trips) {
    if ((trips || []).some(trip => trip.status === 'in_progress')) return { label: 'On Trip', className: 'info' };
    if (driver.employment_status === 'inactive') return { label: 'Inactive', className: 'neutral' };
    if (driver.employment_status === 'on_leave') return { label: 'On Leave', className: 'warning' };
    return { label: 'Available', className: 'success' };
  }

  function statsOf(trips) {
    const completed = (trips || []).filter(trip => trip.status === 'completed');
    return {
      totalTrips: completed.length,
      distanceKm: Math.round(completed.reduce((sum, trip) => sum + Number(trip.distance_km || 0), 0)),
    };
  }

  function tripBadgeHtml(status) {
    const labels = {
      completed: ['Completed', 'success'],
      in_progress: ['In Progress', 'info'],
      scheduled: ['Scheduled', 'neutral'],
      cancelled: ['Cancelled', 'danger'],
    };
    const [label, className] = labels[status] || [status, 'neutral'];
    return `<span class="badge ${className}">${escapeHtml(label)}</span>`;
  }

  let rosterClient = null;
  let drivers = [];
  let tripsByDriver = new Map();

  function renderRoster() {
    rosterBody.replaceChildren();
    const query = (rosterSearch?.value || '').trim().toLowerCase();
    const visible = drivers.filter(driver => {
      const stats = statsOf(tripsByDriver.get(driver.id) || []);
      const haystack = [
        fullName(driver), driver.employee_id || '', driver.gender || '',
        statusOf(driver, tripsByDriver.get(driver.id) || []).label,
        String(stats.totalTrips), String(stats.distanceKm),
      ].join(' ').toLowerCase();
      return !query || haystack.includes(query);
    });

    for (const driver of visible) {
      const trips = tripsByDriver.get(driver.id) || [];
      const stats = statsOf(trips);
      const status = statusOf(driver, trips);
      const row = document.createElement('tr');
      row.dataset.driverId = driver.id;
      row.tabIndex = 0;
      row.setAttribute('role', 'link');
      row.setAttribute('aria-label', `View profile of ${fullName(driver)}`);

      const nameCell = document.createElement('td');
      nameCell.innerHTML = `
        <div class="driver-cell">
          <span class="roster-avatar" aria-hidden="true">${escapeHtml(initialsOf(driver))}</span>
          <span class="driver-cell-name">
            <strong>${escapeHtml(fullName(driver))}</strong>
            <span>${escapeHtml(driver.employee_id || '')}</span>
          </span>
        </div>`;
      row.append(nameCell);

      for (const value of [ageOf(driver.birth_date) ?? '—', formatDate(driver.date_of_hire), driver.gender || '—']) {
        const td = document.createElement('td');
        td.textContent = value;
        row.append(td);
      }

      const licenseCell = document.createElement('td');
      licenseCell.innerHTML = escapeHtml(formatDate(driver.license_expiry)) + licenseBadgeHtml(driver.license_expiry);
      row.append(licenseCell);

      for (const value of [String(stats.totalTrips), `${stats.distanceKm} KM`]) {
        const td = document.createElement('td');
        td.textContent = value;
        row.append(td);
      }

      const statusCell = document.createElement('td');
      statusCell.innerHTML = `<span class="badge ${status.className}">${escapeHtml(status.label)}</span>`;
      row.append(statusCell);

      rosterBody.append(row);
    }

    if (!visible.length) {
      const row = document.createElement('tr');
      const td = document.createElement('td');
      td.className = 'empty-state';
      td.colSpan = 8;
      td.textContent = drivers.length ? 'No drivers match your search.' : 'No drivers on the roster yet.';
      row.append(td);
      rosterBody.append(row);
    }
  }

  async function fetchRoster() {
    const [driverRows, tripRows] = await Promise.all([
      ui.allRows(() => rosterClient.from('drivers').select('*').is('deleted_at', null).order('id')),
      ui.allRows(() => rosterClient.from('trips').select('driver_id,status,distance_km').order('id')),
    ]);
    drivers = driverRows;
    tripsByDriver = new Map();
    for (const trip of tripRows) {
      if (!tripsByDriver.has(trip.driver_id)) tripsByDriver.set(trip.driver_id, []);
      tripsByDriver.get(trip.driver_id).push(trip);
    }
    renderRoster();
    ui.message(rosterMessage, `${drivers.length} driver${drivers.length === 1 ? '' : 's'} on the roster`);
  }

  async function refreshRoster() {
    if (!rosterClient) return;
    if (rosterRefresh) rosterRefresh.disabled = true;
    ui.message(rosterMessage, 'Refreshing drivers…');
    try {
      await fetchRoster();
    } catch (error) {
      ui.message(rosterMessage, error.message, true);
    } finally {
      if (rosterRefresh) rosterRefresh.disabled = false;
    }
  }

  function renderProfile(driver, trips) {
    const status = statusOf(driver, trips);
    const stats = statsOf(trips);
    document.querySelector('#driver-profile').hidden = false;

    document.querySelector('#driver-avatar').textContent = initialsOf(driver);
    document.querySelector('#driver-name').textContent = fullName(driver);
    document.querySelector('#driver-employee-id').textContent = driver.employee_id || '—';
    document.querySelector('#driver-age').textContent = ageOf(driver.birth_date) ?? '—';
    document.querySelector('#driver-date-of-hire').textContent = formatDate(driver.date_of_hire);
    document.querySelector('#driver-gender').textContent = driver.gender || '—';
    document.querySelector('#driver-license-expiry').innerHTML =
      escapeHtml(formatDate(driver.license_expiry)) + licenseBadgeHtml(driver.license_expiry);

    document.querySelector('#driver-total-trips').textContent = String(stats.totalTrips);
    document.querySelector('#driver-distance').textContent = String(stats.distanceKm);

    const statusValue = document.querySelector('#driver-status');
    statusValue.textContent = status.label;
    statusValue.style.color = status.label === 'Available' ? '#138048'
      : status.label === 'On Trip' ? '#1265c5' : 'var(--navy)';

    const routesBody = document.querySelector('#driver-routes-body');
    routesBody.replaceChildren();
    const recent = trips.slice(0, 10);
    for (const trip of recent) {
      const row = document.createElement('tr');
      ui.cell(row, trip.trip_date);
      ui.cell(row, `${trip.origin} → ${trip.destination}`);
      ui.cell(row, `${Number(trip.distance_km || 0)} KM`);
      const badgeCell = document.createElement('td');
      badgeCell.innerHTML = tripBadgeHtml(trip.status);
      row.append(badgeCell);
      routesBody.append(row);
    }
    if (!recent.length) {
      const row = document.createElement('tr');
      const td = document.createElement('td');
      td.className = 'empty-state';
      td.colSpan = 4;
      td.textContent = 'No route history yet.';
      row.append(td);
      routesBody.append(row);
    }
  }

  async function loadProfile(client) {
    if (!detailId) {
      ui.message(profileMessage, 'No driver selected. Return to the roster and choose a driver.', true);
      return;
    }
    const { data: driver, error } = await client.from('drivers').select('*').eq('id', detailId).is('deleted_at', null).maybeSingle();
    if (error) throw new Error(error.message);
    if (!driver) {
      ui.message(profileMessage, 'Driver not found. The driver may have been removed from the roster.', true);
      return;
    }
    const trips = await ui.allRows(() => client.from('trips')
      .select('trip_date,origin,destination,distance_km,status')
      .eq('driver_id', detailId)
      .order('trip_date', { ascending: false })
      .order('id', { ascending: false }));
    renderProfile(driver, trips);
    ui.message(profileMessage, '');
    wireProfileActions(client, driver);
  }

  let profileActionsWired = false;
  function wireProfileActions(client, driver) {
    const edit = document.querySelector('#driver-edit');
    const remove = document.querySelector('#driver-delete');
    profileDriver = driver;
    if (profileActionsWired) return;
    profileActionsWired = true;
    edit?.addEventListener('click', async () => {
      const saved = await window.DriverForm.open(client, profileDriver);
      if (saved == null) return;
      await loadProfile(client);
      ui.message(profileMessage, 'Driver details saved.');
    });
    remove?.addEventListener('click', async () => {
      const name = fullName(profileDriver);
      if (profileDriver.employment_status !== 'inactive') {
        ui.message(profileMessage, 'Only inactive drivers can be deleted. Set the driver to Inactive first.', true);
        return;
      }
      if (!window.confirm(`Delete ${name} (${profileDriver.employee_id})?

This archives the driver from the roster. Their trips, payroll and history are kept in the audit log.`)) return;
      remove.disabled = true;
      ui.message(profileMessage, 'Deleting driver…');
      const { error } = await client.rpc('delete_driver', { p_id: profileDriver.id });
      remove.disabled = false;
      if (error) { ui.message(profileMessage, error.message, true); return; }
      window.location.replace(`drivers.html?deleted=${encodeURIComponent(name)}`);
    });
  }
  let profileDriver = null;

  function openDriver(id) {
    window.location.href = `driver-detail.html?id=${encodeURIComponent(id)}`;
  }

  if (rosterBody) {
    rosterBody.addEventListener('click', event => {
      const row = event.target.closest('tr[data-driver-id]');
      if (row) openDriver(row.dataset.driverId);
    });
    rosterBody.addEventListener('keydown', event => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      const row = event.target.closest('tr[data-driver-id]');
      if (row) {
        event.preventDefault();
        openDriver(row.dataset.driverId);
      }
    });
  }

  async function start() {
    try {
      const client = await ui.requireClient();
      if (rosterBody) {
        rosterClient = client;
        rosterSearch?.addEventListener('input', renderRoster);
        rosterRefresh?.addEventListener('click', refreshRoster);
        document.querySelector('#driver-add')?.addEventListener('click', async () => {
          const savedId = await window.DriverForm.open(client, null);
          if (savedId == null) return;
          await fetchRoster();
          const added = drivers.find(d => String(d.id) === String(savedId));
          ui.message(rosterMessage, `${added ? fullName(added) : 'Driver'} added to the roster. ${drivers.length} drivers on the roster.`);
        });
        await fetchRoster();
        const deleted = new URLSearchParams(window.location.search).get('deleted');
        if (deleted) {
          ui.message(rosterMessage, `${deleted} was deleted. ${drivers.length} driver${drivers.length === 1 ? '' : 's'} on the roster.`);
          window.history.replaceState(null, '', 'drivers.html');
        }
      } else if (profileMessage) {
        await loadProfile(client);
      }
    } catch (error) {
      const target = rosterMessage || profileMessage;
      if (target) ui.message(target, error.message, true);
      else console.error(error);
    } finally {
      document.body.dataset.pageReady = 'true';
    }
  }

  if (rosterBody || profileMessage) start();
})();
