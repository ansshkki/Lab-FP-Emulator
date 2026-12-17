// The comm key ("communication password") check.
// The client scrambles the numeric key with the session id and a random "ticks" byte,
// and sends 4 bytes in CMD_AUTH. The device recomputes it with the same ticks byte.

export function makeCommKey(key, sessionId, ticks = 50) {
  key = Number(key) >>> 0;
  let k = 0;
  for (let i = 0; i < 32; i++) {
    k = key & (1 << i) ? ((k << 1) | 1) >>> 0 : (k << 1) >>> 0;
  }
  k = (k + (sessionId >>> 0)) >>> 0;

  const b = Buffer.alloc(4);
  b.writeUInt32LE(k, 0);
  const x = Buffer.from([b[0] ^ 0x5a, b[1] ^ 0x4b, b[2] ^ 0x53, b[3] ^ 0x4f]); // "ZKSO"
  // swap the two 16-bit halves
  const s = Buffer.from([x[2], x[3], x[0], x[1]]);
  const t = ticks & 0xff;
  return Buffer.from([s[0] ^ t, s[1] ^ t, t, s[3] ^ t]);
}

export function checkCommKey(received, key, sessionId) {
  if (!received || received.length < 4) return false;
  const ticks = received[2];
  return makeCommKey(key, sessionId, ticks).equals(received.subarray(0, 4));
}
