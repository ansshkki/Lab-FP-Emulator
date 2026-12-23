import { readFileSync, existsSync } from 'node:fs';

export const DEFAULT_CONFIG = {
  device: {
    profile: 'tft',
    commKey: 0,
    serialNumber: 'ZKB0000000001',
    deviceName: 'Mobile Attendance',
    machineNumber: 2,
    overrides: {},
  },
  listen: { host: '0.0.0.0', port: 4370, udp: true, tcp: true },
  users: { serve: false },
  punches: { verifyMode: 1 },
  protocol: { unknownCommands: 'ack', unknownOptions: 'empty' },
  log: { dir: 'logs', console: 'info', hexBytes: 512 },
  database: 'data/attendance.db',
  // The attendance program's own database (.mdb), read every 10 minutes for the history screen. Never written to.
  attendanceDb: {
    path: null,
    // Leave types that mean "the admin approved this day" (forgotten punch), not a day off.
    correctionLeaveTypes: ['OK'],
  },
  web: {
    enabled: true,
    host: '0.0.0.0',
    port: 8080,
    // The address phones open. Passkeys only work on https:// with a real name, or on http://localhost.
    origin: 'http://localhost:8080',
    tls: null, // { "cert": "certs/fullchain.pem", "key": "certs/privkey.pem" }
    // Punches and registrations are accepted only from these networks. Add the lab Wi-Fi, e.g. "192.168.5.0/24".
    allowedNetworks: ['127.0.0.1/32', '::1/128'],
    adminNetworks: null, // null = same as allowedNetworks
    minPunchIntervalMinutes: 5,
    labName: 'مخبر الخطيب',
  },
};

function merge(base, extra) {
  const out = { ...base };
  for (const [k, v] of Object.entries(extra ?? {})) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' ? merge(base[k], v) : v;
  }
  return out;
}

export function loadConfig(path = 'config.json') {
  if (!existsSync(path)) return { config: DEFAULT_CONFIG, path: null };
  const raw = JSON.parse(readFileSync(path, 'utf8'));
  return { config: merge(DEFAULT_CONFIG, raw), path };
}
