import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function makePng(rgba, size) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y += 1) {
    raw[y * (size * 4 + 1)] = 0;
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function drawIcon(size) {
  const S = 4;
  const W = size * S;
  const hi = Buffer.alloc(W * W * 4);
  const setPx = (x, y, [r, g, b, a]) => {
    if (x < 0 || y < 0 || x >= W || y >= W) return;
    const i = (y * W + x) * 4;
    const alpha = a / 255;
    hi[i] = Math.round(hi[i] * (1 - alpha) + r * alpha);
    hi[i + 1] = Math.round(hi[i + 1] * (1 - alpha) + g * alpha);
    hi[i + 2] = Math.round(hi[i + 2] * (1 - alpha) + b * alpha);
    hi[i + 3] = Math.min(255, hi[i + 3] + a);
  };
  const insideRounded = (px, py, x0, y0, x1, y1, rad) => {
    const cx = Math.max(x0 + rad, Math.min(x1 - rad, px));
    const cy = Math.max(y0 + rad, Math.min(y1 - rad, py));
    return Math.hypot(px - cx, py - cy) <= rad;
  };
  const u = W / 256;
  // Canvas transparent, dark rounded panel.
  for (let y = 0; y < W; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const px = x + 0.5;
      const py = y + 0.5;
      if (insideRounded(px, py, 12 * u, 12 * u, 244 * u, 244 * u, 46 * u)) {
        setPx(x, y, [28, 28, 30, 255]);
        if (!insideRounded(px, py, 16 * u, 16 * u, 240 * u, 240 * u, 42 * u)) setPx(x, y, [90, 90, 102, 255]);
      }
    }
  }
  const bars = [
    [40, 82, 36],
    [68, 66, 52],
    [96, 96, 22],
    [124, 52, 66],
    [152, 78, 40],
    [180, 58, 60],
  ];
  for (const [bx, by, bh] of bars) {
    for (let y = Math.floor(by * u); y < Math.ceil((by + bh) * u); y += 1) {
      for (let x = Math.floor(bx * u); x < Math.ceil((bx + 18) * u); x += 1) {
        if (insideRounded(x, y, bx * u, by * u, (bx + 18) * u, (by + bh) * u, 3 * u)) setPx(x, y, [91, 157, 255, 255]);
      }
    }
  }
  // Amber peak diamond.
  for (let y = 0; y < W; y += 1) {
    for (let x = 0; x < W; x += 1) {
      if (Math.abs(x / u - 105) + Math.abs(y / u - 82) <= 12) setPx(x, y, [245, 166, 35, 255]);
    }
  }
  // Violet cursor line.
  for (let y = Math.floor(34 * u); y < Math.ceil(204 * u); y += 1) {
    for (let x = Math.floor(198 * u); x < Math.ceil(202 * u); x += 1) setPx(x, y, [142, 124, 248, 255]);
  }

  const out = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let dy = 0; dy < S; dy += 1) {
        for (let dx = 0; dx < S; dx += 1) {
          const idx = ((y * S + dy) * W + (x * S + dx)) * 4;
          r += hi[idx]; g += hi[idx + 1]; b += hi[idx + 2]; a += hi[idx + 3];
        }
      }
      const n = S * S;
      const o = (y * size + x) * 4;
      out[o] = Math.round(r / n);
      out[o + 1] = Math.round(g / n);
      out[o + 2] = Math.round(b / n);
      out[o + 3] = Math.round(a / n);
    }
  }
  return makePng(out, size);
}

function makeIco() {
  const sizes = [256, 64, 32];
  const images = sizes.map(drawIcon);
  const header = Buffer.alloc(6 + sizes.length * 16);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(sizes.length, 4);
  let offset = header.length;
  images.forEach((img, i) => {
    const p = 6 + i * 16;
    header[p] = sizes[i] === 256 ? 0 : sizes[i];
    header[p + 1] = sizes[i] === 256 ? 0 : sizes[i];
    header[p + 2] = 0;
    header[p + 3] = 0;
    header.writeUInt16LE(1, p + 4);
    header.writeUInt16LE(32, p + 6);
    header.writeUInt32LE(img.length, p + 8);
    header.writeUInt32LE(offset, p + 12);
    offset += img.length;
  });
  return Buffer.concat([header, ...images]);
}

for (const dir of ['src-tauri/icons', 'installer-app/icons']) {
  const full = path.resolve(dir);
  fs.mkdirSync(full, { recursive: true });
  fs.writeFileSync(path.join(full, 'icon.ico'), makeIco());
  console.log('Wrote', path.join(full, 'icon.ico'));
}
