(() => {
  'use strict';
  // Shared add/edit driver dialog. Saves through the validated save_driver RPC.
  // Usage: window.DriverForm.open(client, driverOrNull).then(savedId => ...)
  // The promise resolves with the saved id, or null if the dialog was cancelled.
  const fields = [
    ['employee_id', 'Employee ID', 'text', { required: true, placeholder: 'EMP-5500', maxlength: 30 }],
    ['first_name', 'First name', 'text', { required: true, maxlength: 60 }],
    ['last_name', 'Last name', 'text', { required: true, maxlength: 60 }],
    ['gender', 'Gender', 'select', { options: [['', 'Not specified'], ['Male', 'Male'], ['Female', 'Female'], ['Other', 'Other']] }],
    ['birth_date', 'Birth date', 'date', {}],
    ['date_of_hire', 'Date of hire', 'date', {}],
    ['license_number', 'License number', 'text', { placeholder: 'N01-90-005500', maxlength: 30 }],
    ['license_expiry', 'License expiry', 'date', {}],
    ['employment_status', 'Employment status', 'select', { options: [['active', 'Active'], ['on_leave', 'On leave'], ['inactive', 'Inactive']] }],
  ];

  let dialog, form, heading, message, submit;

  function build() {
    dialog = document.createElement('dialog');
    dialog.className = 'record-dialog';
    dialog.setAttribute('aria-labelledby', 'driver-form-title');
    form = document.createElement('form');
    form.method = 'dialog';
    form.noValidate = false;
    heading = document.createElement('h2');
    heading.id = 'driver-form-title';
    const grid = document.createElement('div');
    grid.className = 'record-grid';
    for (const [name, label, type, opts] of fields) {
      const wrap = document.createElement('label');
      wrap.textContent = label + (opts.required ? ' *' : '');
      let input;
      if (type === 'select') {
        input = document.createElement('select');
        for (const [value, text] of opts.options) input.append(new Option(text, value));
      } else {
        input = document.createElement('input');
        input.type = type;
        if (opts.placeholder) input.placeholder = opts.placeholder;
        if (opts.maxlength) input.maxLength = opts.maxlength;
      }
      input.name = name;
      if (opts.required) input.required = true;
      wrap.append(input);
      grid.append(wrap);
    }
    message = document.createElement('p');
    message.className = 'data-message';
    message.setAttribute('role', 'status');
    const actions = document.createElement('div');
    actions.className = 'record-actions';
    const cancel = document.createElement('button');
    cancel.type = 'button'; cancel.className = 'btn-small'; cancel.textContent = 'Cancel';
    cancel.addEventListener('click', () => dialog.close('cancel'));
    submit = document.createElement('button');
    submit.type = 'submit'; submit.className = 'btn-primary-report';
    actions.append(cancel, submit);
    form.append(heading, grid, message, actions);
    dialog.append(form);
    document.body.append(dialog);
  }

  function open(client, driver = null) {
    if (!dialog) build();
    form.reset();
    heading.textContent = driver ? `Edit ${driver.first_name} ${driver.last_name}` : 'Add driver';
    submit.textContent = driver ? 'Save changes' : 'Add driver';
    window.FleetDataUI.message(message, driver ? '' : 'Fields marked * are required. New drivers start as Active.');
    for (const [name] of fields) {
      const input = form.elements[name];
      const value = driver?.[name];
      input.value = value == null ? (name === 'employment_status' ? 'active' : '') : String(value);
    }
    return new Promise(resolve => {
      let savedId = null;
      async function onSubmit(event) {
        event.preventDefault();
        if (!form.reportValidity()) return;
        const payload = Object.fromEntries(fields.map(([name]) => [name, form.elements[name].value.trim()]));
        if (driver) payload.id = driver.id;
        submit.disabled = true;
        window.FleetDataUI.message(message, 'Saving…');
        try {
          const { data, error } = await client.rpc('save_driver', { p_driver: payload });
          if (error) throw new Error(error.message);
          savedId = data;
          dialog.close('saved');
        } catch (error) {
          window.FleetDataUI.message(message, error.message || 'Could not save the driver.', true);
        } finally {
          submit.disabled = false;
        }
      }
      form.addEventListener('submit', onSubmit);
      dialog.addEventListener('close', () => { form.removeEventListener('submit', onSubmit); resolve(savedId); }, { once: true });
      dialog.showModal();
      form.elements.employee_id.focus();
    });
  }

  window.DriverForm = { open };
})();
