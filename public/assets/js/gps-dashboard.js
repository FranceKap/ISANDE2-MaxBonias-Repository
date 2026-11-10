(() => {
  'use strict';
  const ui = window.FleetDataUI;
  ui.requireClient().then(client => window.FleetGPS.currentView(client)).catch(() => {
    ui.message(document.querySelector('#gps-current-message'), 'Could not load truck tracking. Check your staff access and reload the page.', true);
  });
})();
