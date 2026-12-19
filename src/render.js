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
  if (opts.grid) out = addGrid(out, level, proj, scale, opts.gridLayer);
  return { png: out.toPng(), width: out.w, height: out.h, scale, missingImages: [...missing] };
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
    const r = renderLevel(proj, l, { scale, entities: opts.entities !== false });
    const img = png.decode(r.png);
    const cv = new Canvas(img.width, img.height); cv.d = img.data;
    const x = pad + Math.round((pos[i][0] - minX) * scale), y = pad + Math.round((pos[i][1] - minY) * scale);
    out.blit(cv, x, y);
    out.outline(x, y, cv.w, cv.h, [255, 255, 255], 120);
  });
  return { png: out.toPng(), width: out.w, height: out.h, scale, levels: levels.map((l, i) => ({ identifier: l.identifier, x: pad + Math.round((pos[i][0] - minX) * scale), y: pad + Math.round((pos[i][1] - minY) * scale) })) };
}

module.exports = { renderLevel, renderWorld, Canvas };
