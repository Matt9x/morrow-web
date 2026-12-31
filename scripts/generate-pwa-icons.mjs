// Deterministic zero-dependency generator for Morrow PWA icons.
// Re-uses the exact 32×32 ridge geometry from apps/web/public/favicon.svg and writes
// SVG + standard/maskable PNG + Apple touch PNG icons into apps/web/public/icons/.
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const outDir = join(dirname(fileURLToPath(import.meta.url)), '../apps/web/public/icons');
mkdirSync(outDir, { recursive: true });

const BG = [0x1e, 0x3a, 0x2f];
const IVORY = [0xf5, 0xf2, 0xea];

const iconSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512" role="img" aria-label="向野 Morrow">
  <title>向野 Morrow</title>
  <g transform="scale(16)">
    <rect width="32" height="32" rx="6" fill="#1E3A2F"/>
    <g fill="none" stroke="#F5F2EA" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round">
      <path d="M3 20.8C7.6 20.6 10.4 18.8 13.8 17.8 17.2 16.8 21 13.2 22.4 11.8 24 12.1 26.4 13.6 29 15.4"/>
      <path d="M3 23.6C7.6 23.4 10.6 21.6 14 20.6 17.4 19.6 20.8 16.6 22 15.2 23.7 15.5 26.2 16.8 29 18.8"/>
      <path d="M3 26.6C7.6 26.4 10.8 24.6 14.2 23.6 17.6 22.6 20.4 20.4 21.4 18.8 23.2 19.1 25.8 20.4 29 22.4"/>
      <path d="M3 29.4C7.6 29.2 11 27.4 14.4 26.4 17.8 25.4 20 23.6 20.8 22.4 22.6 22.7 25.8 23.8 29 25.8"/>
    </g>
    <circle cx="22.4" cy="7.2" r="1.6" fill="#F5F2EA"/>
  </g>
