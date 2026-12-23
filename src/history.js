// Attendance history of one employee: punches, absence, lateness, early leave, leave days, manual entries.
//
// The data is a snapshot of the attendance program's database (data/history.json, written by scripts/sync-mdb.js)
// plus the app's own punches the program has not downloaded yet. The rules are the same as in the lab's monthly
// report tool: shifts, grace minutes and check-in/check-out windows all come from the program's own settings.
//
// All times are wall-clock times kept as "UTC" milliseconds, so there are no time zone or DST surprises.
import { readFileSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';

const DAY = 864e5;
const MIN = 6e4;
const dayOf = (ms) => Math.floor(ms / DAY) * DAY;
const mod = (a, b) => ((a % b) + b) % b;
const isoDate = (ms) => new Date(ms).toISOString().slice(0, 10);
const hhmm = (ms) => new Date(ms).toISOString().slice(11, 16);

// "YYYY-MM-DD HH:MM:SS" -> ms, or null
export function toMs(text) {
  const ms = text ? Date.parse(`${text.replace(' ', 'T')}Z`) : NaN;
  return Number.isNaN(ms) ? null : ms;
}
// Shift times are stored as a time on 1899-12-30. -> ms since midnight
const timeOfDay = (text) => mod((toMs(text) ?? 0) - Date.UTC(1899, 11, 30), DAY);

const groupBy = (rows, key) => {
  const map = new Map();
  for (const r of rows ?? []) {
    if (!map.has(r[key])) map.set(r[key], []);
    map.get(r[key]).push(r);
  }
  return map;
};

// Turns the raw tables into something quick to look up. `tables` = { USERINFO: [{USERID, Badgenumber}], ... }
export function indexTables(tables) {
  const t = (name) => tables[name] ?? [];
  const punches = new Map(); // USERID -> Map(ms -> { manual, type })
  const deleted = new Map(); // USERID -> Set(ms): punches the admin removed
  const of = (user) => {
    if (!punches.has(user)) punches.set(user, new Map());
    return punches.get(user);
  };
  let lastPunch = null;
  const tomorrow = wallClock() + DAY; // a device with a wrong clock must not count as "the latest data"
  for (const r of t('CHECKINOUT')) {
    const ms = toMs(r.CHECKTIME);
    if (ms === null) continue;
    of(r.USERID).set(ms, { manual: r.IsManual === 1, type: r.CHECKTYPE });
    if (ms < tomorrow && (lastPunch === null || ms > lastPunch)) lastPunch = ms;
  }
  // The admin's corrections, in the order they were made.
  for (const r of [...t('CHECKEXACT')].sort((a, b) => (a.EXACTID ?? 0) - (b.EXACTID ?? 0))) {
    const ms = toMs(r.CHECKTIME);
    if (ms === null) continue;
    if (!deleted.has(r.USERID)) deleted.set(r.USERID, new Set());
    if (r.ISDELETE) {
      of(r.USERID).delete(ms);
      deleted.get(r.USERID).add(ms);
    } else if (r.ISADD) {
      of(r.USERID).set(ms, { manual: true, type: r.CHECKTYPE });
      deleted.get(r.USERID).delete(ms);
    }
  }

  const classes = new Map(t('SchClass').map((c) => [c.schClassid, {
    name: c.schName ?? '',
    start: timeOfDay(c.StartTime), end: timeOfDay(c.EndTime),
    in1: timeOfDay(c.CheckInTime1), in2: timeOfDay(c.CheckInTime2),
    out1: timeOfDay(c.CheckOutTime1), out2: timeOfDay(c.CheckOutTime2),
    lateMs: (c.LateMinutes || 0) * MIN, earlyMs: (c.EarlyMinutes || 0) * MIN,
    needIn: Boolean(c.CheckIn), needOut: Boolean(c.CheckOut),
  }]));

  return {
    userByBadge: new Map(t('USERINFO').map((u) => [String(u.Badgenumber ?? '').trim(), u.USERID])),
    punches, deleted, lastPunch, classes,
    runs: new Map(t('NUM_RUN').map((r) => [r.NUM_RUNID, r])),
    runDays: groupBy(t('NUM_RUN_DEIL'), 'NUM_RUNID'),
    userRuns: groupBy(t('USER_OF_RUN'), 'USERID'),
    tempShifts: groupBy(t('USER_TEMP_SCH'), 'USERID'),
    leaves: groupBy(t('USER_SPEDAY'), 'USERID'),
    leaveNames: new Map(t('LeaveClass').map((l) => [l.LeaveId, String(l.LeaveName ?? '').trim()])),
    holidays: t('HOLIDAYS').map((h) => ({ from: toMs(h.STARTTIME), days: Math.max(1, h.DURATION || 1) })).filter((h) => h.from !== null),
  };
}

// The employee's shifts on a day: null = no schedule, [] = day off.
function shiftsOn(db, user, day) {
  const temp = (db.tempShifts.get(user) ?? []).filter((s) => s.COMETIME && dayOf(toMs(s.COMETIME)) === day);
  if (temp.length) return temp.map((s) => db.classes.get(s.SCHCLASSID)).filter(Boolean);

  const covers = (r) => {
    const from = toMs(r.STARTDATE);
    const to = toMs(r.ENDDATE);
    if (from !== null && dayOf(from) > day) return false;
    // An end date before the start date means "no end".
    return to === null || (from !== null && to < from) || dayOf(to) >= day;
  };
  const current = (db.userRuns.get(user) ?? []).filter(covers).sort((a, b) => (toMs(b.STARTDATE) ?? 0) - (toMs(a.STARTDATE) ?? 0))[0];
  const run = current && db.runs.get(current.NUM_OF_RUN_ID);
  if (!run) return null;

  const cycle = run.CYLE || 1;
  const runStart = dayOf(toMs(run.STARTDATE) ?? 0);
  const date = new Date(day);
  let index, length;
  if (run.UNITS === 1) { // weeks
    index = date.getUTCDay() + (cycle > 1 ? mod(Math.floor((day - runStart) / (7 * DAY)), cycle) * 7 : 0);
    length = 7 * cycle;
  } else if (run.UNITS === 2) { // months
    index = date.getUTCDate() - 1;
    length = 31 * cycle;
  } else { // days
    index = (day - runStart) / DAY;
    length = cycle;
  }
  index = mod(index, length);
  return (db.runDays.get(run.NUM_RUNID) ?? []).filter((d) => mod(d.SDAYS, length) === index).map((d) => db.classes.get(d.SCHCLASSID)).filter(Boolean);
}

function leaveOn(db, user, day) {
  const l = (db.leaves.get(user) ?? []).find((s) => s.STARTSPECDAY && s.ENDSPECDAY && dayOf(toMs(s.STARTSPECDAY)) <= day && dayOf(toMs(s.ENDSPECDAY)) >= day);
  return l ? db.leaveNames.get(l.DATEID) || String(l.YUANYING ?? '').trim() || 'Leave' : null;
}

// One day. `complete` = false while the day's punches may still be on their way (today, or newer than the snapshot):
// then a missing punch says nothing yet.
export function evaluateDay(db, user, day, punchMap, { complete = true, corrections = new Set(['ok']) } = {}) {
  const times = [...punchMap.keys()].filter((ms) => ms >= day && ms < day + DAY).sort((a, b) => a - b);
  const out = { day, times, status: '', shift: '', leaveName: null, lateMin: 0, earlyMin: 0, noIn: false, noOut: false, outside: false, inTimes: new Set(), outTimes: new Set() };
  const shifts = shiftsOn(db, user, day);
  const set = (status) => Object.assign(out, { status });

  const leaveName = leaveOn(db, user, day);
  if (shifts === null) return set(times.length ? 'unscheduled' : 'none');
  if (!shifts.length) return set('off');
  out.shift = [...new Set(shifts.map((s) => s.name))].join(' / ');
  if (db.holidays.some((h) => day >= dayOf(h.from) && day < dayOf(h.from) + h.days * DAY)) return set('holiday');
  if (leaveName) {
    out.leaveName = leaveName;
    // Some labs use a leave type (here "OK") to approve a day with a forgotten punch: that is a full working day.
    return set(corrections.has(leaveName.toLowerCase()) ? 'corrected' : 'leave');
  }

  const flexible = shifts.every((s) => !s.needIn && !s.needOut);
  let matched = false;
  for (const s of shifts) {
    const first = times.find((ms) => ms - day >= s.in1 && ms - day <= s.in2) ?? null;
    let last = times.findLast((ms) => ms - day >= s.out1 && ms - day <= s.out2) ?? null;
    if (first !== null && last !== null && last <= first) last = null;
    if (first !== null) out.inTimes.add(first);
    if (last !== null) out.outTimes.add(last);
    if (first !== null || last !== null) matched = true;
    if (flexible) continue;
    if (s.needIn && first !== null) {
      const late = first - day - s.start;
      if (late > s.lateMs) out.lateMin += Math.round(late / MIN);
    }
    if (s.needOut && last !== null) {
      const early = day + s.end - last;
      if (early > s.earlyMs) out.earlyMin += Math.round(early / MIN);
    }
    if (s.needIn && first === null && last !== null) out.noIn = true;
    if (s.needOut && first !== null && last === null && complete) out.noOut = true;
  }
  if (flexible) return set(times.length ? 'present' : 'flexible');
  if (!times.length) return set(complete ? 'absent' : 'waiting');
  if (!matched) {
    out.outside = true;
    if (complete) out.noIn = out.noOut = true;
  }
  return set('present');
}

export function wallClock(date = new Date()) {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate(), date.getHours(), date.getMinutes(), date.getSeconds());
}

