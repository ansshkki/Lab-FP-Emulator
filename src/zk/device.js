// The emulated terminal: answers each command the way a ZKTeco device would.
// A Session is one client connection (one TCP socket, or one UDP address:port).
import { CMD, FCT, cmdName, isKnownCommand } from './constants.js';
import { checkCommKey } from './commkey.js';
import { encodeZkTime, parseLocal, nowLocal } from './time.js';
import { encodeAttLog, encodeUsers, emptyTable, encodeFreeSizes } from './records.js';

const NO_AUTH_NEEDED = new Set([CMD.CONNECT, CMD.AUTH, CMD.EXIT]);

// Commands that change the device. We accept them so the program does not fail,
// but the server stays the source of truth: nothing is changed.
const IGNORED_WRITES = new Set([
  CMD.USER_WRQ, CMD.USERTEMP_WRQ, CMD.DELETE_USER, CMD.DELETE_USERTEMP, CMD.CLEAR_ADMIN,
  CMD.USERGRP_WRQ, CMD.USERTZ_WRQ, CMD.GRPTZ_WRQ, CMD.TZ_WRQ, CMD.ULG_WRQ, CMD.SAVE_USERTEMPS,
  CMD.DEL_USER_TEMP, CMD.SMS_WRQ, CMD.DELETE_SMS, CMD.UDATA_WRQ, CMD.DELETE_UDATA, CMD.WRITE_LCD,
  CMD.CLEAR_LCD, CMD.OPTIONS_WRQ, CMD.SET_TIME, CMD.CLEAR_OPLOG, CMD.CLEAR_ACC, CMD.WRITE_MIFARE,
  CMD.EMPTY_MIFARE,
]);

// Commands that need no answer beyond "OK".
const SIMPLE_OK = new Set([
  CMD.ENABLEDEVICE, CMD.DISABLEDEVICE, CMD.REFRESHDATA, CMD.REFRESHOPTION, CMD.ENABLE_CLOCK,
  CMD.REG_EVENT, CMD.STATE_RRQ, CMD.TESTVOICE, CMD.CANCELCAPTURE, CMD.UNLOCK, CMD.RESTART,
  CMD.POWEROFF, CMD.SLEEP, CMD.RESUME, CMD.CHANGE_SPEED, CMD.STARTVERIFY,
]);

export class Device {
  constructor({ profile, config, store, log }) {
    this.profile = profile;
    this.config = config;
    this.store = store;
    this.log = log;
    this.commKey = Number(config.device?.commKey ?? 0);
    this.serveUsers = Boolean(config.users?.serve);
    this.unknownCommands = config.protocol?.unknownCommands ?? 'ack'; // 'ack' | 'unknown'
    this.unknownOptions = config.protocol?.unknownOptions ?? 'empty'; // 'empty' | 'error'
  }

  newSession(transport, remote) {
    return new Session(this, transport, remote);
  }

  punches() {
    return this.store.activePunches();
  }

  users() {
    return this.serveUsers ? this.store.employees() : [];
  }
}

class Session {
  constructor(device, transport, remote) {
    this.d = device;
    this.transport = transport; // 'tcp' | 'udp'
    this.remote = remote;
    this.sessionId = 0;
    this.authed = device.commKey === 0;
    this.buffer = null; // table prepared by DATA_WRRQ
    this.incoming = null; // data the client is uploading (PREPARE_DATA / DATA)
    this.closed = false;
  }

