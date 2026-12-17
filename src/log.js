// Protocol log: one short line per packet on the console, full detail (with hex) in a
// daily JSON-lines file under logs/. Anything the emulator did not recognise is flagged
// so it is easy to find: search the file for "flag".
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { nowLocal } from './zk/time.js';

export class Logger {
  constructor({ dir = 'logs', console: toConsole = 'info', hexBytes = 512, file = true } = {}) {
    this.dir = dir;
    this.level = toConsole; // 'quiet' | 'info' | 'debug'
    this.hexBytes = hexBytes;
    this.file = file;
    if (file) mkdirSync(dir, { recursive: true });
  }

  info(msg) {
    if (this.level !== 'quiet') console.log(`${nowLocal()}  ${msg}`);
    this.write({ type: 'info', msg });
  }

  warn(msg) {
    console.warn(`${nowLocal()}  WARNING ${msg}`);
    this.write({ type: 'warn', msg });
  }

  // e = { dir: 'in'|'out', transport, remote, session, cmd, name, replyId, data, note, flag, checksumOk }
  packet(e) {
    const hex = e.data?.length ? e.data.subarray(0, this.hexBytes).toString('hex') : '';
    const arrow = e.dir === 'in' ? '<-' : '->';
    const flag = e.flag ? `  !! ${e.flag.toUpperCase()}` : '';
    const sum = e.checksumOk === false ? '  (bad checksum)' : '';
    const line =
      `${e.transport} ${e.remote} ${arrow} ${e.name}(${e.cmd}) s=${e.session} r=${e.replyId} ` +
      `len=${e.data?.length ?? 0}${e.note ? `  ${e.note}` : ''}${flag}${sum}`;
    if (e.flag) console.warn(`${nowLocal()}  ${line}`);
    else if (this.level === 'debug') console.log(`${nowLocal()}  ${line}${hex ? `\n      ${hex.slice(0, 160)}` : ''}`);
    else if (this.level === 'info' && e.dir === 'in') console.log(`${nowLocal()}  ${line}`);
    this.write({
      type: 'packet', dir: e.dir, transport: e.transport, remote: e.remote, session: e.session,
      cmd: e.cmd, name: e.name, replyId: e.replyId, len: e.data?.length ?? 0, note: e.note,
      flag: e.flag, checksumOk: e.checksumOk, hex,
    });
  }

  write(obj) {
    if (!this.file) return;
    const day = nowLocal().slice(0, 10);
    appendFileSync(join(this.dir, `protocol-${day}.log`), JSON.stringify({ time: nowLocal(), ...obj }) + '\n');
  }
}
