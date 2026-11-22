(() => {
  'use strict';
  const ui = window.FleetDataUI;
  const FIVE_MINUTES = 5 * 60 * 1000;
  const labels = { never_reported: 'Never reported', recent: 'Recent', stale: 'Stale', disabled: 'Disabled' };
  const finite = value => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));
  const coordinates = point => finite(point.latitude) && finite(point.longitude)
    && Math.abs(Number(point.latitude)) <= 90 && Math.abs(Number(point.longitude)) <= 180;
  const number = (value, unit = '') => finite(value) ? `${Number(value).toLocaleString('en-PH', { maximumFractionDigits: 1 })}${unit}` : '—';
  const time = value => {
    if (!value || !Number.isFinite(Date.parse(value))) return '—';
    return new Intl.DateTimeFormat('en-PH', { timeZone: 'Asia/Manila', year: 'numeric', month: 'short', day: 'numeric',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date(value));
  };

  function status(row) {
    if (row.is_active === false || row.device_enabled === false || row.tracking_status === 'disabled') return 'disabled';
    if (row.tracking_status === 'never_reported' && !row.recorded_at) return 'never_reported';
    const fix = Date.parse(row.recorded_at), receipt = Date.parse(row.received_at), now = Date.now();
    const epoch = row.current_epoch_id != null && row.latest_epoch_id != null && String(row.current_epoch_id) === String(row.latest_epoch_id);
    if (row.tracking_status === 'recent' && row.is_active === true && row.device_enabled === true && epoch && coordinates(row)
      && Number.isFinite(fix) && Number.isFinite(receipt) && fix <= now && receipt <= now
      && now - fix <= FIVE_MINUTES && now - receipt <= FIVE_MINUTES) return 'recent';
    return 'stale';
  }

  function segments(points) {
    const result = [];
    for (const point of points) {
      if (!coordinates(point) || !Number.isFinite(Date.parse(point.recorded_at))) continue;
      const last = result.at(-1);
      if (!last || Date.parse(point.recorded_at) - Date.parse(last.at(-1).recorded_at) > FIVE_MINUTES) result.push([point]);
      else last.push(point);
    }
    return result;
  }

  function map(element, message) {
    let instance, layer, fitted = false, failed = false;
    const unavailable = () => { failed = true; ui.message(message, 'Map unavailable. Recorded locations remain in the table below.', true); };
    try {
      const L = window.L;
      if (!L || !element) throw new Error('Map unavailable');
      // Wheel zoom is off until the map is clicked, so scrolling the page over it still scrolls the page.
      instance = L.map(element, { scrollWheelZoom: false, minZoom: 4 }).setView([12.5, 122], 6);
      instance.on('click focus', () => instance.scrollWheelZoom.enable());
      instance.on('mouseout blur', () => instance.scrollWheelZoom.disable());
      // OpenStreetMap blocks tile requests without a Referer; pages using a
      // no-referrer policy still send just this site's origin for map tiles.
      let loadedTiles = 0, failedTiles = 0;
      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19, referrerPolicy: 'origin',
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      }).on('tileload', () => { loadedTiles++; })
        .on('tileerror', () => { failedTiles++; if (!loadedTiles && failedTiles >= 4) unavailable(); })
        .addTo(instance);
      // Keep tiles aligned when the sidebar collapses or the window resizes.
      if (typeof ResizeObserver === 'function') new ResizeObserver(() => instance.invalidateSize()).observe(element);
      layer = L.layerGroup().addTo(instance);
      ui.message(message, 'OpenStreetMap · Markers show reported positions; freshness is listed below.');
    } catch { unavailable(); }
    function draw(rows, route) {
      if (!layer) return;
      try {
        const L = window.L, bounds = [];
        layer.clearLayers();
        for (const row of rows) {
          if (!coordinates(row) || !Number.isFinite(Date.parse(row.recorded_at)) || Date.parse(row.recorded_at) > Date.now()) continue;
          const latlng = [Number(row.latitude), Number(row.longitude)]; bounds.push(latlng);
          const label = document.createElement('span');
          label.textContent = route ? time(row.recorded_at) : `${row.plate_number} · ${row.name} · ${labels[status(row)]} · ${time(row.recorded_at)}`;
          L.circleMarker(latlng, { radius: route ? 4 : 7, color: route ? '#2563eb' : status(row) === 'recent' ? '#178866' : '#8a6471', fillOpacity: 0.8 })
            .bindPopup(label).addTo(layer);
        }
        if (route) for (const segment of segments(rows)) {
          if (segment.length > 1) L.polyline(segment.map(row => [Number(row.latitude), Number(row.longitude)]), { color: '#2563eb', weight: 3 }).addTo(layer);
        }
        if (bounds.length && (route || !fitted)) { instance.fitBounds(bounds, { padding: [25, 25], maxZoom: 15 }); fitted = true; }
      } catch { unavailable(); }
    }
    return { current: rows => draw(rows, false), route: points => draw(points, true), get failed() { return failed; } };
  }

  // Schedule after each completed request, so slow networks cannot overlap reads.
  // Visibility generations prevent a response begun before a pause from repainting.
  function poll(task) {
    let timer, busy = false, disposed = false, generation = 0;
    async function run() {
      if (disposed || document.hidden || busy) return;
      window.clearTimeout(timer); busy = true;
      const started = generation;
      try { await task(() => !disposed && !document.hidden && started === generation); }
      finally {
        busy = false;
        if (!disposed && !document.hidden) timer = window.setTimeout(run, 15000);
      }
    }
    function visibility() { generation++; window.clearTimeout(timer); if (!document.hidden) void run(); }
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('pagehide', () => { disposed = true; generation++; window.clearTimeout(timer); });
    window.addEventListener('pageshow', event => { if (event.persisted) { disposed = false; void run(); } });
    void run();
    return run;
  }

  function currentView(client) {
    const body = document.querySelector('#gps-current-body');
    const message = document.querySelector('#gps-current-message');
    const currentMap = map(document.querySelector('#gps-current-map'), document.querySelector('#gps-map-message'));
    let rows = [];
    function render() {
      body.replaceChildren();
      currentMap.current(rows);
      if (!rows.length) { ui.empty(body, 10, 'No trucks to display. An administrator can add a truck and enroll its phone.'); return; }
      for (const row of rows) {
        const tr = document.createElement('tr');
        ui.cell(tr, `${row.plate_number} · ${row.name}`);
        ui.cell(tr, row.driver_name);
        ui.cell(tr, coordinates(row) && Date.parse(row.recorded_at) <= Date.now()
          ? `${Number(row.latitude).toFixed(5)}, ${Number(row.longitude).toFixed(5)}` : '—');
        ui.cell(tr, labels[status(row)], `gps-status gps-${status(row)}`);
        ui.cell(tr, time(row.recorded_at)); ui.cell(tr, time(row.received_at));
        ui.cell(tr, number(row.speed_kmh, ' km/h')); ui.cell(tr, number(row.accuracy_m, ' m'));
        ui.cell(tr, number(row.battery_percent, '%'));
        ui.cell(tr, row.identifier ? `${row.identifier}${row.device_label ? ` · ${row.device_label}` : ''}` : '—');
        body.append(tr);
      }
    }
    return poll(async isCurrent => {
      try {
        const result = await ui.allRows(() => client.from('gps_truck_status').select('*').order('plate_number'));
        if (!isCurrent()) return;
        rows = result; render();
        ui.message(message, `Locations checked ${time(new Date(Date.now()).toISOString())} (Philippine time). Refreshes every 15 seconds while visible.`);
        const updated = document.querySelector('#tracker-updated');
        if (updated) updated.textContent = time(new Date(Date.now()).toISOString());
      } catch {
        if (!isCurrent()) return;
        render();
        ui.message(message, 'Could not refresh locations. Last loaded data remains below; check its fix and receipt times. Retrying while visible.', true);
      }
    });
  }

  function serverURL(project, token) {
    const url = new URL(project);
    if (url.protocol !== 'https:' || !/^[a-z0-9]{20}\.supabase\.co$/.test(url.hostname)
      || url.port || url.username || url.password || url.search || url.hash || !['', '/'].includes(url.pathname)) {
      throw new Error('Invalid project URL');
    }
    if (token === undefined) return url.origin;
    if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) throw new Error('Invalid token response');
    // A path credential survives legacy Traccar clients that replace the query.
    return `${url.origin}/functions/v1/gps-ingest/${encodeURIComponent(token)}`;
  }
  window.FleetGPS = { coordinates, number, time, status, segments, map, currentView, serverURL };
})();
