(() => {
  'use strict';
  // Staff access management (admin only). All checks are enforced by the
  // list_staff / grant_staff_access / revoke_staff_access database functions.
  const ui = window.FleetDataUI;
  const $ = id => document.getElementById(id);
  const roles = { admin: 'Admin', manager: 'Manager', finance: 'Finance' };
  const when = value => value ? new Intl.DateTimeFormat('en-PH', { timeZone: 'Asia/Manila', year: 'numeric', month: 'short',
    day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(value)) : 'Never';
  let client, me;

  function fill(row) {
    $('staff-email').value = row.email || '';
    $('staff-name').value = row.username || '';
    $('staff-role').value = row.role || 'manager';
    $('staff-name').focus();
    ui.message($('staff-message'), `Editing ${row.email}. Change the name or role and choose Grant access.`);
  }

  async function load() {
    const { data, error } = await client.rpc('list_staff');
    if (error) throw new Error(error.message);
    const body = $('staff-body');
    body.replaceChildren();
    if (!data.length) { ui.empty(body, 6, 'No logins exist yet.'); return; }
    for (const row of data) {
      const tr = document.createElement('tr');
      ui.cell(tr, row.email);
      ui.cell(tr, row.username || '—');
      ui.cell(tr, row.role ? roles[row.role] || row.role : '—');
      const status = row.active ? 'Active' : row.role ? 'Revoked' : 'No access';
      const statusCell = ui.cell(tr, '');
      const badge = document.createElement('span');
      badge.className = `badge ${row.active ? 'success' : row.role ? 'danger' : 'neutral'}`;
      badge.textContent = status; statusCell.append(badge);
      ui.cell(tr, when(row.last_sign_in_at));
      const actions = ui.cell(tr, '');
      const edit = document.createElement('button');
      edit.type = 'button'; edit.className = 'btn-small';
      edit.textContent = row.active ? 'Change' : 'Grant access';
      edit.addEventListener('click', () => fill(row));
      actions.append(edit);
      if (row.active && row.user_id !== me) {
        const revoke = document.createElement('button');
        revoke.type = 'button'; revoke.className = 'btn-danger staff-revoke'; revoke.textContent = 'Revoke';
        revoke.addEventListener('click', async () => {
          if (!window.confirm(`Revoke access for ${row.email}?\n\nThey will be signed out of the app on their next page load. Their past trips and payments keep their name.`)) return;
          revoke.disabled = true;
          const { error: revokeError } = await client.rpc('revoke_staff_access', { p_user_id: row.user_id });
          if (revokeError) { revoke.disabled = false; ui.message($('staff-message'), revokeError.message, true); return; }
          ui.message($('staff-message'), `Access revoked for ${row.email}.`);
          await load();
        });
        actions.append(revoke);
      }
      body.append(tr);
    }
  }

  $('staff-form').addEventListener('submit', async event => {
    event.preventDefault();
    const button = event.submitter || $('staff-form').querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      const email = $('staff-email').value.trim();
      const role = $('staff-role').value;
      const { error } = await client.rpc('grant_staff_access', {
        p_email: email, p_username: $('staff-name').value.trim(), p_role: role,
      });
      if (error) throw new Error(error.message);
      $('staff-form').reset();
      ui.message($('staff-message'), `${email} now has ${roles[role]} access. They can sign in with their Supabase login.`);
      await load();
    } catch (error) {
      ui.message($('staff-message'), error.message, true);
    } finally {
      button.disabled = false;
    }
  });

  ui.requireClient().then(async c => {
    client = c;
    me = window.supabaseAuth?.staff?.id;
    if (!window.supabaseAuth?.isAdmin) {
      ui.message($('staff-message'), 'Only an admin can manage staff access.', true);
      $('staff-form').hidden = true;
      return;
    }
    await load();
    ui.message($('staff-message'), 'Admins can grant, change and revoke access. Revoked users keep their name on past records.');
  }).catch(error => ui.message($('staff-message'), error.message, true));
})();
