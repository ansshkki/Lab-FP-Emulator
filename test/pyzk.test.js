// End-to-end: start the emulator, then let pyzk (written by other people, used with real
// terminals) connect over TCP and UDP and download everything.
// Needs Python with pyzk. Set PYZK_PYTHON to that python.exe; otherwise these tests are skipped.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveProfile } from '../src/zk/profiles.js';
import { Store } from '../src/store.js';
import { Logger } from '../src/log.js';
import { Device } from '../src/zk/device.js';
import { startServer } from '../src/zk/server.js';

const run = promisify(execFile);
const PY = process.env.PYZK_PYTHON;
const skip = !PY || !existsSync(PY) ? 'set PYZK_PYTHON to a python with pyzk installed' : false;
const script = join(import.meta.dirname, 'pyzk_client.py');

let nextPort = 24370;

async function withServer({ profile = 'tft', commKey = 0, serveUsers = true, punches = 3 }, fn) {
  const dir = mkdtempSync(join(tmpdir(), 'zkemu-'));
  const store = new Store(join(dir, 'att.db'));
  store.ensureEmployee('101', 'Test One');
  store.ensureEmployee('102', 'Test Two');
  const expected = [];
  for (let i = 0; i < punches; i++) {
    const p = {
      enrollNo: i % 2 ? '102' : '101',
      time: `2026-12-${String(1 + (i % 28)).padStart(2, '0')} ${String(7 + (i % 10)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}:05`,
      state: i % 2,
      verify: 1,
    };
    store.addPunch(p);
    expected.push(p);
  }
  const config = { device: { profile, commKey }, users: { serve: serveUsers }, protocol: {} };
  const log = new Logger({ dir: join(dir, 'logs'), console: 'quiet' });
  const device = new Device({ profile: resolveProfile({ profile, serialNumber: 'TEST123', deviceName: 'Emu' }), config, store, log });
  const port = nextPort++;
  const server = await startServer({ device, log, host: '127.0.0.1', port });
  try {
    await fn({ port, expected, store });
  } finally {
    await server.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

async function pyzk(port, key, mode, ...extra) {
  const { stdout } = await run(PY, [script, '127.0.0.1', String(port), String(key), mode, ...extra], { timeout: 60000 });
  return JSON.parse(stdout.trim().split('\n').pop());
}

function sortRows(rows) {
  return rows.map((r) => `${r.user_id ?? r.enrollNo} ${r.time} s${r.state}`).sort();
}

for (const mode of ['tcp', 'udp']) {
  test(`tft profile over ${mode}: comm key, device info, users, punches, clear`, { skip }, async () => {
    await withServer({ commKey: 1234, punches: 150 }, async ({ port, expected, store }) => {
      const r = await pyzk(port, 1234, mode, 'clear');
      assert.equal(r.connect_error, undefined, r.connect_error);
      assert.equal(r.firmware, 'Ver 6.60 Apr 13 2016');
      assert.equal(r.serial, 'TEST123');
      assert.equal(r.platform, 'ZEM560_TFT');
      assert.equal(r.device_name, 'Emu');
      assert.equal(r.pin_width, 9);
      assert.equal(r.sizes.records, 150);
      assert.deepEqual(r.users.map((u) => [u.user_id, u.name]), [['101', 'Test One'], ['102', 'Test Two']]);
      assert.equal(r.attendance.length, 150); // 150 x 40 bytes: several UDP chunks
      assert.deepEqual(sortRows(r.attendance), sortRows(expected));
      assert.ok(r.attendance.every((a) => a.verify === 1));
      assert.equal(r.records_after_clear, 0);
      // "cleared" punches are hidden from the device, never deleted
      assert.equal(store.activePunches().length, 0);
      assert.equal(store.allPunches(1000).length, 150);
    });
  });
}

test('wrong comm key is refused', { skip }, async () => {
  await withServer({ commKey: 1234 }, async ({ port }) => {
    const r = await pyzk(port, 4321, 'tcp');
    assert.ok(r.connect_error, 'connect should fail');
  });
});

for (const profile of ['bw', 'legacy']) {
  test(`${profile} profile: punches download in its record format`, { skip }, async () => {
    await withServer({ profile, punches: 20 }, async ({ port, expected }) => {
      const r = await pyzk(port, 0, 'udp');
      assert.equal(r.connect_error, undefined, r.connect_error);
      assert.equal(r.attendance.length, 20);
      assert.deepEqual(sortRows(r.attendance), sortRows(expected));
    });
  });
}

test('users are hidden when users.serve is off', { skip }, async () => {
  await withServer({ serveUsers: false, punches: 4 }, async ({ port, expected }) => {
    const r = await pyzk(port, 0, 'tcp');
    assert.equal(r.sizes.users, 0);
    assert.deepEqual(r.users, []);
    assert.deepEqual(sortRows(r.attendance), sortRows(expected));
  });
});
