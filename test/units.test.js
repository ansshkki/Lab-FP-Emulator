import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeZkTime, decodeZkTime, parseLocal, formatLocal } from '../src/zk/time.js';
import { buildPacket, parsePacket, TcpFramer, wrapTcp } from '../src/zk/packet.js';
import { makeCommKey, checkCommKey } from '../src/zk/commkey.js';
import { encodeAttRecord } from '../src/zk/records.js';

test('time encoding round-trips', () => {
  for (const s of ['2000-01-01 00:00:00', '2026-12-17 08:01:59', '2099-12-31 23:59:59', '2024-02-29 12:30:00']) {
    assert.equal(formatLocal(decodeZkTime(encodeZkTime(parseLocal(s)))), s);
  }
  assert.equal(encodeZkTime(parseLocal('2000-01-01 00:00:00')), 0);
});

test('packets round-trip and checksums verify', () => {
  const p = buildPacket(2000, 0x1234, 7, Buffer.from('abc'));
  const r = parsePacket(p);
  assert.equal(r.command, 2000);
  assert.equal(r.sessionId, 0x1234);
  assert.equal(r.replyId, 7);
  assert.equal(r.data.toString(), 'abc');
  assert.ok(r.checksumOk);
  p[9] ^= 1;
  assert.equal(parsePacket(p).checksumOk, false);
});

test('checksum matches real devices and clients', () => {
  // The connect packet as it appears in captures of real sessions.
  assert.equal(buildPacket(1000, 0, 0).toString('hex'), 'e80317fc00000000');
  // pyzk _ZK__create_header(11, b"~SerialNumber\x00", 11621, 4)
  const p = Buffer.from('0b008789652d05007e53657269616c4e756d62657200', 'hex');
  assert.ok(parsePacket(p).checksumOk);
  assert.equal(buildPacket(11, 11621, 5, Buffer.from('~SerialNumber\0')).toString('hex'), p.toString('hex'));
});

test('TCP framer handles split and joined frames', () => {
  const a = wrapTcp(buildPacket(1000, 0, 1));
  const b = wrapTcp(buildPacket(11, 5, 2, Buffer.from('~SerialNumber\0')));
  const all = Buffer.concat([a, b]);
  const f = new TcpFramer();
  assert.equal(f.push(all.subarray(0, 5)).packets.length, 0);
  const { packets } = f.push(all.subarray(5));
  assert.equal(packets.length, 2);
  assert.equal(parsePacket(packets[1]).command, 11);
});

test('comm key matches pyzk and rejects wrong keys', () => {
  // expected values computed with pyzk's make_commkey(key, 4321, 77)
  const pyzk = { 0: '1e024d16', 1: '1e824d16', 1234: '3e494d16', 999999: '5dfe4d06' };
  for (const [key, hex] of Object.entries(pyzk)) {
    const k = makeCommKey(Number(key), 4321, 77);
    assert.equal(k.toString('hex'), hex);
    assert.ok(checkCommKey(k, Number(key), 4321));
    assert.ok(!checkCommKey(k, Number(key) + 1, 4321));
    // The protocol overwrites the lowest session byte with the ticks byte,
    // so only the high session byte is protected.
    assert.ok(!checkCommKey(k, Number(key), 4321 + 256));
  }
});

test('40-byte record puts fields where pyzk reads them', () => {
  const b = encodeAttRecord({ uid: 3, enrollNo: '101', time: '2026-12-17 08:00:00', state: 1, verify: 15 }, 40);
  assert.equal(b.length, 40);
  assert.equal(b.readUInt16LE(0), 3);
  assert.equal(b.subarray(2, 26).toString('latin1').replace(/\0+$/, ''), '101');
  assert.equal(b[26], 15);
  assert.equal(formatLocal(decodeZkTime(b.readUInt32LE(27))), '2026-12-17 08:00:00');
  assert.equal(b[31], 1);
});

test("attendance download the way the Windows attendance program asks for it", async () => {
  const { Device } = await import('../src/zk/device.js');
  const { resolveProfile } = await import('../src/zk/profiles.js');
  const { CMD, FCT } = await import('../src/zk/constants.js');
  const punch = { enrollNo: '101', time: '2026-12-18 01:07:38', state: 0, verify: 1, workcode: 0 };
  const store = { activePunches: () => [punch], employees: () => [] };
  const device = new Device({ profile: resolveProfile({ profile: 'tft' }), config: {}, store, log: null });
  const wrrq = (sub, fct) => {
    const d = Buffer.alloc(11);
    d[0] = 1;
    d.writeUInt16LE(sub, 1);
    d.writeInt32LE(fct, 3);
    return { command: CMD.DATA_WRRQ, sessionId: 0, replyId: 0, data: d };
  };
  for (const [sub, fct] of [[CMD.ATTLOG_RRQ, 0], [CMD.DB_RRQ, FCT.ATTLOG]]) {
    // Over TCP the table comes straight back as CMD_DATA: size u32, then one 40-byte record.
    const [r] = device.newSession('tcp', 'x').handle(wrrq(sub, fct));
    assert.equal(r.command, CMD.DATA, `table ${sub} fct ${fct}`);
    assert.equal(r.data.readUInt32LE(0), 40);
    assert.equal(r.data.length, 44);
    assert.equal(r.data.subarray(6, 9).toString(), '101'); // user id starts at byte 2 of the record
  }
});
