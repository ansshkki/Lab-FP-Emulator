// Writes the web settings chosen by setup.ps1 into config.json, keeping every other setting.
//   node scripts/setup-config.js --ip 192.168.1.10 --port 443 --network 192.168.1.0/24 --pfx certs/lab-server.pfx
//   node scripts/setup-config.js --ip 192.168.1.10 --port 443 --network 192.168.1.0/24 --domain attendance.example.com
//   node scripts/setup-config.js --mdb "\\server\Share\ATTBACKUP.MDB"      (only sets the attendance database)
// Secrets come in environment variables: LAB_PFX_PASSPHRASE, LAB_CF_TOKEN.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { certPaths } from '../src/web/acme.js';

const { values: a } = parseArgs({
  options: { ip: { type: 'string' }, port: { type: 'string' }, network: { type: 'string' }, pfx: { type: 'string' }, domain: { type: 'string' }, mdb: { type: 'string' }, show: { type: 'string' } },
});

const file = 'config.json';
const config = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8').replace(/^﻿/, '')) : {};

// --show domain: prints the domain from an earlier setup (empty if none), for setup.ps1.
if (a.show === 'domain') {
  console.log(config.web?.acme?.domain ?? '');
  process.exit(0);
}
if (a.show === 'has-token') {
  console.log(config.web?.acme?.cloudflareToken ? 'yes' : 'no');
  process.exit(0);
}

if (a.mdb) {
  config.attendanceDb = { ...config.attendanceDb, path: a.mdb };
  writeFileSync(file, JSON.stringify(config, null, 2) + '\n');
  process.exit(0);
}

const port = Number(a.port);
if (!a.ip || !port || !a.network || !(a.pfx || a.domain)) {
  console.error('usage: see the top of scripts/setup-config.js');
  process.exit(1);
}
const web = config.web ?? {};
const host = a.domain ?? a.ip;
let tls, acme;
if (a.domain) {
  const p = certPaths(a.domain);
  tls = { cert: p.cert, key: p.key };
  const keepToken = web.acme?.domain === a.domain ? web.acme.cloudflareToken : undefined;
  acme = { domain: a.domain, cloudflareToken: process.env.LAB_CF_TOKEN || keepToken || '', updateARecord: true };
} else {
  tls = { pfx: a.pfx, passphrase: process.env.LAB_PFX_PASSPHRASE ?? '' };
  acme = undefined;
}
config.web = {
  ...web,
  enabled: true,
  host: '0.0.0.0',
  port,
  origin: port === 443 ? `https://${host}` : `https://${host}:${port}`,
  tls,
  acme,
  allowedNetworks: [a.network, '127.0.0.1/32', '::1/128'],
  adminNetworks: web.adminNetworks ?? null,
  minPunchIntervalMinutes: web.minPunchIntervalMinutes ?? 5,
  // 'Lab Attendance' was the default before the app got the lab's own name.
  labName: web.labName && web.labName !== 'Lab Attendance' ? web.labName : 'مخبر الخطيب',
};
config.database ??= 'data/attendance.db';
writeFileSync(file, JSON.stringify(config, null, 2) + '\n');
console.log(`   App: ${config.web.origin}/app/   phones allowed from ${a.network}`);
