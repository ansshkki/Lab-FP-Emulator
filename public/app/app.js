// Lab Attendance — employee app.
// Registration (once): the admin's 6-digit code -> this phone creates a key that can't be copied off it.
// Daily: tap Punch -> choose check in or check out -> the phone signs a one-time challenge from the server -> done.
import { historyView } from '../shared/history.js';
import { dayMonth, weekdayDate } from '../shared/dates.js';

const $ = (id) => document.getElementById(id);
const VIEWS = ['loading', 'install', 'code', 'confirm', 'punch', 'choose', 'history', 'done', 'revoked', 'unsupported'];
const OFFLINE_MSG = 'تعذّر الاتصال بالسيرفر. تأكد من اتصالك بشبكة واي فاي المخبر.';

const state = {
  deviceId: null,
  keyPair: null,
  employee: null,
  reg: null, // { token, challenge, employee } during registration
  busy: false,
  serverTime: null,
};

const isStandalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

// ---------------- small helpers ----------------

function show(name) {
  for (const v of VIEWS) $(`view-${v}`).hidden = v !== name;
  hideMessage();
}
function currentView() {
  return VIEWS.find((v) => !$(`view-${v}`).hidden);
}
function message(text, kind = 'error') {
  const m = $('message');
  m.textContent = text;
  m.className = `message ${kind === 'info' ? 'info' : ''}`;
  m.hidden = false;
}
function hideMessage() {
  $('message').hidden = true;
}
function setNetwork(onLab) {
  const n = $('net');
  if (onLab === null) return (n.hidden = true);
  n.hidden = false;
  n.textContent = onLab ? 'شبكة المخبر ✓' : 'خارج شبكة المخبر';
  n.classList.toggle('off', !onLab);
}

const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));

class ApiError extends Error {
  constructor(message, code, status) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

async function api(path, body) {
  let res;
  try {
    res = await fetch(path, body === undefined
      ? { cache: 'no-store' }
      : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), cache: 'no-store' });
  } catch {
    throw new ApiError(OFFLINE_MSG, 'offline', 0);
  }
  let data = {};
  try {
    data = await res.json();
  } catch { /* not JSON */ }
  if (!res.ok) throw new ApiError(data.error || OFFLINE_MSG, data.code || 'error', res.status);
  return data;
}

// Sends an unexpected error to the server log (best effort) and returns a short detail line.
function reportError(step, err) {
  fetch('/api/client-error', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ step, name: err?.name, message: err?.message, ua: navigator.userAgent }),
  }).catch(() => {});
  return `${err?.name ?? 'Error'}: ${err?.message ?? ''}`.trim();
}

function errorText(step, err) {
  return err instanceof ApiError ? err.message : `حدث خطأ. حاول مرة أخرى.\n(${reportError(step, err)})`;
}

// ---------------- storage (IndexedDB keeps the non-extractable key) ----------------

const idb = new Promise((resolve, reject) => {
  const req = indexedDB.open('lab-attendance', 1);
  req.onupgradeneeded = () => req.result.createObjectStore('kv');
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});
async function kv(mode, fn) {
  const db = await idb;
  return new Promise((resolve, reject) => {
    const tx = db.transaction('kv', mode);
    const r = fn(tx.objectStore('kv'));
    tx.oncomplete = () => resolve(r?.result);
    tx.onerror = () => reject(tx.error);
  });
}
const kvGet = (k) => kv('readonly', (s) => s.get(k));
const kvSet = (k, v) => kv('readwrite', (s) => s.put(v, k));
const kvClear = () => kv('readwrite', (s) => s.clear());

async function signWithDeviceKey(text) {
  return crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, state.keyPair.privateKey, new TextEncoder().encode(text));
}

function deviceLabel() {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) return 'iPad';
  const a = ua.match(/Android [\d.]+; ([^;)]+)/);
  if (a) return a[1] === 'K' ? 'Android phone' : `Android ${a[1]}`;
  return navigator.userAgentData?.platform || 'Browser';
}

// "2026-12-17 08:02:00" -> "اليوم 08:02"
function when(t, now = state.serverTime) {
  if (!t) return '';
  const [d, time] = t.split(' ');
  const hm = time.slice(0, 5);
  const today = (now ?? '').slice(0, 10);
  if (d === today) return `اليوم ${hm}`;
  const y = new Date(`${today}T12:00:00`);
  y.setDate(y.getDate() - 1);
  const yesterday = `${y.getFullYear()}-${String(y.getMonth() + 1).padStart(2, '0')}-${String(y.getDate()).padStart(2, '0')}`;
  if (d === yesterday) return `أمس ${hm}`;
  return `${dayMonth(d)} ${hm}`;
}

