// Binary layouts of the tables a client downloads. Every table is sent as:
//   total size of the records u32 | records...
import { encodeZkTime, parseLocal } from './time.js';

function writeStr(buf, offset, len, str) {
  const bytes = Buffer.from(String(str ?? ''), 'latin1');
  bytes.copy(buf, offset, 0, Math.min(bytes.length, len));
}

function withSize(records) {
  const body = Buffer.concat(records);
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length, 0);
  return Buffer.concat([head, body]);
}

// One punch -> one record. `p` = { uid, enrollNo, time: "YYYY-MM-DD HH:MM:SS", state, verify, workcode }
export function encodeAttRecord(p, format) {
  const t = encodeZkTime(parseLocal(p.time));
  switch (format) {
    case 40: {
      // uid u16 | user id char[24] | verify u8 | time u32 | state u8 | workcode u32 | reserved[4]
      const b = Buffer.alloc(40);
      b.writeUInt16LE(p.uid & 0xffff, 0);
      writeStr(b, 2, 24, p.enrollNo);
      b.writeUInt8(p.verify & 0xff, 26);
      b.writeUInt32LE(t, 27);
      b.writeUInt8(p.state & 0xff, 31);
      b.writeUInt32LE((p.workcode ?? 0) >>> 0, 32);
      return b;
    }
    case 16: {
      // user id u32 | time u32 | verify u8 | state u8 | reserved[2] | workcode u32
      const b = Buffer.alloc(16);
      b.writeUInt32LE(numericId(p.enrollNo), 0);
      b.writeUInt32LE(t, 4);
      b.writeUInt8(p.verify & 0xff, 8);
      b.writeUInt8(p.state & 0xff, 9);
      b.writeUInt32LE((p.workcode ?? 0) >>> 0, 12);
      return b;
    }
    case 8: {
      // uid u16 | verify u8 | time u32 | state u8   (oldest firmware: uid only, no user id)
      const b = Buffer.alloc(8);
      b.writeUInt16LE(p.uid & 0xffff, 0);
      b.writeUInt8(p.verify & 0xff, 2);
      b.writeUInt32LE(t, 3);
      b.writeUInt8(p.state & 0xff, 7);
      return b;
    }
    default:
      throw new Error(`unsupported attendance record format: ${format}`);
  }
}

export function encodeAttLog(punches, format) {
  return withSize(punches.map((p) => encodeAttRecord(p, format)));
}

// One employee -> one user record. `u` = { uid, enrollNo, name, privilege, password, card, group }
export function encodeUserRecord(u, format) {
  switch (format) {
    case 72: {
      // uid u16 | privilege u8 | password char[8] | name char[24] | card u32 | pad | group char[7] | pad | user id char[24]
      const b = Buffer.alloc(72);
      b.writeUInt16LE(u.uid & 0xffff, 0);
      b.writeUInt8(u.privilege ?? 0, 2);
      writeStr(b, 3, 8, u.password ?? '');
      writeStr(b, 11, 24, u.name ?? '');
      b.writeUInt32LE((u.card ?? 0) >>> 0, 35);
      writeStr(b, 40, 7, String(u.group ?? 1));
      writeStr(b, 48, 24, u.enrollNo);
      return b;
    }
    case 28: {
      // uid u16 | privilege u8 | password char[5] | name char[8] | card u32 | pad | group u8 | timezone i16 | user id u32
      const b = Buffer.alloc(28);
      b.writeUInt16LE(u.uid & 0xffff, 0);
      b.writeUInt8(u.privilege ?? 0, 2);
      writeStr(b, 3, 5, u.password ?? '');
      writeStr(b, 8, 8, u.name ?? '');
      b.writeUInt32LE((u.card ?? 0) >>> 0, 16);
      b.writeUInt8(u.group ?? 1, 21);
      b.writeInt16LE(0, 22);
      b.writeUInt32LE(numericId(u.enrollNo), 24);
      return b;
    }
    default:
      throw new Error(`unsupported user record format: ${format}`);
  }
}

export function encodeUsers(users, format) {
  return withSize(users.map((u) => encodeUserRecord(u, format)));
}

export function emptyTable() {
  return Buffer.alloc(4);
}

// Reply to CMD_GET_FREE_SIZES: 20 i32 counters + 3 i32 face counters (92 bytes).
export function encodeFreeSizes({ users, fingers, records, cards, faces }, caps) {
  const f = new Array(23).fill(0);
  f[4] = users;
  f[6] = fingers;
  f[8] = records;
  f[12] = cards;
  f[14] = caps.fingers;
  f[15] = caps.users;
  f[16] = caps.records;
  f[17] = caps.fingers - fingers;
  f[18] = caps.users - users;
  f[19] = caps.records - records;
  f[20] = faces;
  f[22] = caps.faces;
  const b = Buffer.alloc(92);
  f.forEach((v, i) => b.writeInt32LE(v, i * 4));
  return b;
}

function numericId(enrollNo) {
  const n = Number.parseInt(enrollNo, 10);
  return Number.isFinite(n) && n >= 0 ? n >>> 0 : 0;
}
