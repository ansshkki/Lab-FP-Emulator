// Adds and lists punches by hand, until the phone app exists.
//
//   npm run punch -- add 101                       punch now, check-in
//   npm run punch -- add 101 --out --time "2026-12-17 17:05:00"
//   npm run punch -- add 101 --state 2             any state number (0-5)
//   npm run punch -- sample 101 102 103            today: in 08:00, out 16:00 for each
//   npm run punch -- list                          last 50 punches
//   npm run punch -- employee 101 "Name"           set the name (only sent if users.serve is on)
//   npm run punch -- restore                       un-hide punches the program "cleared"
import { loadConfig } from '../src/config.js';
import { Store } from '../src/store.js';
import { nowLocal } from '../src/zk/time.js';

const STATE_NAMES = ['in', 'out', 'break out', 'break in', 'OT in', 'OT out'];
const [cmd, ...rest] = process.argv.slice(2);
const { config } = loadConfig('config.json');
const store = new Store(config.database);
const verify = config.punches?.verifyMode ?? 1;

function opt(name) {
  const i = rest.indexOf(name);
  return i === -1 ? undefined : rest[i + 1];
}

switch (cmd) {
  case 'add': {
    const enrollNo = rest[0];
    if (!enrollNo) throw new Error('usage: add <enrollment number> [--in|--out|--state N] [--time "YYYY-MM-DD HH:MM:SS"]');
    const state = rest.includes('--out') ? 1 : Number(opt('--state') ?? 0);
    const time = opt('--time') ?? nowLocal();
    const id = store.addPunch({ enrollNo, time, state, verify, source: 'manual' });
    console.log(`punch #${id}: ${enrollNo} ${STATE_NAMES[state] ?? state} at ${time}`);
    break;
  }
  case 'sample': {
    const ids = rest.length ? rest : ['101', '102'];
    const day = nowLocal().slice(0, 10);
    for (const enrollNo of ids) {
      store.addPunch({ enrollNo, time: `${day} 08:00:00`, state: 0, verify, source: 'sample' });
      store.addPunch({ enrollNo, time: `${day} 16:00:00`, state: 1, verify, source: 'sample' });
    }
    console.log(`added ${ids.length * 2} sample punches for ${ids.join(', ')} on ${day}`);
    break;
  }
  case 'list': {
    const rows = store.allPunches(50);
    if (!rows.length) console.log('no punches yet');
    for (const r of rows.reverse()) {
      console.log(
        `#${r.id}  ${r.enrollNo.padEnd(6)} ${r.time}  ${(STATE_NAMES[r.state] ?? r.state).padEnd(9)} ` +
          `verify=${r.verify} ${r.source}${r.clearedAt ? `  (cleared by program ${r.clearedAt})` : ''}`,
      );
    }
    break;
  }
  case 'employee': {
    store.ensureEmployee(rest[0], rest[1] ?? '');
    console.log(`employee ${rest[0]} saved`);
    break;
  }
  case 'restore': {
    console.log(`${store.restoreClearedPunches()} punches visible to the program again`);
    break;
  }
  default:
    console.log('commands: add, sample, list, employee, restore  (see the top of scripts/punch.js)');
}
store.close();