  // Returns the list of replies [{ command, data, note }] to send, in order.
  handle(pkt) {
    const p = this.d.profile;
    const c = pkt.command;
    const ok = (data, note) => [{ command: CMD.ACK_OK, data: data ?? Buffer.alloc(0), note }];

    if (c === CMD.CONNECT) {
      this.sessionId = 1 + Math.floor(Math.random() * 0xfffe);
      this.authed = this.d.commKey === 0;
      return [{ command: this.authed ? CMD.ACK_OK : CMD.ACK_UNAUTH, data: Buffer.alloc(0), note: this.authed ? 'connected' : 'comm key required' }];
    }

    if (c === CMD.AUTH) {
      this.authed = checkCommKey(pkt.data, this.d.commKey, this.sessionId);
      return [{
        command: this.authed ? CMD.ACK_OK : CMD.ACK_UNAUTH,
        data: Buffer.alloc(0),
        note: this.authed ? 'comm key accepted' : 'WRONG comm key (check the comm key set in the attendance program)',
      }];
    }

    if (c === CMD.EXIT) {
      this.closed = true;
      return ok(null, 'disconnect');
    }

    if (!this.authed && !NO_AUTH_NEEDED.has(c)) {
      return [{ command: CMD.ACK_UNAUTH, data: Buffer.alloc(0), note: 'not authenticated' }];
    }

    if (SIMPLE_OK.has(c)) return ok();

    switch (c) {
      case CMD.GET_VERSION:
        return ok(Buffer.from(p.firmware + '\0', 'latin1'), p.firmware);

      case CMD.OPTIONS_RRQ: {
        const name = pkt.data.toString('latin1').split('\0')[0];
        if (Object.hasOwn(p.options, name)) {
          const v = p.options[name];
          return ok(Buffer.from(`${name}=${v}\0`, 'latin1'), `${name}=${v}`);
        }
        if (this.d.unknownOptions === 'error') {
          return [{ command: CMD.ACK_ERROR, data: Buffer.alloc(0), note: `UNKNOWN OPTION ${name}`, flag: 'unknown-option' }];
        }
        return [{ command: CMD.ACK_OK, data: Buffer.from(`${name}=\0`, 'latin1'), note: `UNKNOWN OPTION ${name} (answered empty)`, flag: 'unknown-option' }];
      }

      case CMD.GET_TIME: {
        const b = Buffer.alloc(4);
        b.writeUInt32LE(encodeZkTime(parseLocal(nowLocal())), 0);
        return ok(b, nowLocal());
      }

      case CMD.GET_FREE_SIZES: {
        const counts = {
          users: this.d.users().length,
          fingers: 0,
          records: this.d.punches().length,
          cards: 0,
          faces: 0,
        };
        return ok(encodeFreeSizes(counts, p.caps), `users=${counts.users} records=${counts.records}`);
      }

      case CMD.GET_PINWIDTH:
        // Exactly 1 byte: clients read this reply with a 9-byte buffer (8 header + 1).
        return ok(Buffer.from([p.pinWidth]), `pin width ${p.pinWidth}`);

      case CMD.DATA_WRRQ: {
        // Request: 0x01 | table command u16 | fct i32 | ext i32
        const d = pkt.data;
        const sub = d.length >= 3 ? d.readUInt16LE(1) : -1;
        const fct = d.length >= 7 ? d.readInt32LE(3) : 0;
        const ext = d.length >= 11 ? d.readInt32LE(7) : 0;
        const { table, what, flag } = this.buildTable(sub, fct, ext);
        this.buffer = table;
        const note = `prepare ${what}: ${table.length} bytes (table ${cmdName(sub)}, fct ${fct}, ext ${ext})`;
        const directMax = this.transport === 'tcp' ? p.directDataMaxTcp : p.directDataMaxUdp;
        if (directMax > 0 && table.length <= directMax) {
          return [{ command: CMD.DATA, data: table, note: note + ', sent directly', flag }];
        }
        const r = Buffer.alloc(9);
        r.writeUInt32LE(table.length, 1);
        return [{ command: CMD.ACK_OK, data: r, note, flag }];
      }

      case CMD.DATA_RDY: {
        // Request: start i32 | size i32
        if (!this.buffer) return [{ command: CMD.ACK_ERROR, data: Buffer.alloc(0), note: 'read without prepared buffer' }];
        const start = pkt.data.readInt32LE(0);
        const size = pkt.data.readInt32LE(4);
        const chunk = this.buffer.subarray(start, start + size);
        return this.sendLarge(chunk, `chunk ${start}+${chunk.length} of ${this.buffer.length}`);
      }

      case CMD.FREE_DATA:
        this.buffer = null;
        return ok();

      // Older direct reads (no prepare step): send the whole table.
      case CMD.ATTLOG_RRQ:
      case CMD.USERTEMP_RRQ:
      case CMD.DB_RRQ: {
        const fct = pkt.data.length >= 1 ? pkt.data[0] : 0;
        const { table, what, flag } = this.buildTable(c, c === CMD.ATTLOG_RRQ ? FCT.ATTLOG : fct, 0);
        const replies = this.sendLarge(table, `direct read ${what}: ${table.length} bytes`);
        if (flag) replies[0].flag = flag;
        return replies;
      }

      case CMD.CLEAR_ATTLOG: {
        const n = this.d.store.clearDevicePunches();
        return ok(null, `clear attendance logs: ${n} punches hidden from the device view (kept in the database)`);
      }

      case CMD.CLEAR_DATA: {
        const n = this.d.store.clearDevicePunches();
        return ok(null, `clear data: ${n} punches hidden from the device view (kept); users untouched`);
      }

      // The client uploads something (users, templates...): accept and discard.
      case CMD.PREPARE_DATA: {
        const size = pkt.data.length >= 4 ? pkt.data.readUInt32LE(0) : 0;
        this.incoming = { size, parts: [] };
        return ok(null, `client will upload ${size} bytes`);
      }
      case CMD.DATA: {
        if (this.incoming) this.incoming.parts.push(Buffer.from(pkt.data));
        return ok(null, `client upload chunk ${pkt.data.length} bytes`);
      }
    }

    if (IGNORED_WRITES.has(c)) {
      this.incoming = null;
      return ok(null, `write ${cmdName(c)} accepted and ignored`);
    }

    // Not a command we know.
    const flag = isKnownCommand(c) ? 'unhandled-command' : 'unknown-command';
    if (this.d.unknownCommands === 'unknown') {
      return [{ command: CMD.ACK_UNKNOWN, data: Buffer.alloc(0), note: `${flag} -> ACK_UNKNOWN`, flag }];
    }
    return [{ command: CMD.ACK_OK, data: Buffer.alloc(0), note: `${flag} -> ACK_OK`, flag }];
  }

