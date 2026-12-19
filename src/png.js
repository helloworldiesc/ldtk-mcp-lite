"use strict";
// Minimal PNG reader/writer on top of Node's built-in zlib (no dependencies).
const zlib = require("zlib");

const SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function paeth(a, b, c) {
  const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** Decode a PNG buffer to { width, height, data: Uint8Array RGBA }. */
function decode(buf) {
  if (!buf.subarray(0, 8).equals(SIG)) throw new Error("Not a PNG file");
  let pos = 8, width, height, depth, ctype, interlace, palette = null, trns = null;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos), type = buf.toString("ascii", pos + 4, pos + 8);
    const d = buf.subarray(pos + 8, pos + 8 + len);
    if (type === "IHDR") { width = d.readUInt32BE(0); height = d.readUInt32BE(4); depth = d[8]; ctype = d[9]; interlace = d[12]; }
    else if (type === "PLTE") palette = d;
    else if (type === "tRNS") trns = d;
    else if (type === "IDAT") idat.push(d);
    else if (type === "IEND") break;
    pos += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ctype];
  const bpp = Math.max(1, (channels * depth) >> 3); // bytes per pixel for filtering
  const out = new Uint8Array(width * height * 4);

  const passes = interlace
    ? [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]]
    : [[0, 0, 1, 1]];
  let rp = 0;
  for (const [x0, y0, dx, dy] of passes) {
    const pw = Math.ceil((width - x0) / dx), ph = Math.ceil((height - y0) / dy);
    if (pw <= 0 || ph <= 0) continue;
    const stride = Math.ceil((pw * channels * depth) / 8);
    let prev = new Uint8Array(stride);
    for (let y = 0; y < ph; y++) {
      const ft = raw[rp++];
      const line = new Uint8Array(raw.subarray(rp, rp + stride));
      rp += stride;
      for (let i = 0; i < stride; i++) {
        const a = i >= bpp ? line[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
        if (ft === 1) line[i] = (line[i] + a) & 255;
        else if (ft === 2) line[i] = (line[i] + b) & 255;
        else if (ft === 3) line[i] = (line[i] + ((a + b) >> 1)) & 255;
        else if (ft === 4) line[i] = (line[i] + paeth(a, b, c)) & 255;
      }
      prev = line;
      const sample = (idx) => {
        if (depth === 8) return line[idx];
        if (depth === 16) return line[idx * 2];
        const per = 8 / depth, byte = line[Math.floor(idx / per)];
        const shift = 8 - depth * ((idx % per) + 1);
        return (byte >> shift) & ((1 << depth) - 1);
      };
      const scale = depth < 8 && ctype !== 3 ? 255 / ((1 << depth) - 1) : 1;
      for (let x = 0; x < pw; x++) {
        const o = ((y0 + y * dy) * width + (x0 + x * dx)) * 4;
        const s = x * channels;
        let r, g, b, al = 255;
        if (ctype === 3) {
          const p = sample(s);
          r = palette[p * 3]; g = palette[p * 3 + 1]; b = palette[p * 3 + 2];
          al = trns && p < trns.length ? trns[p] : 255;
        } else if (ctype === 0 || ctype === 4) {
          r = g = b = Math.round(sample(s) * scale);
          if (ctype === 4) al = sample(s + 1);
          else if (trns && depth <= 8 && trns.readUInt16BE(0) === sample(s)) al = 0;
        } else {
          r = sample(s); g = sample(s + 1); b = sample(s + 2);
          if (ctype === 6) al = sample(s + 3);
          else if (trns && depth === 8 && trns.readUInt16BE(0) === r && trns.readUInt16BE(2) === g && trns.readUInt16BE(4) === b) al = 0;
        }
        out[o] = r; out[o + 1] = g; out[o + 2] = b; out[o + 3] = al;
      }
    }
  }
  return { width, height, data: out };
}

function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

/** Encode RGBA pixels as a PNG buffer. */
function encode(width, height, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    // Sub filter: cheap and compresses tile art well
    const ro = y * (stride + 1);
    raw[ro] = 1;
    for (let i = 0; i < stride; i++) {
      const v = rgba[y * stride + i], left = i >= 4 ? rgba[y * stride + i - 4] : 0;
      raw[ro + 1 + i] = (v - left) & 255;
    }
  }
  return Buffer.concat([SIG, chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw, { level: 6 })), chunk("IEND", Buffer.alloc(0))]);
}

module.exports = { decode, encode };
