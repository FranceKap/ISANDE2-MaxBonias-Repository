(() => {
  const currency = value => new Intl.NumberFormat('en-PH', {
    style: 'currency', currency: 'PHP', minimumFractionDigits: 2, maximumFractionDigits: 2,
  }).format(Number(value));

  async function requireClient() {
    const client = await window.supabaseReady;
    if (!client) throw new Error('Cannot connect to Supabase. Check the server configuration and reload.');
    const { data, error } = await client.auth.getUser();
    if (error || !data.user) throw new Error('Your session has expired. Sign in again.');
    const result = await client.from('profiles').select('id,role').eq('id', data.user.id).maybeSingle();
    if (result.error) throw new Error(result.error.message);
    if (!result.data || !['admin', 'manager', 'finance'].includes(result.data.role)) {
      throw new Error('A staff profile is required. Ask your administrator to link your Auth user to a staff profile.');
    }
    return client;
  }

  async function allRows(buildQuery) {
    const rows = [];
    const size = 500;
    for (let start = 0; ; start += size) {
      const { data, error } = await buildQuery().range(start, start + size - 1);
      if (error) throw new Error(error.message);
      rows.push(...data);
      if (data.length < size) return rows;
    }
  }

  function message(element, text, error = false) {
    element.textContent = text;
    element.classList.toggle('data-error', error);
    element.setAttribute('role', error ? 'alert' : 'status');
  }

  function cell(row, value, className) {
    const td = document.createElement('td');
    td.textContent = value ?? '—';
    if (className) td.className = className;
    row.append(td);
    return td;
  }

  function empty(tbody, columns, text) {
    tbody.replaceChildren();
    const row = document.createElement('tr');
    const td = cell(row, text, 'empty-state');
    td.colSpan = columns;
    tbody.append(row);
  }

  function csv(filename, rows) {
    const escape = value => {
      let text = String(value ?? '');
      if (typeof value === 'string' && /^[\s]*[=+\-@\t\r]/.test(text)) text = `'${text}`;
      return `"${text.replace(/"/g, '""')}"`;
    };
    const blob = new Blob(['\uFEFF', rows.map(row => row.map(escape).join(',')).join('\r\n')], {
      type: 'text/csv;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url; link.download = filename;
    document.body.append(link); link.click(); link.remove();
    URL.revokeObjectURL(url);
  }

  const today = () => new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());

  window.FleetDataUI = { currency, requireClient, allRows, message, cell, empty, csv, today };
})();
