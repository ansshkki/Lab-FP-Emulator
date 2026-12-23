// Attendance rules on a small made-up database: shift 08:00-15:00 (12 min late, 7 min early allowed), Friday off.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { indexTables, monthHistory } from '../src/history.js';

const T = (t) => `1899-12-30 ${t}:00`;
const punch = (d, t, extra) => ({ USERID: 1, CHECKTIME: `2026-03-${d} ${t}:00`, CHECKTYPE: 'I', IsManual: 0, ...extra });
const tables = () => ({
  USERINFO: [{ USERID: 1, Badgenumber: '101' }],
  SchClass: [{ schClassid: 5, schName: '08:00-15:00', StartTime: T('08:00'), EndTime: T('15:00'), LateMinutes: 12, EarlyMinutes: 7, CheckIn: 1, CheckOut: 1, CheckInTime1: T('07:00'), CheckInTime2: T('11:00'), CheckOutTime1: T('12:00'), CheckOutTime2: T('23:00') }],
  NUM_RUN: [{ NUM_RUNID: 1, STARTDATE: '2026-01-01 00:00:00', CYLE: 1, UNITS: 1 }],
  NUM_RUN_DEIL: [0, 1, 2, 3, 4, 6].map((d) => ({ NUM_RUNID: 1, SDAYS: d, SCHCLASSID: 5 })),
  USER_OF_RUN: [{ USERID: 1, NUM_OF_RUN_ID: 1, STARTDATE: '2026-01-01 00:00:00', ENDDATE: '2200-12-31 00:00:00' }],
  LeaveClass: [{ LeaveId: 1, LeaveName: 'Sick' }, { LeaveId: 4, LeaveName: 'OK' }],
  USER_SPEDAY: [
    { USERID: 1, STARTSPECDAY: '2026-03-04 06:00:00', ENDSPECDAY: '2026-03-05 21:00:00', DATEID: 1 },
    { USERID: 1, STARTSPECDAY: '2026-03-07 06:00:00', ENDSPECDAY: '2026-03-07 21:00:00', DATEID: 4 },
  ],
  CHECKINOUT: [
    punch('01', '07:55'), punch('01', '15:02'), // fine
    punch('02', '08:20'), punch('02', '14:30'), // late 20, early 30
    punch('08', '08:00'), // forgot to check out
    punch('09', '08:00'), punch('09', '15:00'), // check-out deleted by the admin
    punch('12', '08:01'),
  ],
  CHECKEXACT: [
    { EXACTID: 1, USERID: 1, CHECKTIME: '2026-03-10 08:05:00', CHECKTYPE: 'I', ISADD: 1, ISDELETE: 0 },
    { EXACTID: 2, USERID: 1, CHECKTIME: '2026-03-10 15:00:00', CHECKTYPE: 'O', ISADD: 1, ISDELETE: 0 },
    { EXACTID: 3, USERID: 1, CHECKTIME: '2026-03-09 15:00:00', CHECKTYPE: 'O', ISADD: 0, ISDELETE: 1 },
  ],
});
const run = (over = {}) => {
  const r = monthHistory({ db: indexTables(tables()), enrollNo: '101', month: '2026-03', now: Date.UTC(2026, 2, 14, 10), corrections: new Set(['ok']), ...over });
  return { ...r, on: (d) => r.days.find((x) => x.date === `2026-03-${d}`) };
};

test('present, late, early, leave, approved, manual, deleted, absent and days off', () => {
  const r = run();
  assert.deepEqual([r.on('01').status, r.on('01').lateMin, r.on('01').punches.map((p) => p.kind)], ['present', 0, ['in', 'out']]);
  assert.deepEqual([r.on('02').lateMin, r.on('02').earlyMin], [20, 30]);
  assert.equal(r.on('03').status, 'absent');
  assert.deepEqual([r.on('05').status, r.on('05').leaveName], ['leave', 'Sick']);
  assert.equal(r.on('06').status, 'off');
  assert.equal(r.on('07').status, 'corrected');
  assert.equal(r.on('08').noOut, true);
  assert.equal(r.on('09').noOut, true);
  assert.deepEqual(r.on('10').punches.map((p) => [p.kind, p.source]), [['in', 'manual'], ['out', 'manual']]);
  assert.deepEqual(r.totals, { present: 7, absent: 2, late: 1, lateMin: 20, early: 1, earlyMin: 30, leave: 2, missing: 2, manual: 2 });
});

test('days newer than the snapshot are not called absent or missing a check-out', () => {
  const r = run();
  assert.equal(r.on('12').noOut, false); // the last day with data
  assert.equal(r.on('14').status, 'waiting');
  assert.equal(r.on('15'), undefined); // future
});

test('app punches show at once, once, and stay deleted when the admin deleted them', () => {
  const r = run({ appPunches: [{ time: '2026-03-14 08:30:00', state: 0 }, { time: '2026-03-09 15:00:00', state: 1 }, { time: '2026-03-01 07:55:00', state: 0 }] });
  assert.deepEqual([r.on('14').status, r.on('14').lateMin, r.on('14').punches[0].source], ['present', 30, 'app']);
  assert.equal(r.on('09').punches.length, 1);
  assert.equal(r.on('01').punches.length, 2);
});
