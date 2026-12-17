// Sets the admin page password.   npm run admin-password
//   --if-missing   do nothing when a password is already set (used by setup.ps1)
// setup.ps1 passes the password in LAB_ADMIN_PASSWORD so it is never typed on screen in clear.
import { createInterface } from 'node:readline/promises';
import { loadConfig } from '../src/config.js';
import { Store } from '../src/store.js';
import { hashPassword } from '../src/web/admin-auth.js';

const { config } = loadConfig('config.json');
const store = new Store(config.database);
if (process.argv.includes('--if-missing') && store.getSetting('admin_password')) {
  store.close();
  console.log('Admin password already set.');
  process.exit(0);
}
if (process.argv.includes('--check')) {
  const set = Boolean(store.getSetting('admin_password'));
  store.close();
  process.exit(set ? 0 : 3);
}

let pw = process.env.LAB_ADMIN_PASSWORD;
if (pw === undefined) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  pw = await rl.question('New admin password (at least 8 characters): ');
  rl.close();
}
if (pw.length < 8) {
  store.close();
  console.error('Too short, nothing changed.');
  process.exit(1);
}
store.setSetting('admin_password', hashPassword(pw));
store.close();
console.log('Admin password saved. Restart is not needed.');
