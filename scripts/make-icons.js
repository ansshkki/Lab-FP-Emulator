// Draws the app icons (a white check mark in a ring on teal) as PNG files.  npm run icons
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';

const OUT = 'public/app/icons';
const BG = [15, 118, 110]; // teal-700
const FG = [255, 255, 255];

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

// Coordinates in 0..1. `scale` shrinks the drawing toward the centre (maskable icons need a safe zone).
function draw(size, { rounded, scale }) {
  const buf = Buffer.alloc(size * size * 4);
  const S = 4; // supersampling
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let bg = 0, fg = 0;
      for (let sy = 0; sy < S; sy++) {
        for (let sx = 0; sx < S; sx++) {
          const u = (x + (sx + 0.5) / S) / size, v = (y + (sy + 0.5) / S) / size;
          // background: full square, or rounded square
          let inBg = true;
          if (rounded) {
            const r = 0.18, cx = Math.min(Math.max(u, r), 1 - r), cy = Math.min(Math.max(v, r), 1 - r);
            inBg = Math.hypot(u - cx, v - cy) <= r;
          }
          if (!inBg) continue;
          bg++;
          const pu = (u - 0.5) / scale + 0.5, pv = (v - 0.5) / scale + 0.5;
          const ring = Math.abs(Math.hypot(pu - 0.5, pv - 0.5) - 0.33) < 0.035;
          const check =
            segDist(pu, pv, 0.36, 0.51, 0.46, 0.61) < 0.042 || segDist(pu, pv, 0.46, 0.61, 0.65, 0.41) < 0.042;
          if (ring || check) fg++;
        }
      }
      const n = S * S, i = (y * size + x) * 4;
      const a = bg / n, f = bg ? fg / bg : 0;
      for (let c = 0; c < 3; c++) buf[i + c] = Math.round(BG[c] * (1 - f) + FG[c] * f);
      buf[i + 3] = Math.round(a * 255);
    }
  }
  return png(size, buf);
}

mkdirSync(OUT, { recursive: true });
writeFileSync(`${OUT}/icon-192.png`, draw(192, { rounded: true, scale: 1 }));
writeFileSync(`${OUT}/icon-512.png`, draw(512, { rounded: true, scale: 1 }));
writeFileSync(`${OUT}/maskable-512.png`, draw(512, { rounded: false, scale: 0.78 }));
writeFileSync(`${OUT}/apple-touch-icon.png`, draw(180, { rounded: false, scale: 0.9 }));
console.log(`icons written to ${OUT}`);
