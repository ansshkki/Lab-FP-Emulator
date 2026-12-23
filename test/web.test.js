// End-to-end tests of the employee and admin APIs, with a software key standing in for the phone's
// non-extractable browser key (same P-256 signatures a real browser produces).
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.js';
import { Logger } from '../src/log.js';
import { startWebServer } from '../src/web/server.js';
import { hashPassword } from '../src/web/admin-auth.js';
import { makeNetworkCheck } from '../src/web/net.js';

// ---------- software phone: the non-extractable device key the browser keeps ----------
class SoftPhone {
  constructor() {
    this.device = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  }

  deviceKey() {
    return this.device.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  }

  deviceSign(text) {
    return cryptoSign('sha256', Buffer.from(text), { key: this.device.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64');
  }
}

// ---------- test server ----------
let nextPort = 28080;

async function startTestServer({ allowedNetworks = ['127.0.0.1/32', '::1/128'] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'labweb-'));
  const store = new Store(join(dir, 'att.db'));
  store.setSetting('admin_password', hashPassword('correct horse'));
  const port = nextPort++;
  const origin = `http://localhost:${port}`;
  const config = {
    database: join(dir, 'att.db'),
    punches: { verifyMode: 1 },
    web: { host: '127.0.0.1', port, origin, allowedNetworks, minPunchIntervalMinutes: 5, labName: 'Test Lab' },
  };
  const log = new Logger({ dir: join(dir, 'logs'), console: 'quiet', file: false });
  const server = await startWebServer({ config, store, log });
  const base = `http://127.0.0.1:${port}`;
  let cookie = '';

  async function call(path, body, { admin = false, headers = {} } = {}) {
    const init = body === undefined
      ? { headers: { ...(cookie && { Cookie: cookie }), ...headers } }
      : {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...(admin && { 'X-Requested-With': 'fetch' }), ...(cookie && { Cookie: cookie }), ...headers },
          body: JSON.stringify(body),
        };
    const res = await fetch(base + path, init);
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return { status: res.status, body: await res.json().catch(() => null), headers: res.headers };
  }

  async function login() {
    const r = await call('/api/admin/login', { password: 'correct horse' }, { admin: true });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  }

  async function register(phone, enrollNo) {
    const c = await call('/api/admin/codes', { enrollNo }, { admin: true });
    assert.equal(c.status, 200, JSON.stringify(c.body));
    const s = await call('/api/register/start', { code: c.body.code });
    assert.equal(s.status, 200, JSON.stringify(s.body));
    const f = await call('/api/register/finish', {
      token: s.body.token,
      deviceKey: phone.deviceKey(),
      deviceSignature: phone.deviceSign(`register:${s.body.challenge}`),
      label: 'Test phone',
    });
    return { code: c.body.code, start: s, finish: f };
  }

  async function punch(phone, deviceId, tamper = {}) {
    const direction = tamper.direction ?? 'in';
    const s = await call('/api/punch/start', { deviceId });
    if (s.status !== 200) return s;
    return call('/api/punch/finish', {
      deviceId,
      direction,
      deviceSignature: tamper.deviceSignature ?? phone.deviceSign(`punch:${s.body.challenge}:${tamper.signedDirection ?? direction}`),
    });
  }

