"use strict";
// Software renderer for LDtk levels: tiles, auto-tiles, IntGrid colours and entities,
// so an AI agent can *see* the level it is editing.
const fs = require("fs");
const path = require("path");
const png = require("./png");
const { levelWorldPos } = require("./project");

const imgCache = new Map();
function loadImage(file) {
  let st;
  try { st = fs.statSync(file); } catch { return null; }
  const key = file + "|" + st.mtimeMs;
  if (!imgCache.has(key)) {
    try { imgCache.set(key, png.decode(fs.readFileSync(file))); } catch { imgCache.set(key, null); }
  }
  return imgCache.get(key);
}

function hexToRgb(hex) {
  const n = parseInt(String(hex || "#000000").replace("#", ""), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

class Canvas {
  constructor(w, h) { this.w = w; this.h = h; this.d = new Uint8Array(w * h * 4); }
  fill(rgb, a = 255) { for (let i = 0; i < this.w * this.h; i++) this.blend(i * 4, rgb[0], rgb[1], rgb[2], a); }
  blend(o, r, g, b, a) {
    if (a <= 0) return;
    const d = this.d;
    if (a >= 255) { d[o] = r; d[o + 1] = g; d[o + 2] = b; d[o + 3] = 255; return; }
    const al = a / 255, da = d[o + 3] / 255, oa = al + da * (1 - al);
    if (oa <= 0) return;
    d[o] = Math.round((r * al + d[o] * da * (1 - al)) / oa);
    d[o + 1] = Math.round((g * al + d[o + 1] * da * (1 - al)) / oa);
    d[o + 2] = Math.round((b * al + d[o + 2] * da * (1 - al)) / oa);
    d[o + 3] = Math.round(oa * 255);
  }
  px(x, y, rgb, a = 255) {
    x = Math.floor(x); y = Math.floor(y);
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    this.blend((y * this.w + x) * 4, rgb[0], rgb[1], rgb[2], a);
  }
  rect(x, y, w, h, rgb, a = 255) {
    const x0 = Math.max(0, Math.floor(x)), y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(this.w, Math.floor(x + w)), y1 = Math.min(this.h, Math.floor(y + h));
    for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) this.blend((yy * this.w + xx) * 4, rgb[0], rgb[1], rgb[2], a);
  }
  outline(x, y, w, h, rgb, a = 255) {
    this.rect(x, y, w, 1, rgb, a); this.rect(x, y + h - 1, w, 1, rgb, a);
    this.rect(x, y + 1, 1, h - 2, rgb, a); this.rect(x + w - 1, y + 1, 1, h - 2, rgb, a);
  }
  /** Draw a region of an image. flips: bit0 = X, bit1 = Y. dw/dh scale the region. */
  image(img, sx, sy, sw, sh, dx, dy, flips = 0, alpha = 1, dw = sw, dh = sh) {
    for (let y = 0; y < dh; y++) {
      const ty = Math.floor(dy + y);
      if (ty < 0 || ty >= this.h) continue;
      let syy = Math.floor((y * sh) / dh); if (flips & 2) syy = sh - 1 - syy;
      for (let x = 0; x < dw; x++) {
        const tx = Math.floor(dx + x);
        if (tx < 0 || tx >= this.w) continue;
        let sxx = Math.floor((x * sw) / dw); if (flips & 1) sxx = sw - 1 - sxx;
        const ix = sx + sxx, iy = sy + syy;
        if (ix < 0 || iy < 0 || ix >= img.width || iy >= img.height) continue;
        const so = (iy * img.width + ix) * 4;
        this.blend((ty * this.w + tx) * 4, img.data[so], img.data[so + 1], img.data[so + 2], img.data[so + 3] * alpha);
      }
    }
  }
  scaled(f) {
    const w = Math.max(1, Math.round(this.w * f)), h = Math.max(1, Math.round(this.h * f));
    const c = new Canvas(w, h);
    for (let y = 0; y < h; y++) {
      const sy = Math.min(this.h - 1, Math.floor(y / f));
      for (let x = 0; x < w; x++) {
        const sx = Math.min(this.w - 1, Math.floor(x / f));
        const so = (sy * this.w + sx) * 4, o = (y * w + x) * 4;
        c.d[o] = this.d[so]; c.d[o + 1] = this.d[so + 1]; c.d[o + 2] = this.d[so + 2]; c.d[o + 3] = this.d[so + 3];
      }
    }
    return c;
  }
  blit(src, dx, dy) {
    for (let y = 0; y < src.h; y++) for (let x = 0; x < src.w; x++) {
      const tx = dx + x, ty = dy + y;
      if (tx < 0 || ty < 0 || tx >= this.w || ty >= this.h) continue;
      const so = (y * src.w + x) * 4;
      this.blend((ty * this.w + tx) * 4, src.d[so], src.d[so + 1], src.d[so + 2], src.d[so + 3]);
    }
  }
  toPng() { return png.encode(this.w, this.h, this.d); }
}

// 3x5 digit font for grid coordinates
const FONT = {
  0: "111101101101111", 1: "010110010010111", 2: "111001111100111", 3: "111001111001111", 4: "101101111001001",
  5: "111100111001111", 6: "111100111101111", 7: "111001001001001", 8: "111101111101111", 9: "111101111001111", "-": "000000111000000",
};
function text(c, str, x, y, rgb, s = 1) {
  for (const ch of String(str)) {
    const g = FONT[ch];
    if (g) for (let i = 0; i < 15; i++) if (g[i] === "1") c.rect(x + (i % 3) * s, y + Math.floor(i / 3) * s, s, s, rgb);
    x += 4 * s;
  }
}


// 5x7 font for entity labels (upper case; lower case is drawn as upper case)
const F5 = (() => {
  const g = {
    A: "01110100011000111111100011000110001", B: "11110100011000111110100011000111110", C: "01110100011000010000100001000101110",
    D: "11110100011000110001100011000111110", E: "11111100001000011110100001000011111", F: "11111100001000011110100001000010000",
    G: "01110100011000010111100011000101111", H: "10001100011000111111100011000110001", I: "01110001000010000100001000010001110",
    J: "00111000100001000010000101001001100", K: "10001100101010011000101001001010001", L: "10000100001000010000100001000011111",
    M: "10001110111010110101100011000110001", N: "10001100011100110101100111000110001", O: "01110100011000110001100011000101110",
    P: "11110100011000111110100001000010000", Q: "01110100011000110001101011001001101", R: "11110100011000111110101001001010001",
    S: "01111100001000001110000010000111110", T: "11111001000010000100001000010000100", U: "10001100011000110001100011000101110",
    V: "10001100011000110001100010101000100", W: "10001100011000110101101011010101010", X: "10001100010101000100010101000110001",
    Y: "10001100010101000100001000010000100", Z: "11111000010001000100010001000011111",
    0: "01110100011001110101110011000101110", 1: "00100011000010000100001000010001110", 2: "01110100010000100010001000100011111",
    3: "11111000100010000010000011000101110", 4: "00010001100101010010111110001000010", 5: "11111100001111000001000011000101110",
    6: "00110010001000011110100011000101110", 7: "11111000010001000100010000100001000", 8: "01110100011000101110100011000101110",
    9: "01110100011000101111000010001001100", _: "00000000000000000000000000000011111", "-": "00000000000000011111000000000000000",
    "=": "00000000001111100000111110000000000", ":": "00000011000110000000011000110000000", ".": "00000000000000000000000000110001100",
    ",": "00000000000000000000011000010001000", "/": "00000000010001000100010001000000000", "#": "01010010101111101010111110101001010",
    "?": "01110100010000100010001000000000100", "(": "00010001000100001000010000010000010", ")": "01000001000001000010000100010001000",
    "+": "00000001000010011111001000010000000", " ": "00000000000000000000000000000000000",
  };
  return g;
})();
function label(c, str, x, y, rgb, s = 1) {
  for (const ch of String(str).toUpperCase()) {
    const g = F5[ch] || F5["?"];
    for (let i = 0; i < 35; i++) if (g[i] === "1") c.rect(x + (i % 5) * s, y + Math.floor(i / 5) * s, s, s, rgb);
    x += 6 * s;
  }
}
const labelWidth = (str, s = 1) => String(str).length * 6 * s - s;

/** What LDtk would show next to an entity: its name, then enum values and fields displayed in the editor. */
function entityLabel(proj, ed, e) {
  const bits = [ed ? ed.identifier : e.__identifier];
  for (const fi of e.fieldInstances || []) {
    const fd = ed && ed.fieldDefs.find((f) => f.uid === fi.defUid);
    if (!fd || fi.__value == null || (Array.isArray(fi.__value) && !fi.__value.length)) continue;
    const isEnum = /Enum\./.test(fd.__type);
    const shown = fd.editorDisplayMode === "ValueOnly" || fd.editorDisplayMode === "NameAndValue";
    if (!isEnum && !shown) continue;
    const t = fd.__type.replace(/^Array<(.*)>$/, "$1");
    if (!isEnum && !/^(Int|Float|Bool|String|Multilines)$/.test(t)) continue;
    const v = Array.isArray(fi.__value) ? fi.__value.join(",") : String(fi.__value);
    bits.push((fd.editorDisplayMode === "NameAndValue" && !isEnum) || t === "Bool" ? `${fd.identifier}=${v}` : v);
  }
  const out = bits.join(" ").replace(/\s+/g, " ");
  return out.length > 24 ? out.slice(0, 23) + "." : out;
}

function tilesetImage(proj, uid) {
  const td = proj.tilesetDef(uid);
  if (!td || !td.relPath) return null;
  return loadImage(path.resolve(proj.dir, td.relPath));
}

/**
 * Render a level. opts: { layers?: string[] (only these), hide?: string[], showIntGrid?: bool,
 * entities?: bool (default true), grid?: bool, scale?: number, maxSize?: number }
 */
function renderLevel(proj, level, opts = {}) {
  const c = new Canvas(level.pxWid, level.pxHei);
  c.fill(hexToRgb(level.__bgColor || proj.json.defaultLevelBgColor));
  if (level.bgRelPath) {
    const bg = loadImage(path.resolve(proj.dir, level.bgRelPath));
    const p = level.__bgPos;
    if (bg && p) c.image(bg, Math.round(p.cropRect[0]), Math.round(p.cropRect[1]), Math.round(p.cropRect[2]), Math.round(p.cropRect[3]), p.topLeftPx[0], p.topLeftPx[1], 0, 1, Math.round(p.cropRect[2] * p.scale[0]), Math.round(p.cropRect[3] * p.scale[1]));
  }
  const missing = new Set();
  const labels = [];
  const want = opts.layers && opts.layers.map((s) => s.toLowerCase());
  const hide = (opts.hide || []).map((s) => s.toLowerCase());
  const layers = [...level.layerInstances].reverse(); // last = bottom
  for (const li of layers) {
    const name = li.__identifier.toLowerCase();
    if (want && !want.includes(name)) continue;
    if (hide.includes(name) || li.visible === false) continue;
    const ld = proj.layerDef(li.layerDefUid);
    const op = li.__opacity ?? 1;
    const ox = li.__pxTotalOffsetX + (li.pxOffsetX || 0), oy = li.__pxTotalOffsetY + (li.pxOffsetY || 0);
    const g = li.__gridSize;
    const tilesetUid = li.overrideTilesetUid ?? li.__tilesetDefUid;
    const tiles = li.__type === "Tiles" ? li.gridTiles : li.autoLayerTiles;
    if (li.__type === "IntGrid" && (opts.showIntGrid || !tiles.length)) {
      const colors = new Map(ld.intGridValues.map((v) => [v.value, hexToRgb(v.color)]));
      for (let i = 0; i < li.intGridCsv.length; i++) {
        const v = li.intGridCsv[i];
        if (!v) continue;
        const x = i % li.__cWid, y = Math.floor(i / li.__cWid);
        c.rect(ox + x * g, oy + y * g, g, g, colors.get(v) || [255, 0, 255], 255 * op * (tiles.length ? 0.55 : 1));
      }
    }
    if (tiles && tiles.length && tilesetUid != null) {
      const img = tilesetImage(proj, tilesetUid);
      const td = proj.tilesetDef(tilesetUid);
      if (!img) missing.add(td ? td.relPath : `tileset ${tilesetUid}`);
      else {
        const ts = td.tileGridSize;
        if (li.__type === "IntGrid" && opts.showIntGrid) continue;
        for (const t of tiles) c.image(img, t.src[0], t.src[1], ts, ts, ox + t.px[0], oy + t.px[1], t.f, op * (t.a ?? 1), g, g);
      }
    }
    if (li.__type === "Entities" && opts.entities !== false) {
      for (const e of li.entityInstances) {
        const ed = proj.entityDef(e.defUid);
        const col = hexToRgb(e.__smartColor || (ed && ed.color));
        const x = ox + e.px[0] - e.__pivot[0] * e.width, y = oy + e.px[1] - e.__pivot[1] * e.height;
        let drew = false;
        if (e.__tile) {
          const img = tilesetImage(proj, e.__tile.tilesetUid);
          if (img) {
            const r = e.__tile;
            // fit inside the entity box, keep aspect ratio
            const s = Math.min(e.width / r.w, e.height / r.h);
            const dw = Math.max(1, Math.round(r.w * s)), dh = Math.max(1, Math.round(r.h * s));
            c.image(img, r.x, r.y, r.w, r.h, x + (e.width - dw) * e.__pivot[0], y + (e.height - dh) * e.__pivot[1], 0, op, dw, dh);
            drew = true;
          }
        }
        if (!drew) c.rect(x, y, e.width, e.height, col, 110 * op);
        c.outline(x, y, Math.max(2, e.width), Math.max(2, e.height), col, 255 * op);
        if (opts.labels !== false) labels.push({ x, y, w: e.width, h: e.height, text: entityLabel(proj, ed, e), col });
      }
    }
  }
  // Scale: integer zoom for small levels, shrink big ones
  const maxSize = opts.maxSize || 1600;
  let scale = opts.scale;
  if (!scale) {
    const longest = Math.max(level.pxWid, level.pxHei);
    scale = longest * 2 <= maxSize ? Math.min(4, Math.floor(maxSize / longest)) : Math.min(1, maxSize / longest);
  }
  let out = scale === 1 ? c : c.scaled(scale);
  if (labels.length) drawLabels(out, labels, scale);
  if (opts.grid) out = addGrid(out, level, proj, scale, opts.gridLayer);
  return { png: out.toPng(), width: out.w, height: out.h, scale, missingImages: [...missing] };
}

/** Entity names above their boxes, on a dark tag, nudged up when they would overlap another label. */
function drawLabels(c, labels, scale) {
  const s = Math.max(c.w, c.h) >= 900 ? 2 : 1;
  const h = 7 * s + 2 * s, placed = [];
  const hit = (a) => placed.some((b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y);
  for (const l of labels) {
    const w = labelWidth(l.text, s) + 2 * s;
    const cx = (l.x + l.w / 2) * scale;
    const r = { x: Math.round(Math.min(Math.max(0, cx - w / 2), c.w - w)), y: Math.round(l.y * scale) - h - s, w, h };
    for (let i = 0; i < 6 && hit(r); i++) r.y -= h + s;
    if (r.y < 0) { r.y = Math.round((l.y + l.h) * scale) + s; while (hit(r) && r.y < c.h) r.y += h + s; }
    if (r.y + h > c.h) r.y = c.h - h;
    placed.push(r);
    c.rect(r.x, r.y, r.w, r.h, [16, 16, 24], 200);
    c.rect(r.x, r.y + r.h - s, r.w, s, l.col, 255);
    label(c, l.text, r.x + s, r.y + s, [255, 255, 255], s);
  }
}

function addGrid(c, level, proj, scale, layerName) {
  const li = layerName ? proj.layerInst(level, layerName) : level.layerInstances.find((l) => l.__type === "IntGrid") || level.layerInstances[0];
  const g = li.__gridSize * scale;
  const margin = 18;
  const out = new Canvas(c.w + margin, c.h + margin);
  out.fill([24, 24, 32]);
  out.blit(c, margin, margin);
  const fine = g >= 6;
  for (let x = 0; x <= li.__cWid; x++) {
    const major = x % 5 === 0;
    if (!major && !fine) continue;
    out.rect(margin + Math.round(x * g), margin, 1, c.h, major ? [255, 255, 255] : [0, 0, 0], major ? 70 : 40);
    if (x % (g >= 12 ? 5 : 10) === 0 && x < li.__cWid) text(out, x, margin + Math.round(x * g) + 2, 6, [220, 220, 230]);
  }
  for (let y = 0; y <= li.__cHei; y++) {
    const major = y % 5 === 0;
    if (!major && !fine) continue;
    out.rect(margin, margin + Math.round(y * g), c.w, 1, major ? [255, 255, 255] : [0, 0, 0], major ? 70 : 40);
    if (y % (g >= 12 ? 5 : 10) === 0 && y < li.__cHei) text(out, y, 2, margin + Math.round(y * g) + 2, [220, 220, 230]);
  }
  return out;
}

/** Render every level of a world (one depth) as a map, levels drawn at their world positions. */
function renderWorld(proj, world, opts = {}) {
  const depth = opts.depth ?? 0;
  const levels = world.levels.filter((l) => (l.worldDepth || 0) === depth);
  if (!levels.length) throw new Error(`No levels at depth ${depth}`);
  const pos = levels.map((l) => levelWorldPos(proj, world, l));
  const minX = Math.min(...pos.map((p) => p[0])), minY = Math.min(...pos.map((p) => p[1]));
  const maxX = Math.max(...levels.map((l, i) => pos[i][0] + l.pxWid)), maxY = Math.max(...levels.map((l, i) => pos[i][1] + l.pxHei));
  const maxSize = opts.maxSize || 1600;
  const scale = Math.min(1, maxSize / Math.max(maxX - minX, maxY - minY));
  const pad = 8;
  const out = new Canvas(Math.ceil((maxX - minX) * scale) + pad * 2, Math.ceil((maxY - minY) * scale) + pad * 2);
  out.fill([30, 30, 40]);
  levels.forEach((l, i) => {
    const r = renderLevel(proj, l, { scale, entities: opts.entities !== false, labels: false });
    const img = png.decode(r.png);
    const cv = new Canvas(img.width, img.height); cv.d = img.data;
    const x = pad + Math.round((pos[i][0] - minX) * scale), y = pad + Math.round((pos[i][1] - minY) * scale);
    out.blit(cv, x, y);
    out.outline(x, y, cv.w, cv.h, [255, 255, 255], 120);
  });
  return { png: out.toPng(), width: out.w, height: out.h, scale, levels: levels.map((l, i) => ({ identifier: l.identifier, x: pad + Math.round((pos[i][0] - minX) * scale), y: pad + Math.round((pos[i][1] - minY) * scale) })) };
}

module.exports = { renderLevel, renderWorld, Canvas };