// The clock shows the server's time, because that is the time that gets recorded.
const localMs = (t) => new Date(t.replace(' ', 'T')).getTime();
let clockOffset = 0;
function tick() {
  const d = new Date(Date.now() + clockOffset);
  const p = (n) => String(n).padStart(2, '0');
  $('clock').textContent = `${p(d.getHours())}:${p(d.getMinutes())}`;
  $('today').textContent = weekdayDate(`${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`);
}
tick();
setInterval(tick, 1000);

// ---------------- screens ----------------

function showPunch(lastPunch) {
  $('emp-name').textContent = state.employee?.name || `الموظف ${state.employee?.enrollNo ?? ''}`;
  setLastPunch(lastPunch);
  show('punch');
}

// p = { time, state }: state 1 = check out
function setLastPunch(p) {
  $('last-punch').textContent = p ? `آخر حركة: ${p.state === 1 ? 'خروج' : 'دخول'}، ${when(p.time)}` : '';
}

function showInstall() {
  show('install');
  $('install-ios').hidden = !isIOS;
  $('install-android').hidden = isIOS;
  $('ios-note').hidden = !isIOS;
}

function startRegistration() {
  state.reg = null;
  $('code').value = '';
  show('code');
  setTimeout(() => $('code').focus(), 50);
}

// ---------------- registration ----------------

$('form-code').addEventListener('submit', async (e) => {
  e.preventDefault();
  const code = $('code').value.replace(/[٠-٩]/g, (c) => c.charCodeAt(0) - 0x660).replace(/\D/g, '');
  if (code.length !== 6) return message('أدخل أرقام الرمز الستة.');
  $('btn-code').disabled = true;
  try {
    state.reg = await api('/api/register/start', { code });
    $('reg-name').textContent = state.reg.employee.name || `الموظف ${state.reg.employee.enrollNo}`;
    show('confirm');
  } catch (err) {
    message(errorText('code', err));
  } finally {
    $('btn-code').disabled = false;
  }
});

$('btn-register').addEventListener('click', async () => {
  if (!state.reg) return startRegistration();
  const btn = $('btn-register');
  btn.disabled = true;
  try {
    // The private key can never be read back out of the browser, so it can't be copied to another phone.
    const keyPair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
    state.keyPair = keyPair;
    const spki = await crypto.subtle.exportKey('spki', keyPair.publicKey);
    const sig = await signWithDeviceKey(`register:${state.reg.challenge}`);
    const r = await api('/api/register/finish', {
      token: state.reg.token,
      deviceKey: b64(spki),
      deviceSignature: b64(sig),
      label: deviceLabel(),
    });
    await kvSet('keyPair', keyPair);
    await kvSet('deviceId', r.deviceId);
    await kvSet('employee', r.employee);
    state.deviceId = r.deviceId;
    state.employee = r.employee;
    state.reg = null;
    showPunch(null);
    message('تم تسجيل هاتفك. افتح التطبيق عند الوصول وعند المغادرة، واضغط «تسجيل الدوام».', 'info');
  } catch (err) {
    if (err instanceof ApiError && (err.code === 'expired' || err.code === 'bad-code')) {
      startRegistration();
      message(err.message);
    } else {
      message(errorText('register', err));
    }
  } finally {
    btn.disabled = false;
  }
});

$('btn-register-back').addEventListener('click', startRegistration);
$('btn-reregister').addEventListener('click', async () => {
  await kvClear();
  state.deviceId = state.keyPair = state.employee = null;
  startRegistration();
});

// ---------------- punching ----------------

// Punch only opens the choice. Nothing is recorded until Check in or Check out is tapped.
$('btn-punch').addEventListener('click', () => {
  $('choose-name').textContent = state.employee?.name || `الموظف ${state.employee?.enrollNo ?? ''}`;
  show('choose');
});
$('btn-cancel').addEventListener('click', () => show('punch'));
$('btn-in').addEventListener('click', () => punch('in'));
$('btn-out').addEventListener('click', () => punch('out'));

