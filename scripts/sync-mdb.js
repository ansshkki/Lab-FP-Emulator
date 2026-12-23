// Copies the attendance history from the attendance program's database into data/history.json.
//   node scripts/sync-mdb.js            (path from config.json -> attendanceDb.path)
// The scheduled task "Lab Attendance Sync" runs it every 10 minutes. The program's database is only read.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { loadConfig } from '../src/config.js';
import { historyFiles } from '../src/history.js';
import { nowLocal } from '../src/zk/time.js';

process.chdir(resolve(import.meta.dirname, '..'));
const { config } = loadConfig('config.json');
const mdb = config.attendanceDb?.path;
const files = historyFiles(config.database);
mkdirSync(dirname(files.data), { recursive: true });

// Replaces a file in one step, so the server never sees half of it.
function replaceFile(file, text) {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, text);
  for (let i = 0; ; i++) {
    try {
      return renameSync(tmp, file);
    } catch (err) {
      if (i === 20) {
        rmSync(tmp, { force: true });
        throw err;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100); // the server is reading it right now
    }
  }
}

function parseExport(text) {
  const tables = {};
  let rows, cols;
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('#')) {
      const [name, ...c] = line.slice(1).split('\t');
      rows = tables[name] = [];
      cols = c;
    } else if (line) {
      const cells = line.split('\t');
      rows.push(Object.fromEntries(cols.map((c, i) => {
        const v = cells[i] ?? '';
        return [c, v === '' ? null : v[0] === 'n' ? Number(v.slice(1)) : v.slice(1)];
      })));
    }
  }
  return tables;
}

function readDatabase() {
  if (!mdb) throw new Error('No attendance database is set. Run Setup again and enter its path.');
  const work = mkdtempSync(join(tmpdir(), 'lab-history-'));
  try {
    const out = join(work, 'export.txt');
    const root = process.env.SystemRoot ?? 'C:\\Windows';
    // 64-bit first; the attendance program often brings only the 32-bit Access driver.
    const shells = ['System32', 'SysWOW64'].map((d) => join(root, d, 'WindowsPowerShell\\v1.0\\powershell.exe')).filter(existsSync);
    let r;
    for (const shell of shells) {
      r = spawnSync(shell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', resolve('scripts/export-mdb.ps1'), '-Mdb', mdb, '-Out', out],
        { encoding: 'utf8', windowsHide: true, timeout: 5 * 60 * 1000 });
      if (r.status !== 3) break;
    }
    if (r?.error) throw r.error;
    if (r?.status === 3) throw new Error('No Access database driver on this PC. Install "Microsoft Access Database Engine".');
    if (r?.status !== 0) throw new Error((r?.stdout || r?.stderr || 'could not read the database').trim().slice(0, 500));
    return parseExport(readFileSync(out, 'utf8'));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

try {
  const tables = readDatabase();
  replaceFile(files.data, JSON.stringify({ readAt: nowLocal(), tables }));
  replaceFile(files.status, JSON.stringify({ ok: true, at: nowLocal() }));
  console.log(`${nowLocal()} attendance history updated: ${tables.CHECKINOUT.length} punches, ${tables.USERINFO.length} employees`);
} catch (err) {
  console.error(`${nowLocal()} attendance history NOT updated: ${err.message}`);
  replaceFile(files.status, JSON.stringify({ ok: false, at: nowLocal(), error: err.message }));
  process.exitCode = 1;
}