// One month of one employee, ready to show. appPunches = [{ time: "YYYY-MM-DD HH:MM:SS", state }]
export function monthHistory({ db, enrollNo, month, appPunches = [], now = wallClock(), corrections }) {
  const today = dayOf(now);
  const [y, m] = month.split('-').map(Number);
  const from = Date.UTC(y, m - 1, 1);
  const to = Math.min(Date.UTC(y, m, 0), today);

  const user = db.userByBadge.get(String(enrollNo));
  const removed = db.deleted.get(user) ?? new Set();
  const punches = new Map(db.punches.get(user) ?? []);
  for (const p of appPunches) {
    const ms = toMs(p.time);
    // Downloaded app punches are in the program too, at the same second; one the admin deleted there stays deleted.
    if (ms !== null && !removed.has(ms)) punches.set(ms, { ...punches.get(ms), app: true, state: p.state });
  }

  const firstMonth = isoDate(Math.min(today, ...[...punches.keys()].filter((ms) => ms >= Date.UTC(2000, 0, 1)))).slice(0, 7);
  const lastDataDay = db.lastPunch === null ? null : dayOf(db.lastPunch);
  const days = [];
  const totals = { present: 0, absent: 0, late: 0, lateMin: 0, early: 0, earlyMin: 0, leave: 0, missing: 0, manual: 0 };

  for (let day = to; day >= from; day -= DAY) {
    const complete = day < today && lastDataDay !== null && day < lastDataDay;
    const d = evaluateDay(db, user, day, punches, { complete, corrections });
    if (d.status === 'none') continue;
    const list = d.times.map((ms) => {
      const p = punches.get(ms);
      // What the person or the admin chose; the fingerprint devices mark nearly everything as "in", so for those
      // the shift's check-in and check-out windows decide.
      let kind = null;
      if (p.app) kind = p.state === 1 ? 'out' : 'in';
      else if (p.manual && /^[IO]$/i.test(p.type ?? '')) kind = p.type.toUpperCase() === 'O' ? 'out' : 'in';
      else if (d.inTimes.has(ms)) kind = 'in';
      else if (d.outTimes.has(ms)) kind = 'out';
      return { time: hhmm(ms), kind, source: p.app ? 'app' : p.manual ? 'manual' : 'device' };
    });
    if (d.status === 'present' || d.status === 'corrected') totals.present++;
    if (d.status === 'absent') totals.absent++;
    if (d.status === 'leave') totals.leave++;
    if (d.lateMin) (totals.late++, (totals.lateMin += d.lateMin));
    if (d.earlyMin) (totals.early++, (totals.earlyMin += d.earlyMin));
    if (d.noIn || d.noOut) totals.missing++;
    totals.manual += list.filter((p) => p.source === 'manual').length;
    days.push({
      date: isoDate(day), status: d.status, shift: d.shift, leaveName: d.leaveName, punches: list,
      lateMin: d.lateMin, earlyMin: d.earlyMin, noIn: d.noIn, noOut: d.noOut, outsideShift: d.outside,
    });
  }
  return { month, firstMonth, lastMonth: isoDate(today).slice(0, 7), known: user !== undefined, days, totals };
}

// ---------------- snapshot file ----------------

export const historyFiles = (database) => {
  const dir = dirname(database);
  return { data: join(dir, 'history.json'), status: join(dir, 'history-status.json') };
};

// Serves the newest snapshot; reloads it when scripts/sync-mdb.js has replaced the file.
export class HistorySource {
  constructor(files, log) {
    this.files = files;
    this.log = log;
    this.stamp = null;
    this.db = indexTables({});
    this.readAt = null;
  }

  current() {
    try {
      const s = statSync(this.files.data);
      const stamp = `${s.mtimeMs}:${s.size}`;
      if (stamp !== this.stamp) {
        const snapshot = JSON.parse(readFileSync(this.files.data, 'utf8'));
        this.db = indexTables(snapshot.tables);
        this.readAt = snapshot.readAt;
        this.stamp = stamp;
      }
    } catch (err) {
      if (err.code !== 'ENOENT') this.log?.warn(`history: could not load ${this.files.data}: ${err.message}`); // keep the previous one
    }
    return this.db;
  }

  // { ok, at, error } of the last attempt to read the attendance database, or null if there never was one.
  status() {
    try {
      return JSON.parse(readFileSync(this.files.status, 'utf8'));
    } catch {
      return null;
    }
  }
}
