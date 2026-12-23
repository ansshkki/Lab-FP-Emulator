// Punch storage (SQLite, built into Node 22.13+).
// Punches are never deleted. When the attendance program "clears" the device,
// they are only hidden from the device view (cleared_at is set).
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { nowLocal, parseLocal, formatLocal } from './zk/time.js';

export class Store {
  constructor(file) {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS employees (
        enroll_no  TEXT PRIMARY KEY,
        uid        INTEGER NOT NULL UNIQUE,
        name       TEXT NOT NULL DEFAULT '',
        privilege  INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS punches (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        enroll_no  TEXT NOT NULL REFERENCES employees(enroll_no),
        punch_time TEXT NOT NULL,             -- local wall-clock time, YYYY-MM-DD HH:MM:SS
        state      INTEGER NOT NULL DEFAULT 0, -- 0 in, 1 out, 2 break out, 3 break in, 4 OT in, 5 OT out
        verify     INTEGER NOT NULL DEFAULT 1,
        workcode   INTEGER NOT NULL DEFAULT 0,
        source     TEXT NOT NULL DEFAULT 'phone',
        created_at TEXT NOT NULL,
        cleared_at TEXT
      );
      CREATE INDEX IF NOT EXISTS punches_active ON punches(cleared_at, punch_time);

      -- A phone registered to one employee. Only one active (revoked_at IS NULL) per employee.
      CREATE TABLE IF NOT EXISTS devices (
        id            TEXT PRIMARY KEY,
        enroll_no     TEXT NOT NULL REFERENCES employees(enroll_no),
        label         TEXT NOT NULL DEFAULT '',
        device_key    TEXT NOT NULL,   -- non-extractable browser key, SPKI base64
        created_at    TEXT NOT NULL,
        last_used_at  TEXT,
        revoked_at    TEXT,
        revoked_why   TEXT
      );
      CREATE INDEX IF NOT EXISTS devices_by_employee ON devices(enroll_no, revoked_at);

      -- One-time codes the admin gives an employee to register a phone.
      CREATE TABLE IF NOT EXISTS reg_codes (
        code        TEXT PRIMARY KEY,
        enroll_no   TEXT NOT NULL REFERENCES employees(enroll_no),
        created_at  TEXT NOT NULL,
        expires_ms  INTEGER NOT NULL,
        used_at     TEXT
      );

      CREATE TABLE IF NOT EXISTS settings (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);
    const cols = this.db.prepare('PRAGMA table_info(punches)').all().map((c) => c.name);
    if (!cols.includes('device_id')) this.db.exec('ALTER TABLE punches ADD COLUMN device_id TEXT');

    // Older databases kept passkey columns on phones and a table of refused attempts. Both are gone:
    // rebuild the phones table without them (registered phones keep working) and drop the attempts table.
    const deviceCols = this.db.prepare('PRAGMA table_info(devices)').all().map((c) => c.name);
    if (deviceCols.includes('cred_id')) {
      this.db.exec(`
        BEGIN;
        CREATE TABLE devices_new (
          id TEXT PRIMARY KEY, enroll_no TEXT NOT NULL REFERENCES employees(enroll_no), label TEXT NOT NULL DEFAULT '',
          device_key TEXT NOT NULL, created_at TEXT NOT NULL, last_used_at TEXT, revoked_at TEXT, revoked_why TEXT
        );
        INSERT INTO devices_new (id, enroll_no, label, device_key, created_at, last_used_at, revoked_at, revoked_why)
          SELECT id, enroll_no, label, device_key, created_at, last_used_at, revoked_at, revoked_why FROM devices;
        DROP TABLE devices;
        ALTER TABLE devices_new RENAME TO devices;
        CREATE INDEX IF NOT EXISTS devices_by_employee ON devices(enroll_no, revoked_at);
        COMMIT;
      `);
    }
    this.db.exec('DROP TABLE IF EXISTS rejected');
  }

  // ---------- employees ----------

  employee(enrollNo) {
    return this.db
      .prepare('SELECT uid, enroll_no AS enrollNo, name, privilege FROM employees WHERE enroll_no = ?')
      .get(String(enrollNo));
  }

  // Employees with their active phone and last punch, for the admin page.
  employeeOverview() {
    return this.db
      .prepare(
        `SELECT e.enroll_no AS enrollNo, e.name,
                d.id AS deviceId, d.label AS deviceLabel, d.created_at AS deviceSince, d.last_used_at AS deviceLastUsed,
                (SELECT MAX(punch_time) FROM punches p WHERE p.enroll_no = e.enroll_no) AS lastPunch
         FROM employees e
         LEFT JOIN devices d ON d.enroll_no = e.enroll_no AND d.revoked_at IS NULL
         ORDER BY CAST(e.enroll_no AS INTEGER), e.enroll_no`,
      )
      .all();
  }

  // ---------- registration codes ----------

  createRegCode(enrollNo, ttlMs, code) {
    this.db.prepare('DELETE FROM reg_codes WHERE expires_ms < ? OR enroll_no = ?').run(Date.now(), String(enrollNo));
    this.db
      .prepare('INSERT INTO reg_codes (code, enroll_no, created_at, expires_ms) VALUES (?, ?, ?, ?)')
      .run(code, String(enrollNo), nowLocal(), Date.now() + ttlMs);
    return { code, expiresMs: Date.now() + ttlMs };
  }

  // A code that exists, is unused and has not expired.
  validRegCode(code) {
    return this.db
      .prepare('SELECT code, enroll_no AS enrollNo, expires_ms AS expiresMs FROM reg_codes WHERE code = ? AND used_at IS NULL AND expires_ms > ?')
      .get(String(code), Date.now());
  }

  regCodeExists(code) {
    return Boolean(this.db.prepare('SELECT 1 FROM reg_codes WHERE code = ? AND used_at IS NULL AND expires_ms > ?').get(code, Date.now()));
  }

  activeRegCodes() {
    return this.db
      .prepare('SELECT code, enroll_no AS enrollNo, expires_ms AS expiresMs FROM reg_codes WHERE used_at IS NULL AND expires_ms > ? ORDER BY expires_ms')
      .all(Date.now());
  }

  // ---------- devices ----------

  // Registers a phone: uses the code, revokes the employee's previous phone. All or nothing.
  registerDevice({ code, id, enrollNo, label, deviceKey }) {
    this.db.exec('BEGIN');
    try {
      const used = this.db.prepare('UPDATE reg_codes SET used_at = ? WHERE code = ? AND used_at IS NULL AND expires_ms > ?').run(nowLocal(), code, Date.now());
      if (Number(used.changes) !== 1) throw new Error('registration code expired or already used');
      this.db
        .prepare("UPDATE devices SET revoked_at = ?, revoked_why = 'replaced by a new phone' WHERE enroll_no = ? AND revoked_at IS NULL")
        .run(nowLocal(), enrollNo);
      this.db
        .prepare(
          'INSERT INTO devices (id, enroll_no, label, device_key, created_at) VALUES (?, ?, ?, ?, ?)',
        )
        .run(id, enrollNo, label, deviceKey, nowLocal());
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  activeDevice(id) {
    return this.db
      .prepare(
        `SELECT d.id, d.enroll_no AS enrollNo, d.device_key AS deviceKey, e.name
         FROM devices d JOIN employees e ON e.enroll_no = d.enroll_no
         WHERE d.id = ? AND d.revoked_at IS NULL`,
      )
      .get(String(id));
  }

  deviceUsed(id) {
    this.db.prepare('UPDATE devices SET last_used_at = ? WHERE id = ?').run(nowLocal(), id);
  }

  revokeDevice(id, why = 'revoked by admin') {
    const r = this.db.prepare('UPDATE devices SET revoked_at = ?, revoked_why = ? WHERE id = ? AND revoked_at IS NULL').run(nowLocal(), why, id);
    return Number(r.changes) === 1;
  }

  // ---------- punches from phones ----------

  lastPunch(enrollNo) {
    return this.db.prepare('SELECT punch_time AS time, state FROM punches WHERE enroll_no = ? ORDER BY punch_time DESC, id DESC LIMIT 1').get(String(enrollNo)) ?? null;
  }

  // Everything one employee punched from the phone, for the history screen.
  phonePunches(enrollNo) {
    return this.db.prepare("SELECT punch_time AS time, state FROM punches WHERE enroll_no = ? AND source = 'phone' ORDER BY punch_time").all(String(enrollNo));
  }

  // state: 0 = check in, 1 = check out
  addPhonePunch({ enrollNo, deviceId, verify, state }) {
    const time = nowLocal();
    const r = this.db
      .prepare(
        `INSERT INTO punches (enroll_no, punch_time, state, verify, workcode, source, created_at, device_id)
         VALUES (?, ?, ?, ?, 0, 'phone', ?, ?)`,
      )
      .run(enrollNo, time, state, verify, time, deviceId);
    return { id: Number(r.lastInsertRowid), time };
  }

  recentPunches(limit = 200) {
    return this.db
      .prepare(
        `SELECT p.id, p.enroll_no AS enrollNo, e.name, p.punch_time AS time, p.state, p.source,
                p.device_id AS deviceId, p.cleared_at AS clearedAt
         FROM punches p JOIN employees e ON e.enroll_no = p.enroll_no
         ORDER BY p.punch_time DESC, p.id DESC LIMIT ?`,
      )
      .all(limit);
  }

  // ---------- settings ----------

  getSetting(key) {
    return this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value ?? null;
  }

  setSetting(key, value) {
    this.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
  }

  ensureEmployee(enrollNo, name) {
    enrollNo = String(enrollNo).trim();
    if (!/^\d{1,24}$/.test(enrollNo)) throw new Error(`enrollment number must be digits: "${enrollNo}"`);
    const row = this.db.prepare('SELECT * FROM employees WHERE enroll_no = ?').get(enrollNo);
    if (row) {
      if (name != null && name !== row.name) {
        this.db.prepare('UPDATE employees SET name = ? WHERE enroll_no = ?').run(name, enrollNo);
      }
      return enrollNo;
    }
    const { next } = this.db.prepare('SELECT COALESCE(MAX(uid), 0) + 1 AS next FROM employees').get();
    this.db
      .prepare('INSERT INTO employees (enroll_no, uid, name, created_at) VALUES (?, ?, ?, ?)')
      .run(enrollNo, next, name ?? '', nowLocal());
    return enrollNo;
  }

  addPunch({ enrollNo, time, state = 0, verify = 1, workcode = 0, source = 'phone' }) {
    enrollNo = this.ensureEmployee(enrollNo);
    const t = formatLocal(parseLocal(time ?? nowLocal()));
    const r = this.db
      .prepare(
        `INSERT INTO punches (enroll_no, punch_time, state, verify, workcode, source, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(enrollNo, t, state, verify, workcode, source, nowLocal());
    return Number(r.lastInsertRowid);
  }

  // Punches the device "still holds" (not cleared by the attendance program).
  activePunches() {
    return this.db
      .prepare(
        `SELECT p.id, p.enroll_no AS enrollNo, e.uid, p.punch_time AS time, p.state, p.verify, p.workcode
         FROM punches p JOIN employees e ON e.enroll_no = p.enroll_no
         WHERE p.cleared_at IS NULL ORDER BY p.punch_time, p.id`,
      )
      .all();
  }

  allPunches(limit = 50) {
    return this.db
      .prepare(
        `SELECT p.id, p.enroll_no AS enrollNo, p.punch_time AS time, p.state, p.verify, p.source,
                p.cleared_at AS clearedAt
         FROM punches p ORDER BY p.id DESC LIMIT ?`,
      )
      .all(limit);
  }

  employees() {
    return this.db
      .prepare('SELECT uid, enroll_no AS enrollNo, name, privilege FROM employees ORDER BY uid')
      .all();
  }

  clearDevicePunches() {
    const r = this.db.prepare('UPDATE punches SET cleared_at = ? WHERE cleared_at IS NULL').run(nowLocal());
    return Number(r.changes);
  }

  restoreClearedPunches() {
    const r = this.db.prepare('UPDATE punches SET cleared_at = NULL WHERE cleared_at IS NOT NULL').run();
    return Number(r.changes);
  }

  close() {
    this.db.close();
  }
}
