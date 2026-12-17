// Admin page: employees, registration codes, phones, punches.
const $ = (id) => document.getElementById(id);
let overview = null;

async function api(path, body) {
  const opts = body === undefined
    ? { cache: 'no-store' }
    : { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify(body) };
  const res = await fetch(path, { ...opts, credentials: 'same-origin' });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && data.code === 'login-required') {
    showLogin();
    throw new Error('login required');
  }
  if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
  return data;
}

// Builds a table row safely (text only, no HTML injection).
function tr(cells, cls) {
  const row = document.createElement('tr');
  if (cls) row.className = cls;
  for (const c of cells) {
    const td = document.createElement('td');
    if (c instanceof Node) td.append(c);
    else if (c && typeof c === 'object') {
      if (c.className) td.className = c.className;
      td.append(...(c.nodes ?? [String(c.text ?? '')]));
    } else td.textContent = c ?? '';
    row.append(td);
  }
  return row;
}
function emptyRow(tbody, cols, text) {
  const row = document.createElement('tr');
  row.className = 'empty';
  const td = document.createElement('td');
  td.colSpan = cols;
  td.textContent = text;
  row.append(td);
  tbody.append(row);
}
function button(text, cls, onClick) {
  const b = document.createElement('button');
  b.className = `btn small ${cls ?? ''}`;
  b.textContent = text;
  b.addEventListener('click', onClick);
  return b;
}
function tag(text, cls) {
  const s = document.createElement('span');
  s.className = `tag ${cls ?? ''}`;
  s.textContent = text;
  return s;
}
const short = (t) => (t ? t.slice(0, 16) : '');

// ---------------- login ----------------

function showLogin() {
  $('login').hidden = false;
  $('tabs').hidden = $('btn-logout').hidden = true;
  document.querySelectorAll('.tab-page').forEach((p) => (p.hidden = true));
  $('password').focus();
}

$('form-login').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('login-error').hidden = true;
  try {
    await api('/api/admin/login', { password: $('password').value });
    $('password').value = '';
    $('login').hidden = true;
    await loadAll();
  } catch (err) {
    if (err.message !== 'login required') {
      $('login-error').textContent = err.message;
      $('login-error').hidden = false;
    }
  }
});

$('btn-logout').addEventListener('click', async () => {
  await api('/api/admin/logout', {}).catch(() => {});
  showLogin();
});

// ---------------- tabs ----------------

function openTab(name) {
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
  document.querySelectorAll('.tab-page').forEach((p) => (p.hidden = p.id !== `tab-${name}`));
  if (name === 'punches') loadPunches();
  if (name === 'employees') loadOverview();
}
document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => openTab(t.dataset.tab)));

// ---------------- employees ----------------

async function loadOverview() {
  overview = await api('/api/admin/overview');
  $('lab-name').textContent = overview.labName;
  document.title = `${overview.labName} admin`;
  renderEmployees();
}

function renderEmployees() {
  const q = $('filter').value.trim().toLowerCase();
  const rows = overview.employees.filter((e) => !q || e.enrollNo.includes(q) || (e.name ?? '').toLowerCase().includes(q));
  const tbody = $('emp-rows');
  tbody.replaceChildren();
  const withPhone = overview.employees.filter((e) => e.deviceId).length;
  $('emp-count').textContent = `${overview.employees.length} employees, ${withPhone} with a registered phone`;
  if (!rows.length) return emptyRow(tbody, 5, overview.employees.length ? 'No match.' : 'No employees yet. Add them above.');
  for (const e of rows) {
    const phone = e.deviceId
      ? { nodes: [tag(e.deviceLabel || 'phone', 'phone'), ` since ${short(e.deviceSince).slice(0, 10)}`] }
      : { nodes: [tag('none')] };
    const actions = [button('Registration code', 'primary', () => newCode(e))];
    if (e.deviceId) actions.push(button('Remove phone', 'danger', () => removePhone(e)));
    tbody.append(tr([{ text: e.enrollNo, className: 'num' }, e.name, phone, { text: short(e.lastPunch), className: 'num' }, { nodes: actions, className: 'actions' }]));
  }
}
$('filter').addEventListener('input', () => overview && renderEmployees());

$('btn-save-emps').addEventListener('click', async () => {
  const text = $('emp-text').value;
  if (!text.trim()) return;
  try {
    const r = await api('/api/admin/employees', { text });
    $('save-result').textContent = `${r.saved} saved.${r.errors.length ? ` Not understood: ${r.errors.join(' | ')}` : ''}`;
    if (!r.errors.length) $('emp-text').value = '';
    await loadOverview();
  } catch (err) {
    $('save-result').textContent = err.message;
  }
});

async function newCode(e) {
  if (e.deviceId && !confirm(`${e.name || e.enrollNo} already has a registered phone. A new registration will replace it. Continue?`)) return;
  try {
    const r = await api('/api/admin/codes', { enrollNo: e.enrollNo });
    $('code-name').textContent = r.name || `#${r.enrollNo}`;
    $('code-value').textContent = `${r.code.slice(0, 3)} ${r.code.slice(3)}`;
    $('code-until').textContent = new Date(r.expiresMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    $('code-dialog').showModal();
  } catch (err) {
    alert(err.message);
  }
}
$('code-dialog').addEventListener('close', () => loadOverview());

async function removePhone(e) {
  if (!confirm(`Remove the registered phone of ${e.name || e.enrollNo}? They will not be able to punch from it until registered again.`)) return;
  try {
    await api('/api/admin/devices/revoke', { deviceId: e.deviceId });
    await loadOverview();
  } catch (err) {
    alert(err.message);
  }
}

// ---------------- punches ----------------

async function loadPunches() {
  const { punches } = await api('/api/admin/punches');
  const tbody = $('punch-rows');
  tbody.replaceChildren();
  if (!punches.length) return emptyRow(tbody, 5, 'No punches yet.');
  for (const p of punches) {
    tbody.append(tr([
      { text: p.time, className: 'num' },
      { text: p.enrollNo, className: 'num' },
      p.name,
      { nodes: [tag(p.source, p.source === 'phone' ? 'phone' : '')] },
      p.clearedAt ? `cleared ${short(p.clearedAt)}` : 'available',
    ]));
  }
}

// ---------------- start ----------------

async function loadAll() {
  await loadOverview();
  $('tabs').hidden = $('btn-logout').hidden = false;
  openTab('employees');
}

loadAll().catch(() => {});
