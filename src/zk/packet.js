// Packet layout (all little-endian):
//   command u16 | checksum u16 | session id u16 | reply id u16 | data...
// Over TCP each packet is wrapped in: 50 50 82 7d | payload length u32.

export const TCP_MAGIC = Buffer.from([0x50, 0x50, 0x82, 0x7d]);
const USHRT_MAX = 65535;

// Same checksum as pyzk and node-zklib, which real terminals accept.
export function checksum(buf) {
  let sum = 0;
  let i = 0;
  for (; i + 1 < buf.length; i += 2) {
    sum += buf.readUInt16LE(i);
    sum %= USHRT_MAX;
  }
  if (i < buf.length) {
    sum += buf[i];
    sum %= USHRT_MAX;
  }
  return USHRT_MAX - sum - 1;
}

export function buildPacket(command, sessionId, replyId, data = Buffer.alloc(0)) {
  const buf = Buffer.alloc(8 + data.length);
  buf.writeUInt16LE(command, 0);
  buf.writeUInt16LE(0, 2);
  buf.writeUInt16LE(sessionId & 0xffff, 4);
  buf.writeUInt16LE(replyId & 0xffff, 6);
  data.copy(buf, 8);
  buf.writeUInt16LE(checksum(buf), 2);
  return buf;
}

export function parsePacket(buf) {
  if (buf.length < 8) throw new Error(`packet too short (${buf.length} bytes)`);
  const command = buf.readUInt16LE(0);
  const sum = buf.readUInt16LE(2);
  const sessionId = buf.readUInt16LE(4);
  const replyId = buf.readUInt16LE(6);
  const data = buf.subarray(8);
  const copy = Buffer.from(buf);
  copy.writeUInt16LE(0, 2);
  let checksumOk = checksum(copy) === sum;
  if (!checksumOk) {
    // pyzk (and maybe other clients) compute the checksum before incrementing the reply id.
    copy.writeUInt16LE((replyId + 0xffff - 1) % 0xffff, 6);
    checksumOk = checksum(copy) === sum;
  }
  return { command, checksum: sum, checksumOk, sessionId, replyId, data };
}

export function wrapTcp(packet) {
  const head = Buffer.alloc(8);
  TCP_MAGIC.copy(head, 0);
  head.writeUInt32LE(packet.length, 4);
  return Buffer.concat([head, packet]);
}

// Splits a TCP byte stream into packets. Keeps partial data between calls.
export class TcpFramer {
  constructor() {
    this.pending = Buffer.alloc(0);
  }

  push(chunk) {
    this.pending = Buffer.concat([this.pending, chunk]);
    const packets = [];
    const garbage = [];
    for (;;) {
      if (this.pending.length < 8) break;
      if (!this.pending.subarray(0, 4).equals(TCP_MAGIC)) {
        // Resynchronise on the next magic header.
        const next = this.pending.indexOf(TCP_MAGIC, 1);
        const cut = next === -1 ? this.pending.length : next;
        garbage.push(this.pending.subarray(0, cut));
        this.pending = this.pending.subarray(cut);
        continue;
      }
      const len = this.pending.readUInt32LE(4);
      if (this.pending.length < 8 + len) break;
      packets.push(this.pending.subarray(8, 8 + len));
      this.pending = this.pending.subarray(8 + len);
    }
    return { packets, garbage };
  }
}
