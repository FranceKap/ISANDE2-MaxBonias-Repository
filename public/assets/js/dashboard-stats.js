(() => {
  'use strict';
  // Dashboard metrics and attention items, computed from saved Supabase data.
  // The "current pay period" is the latest saved payroll period; with none saved,
  // the current Philippine calendar month is used instead.
  const ui = window.FleetDataUI;
  const $ = id => document.getElementById(id);
  const LONG_DAY_HOURS = 16;
  const LICENSE_WARNING_DAYS = 30;

  const peso = value => new Intl.NumberFormat('en-PH', {
    style: 'currency', currency: 'PHP', maximumFractionDigits: 0,
  }).format(Number(value) || 0);
  const count = value => Number(value || 0).toLocaleString('en-PH', { maximumFractionDigits: 1 });
  const shortDate = iso => new Intl.DateTimeFormat('en-PH', {
    month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC',
  }).format(new Date(`${iso}T00:00:00Z`));
  const range = (start, end) => `${shortDate(start)} – ${shortDate(end)}`;
  const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

  function addDays(iso, days) {
    const date = new Date(`${iso}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
  }

  function monthRange(today) {
    const [y, m] = today.split('-').map(Number);
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return { start_date: `${today.slice(0, 7)}-01`, end_date: `${today.slice(0, 7)}-${String(last).padStart(2, '0')}`, id: null };
  }

  function setText(id, text) { const el = $(id); if (el) el.textContent = text; }

  function attentionItem({ level, title, badge, description, href, link }) {
    const li = document.createElement('li');
    li.className = 'attention-item';
    const dot = document.createElement('span');
    dot.className = `attention-dot ${level}`; dot.setAttribute('aria-hidden', 'true');
    const body = document.createElement('div'); body.className = 'attention-body';
    const head = document.createElement('div'); head.className = 'attention-title';
    const strong = document.createElement('strong'); strong.textContent = title;
    const pill = document.createElement('span'); pill.className = `badge ${level}`; pill.textContent = String(badge);
    head.append(strong, pill);
    const desc = document.createElement('p'); desc.className = 'attention-desc'; desc.textContent = description;
    const a = document.createElement('a'); a.className = 'attention-link'; a.href = href; a.textContent = `${link} →`;
    body.append(head, desc, a);
    li.append(dot, body);
    return li;
  }

  async function load(client) {
    const today = ui.today();
    const [periods, drivers] = await Promise.all([
      ui.allRows(() => client.from('payroll_periods').select('id,start_date,end_date,status').order('end_date', { ascending: false })),
      ui.allRows(() => client.from('drivers').select('id,first_name,last_name,license_expiry,employment_status').order('id')),
    ]);
    const period = periods[0] || monthRange(today);
    const [trips, records, gps] = await Promise.all([
      ui.allRows(() => client.from('trips').select('id,driver_id,trip_date,distance_km,hours,status')
        .gte('trip_date', period.start_date).lte('trip_date', period.end_date).order('id')),
      period.id == null ? Promise.resolve([])
        : ui.allRows(() => client.from('payroll_records').select('id,driver_id,net_pay,status').eq('payroll_period_id', period.id).order('id')),
      ui.allRows(() => client.from('gps_truck_status').select('*').order('plate_number')).catch(() => null),
    ]);

    const completed = trips.filter(t => t.status === 'completed');
    const active = drivers.filter(d => d.employment_status === 'active');
    const label = range(period.start_date, period.end_date);

    // Metrics
    const payroll = records.reduce((sum, r) => sum + Number(r.net_pay || 0), 0);
    setText('stat-payroll', records.length ? peso(payroll) : '—');
    setText('stat-payroll-note', records.length
      ? `${label} · ${plural(records.length, 'driver')}`
      : `${label} · payroll not generated yet`);
    setText('stat-trips', count(completed.length));
    setText('stat-trips-note', `Completed trips · ${label}`);
    setText('stat-distance', count(completed.reduce((sum, t) => sum + Number(t.distance_km || 0), 0)));
    const paid = records.filter(r => r.status === 'paid').length;
    setText('stat-paid', String(paid));
    setText('stat-paid-of', records.length ? `of ${records.length}` : '');

    // Attention items
    const items = [];
    const withTrips = new Set(completed.map(t => t.driver_id));
    const idle = active.filter(d => !withTrips.has(d.id));
    if (idle.length) items.push({ level: 'danger', badge: idle.length,
      title: `${plural(idle.length, 'active driver')} with no completed trips`,
      description: `No completed trips logged for ${label}.`, href: 'trips_log.html', link: 'Review trip logs' });

    const pending = records.filter(r => r.status === 'pending');
    if (pending.length) items.push({ level: 'warning', badge: pending.length,
      title: `${plural(pending.length, 'payroll record')} awaiting payment`,
      description: `Pending payouts for ${label}.`, href: 'payroll.html', link: 'View payroll' });

    const soon = addDays(today, LICENSE_WARNING_DAYS);
    const expired = active.filter(d => d.license_expiry && d.license_expiry < today);
    const expiring = active.filter(d => d.license_expiry && d.license_expiry >= today && d.license_expiry <= soon);
    if (expired.length) items.push({ level: 'danger', badge: expired.length,
      title: `${plural(expired.length, 'driver license')} expired`,
      description: expired.map(d => `${d.first_name} ${d.last_name}`).join(', '), href: 'drivers.html', link: 'Check drivers' });
    if (expiring.length) items.push({ level: 'warning', badge: expiring.length,
      title: `${plural(expiring.length, 'driver license')} expiring soon`,
      description: `Expires within ${LICENSE_WARNING_DAYS} days.`, href: 'drivers.html', link: 'Check drivers' });

    const hoursByDay = new Map();
    for (const t of completed) {
      const key = `${t.driver_id}|${t.trip_date}`;
      hoursByDay.set(key, (hoursByDay.get(key) || 0) + Number(t.hours || 0));
    }
    const longDays = [...hoursByDay.values()].filter(h => h > LONG_DAY_HOURS).length;
    if (longDays) items.push({ level: 'info', badge: longDays,
      title: `${plural(longDays, 'workday')} over ${LONG_DAY_HOURS} hours`,
      description: 'Review rest-period compliance.', href: 'trips_log.html', link: 'Review hours' });

    if (Array.isArray(gps)) {
      const quiet = gps.filter(row => window.FleetGPS && ['stale', 'never_reported'].includes(window.FleetGPS.status(row))).length;
      if (quiet) items.push({ level: 'info', badge: quiet,
        title: `${plural(quiet, 'truck')} not reporting GPS`,
        description: 'No location received in the last five minutes.', href: 'tracking.html', link: 'Open Trucks & GPS' });
    }

    const list = $('attention-list');
    list.replaceChildren(...items.map(attentionItem));
    const badge = $('attention-count');
    badge.textContent = `${items.length} open`;
    badge.className = `badge ${items.length ? 'danger' : 'success'}`;
    ui.message($('dashboard-message'), items.length ? '' : 'Nothing needs your review right now.');
    $('dashboard-message').hidden = items.length > 0;
  }

  // Live updates: reload every 30 seconds while the tab is visible, immediately
  // when the tab becomes visible again, and on demand. Loads never overlap.
  const REFRESH_MS = 30_000;
  const bar = document.querySelector('.live-bar');
  const button = $('dashboard-refresh');
  let client = null, timer = null, busy = false, everLoaded = false;
  const clock = () => new Intl.DateTimeFormat('en-PH', {
    timeZone: 'Asia/Manila', hour: 'numeric', minute: '2-digit', second: '2-digit', hour12: true,
  }).format(new Date());

  function schedule() {
    window.clearTimeout(timer);
    if (!document.hidden) timer = window.setTimeout(refresh, REFRESH_MS);
  }

  // Supabase Realtime: refresh shortly after any relevant row changes.
  let channel, realtime = false, pending = false, debounce;
  function subscribe() {
    if (channel || typeof client?.channel !== 'function') return;
    channel = client.channel('dashboard-live');
    for (const table of ['trips', 'drivers', 'payroll_records', 'cash_advances', 'gps_latest_positions', 'trucks']) {
      channel.on('postgres_changes', { event: '*', schema: 'public', table }, () => {
        window.clearTimeout(debounce);
        debounce = window.setTimeout(() => { if (busy) pending = true; else refresh(); }, 1500);
      });
    }
    channel.subscribe(state => {
      realtime = state === 'SUBSCRIBED';
      if (everLoaded && !busy) setText('dashboard-updated', liveText());
    });
  }
  const liveText = () => `Live · updated ${clock()} · ${realtime ? 'instant updates on' : 'refreshes every 30 seconds'}`;

  async function refresh() {
    if (busy) return;
    busy = true;
    window.clearTimeout(timer);
    bar?.classList.add('is-loading'); bar?.classList.remove('is-error');
    if (button) button.disabled = true;
    try {
      client = client || await ui.requireClient();
      await load(client);
      everLoaded = true;
      subscribe();
      setText('dashboard-updated', liveText());
    } catch (error) {
      bar?.classList.add('is-error');
      setText('dashboard-updated', `Update failed at ${clock()} · retrying in 30 seconds`);
      if (!everLoaded) {
        ui.message($('dashboard-message'), `Could not load dashboard data. ${error.message || ''}`.trim(), true);
        $('dashboard-message').hidden = false;
        setText('stat-payroll-note', 'Unavailable');
        const badge = $('attention-count'); if (badge) badge.textContent = '—';
      }
    } finally {
      busy = false;
      bar?.classList.remove('is-loading');
      if (button) button.disabled = false;
      schedule();
      if (pending) { pending = false; refresh(); }
    }
  }

  button?.addEventListener('click', refresh);
  document.addEventListener('visibilitychange', () => { if (document.hidden) window.clearTimeout(timer); else refresh(); });
  window.addEventListener('pagehide', () => { window.clearTimeout(timer); if (channel) { client.removeChannel(channel); channel = null; realtime = false; } });
  window.addEventListener('pageshow', event => { if (event.persisted) refresh(); });
  refresh();
})();
