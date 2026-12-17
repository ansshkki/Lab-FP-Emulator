// Starts the emulated terminal.  Usage: node src/index.js [--config config.json]
import { networkInterfaces } from 'node:os';
import { loadConfig } from './config.js';
import { resolveProfile } from './zk/profiles.js';
import { Store } from './store.js';
import { Logger } from './log.js';
import { Device } from './zk/device.js';
import { startServer } from './zk/server.js';
import { startWebServer } from './web/server.js';

const args = process.argv.slice(2);
const configPath = args.includes('--config') ? args[args.indexOf('--config') + 1] : 'config.json';

const { config, path } = loadConfig(configPath);
const profile = resolveProfile(config.device);
const log = new Logger(config.log);
const store = new Store(config.database);
const device = new Device({ profile, config, store, log });

try {
  await startServer({ device, log, ...config.listen });
} catch (err) {
  if (err.code === 'EADDRINUSE') {
    console.error(`Port ${config.listen.port} is already in use. Is another copy running?`);
    process.exit(1);
  }
  throw err;
}

let webInfo = 'off';
if (config.web?.enabled) {
  try {
    const w = await startWebServer({ config, store, log });
    webInfo = `${w.origin}/app/  (admin: ${w.origin}/admin/), port ${w.port}, punches only from ${config.web.allowedNetworks.join(', ')}`;
    if (!store.getSetting('admin_password')) webInfo += '\n               no admin password yet: run  npm run admin-password';
  } catch (err) {
    if (err.code === 'EADDRINUSE') {
      console.error(`Web port ${config.web.port} is already in use.`);
      process.exit(1);
    }
    throw err;
  }
}

const ips = Object.values(networkInterfaces()).flat().filter((i) => i && i.family === 'IPv4' && !i.internal).map((i) => i.address);
console.log(`
ZK attendance bridge is running
  config:      ${path ?? '(defaults, no config.json found)'}
  profile:     ${profile.name} - ${profile.description}
  firmware:    ${profile.firmware}
  serial:      ${profile.options['~SerialNumber']}
  comm key:    ${config.device.commKey ? 'set' : '0 (none)'}
  listening:   ${[config.listen.udp && 'UDP', config.listen.tcp && 'TCP'].filter(Boolean).join(' + ')} port ${config.listen.port}
  this PC:     ${ips.join(', ') || '(no network address found)'}
  punches:     ${store.activePunches().length} waiting for download
  users:       ${config.users.serve ? 'served to the attendance program' : 'not served (empty user list)'}
  log file:    ${config.log.dir}/protocol-<date>.log
  web app:     ${webInfo}
`);

process.on('SIGINT', () => {
  console.log('stopping');
  store.close();
  process.exit(0);
});