  buildTable(sub, fct, ext) {
    const p = this.d.profile;
    // Attendance: ATTLOG_RRQ, or the older DB_RRQ with fct ATTLOG.
    if (sub === CMD.ATTLOG_RRQ || (sub === CMD.DB_RRQ && fct === FCT.ATTLOG)) {
      const punches = this.d.punches();
      return { table: encodeAttLog(punches, p.attlogFormat), what: `${punches.length} punches (${p.attlogFormat}-byte)` };
    }
    if ((sub === CMD.USERTEMP_RRQ || sub === CMD.DB_RRQ) && fct === FCT.USER) {
      const users = this.d.users();
      return { table: encodeUsers(users, p.userFormat), what: `${users.length} users (${p.userFormat}-byte)` };
    }
    if (sub === CMD.DB_RRQ && fct === FCT.FINGERTMP) {
      return { table: emptyTable(), what: 'fingerprint templates (none)' };
    }
    if (sub === CMD.USERTEMP_RRQ) {
      return { table: emptyTable(), what: `templates fct ${fct} (none)` };
    }
    if (sub === CMD.OPLOG_RRQ) {
      return { table: emptyTable(), what: 'operation log (empty)' };
    }
    return { table: emptyTable(), what: `UNKNOWN TABLE ${cmdName(sub)} fct ${fct} (empty)`, flag: 'unknown-table' };
  }

  // PREPARE_DATA(size) -> DATA ... -> ACK_OK
  sendLarge(buf, note) {
    // 8 bytes: size u32 + 4 more. Clients skip all 8 before the data frame, so 4 would break
    // them whenever TCP delivers both frames in one read.
    const size = Buffer.alloc(8);
    size.writeUInt32LE(buf.length, 0);
    const replies = [{ command: CMD.PREPARE_DATA, data: size, note }];
    if (this.transport === 'tcp') {
      replies.push({ command: CMD.DATA, data: buf });
    } else {
      const step = this.d.profile.dataChunkUdp;
      for (let i = 0; i < buf.length; i += step) replies.push({ command: CMD.DATA, data: buf.subarray(i, i + step) });
    }
    replies.push({ command: CMD.ACK_OK, data: Buffer.alloc(0) });
    return replies;
  }
}