async function punch(direction) {
  if (state.busy) return;
  state.busy = true;
  const buttons = [$('btn-in'), $('btn-out'), $('btn-cancel')];
  for (const b of buttons) b.disabled = true;
  hideMessage();
  try {
    const { challenge } = await api('/api/punch/start', { deviceId: state.deviceId });
    const sig = await signWithDeviceKey(`punch:${challenge}:${direction}`);
    const r = await api('/api/punch/finish', { deviceId: state.deviceId, direction, deviceSignature: b64(sig) });
    setNetwork(true);
    showDone(r);
  } catch (err) {
    if (err.code === 'not-registered') show('revoked');
    else {
      if (err.code === 'not-on-lab-network' || err.code === 'offline') setNetwork(false);
      message(errorText('punch', err));
    }
  } finally {
    state.busy = false;
    for (const b of buttons) b.disabled = false;
  }
}

let doneTimer;
function showDone(r) {
  state.serverTime = r.time;
  const what = r.state === 1 ? 'الخروج' : 'الدخول';
  $('done-title').textContent = r.duplicate ? `${what} مسجّل من قبل` : `تم تسجيل ${what}`;
  $('done-time').textContent = r.time.slice(11, 16);
  $('done-note').textContent = r.duplicate ? 'حركتك محفوظة، ولا داعي لتكرارها.' : r.employee.name || '';
  setLastPunch(r);
  show('done');
  navigator.vibrate?.(60);
  clearTimeout(doneTimer);
  doneTimer = setTimeout(backToPunch, 8000);
}
function backToPunch() {
  clearTimeout(doneTimer);
  if (currentView() === 'done') show('punch');
}
$('btn-done').addEventListener('click', backToPunch);

// ---------------- my attendance ----------------

$('btn-history').addEventListener('click', () => {
  show('history');
  historyView($('history'), async (month) => {
    month ??= (await api('/api/info')).serverTime.slice(0, 7);
    try {
      const { challenge } = await api('/api/history/start', { deviceId: state.deviceId });
      const sig = await signWithDeviceKey(`history:${challenge}:${month}`);
      return await api('/api/history', { deviceId: state.deviceId, month, deviceSignature: b64(sig) });
    } catch (err) {
      if (err.code === 'not-registered') show('revoked');
      if (err.code === 'not-on-lab-network' || err.code === 'offline') setNetwork(false);
      throw new Error(errorText('history', err));
    }
  });
});
$('btn-history-back').addEventListener('click', () => show('punch'));

// ---------------- install ----------------

let installPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installPrompt = e;
  $('btn-install').hidden = false;
});
$('btn-install').addEventListener('click', async () => {
  if (!installPrompt) return;
  installPrompt.prompt();
  await installPrompt.userChoice;
  installPrompt = null;
  $('btn-install').hidden = true;
});
$('btn-skip-install').addEventListener('click', () => {
  sessionStorage.setItem('skip-install', '1');
  startRegistration();
});

// ---------------- start ----------------

async function start() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js', { scope: './' }).catch(() => {});
  navigator.storage?.persist?.().catch(() => {});

  if (!window.isSecureContext || !crypto?.subtle) {
    $('unsupported-why').textContent =
      'افتح التطبيق من عنوانه الآمن الذي يبدأ بـ https. وإن كنت قد فعلت، فالمتصفح قديم ويحتاج الهاتف إلى تحديث.';
    return show('unsupported');
  }

  try {
    const info = await api('/api/info');
    $('lab-name').textContent = info.labName;
    document.title = info.labName;
    state.serverTime = info.serverTime;
    setNetwork(info.onLabNetwork);
    clockOffset = localMs(info.serverTime) - Date.now();
  } catch {
    setNetwork(false);
  }

  state.deviceId = (await kvGet('deviceId')) ?? null;
  state.keyPair = (await kvGet('keyPair')) ?? null;
  state.employee = (await kvGet('employee')) ?? null;

  if (state.deviceId && state.keyPair) {
    try {
      const s = await api('/api/device/status', { deviceId: state.deviceId });
      state.serverTime = s.serverTime ?? state.serverTime;
      setNetwork(s.onLabNetwork);
      if (!s.registered) return show('revoked');
      state.employee = s.employee;
      await kvSet('employee', s.employee);
      return showPunch(s.lastPunch);
    } catch (err) {
      showPunch(null);
      return message(err.message);
    }
  }

  // Not registered on this phone yet.
  if (!isStandalone && !sessionStorage.getItem('skip-install')) return showInstall();
  startRegistration();
}

start();