  return {
    base, store, origin, call, login, register, punch,
    close: async () => {
      await server.close();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

// ---------- tests ----------

describe('employee flow', () => {
  let t;
  before(async () => {
    t = await startTestServer();
    await t.login();
    const r = await t.call('/api/admin/employees', { text: '101, Ali Hassan\n102\tSara Odeh\n\nbad line' }, { admin: true });
    assert.deepEqual([r.body.saved, r.body.errors], [2, ['bad line']]);
  });
  after(() => t.close());

  test('register a phone with the admin code, then punch with one tap', async () => {
    const phone = new SoftPhone();
    const { finish } = await t.register(phone, '101');
    assert.equal(finish.status, 200, JSON.stringify(finish.body));
    assert.equal(finish.body.employee.name, 'Ali Hassan');
    const deviceId = finish.body.deviceId;

    const status = await t.call('/api/device/status', { deviceId });
    assert.equal(status.body.registered, true);
    assert.equal(status.body.onLabNetwork, true);

    const p = await t.punch(phone, deviceId);
    assert.equal(p.status, 200, JSON.stringify(p.body));
    assert.equal(p.body.duplicate, false);

    // The punch is waiting for the attendance program, as a normal device punch.
    const waiting = t.store.activePunches();
    assert.equal(waiting.length, 1);
    assert.equal(waiting[0].enrollNo, '101');
    assert.equal(waiting[0].verify, 1);

    // A second tap within 5 minutes is not a second punch.
    const again = await t.punch(phone, deviceId);
    assert.equal(again.status, 200);
    assert.equal(again.body.duplicate, true);
    assert.equal(t.store.activePunches().length, 1);

    // (Move the first punch a minute back: two real taps are never in the same second.)
    t.store.db.prepare("UPDATE punches SET punch_time = strftime('%Y-%m-%d %H:%M:%S', punch_time, '-1 minute')").run();
    // Check out right after is a different choice: saved, and sent to the program as a check-out (state 1).
    const out = await t.punch(phone, deviceId, { direction: 'out' });
    assert.deepEqual([out.body.duplicate, out.body.state], [false, 1]);
    assert.deepEqual(t.store.activePunches().map((p) => p.state), [0, 1]);

    // The choice is part of what the phone signs, and an old app without the choice is told to reopen.
    assert.equal((await t.punch(phone, deviceId, { direction: 'in', signedDirection: 'out' })).status, 403);
    assert.equal((await t.punch(phone, deviceId, { direction: 'maybe' })).body.code, 'update-app');
    assert.equal(t.store.activePunches().length, 2);

    // The employee reads their own month, signed by the phone; app punches show before the program has them.
    const month = out.body.time.slice(0, 7);
    const history = async (signer, m = month) => {
      const s = await t.call('/api/history/start', { deviceId });
      return t.call('/api/history', { deviceId, month: m, deviceSignature: signer.deviceSign(`history:${s.body.challenge}:${m}`) });
    };
    const h = await history(phone);
    assert.equal(h.status, 200, JSON.stringify(h.body));
    assert.deepEqual(h.body.days[0].punches.map((p) => [p.kind, p.source]), [['in', 'app'], ['out', 'app']]);
    assert.equal(h.body.updatedAt, null);
    assert.equal((await history(new SoftPhone())).status, 403);
    assert.equal((await history(phone, '2026-13')).status, 400);
    const a = await t.call('/api/admin/history', { enrollNo: '101', month }, { admin: true });
    assert.deepEqual(a.body.days, h.body.days);
    assert.equal((await fetch(`${t.base}/api/admin/history`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: '{}' })).status, 401);
  });

  test('a registration code works once only', async () => {
    const phone = new SoftPhone();
    const { code, finish } = await t.register(phone, '102');
    assert.equal(finish.status, 200);
    const reuse = await t.call('/api/register/start', { code });
    assert.equal(reuse.status, 400);
    assert.equal(reuse.body.code, 'bad-code');
  });

  test('a wrong code is refused', async () => {
    const r = await t.call('/api/register/start', { code: '000001' });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'bad-code');
  });

  test('registration needs a signature from the new key', async () => {
    const phone = new SoftPhone();
    const c = await t.call('/api/admin/codes', { enrollNo: '101' }, { admin: true });
    const s = await t.call('/api/register/start', { code: c.body.code });
    const f = await t.call('/api/register/finish', {
      token: s.body.token,
      deviceKey: phone.deviceKey(),
      deviceSignature: new SoftPhone().deviceSign(`register:${s.body.challenge}`),
    });
    assert.equal(f.status, 400);
    assert.equal(f.body.code, 'bad-device-key');
  });
});

describe('cheating attempts', () => {
  let t, phone, deviceId;
  before(async () => {
    t = await startTestServer();
    await t.login();
    await t.call('/api/admin/employees', { text: '201, Owner\n202, Friend' }, { admin: true });
    phone = new SoftPhone();
    deviceId = (await t.register(phone, '201')).finish.body.deviceId;
  });
  after(() => t.close());

  test("a friend's phone with the stolen device id but its own keys is refused", async () => {
    const friend = new SoftPhone();
    const r = await t.punch(friend, deviceId);
    assert.equal(r.status, 403);
    assert.equal(t.store.activePunches().length, 0);
  });

  test('a signature over an old challenge is refused', async () => {
    const s1 = await t.call('/api/punch/start', { deviceId });
    const s2 = await t.call('/api/punch/start', { deviceId }); // replaces the first challenge
    assert.equal(s2.status, 200);
    const r = await t.call('/api/punch/finish', { deviceId, direction: 'in', deviceSignature: phone.deviceSign(`punch:${s1.body.challenge}:in`) });
    assert.equal(r.status, 403);
    assert.equal(r.body.code, 'bad-device');
  });

  test('a recorded punch cannot be replayed', async () => {
    const s = await t.call('/api/punch/start', { deviceId });
    const body = { deviceId, direction: 'in', deviceSignature: phone.deviceSign(`punch:${s.body.challenge}:in`) };
    const first = await t.call('/api/punch/finish', body);
    assert.equal(first.status, 200, JSON.stringify(first.body));
    const replay = await t.call('/api/punch/finish', body);
    assert.equal(replay.status, 400);
    assert.equal(replay.body.code, 'expired');
  });

  test('registering a new phone switches off the old one', async () => {
    const newPhone = new SoftPhone();
    const { finish } = await t.register(newPhone, '201');
    assert.equal(finish.status, 200);
    const old = await t.call('/api/punch/start', { deviceId });
    assert.equal(old.status, 404);
    assert.equal(old.body.code, 'not-registered');
  });
});

describe('lab network only', () => {
  let t;
  before(async () => {
    t = await startTestServer({ allowedNetworks: ['10.99.0.0/16'] }); // the test client (127.0.0.1) is "outside"
  });
  after(() => t.close());

  test('registration, punching and the admin page are refused off the lab network', async () => {
    const reg = await t.call('/api/register/start', { code: '123456' });
    assert.equal(reg.status, 403);
    assert.equal(reg.body.code, 'not-on-lab-network');
    const login = await t.call('/api/admin/login', { password: 'correct horse' }, { admin: true });
    assert.equal(login.status, 403);
    const page = await fetch(`http://127.0.0.1:${new URL(t.origin).port}/admin/`);
    assert.equal(page.status, 403);
    const info = await t.call('/api/info');
    assert.equal(info.body.onLabNetwork, false);
  });
});

describe('admin page protection', () => {
  let t;
  before(async () => {
    t = await startTestServer();
  });
  after(() => t.close());

  test('needs login, the fetch header, and limits wrong passwords', async () => {
    assert.equal((await t.call('/api/admin/overview')).status, 401);
    const noHeader = await t.call('/api/admin/login', { password: 'correct horse' });
    assert.equal(noHeader.status, 400);
    for (let i = 0; i < 5; i++) assert.equal((await t.call('/api/admin/login', { password: 'nope' }, { admin: true })).status, 401);
    assert.equal((await t.call('/api/admin/login', { password: 'correct horse' }, { admin: true })).status, 429);
  });

  test('pages are served with security headers', async () => {
    const res = await fetch(`http://127.0.0.1:${new URL(t.origin).port}/app/`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-security-policy'), /default-src 'self'/);
    const traversal = await fetch(`http://127.0.0.1:${new URL(t.origin).port}/app/..%2f..%2fconfig.json`);
    assert.equal(traversal.status, 404);
  });
});

test('an older database keeps its registered phones after the passkey columns are dropped', () => {
  const dir = mkdtempSync(join(tmpdir(), 'labmig-'));
  const file = join(dir, 'old.db');
  new Store(file).close(); // create the current tables, then turn devices back into the old shape
  const raw = new DatabaseSync(file);
  raw.exec(`
    INSERT INTO employees (enroll_no, uid, name, created_at) VALUES ('401', 1, 'Old Phone', '2026-12-17 10:00:00');
    DROP TABLE devices;
    CREATE TABLE devices (id TEXT PRIMARY KEY, enroll_no TEXT NOT NULL, label TEXT NOT NULL DEFAULT '', device_key TEXT NOT NULL,
      cred_id TEXT NOT NULL, cred_key BLOB NOT NULL, cred_counter INTEGER NOT NULL DEFAULT 0, transports TEXT NOT NULL DEFAULT '[]',
      backed_up INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, last_used_at TEXT, revoked_at TEXT, revoked_why TEXT);
    INSERT INTO devices (id, enroll_no, device_key, cred_id, cred_key, created_at) VALUES ('dev-1', '401', 'KEY', 'cred', x'00', '2026-12-17 10:00:00');
    CREATE TABLE rejected (id INTEGER PRIMARY KEY, time TEXT, kind TEXT, reason TEXT);
  `);
  raw.close();
  const store = new Store(file);
  assert.deepEqual({ ...store.activeDevice('dev-1') }, { id: 'dev-1', enrollNo: '401', deviceKey: 'KEY', name: 'Old Phone' });
  const tables = store.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name);
  assert.ok(!tables.includes('rejected'));
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

test('network check', () => {
  const lab = makeNetworkCheck(['192.168.5.0/24', '::1/128']);
  assert.ok(lab('192.168.5.77'));
  assert.ok(lab('::ffff:192.168.5.1'));
  assert.ok(lab('::1'));
  assert.ok(!lab('192.168.6.1'));
  assert.ok(!lab('10.0.0.1'));
});
