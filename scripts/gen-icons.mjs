// Generates static/icons/icon{16,32,48,128}.png: a crosshair on a rounded square.
// Run once with `node scripts/gen-icons.mjs`; the PNGs are committed. No image libraries needed.
import { writeFileSync, mkdirSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const outDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'static', 'icons');
mkdirSync(outDir, { recursive: true });

const BG = [24, 24, 27];
const FG = [250, 204, 21];

/** Coverage (0..1) of the shape at normalized coords (x, y in -1..1). */
function shape(x, y) {
  const r = Math.hypot(x, y);
  const ring = Math.abs(r - 0.55) < 0.09;
  const dot = r < 0.12;
  const crossH = Math.abs(y) < 0.06 && Math.abs(x) > 0.3 && Math.abs(x) < 0.82;
  const crossV = Math.abs(x) < 0.06 && Math.abs(y) > 0.3 && Math.abs(y) < 0.82;
  return ring || dot || crossH || crossV ? 1 : 0;
}
function insideRoundedSquare(x, y) {
  const k = 0.75; // corner start
  const dx = Math.max(Math.abs(x) - k, 0);
  const dy = Math.max(Math.abs(y) - k, 0);
  return Math.hypot(dx, dy) <= 1 - k;
}

function render(size) {
  const ss = 4; // supersampling for anti-aliasing
  const rows = [];
  for (let py = 0; py < size; py++) {
    const row = Buffer.alloc(1 + size * 4); // filter byte + RGBA
    for (let px = 0; px < size; px++) {
      let fg = 0;
      let inside = 0;
      for (let sy = 0; sy < ss; sy++)
        for (let sx = 0; sx < ss; sx++) {
          const x = ((px + (sx + 0.5) / ss) / size) * 2 - 1;
          const y = ((py + (sy + 0.5) / ss) / size) * 2 - 1;
          if (insideRoundedSquare(x, y)) {
            inside++;
            fg += shape(x, y);
          }
        }
      const n = ss * ss;
      const t = inside ? fg / inside : 0;
      const o = 1 + px * 4;
      for (let c = 0; c < 3; c++) row[o + c] = Math.round(BG[c] * (1 - t) + FG[c] * t);
      row[o + 3] = Math.round((inside / n) * 255);
    }
    rows.push(row);
  }
  return png(size, size, Buffer.concat(rows));
}

function crc32(buf) {
  let c = ~0;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(w, h, raw) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

for (const s of [16, 32, 48, 128]) writeFileSync(join(outDir, `icon${s}.png`), render(s));
console.info('icons written to', outDir);
