// Web server for the employee app (/app/) and the admin page (/admin/).
//
// Who can punch: only a phone registered in person with the admin (one-time code). The phone proves itself on
// every punch with a non-extractable browser key created at registration, which signs a one-time challenge
// from the server. Punches are accepted only from the lab network, and the punch time is the server's clock.
import http from 'node:http';
import https from 'node:https';
import { readFileSync, existsSync, statSync, createReadStream } from 'node:fs';
import { extname, resolve, sep } from 'node:path';
import { randomUUID, randomInt, randomBytes, verify as cryptoVerify, createPublicKey } from 'node:crypto';
import { startAutoRenew } from './acme.js';
import { makeNetworkCheck, normalizeIp } from './net.js';
import { AdminSessions, FailureLimiter, verifyPassword } from './admin-auth.js';
import { HistorySource, historyFiles, monthHistory } from '../history.js';
import { nowLocal, parseLocal } from '../zk/time.js';

const PUBLIC_DIR = resolve(import.meta.dirname, '../../public');
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.crt': 'application/x-x509-ca-cert', // test certificate download for phones
};
const SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; " +
    "manifest-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
};

const REG_CODE_TTL_MS = 15 * 60 * 1000;
const REG_SESSION_MS = 5 * 60 * 1000;
const PUNCH_CHALLENGE_MS = 150 * 1000;