</svg>
`;
writeFileSync(join(outDir, 'icon.svg'), iconSvg, 'utf8');

// --- Pure Node PNG encoder (RGBA, filter 0) ---
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  crcTable[n] = c >>> 0;
}
function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = crcTable[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const typeBytes = Buffer.from(type, 'ascii');
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  typeBytes.copy(out, 4);
  Buffer.from(data).copy(out, 8);
  out.writeUInt32BE(crc32(Buffer.concat([typeBytes, Buffer.from(data)])), 8 + data.length);
  return out;
}
function encodePng(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0; // 8-bit RGBA
  const stride = size * 4;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (stride + 1)] = 0;
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1);
  }
  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', new Uint8Array(0)),
  ]);
}

// --- Rasterize exact 32×32 cubic ridge paths with supersampling ---
const ridgeSegments = [
  [[3, 20.8], [7.6, 20.6, 10.4, 18.8, 13.8, 17.8], [17.2, 16.8, 21, 13.2, 22.4, 11.8], [24, 12.1, 26.4, 13.6, 29, 15.4]],
  [[3, 23.6], [7.6, 23.4, 10.6, 21.6, 14, 20.6], [17.4, 19.6, 20.8, 16.6, 22, 15.2], [23.7, 15.5, 26.2, 16.8, 29, 18.8]],
  [[3, 26.6], [7.6, 26.4, 10.8, 24.6, 14.2, 23.6], [17.6, 22.6, 20.4, 20.4, 21.4, 18.8], [23.2, 19.1, 25.8, 20.4, 29, 22.4]],
  [[3, 29.4], [7.6, 29.2, 11, 27.4, 14.4, 26.4], [17.8, 25.4, 20, 23.6, 20.8, 22.4], [22.6, 22.7, 25.8, 23.8, 29, 25.8]],
];
function cubic(p0, p1, p2, p3, t) {
  const u = 1 - t;
  return [u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0],
    u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1]];
}
const ridgePoints = ridgeSegments.map(([start, ...segments]) => {
  const pts = [start];
  let cur = start;
  for (const seg of segments) {
    const p1 = [seg[0], seg[1]]; const p2 = [seg[2], seg[3]]; const end = [seg[4], seg[5]];
    for (let i = 1; i <= 40; i++) pts.push(cubic(cur, p1, p2, end, i / 40));
    cur = end;
  }
  return pts;
});
const polylineSegments = ridgePoints.flatMap(pts => pts.slice(1).map((p, i) => [pts[i], p]));

function segDistanceSq(px, py, a, b) {
  const vx = b[0] - a[0]; const vy = b[1] - a[1];
  const len2 = vx * vx + vy * vy || 1e-9;
  let t = ((px - a[0]) * vx + (py - a[1]) * vy) / len2;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const dx = px - (a[0] + t * vx); const dy = py - (a[1] + t * vy);
  return dx * dx + dy * dy;
}

const pad = 0.75;
const segBounds = polylineSegments.map(([aPt, bPt]) => [
  Math.min(aPt[0], bPt[0]) - pad, Math.min(aPt[1], bPt[1]) - pad,
  Math.max(aPt[0], bPt[0]) + pad, Math.max(aPt[1], bPt[1]) + pad,
  aPt, bPt,
]);

function renderIcon(size, { artScale, roundedRadiusRatio, fullBleed }) {
  const rgba = new Uint8Array(size * size * 4);
  // Map icon pixel coordinates into the 32-unit brand coordinate system.
  const modelPerPx = 32 / (size * artScale);
  const strokeHalfSq = (1.25 / 2) ** 2;
  const starR = 1.6;
  const cornerR = roundedRadiusRatio * size;
  const ss = 4; // 4×4 subpixel anti-aliasing

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let rSum = 0, gSum = 0, bSum = 0, aSum = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const px = x + (sx + 0.5) / ss;
          const py = y + (sy + 0.5) / ss;
          // Background rounded-rect coverage
          let bgAlpha = 1;
          if (!fullBleed && cornerR > 0) {
            const cx = Math.max(cornerR, Math.min(size - cornerR, px));
            const cy = Math.max(cornerR, Math.min(size - cornerR, py));
            bgAlpha = Math.hypot(px - cx, py - cy) <= cornerR ? 1 : 0;
          }
          let r = BG[0], g = BG[1], b = BG[2], a = bgAlpha;

          const mx = (px - size / 2) * modelPerPx + 16;
          const my = (py - size / 2) * modelPerPx + 16;
          let inInk = false;
          if (my >= 6 && my <= 31 && mx >= 1 && mx <= 31) {
            for (const b of segBounds) {
              if (mx < b[0] || my < b[1] || mx > b[2] || my > b[3]) continue;
              if (segDistanceSq(mx, my, b[4], b[5]) <= strokeHalfSq) { inInk = true; break; }
            }
          }
          if (Math.hypot(mx - 22.4, my - 7.2) <= starR) inInk = true;
          if (inInk && a > 0) { r = IVORY[0]; g = IVORY[1]; b = IVORY[2]; }
          rSum += r * a; gSum += g * a; bSum += b * a; aSum += a;
        }
      }
      const count = ss * ss;
      const idx = (y * size + x) * 4;
      const avgA = aSum / count;
      if (avgA > 0) {
        rgba[idx] = Math.round(rSum / aSum);
        rgba[idx + 1] = Math.round(gSum / aSum);
        rgba[idx + 2] = Math.round(bSum / aSum);
      }
      rgba[idx + 3] = Math.round(avgA * 255);
    }
  }
  return rgba;
}

const targets = [
  ['icon-192.png', 192, { artScale: 1, roundedRadiusRatio: 0.2, fullBleed: false }],
  ['icon-512.png', 512, { artScale: 1, roundedRadiusRatio: 0.2, fullBleed: false }],
  // Maskable icons: full-bleed background and artwork inside the 80% safe-zone circle.
  ['icon-maskable-192.png', 192, { artScale: 0.68, roundedRadiusRatio: 0, fullBleed: true }],
  ['icon-maskable-512.png', 512, { artScale: 0.68, roundedRadiusRatio: 0, fullBleed: true }],
  // Apple touch icons are composited over black by iOS if alpha exists, so always full-bleed.
  ['apple-touch-icon.png', 180, { artScale: 0.8, roundedRadiusRatio: 0, fullBleed: true }],
];

for (const [name, size, opts] of targets) {
  const png = encodePng(size, renderIcon(size, opts));
  writeFileSync(join(outDir, name), png);
  console.log(`wrote icons/${name} (${png.length} bytes)`);
}
console.log('wrote icons/icon.svg');