class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function localToDate(s) {
  const p = parseLocal(s);
  return new Date(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
}

// The browser key signs "<purpose>:<challenge>" (ECDSA P-256, SHA-256, raw r||s signature).
function verifyDeviceSignature(spkiB64, message, sigB64) {
  try {
    const key = createPublicKey({ key: Buffer.from(String(spkiB64), 'base64'), format: 'der', type: 'spki' });
    if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') return false;
    return cryptoVerify('sha256', Buffer.from(message), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(String(sigB64), 'base64'));
  } catch {
    return false;
  }
}

function readJson(req, limit = 100 * 1024) {
  return new Promise((resolveBody, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new HttpError(413, 'too-large', 'request too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolveBody({});
      try {
        resolveBody(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new HttpError(400, 'bad-json', 'invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function cookies(req) {
  return Object.fromEntries(
    (req.headers.cookie ?? '')
      .split(';')
      .map((c) => c.trim().split('='))
      .filter(([k]) => k)
      .map(([k, ...v]) => [k, decodeURIComponent(v.join('='))]),
  );
}

export async function startWebServer({ config, store, log }) {
  const web = config.web;
  const expectedOrigin = web.origin.replace(/\/$/, '');
  const secure = expectedOrigin.startsWith('https:');
  const onLab = makeNetworkCheck(web.allowedNetworks);
  const adminAllowed = makeNetworkCheck(web.adminNetworks ?? web.allowedNetworks);
  const minGapMs = (web.minPunchIntervalMinutes ?? 5) * 60 * 1000;
  const verifyMode = config.punches?.verifyMode ?? 1;
  const labName = web.labName ?? 'مخبر الخطيب';

  const admin = new AdminSessions();
  const loginLimiter = new FailureLimiter(5, 15 * 60 * 1000);
  const codeLimiter = new FailureLimiter(10, 15 * 60 * 1000);
  const clientErrorLimiter = new FailureLimiter(30, 10 * 60 * 1000);
  const regPending = new Map(); // token -> { code, enrollNo, deviceId, challenge, expires }
  const challenges = new Map(); // "<purpose>:<deviceId>" -> { challenge, expires }
  const history = new HistorySource(historyFiles(config.database ?? 'data/attendance.db'), log);
  const corrections = new Set((config.attendanceDb?.correctionLeaveTypes ?? ['OK']).map((n) => String(n).trim().toLowerCase()));

  const newChallenge = () => randomBytes(32).toString('base64url');

  function reject(kind, ip, reason, extra = {}) {
    log.info(`web ${kind} refused from ${ip}: ${reason}${extra.enrollNo ? ` (employee ${extra.enrollNo})` : ''}`);
  }

  function requireLab(ip, kind, extra) {
    if (!onLab(ip)) {
      reject(kind, ip, 'not on the lab network', extra);
      throw new HttpError(403, 'not-on-lab-network', 'اتصل بشبكة واي فاي المخبر للمتابعة.');
    }
  }

  function requireDevice(deviceId) {
    const device = deviceId ? store.activeDevice(deviceId) : null;
    if (!device) throw new HttpError(404, 'not-registered', 'هذا الهاتف غير مسجّل. اطلب رمز تسجيل من المسؤول.');
    return device;
  }

  function startChallenge(purpose, device) {
    const challenge = newChallenge();
    challenges.set(`${purpose}:${device.id}`, { challenge, expires: Date.now() + PUNCH_CHALLENGE_MS });
    return { challenge, validForMs: PUNCH_CHALLENGE_MS };
  }

  // The phone must have signed "<purpose>:<challenge>:<detail>" with its own key. A challenge works once.
  function checkSignature({ purpose, detail, device, signature, ip }) {
    const key = `${purpose}:${device.id}`;
    const ch = challenges.get(key);
    challenges.delete(key);
    if (!ch || ch.expires < Date.now()) throw new HttpError(400, 'expired', 'حاول مرة أخرى.');
    if (!verifyDeviceSignature(device.deviceKey, `${purpose}:${ch.challenge}:${detail}`, signature)) {
      reject(purpose, ip, 'device key signature does not match this phone', { enrollNo: device.enrollNo });
      throw new HttpError(403, 'bad-device', 'تعذّر التحقق من هذا الهاتف. اطلب من المسؤول تسجيله من جديد.');
    }
  }

  function historyOf(emp, month) {
    if (!/^20\d\d-(0[1-9]|1[0-2])$/.test(month)) throw new HttpError(400, 'bad-month', 'شهر غير معروف.');
    const db = history.current();
    return {
      employee: { enrollNo: emp.enrollNo, name: emp.name },
      ...monthHistory({ db, enrollNo: emp.enrollNo, month, appPunches: store.phonePunches(emp.enrollNo), corrections }),
      updatedAt: history.readAt,
    };
  }

  // ---------------- employee API ----------------

  const employeeRoutes = {
    'GET /api/info': async ({ ip }) => ({ labName, onLabNetwork: onLab(ip), serverTime: nowLocal() }),

    'POST /api/register/start': async ({ ip, body }) => {
      requireLab(ip, 'register');
      if (codeLimiter.blocked(ip)) throw new HttpError(429, 'too-many-tries', 'محاولات خاطئة كثيرة. انتظر 15 دقيقة.');
      const code = String(body.code ?? '').replace(/\D/g, '');
      const row = code.length === 6 ? store.validRegCode(code) : null;
      if (!row) {
        codeLimiter.fail(ip);
        reject('register', ip, 'wrong or expired code');
        throw new HttpError(400, 'bad-code', 'الرمز خاطئ أو انتهت صلاحيته. اطلب رمزاً جديداً من المسؤول.');
      }
      const emp = store.employee(row.enrollNo);
      const token = randomUUID();
      const challenge = newChallenge();
      regPending.set(token, { code, enrollNo: emp.enrollNo, deviceId: randomUUID(), challenge, expires: Date.now() + REG_SESSION_MS });
      return { token, challenge, employee: { enrollNo: emp.enrollNo, name: emp.name } };
    },

    'POST /api/register/finish': async ({ ip, body }) => {
      requireLab(ip, 'register');
      const p = regPending.get(String(body.token ?? ''));
      regPending.delete(String(body.token ?? ''));
      if (!p || p.expires < Date.now()) throw new HttpError(400, 'expired', 'انتهت مهلة التسجيل. أدخل الرمز من جديد.');
      if (!verifyDeviceSignature(body.deviceKey, `register:${p.challenge}`, body.deviceSignature)) {
        reject('register', ip, 'bad device key', { enrollNo: p.enrollNo });
        throw new HttpError(400, 'bad-device-key', 'تعذّر على هذا المتصفح إنشاء مفتاح آمن.');
      }
      try {
        store.registerDevice({
          code: p.code,
          id: p.deviceId,
          enrollNo: p.enrollNo,
          label: String(body.label ?? '').slice(0, 80),
          deviceKey: String(body.deviceKey),
        });
      } catch (err) {
        throw new HttpError(400, 'expired', 'الرمز مستخدم أو انتهت صلاحيته. اطلب رمزاً جديداً من المسؤول.');
      }
      log.info(`web phone registered for employee ${p.enrollNo} (${String(body.label ?? '').slice(0, 40)})`);
      const emp = store.employee(p.enrollNo);
      return { deviceId: p.deviceId, employee: { enrollNo: emp.enrollNo, name: emp.name } };
    },

    // The phone reports unexpected errors, so they show in the server window.
    'POST /api/client-error': async ({ ip, body }) => {
      if (clientErrorLimiter.blocked(ip)) return { ok: true };
      clientErrorLimiter.fail(ip);
      const clip = (v, n) => String(v ?? '').replace(/[\r\n]+/g, ' ').slice(0, n);
      log.warn(`phone error from ${ip} during ${clip(body.step, 20)}: ${clip(body.name, 40)}: ${clip(body.message, 300)} | ${clip(body.ua, 160)}`);
      return { ok: true };
    },

    'POST /api/device/status': async ({ ip, body }) => {
      const device = body.deviceId ? store.activeDevice(String(body.deviceId)) : null;
      if (!device) return { registered: false, onLabNetwork: onLab(ip) };
      return {
        registered: true,
        employee: { enrollNo: device.enrollNo, name: device.name },
        lastPunch: store.lastPunch(device.enrollNo),
        onLabNetwork: onLab(ip),
        serverTime: nowLocal(),
      };
    },

    'POST /api/punch/start': async ({ ip, body }) => {
      const device = requireDevice(String(body.deviceId ?? ''));
      requireLab(ip, 'punch', { enrollNo: device.enrollNo, deviceId: device.id });
      return startChallenge('punch', device);
    },

    'POST /api/punch/finish': async ({ ip, body }) => {
      const device = requireDevice(String(body.deviceId ?? ''));
      requireLab(ip, 'punch', { enrollNo: device.enrollNo });
      const direction = body.direction;
      if (direction !== 'in' && direction !== 'out') throw new HttpError(400, 'update-app', 'تم تحديث التطبيق. أغلقه وافتحه من جديد، ثم سجّل دوامك.');
      checkSignature({ purpose: 'punch', detail: direction, device, signature: body.deviceSignature, ip });
      store.deviceUsed(device.id);

      const state = direction === 'out' ? 1 : 0;
      const employee = { enrollNo: device.enrollNo, name: device.name };
      // The same choice again within a few minutes is a repeated tap. The other choice is a correction, so it is saved.
      const last = store.lastPunch(device.enrollNo);
      if (last && last.state === state && Date.now() - localToDate(last.time).getTime() < minGapMs) {
        return { ok: true, duplicate: true, time: last.time, state, employee };
      }
      const punch = store.addPhonePunch({ enrollNo: device.enrollNo, deviceId: device.id, verify: verifyMode, state });
      log.info(`web check-${direction}: employee ${device.enrollNo} ${device.name} at ${punch.time}`);
      return { ok: true, duplicate: false, time: punch.time, state, employee };
    },

    'POST /api/history/start': async ({ ip, body }) => {
      const device = requireDevice(String(body.deviceId ?? ''));
      requireLab(ip, 'history', { enrollNo: device.enrollNo });
      return startChallenge('history', device);
    },

    // One month of the phone owner's own attendance. Signed like a punch, so nobody can read someone else's.
    'POST /api/history': async ({ ip, body }) => {
      const device = requireDevice(String(body.deviceId ?? ''));
      requireLab(ip, 'history', { enrollNo: device.enrollNo });
      const month = String(body.month ?? '');
      checkSignature({ purpose: 'history', detail: month, device, signature: body.deviceSignature, ip });
      return historyOf(device, month);
    },
  };

  // ---------------- admin API ----------------

  const adminRoutes = {
    'POST /api/admin/login': async ({ ip, body, res }) => {
      if (loginLimiter.blocked(ip)) throw new HttpError(429, 'too-many-tries', 'محاولات خاطئة كثيرة. انتظر 15 دقيقة.');
      const stored = store.getSetting('admin_password');
      if (!stored) throw new HttpError(503, 'no-admin-password', 'لم تُحدَّد كلمة مرور المسؤول بعد. شغّل الأمر: npm run admin-password');
      if (!verifyPassword(String(body.password ?? ''), stored)) {
        loginLimiter.fail(ip);
        throw new HttpError(401, 'bad-password', 'كلمة المرور خاطئة.');
      }
      const token = admin.create();
      res.setHeader('Set-Cookie', `lab_admin=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200${secure ? '; Secure' : ''}`);
      return { ok: true };
    },

    'POST /api/admin/logout': async ({ req, res }) => {
      admin.end(cookies(req).lab_admin);
      res.setHeader('Set-Cookie', `lab_admin=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure ? '; Secure' : ''}`);
      return { ok: true };
    },

    'GET /api/admin/overview': async () => ({
      labName,
      employees: store.employeeOverview(),
      codes: store.activeRegCodes(),
      allowedNetworks: web.allowedNetworks,
      minPunchIntervalMinutes: web.minPunchIntervalMinutes ?? 5,
      historySync: history.status(),
    }),

    // Body: { text: "101, Name\n102, Other name" }  (comma, tab or space between number and name)
    'POST /api/admin/employees': async ({ body }) => {
      let saved = 0;
      const errors = [];
      for (const line of String(body.text ?? '').split(/\r?\n/)) {
        if (!line.trim()) continue;
        const m = /^\s*(\d{1,24})\s*(?:[,;\t]\s*|\s+|$)(.*)$/.exec(line);
        if (!m) {
          errors.push(line.trim());
          continue;
        }
        const name = m[2].trim();
        store.ensureEmployee(m[1], name || undefined);
        saved++;
      }
      return { saved, errors };
    },

    'POST /api/admin/codes': async ({ body }) => {
      const emp = store.employee(String(body.enrollNo ?? ''));
      if (!emp) throw new HttpError(404, 'no-employee', 'الموظف غير موجود.');
      let code;
      do code = String(randomInt(0, 1_000_000)).padStart(6, '0');
      while (store.regCodeExists(code));
      const r = store.createRegCode(emp.enrollNo, REG_CODE_TTL_MS, code);
      log.info(`web registration code created for employee ${emp.enrollNo}`);
      return { ...r, enrollNo: emp.enrollNo, name: emp.name };
    },

    'POST /api/admin/devices/revoke': async ({ body }) => {
      const ok = store.revokeDevice(String(body.deviceId ?? ''), 'revoked by admin');
      if (!ok) throw new HttpError(404, 'no-device', 'هذا الهاتف غير مفعّل.');
      log.info(`web phone ${body.deviceId} revoked by admin`);
      return { ok };
    },

    'POST /api/admin/history': async ({ body }) => {
      const emp = store.employee(String(body.enrollNo ?? ''));
      if (!emp) throw new HttpError(404, 'no-employee', 'الموظف غير موجود.');
      return historyOf(emp, String(body.month ?? ''));
    },

    'GET /api/admin/punches': async () => ({ punches: store.recentPunches(300) }),
  };

  // ---------------- static files ----------------

  function serveStatic(req, res, pathname) {
    if (pathname === '/' || pathname === '') {
      res.writeHead(302, { Location: '/app/' });
      return res.end();
    }
    if (pathname === '/app' || pathname === '/admin') {
      res.writeHead(302, { Location: pathname + '/' });
      return res.end();
    }
    let rel = decodeURIComponent(pathname);
    if (rel.endsWith('/')) rel += 'index.html';
    const file = resolve(PUBLIC_DIR, '.' + rel);
    if (!file.startsWith(PUBLIC_DIR + sep) || !existsSync(file) || !statSync(file).isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', ...SECURITY_HEADERS });
      return res.end('Not found');
    }
    const headers = {
      'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream',
      'Cache-Control': 'no-cache',
      ...SECURITY_HEADERS,
    };
    if (file.endsWith(`${sep}sw.js`)) headers['Service-Worker-Allowed'] = '/app/';
    res.writeHead(200, headers);
    if (req.method === 'HEAD') return res.end();
    createReadStream(file).pipe(res);
  }

  // ---------------- dispatcher ----------------

  async function handle(req, res) {
    const url = new URL(req.url, 'http://x');
    const ip = normalizeIp(req.socket.remoteAddress);
    const key = `${req.method} ${url.pathname}`;
    const isApi = url.pathname.startsWith('/api/');

    if (!isApi) {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, SECURITY_HEADERS);
        return res.end();
      }
      if (url.pathname.startsWith('/admin') && !adminAllowed(ip)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8', ...SECURITY_HEADERS });
        return res.end('صفحة المسؤول متاحة على شبكة المخبر فقط.');
      }
      return serveStatic(req, res, url.pathname);
    }

    const send = (status, obj) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...SECURITY_HEADERS });
      res.end(JSON.stringify(obj));
    };

    try {
      let route = employeeRoutes[key];
      if (!route && url.pathname.startsWith('/api/admin/')) {
        route = adminRoutes[key];
        if (route) {
          if (!adminAllowed(ip)) throw new HttpError(403, 'not-on-lab-network', 'صفحة المسؤول متاحة على شبكة المخبر فقط.');
          if (req.method !== 'GET' && req.headers['x-requested-with'] !== 'fetch') throw new HttpError(400, 'bad-request', 'missing header');
          if (key !== 'POST /api/admin/login' && !admin.valid(cookies(req).lab_admin)) throw new HttpError(401, 'login-required', 'سجّل الدخول أولاً.');
        }
      }
      if (!route) throw new HttpError(404, 'not-found', 'Unknown API');
      if (req.method !== 'GET' && !String(req.headers['content-type'] ?? '').startsWith('application/json')) {
        throw new HttpError(415, 'bad-request', 'JSON expected');
      }
      const body = req.method === 'GET' ? {} : await readJson(req);
      send(200, await route({ req, res, ip, url, body }));
    } catch (err) {
      if (err instanceof HttpError) return send(err.status, { error: err.message, code: err.code });
      log.warn(`web ${key}: ${err.stack}`);
      send(500, { error: 'خطأ في السيرفر. حاول مرة أخرى.', code: 'server-error' });
    }
  }

  const server = web.tls
    ? https.createServer(
        web.tls.pfx
          ? { pfx: readFileSync(web.tls.pfx), passphrase: web.tls.passphrase ?? '' }
          : { cert: readFileSync(web.tls.cert), key: readFileSync(web.tls.key) },
        handle,
      )
    : http.createServer(handle);

  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(web.port, web.host, () => {
      server.off('error', rejectListen);
      resolveListen();
    });
  });

  // A Let's Encrypt certificate (setup.ps1 -Domain) renews itself and keeps the domain pointed at this PC.
  const stopRenew = web.tls && web.acme?.domain ? startAutoRenew({ web, server, log }) : () => {};

  // Forget expired challenges now and then.
  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [k, v] of regPending) if (v.expires < now) regPending.delete(k);
    for (const [k, v] of challenges) if (v.expires < now) challenges.delete(k);
  }, 60 * 1000);
  sweep.unref();

  return {
    port: server.address().port,
    origin: expectedOrigin,
    close: () => new Promise((r) => {
      clearInterval(sweep);
      stopRenew();
      server.closeAllConnections?.();
      server.close(r);
    }),
  };
}
