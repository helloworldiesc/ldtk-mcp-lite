"use strict";
// Loading, querying and safely saving LDtk projects (.ldtk + optional external .ldtkl levels).
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
// Loaded on first use, so the read-only Lite edition can ship without the editing modules.
const computeAutoTiles = (...a) => require("./autotile").computeAutoTiles(...a);
const stringify = (...a) => require("./jsonpretty").stringify(...a);

const BACKUP_DIR = ".ldtk-mcp-backups";
const MAX_BACKUPS = 30;

function uuid() {
  return crypto.randomUUID();
}

/** dn.legacy.Color.toWhite: move each channel towards 255. */
function toWhite(hex, ratio) {
  const n = parseInt(hex.slice(1), 16);
  const ch = (v) => Math.round(v + (255 - v) * ratio);
  return "#" + [n >> 16, (n >> 8) & 255, n & 255].map((v) => ch(v).toString(16).padStart(2, "0")).join("").toUpperCase();
}

class LdtkProject {
  constructor(file) {
    this.file = path.resolve(file);
    this.dir = path.dirname(this.file);
    this.reload();
  }

  reload() {
    if (!fs.existsSync(this.file)) throw new Error(`Project not found: ${this.file}`);
    this.raw = fs.readFileSync(this.file, "utf8");
    this.json = JSON.parse(this.raw);
    this.mtime = fs.statSync(this.file).mtimeMs;
    this.dirtyLevels = new Set();
    // Load external level files into memory so every level looks the same to the tools.
    // The in-memory level is the .ldtkl content (same key order); its path is kept aside.
    this.extPath = new Map();
    if (this.json.externalLevels)
      for (const w of this.worlds())
        w.levels.forEach((lv, i) => {
          if (!lv.externalRelPath || lv.layerInstances) return;
          const ext = JSON.parse(fs.readFileSync(path.join(this.dir, lv.externalRelPath), "utf8"));
          this.extPath.set(ext, lv.externalRelPath);
          w.levels[i] = ext;
        });
  }

  /** Re-read the file if someone (e.g. the LDtk editor) saved it since we loaded it. */
  refreshIfChanged() {
    const m = fs.statSync(this.file).mtimeMs;
    if (m !== this.mtime) this.reload();
  }

  get defs() { return this.json.defs; }

  worlds() {
    if (this.json.worlds && this.json.worlds.length) return this.json.worlds;
    return [{ identifier: "World", iid: this.json.dummyWorldIid || null, levels: this.json.levels, worldLayout: this.json.worldLayout, worldGridWidth: this.json.worldGridWidth, worldGridHeight: this.json.worldGridHeight, _implicit: true }];
  }

  allLevels() {
    return this.worlds().flatMap((w) => w.levels);
  }

  worldOfLevel(level) {
    return this.worlds().find((w) => w.levels.includes(level));
  }

  level(ref) {
    if (ref == null) {
      const all = this.allLevels();
      if (all.length === 1) return all[0];
      throw new Error(`This project has ${all.length} levels: say which one (identifier, iid or index).`);
    }
    const all = this.allLevels();
    const byId = all.find((l) => l.identifier === ref || l.iid === ref);
    if (byId) return byId;
    if (typeof ref === "number" || /^\d+$/.test(String(ref))) {
      const l = all[Number(ref)];
      if (l) return l;
    }
    const ci = all.find((l) => l.identifier.toLowerCase() === String(ref).toLowerCase());
    if (ci) return ci;
    throw new Error(`No level "${ref}". Levels: ${all.map((l) => l.identifier).join(", ")}`);
  }

  layerDef(ref) {
    const d = this.defs.layers.find((l) => l.identifier === ref || l.uid === ref)
      || this.defs.layers.find((l) => l.identifier.toLowerCase() === String(ref).toLowerCase());
    if (!d) throw new Error(`No layer "${ref}". Layers: ${this.defs.layers.map((l) => `${l.identifier} (${l.__type})`).join(", ")}`);
    return d;
  }

  layerInst(level, ref) {
    const d = this.layerDef(ref);
    const li = level.layerInstances.find((x) => x.layerDefUid === d.uid);
    if (!li) throw new Error(`Level ${level.identifier} has no instance of layer ${d.identifier}`);
    return li;
  }

  entityDef(ref) {
    const d = this.defs.entities.find((e) => e.identifier === ref || e.uid === ref)
      || this.defs.entities.find((e) => e.identifier.toLowerCase() === String(ref).toLowerCase());
    if (!d) throw new Error(`No entity type "${ref}". Types: ${this.defs.entities.map((e) => e.identifier).join(", ")}`);
    return d;
  }

  tilesetDef(uid) {
    return this.defs.tilesets.find((t) => t.uid === uid) || null;
  }

  enumDef(uid) {
    return [...this.defs.enums, ...this.defs.externalEnums].find((e) => e.uid === uid) || null;
  }

  nextUid() {
    return this.json.nextUid++;
  }

  findEntity(iid) {
    for (const lv of this.allLevels())
      for (const li of lv.layerInstances || [])
        for (const e of li.entityInstances || [])
          if (e.iid === iid) return { level: lv, layer: li, entity: e };
    throw new Error(`No entity with iid ${iid}`);
  }

  /** Recompute every auto-layer of a level that depends (directly or not) on the given IntGrid layer. */
  refreshAutoLayers(level, changedLayerDefUid = null) {
    const byDef = (uid) => level.layerInstances.find((x) => x.layerDefUid === uid);
    let count = 0;
    for (const li of level.layerInstances) {
      const ld = this.defs.layers.find((l) => l.uid === li.layerDefUid);
      if (!ld || !(ld.autoRuleGroups || []).length) continue;
      const source = ld.__type === "IntGrid" ? ld.uid : ld.autoSourceLayerDefUid;
      if (changedLayerDefUid != null && source !== changedLayerDefUid && ld.autoTilesKilledByOtherLayerUid !== changedLayerDefUid) continue;
      li.autoLayerTiles = computeAutoTiles(this.json, level, li, byDef);
      count++;
    }
    return count;
  }

  markDirty(level) {
    this.dirtyLevels.add(level);
  }

  /** Rebuild LDtk's derived lookup data (table of contents, neighbours). */
  rebuildDerived() {
    // Table of contents: entities whose def has exportToToc
    const tocDefs = this.defs.entities.filter((e) => e.exportToToc);
    if (tocDefs.length) {
      const toc = tocDefs.map((d) => ({ identifier: d.identifier, instancesData: [] }));
      for (const w of this.worlds())
        for (const lv of w.levels)
          for (const li of lv.layerInstances || [])
            for (const e of li.entityInstances || []) {
              const t = toc.find((x) => x.identifier === e.__identifier);
              if (!t) continue;
              const fields = {};
              const d = tocDefs.find((x) => x.uid === e.defUid);
              for (const f of e.fieldInstances) {
                const fd = d.fieldDefs.find((x) => x.uid === f.defUid);
                if (fd && fd.exportToToc) fields[f.__identifier] = f.__value;
              }
              t.instancesData.push({
                iids: { worldIid: w.iid || this.json.dummyWorldIid, levelIid: lv.iid, layerIid: li.iid, entityIid: e.iid },
                worldX: levelWorldPos(this, w, lv)[0] + e.px[0], worldY: levelWorldPos(this, w, lv)[1] + e.px[1], widPx: e.width, heiPx: e.height, fields,
              });
            }
      // The deprecated "instances" array: LDtk fills it in some projects and leaves it empty in others. Follow the file.
      const filled = (this.json.toc || []).some((t) => (t.instances || []).length);
      this.json.toc = toc.map((t) => ({ identifier: t.identifier, instances: filled ? t.instancesData.map((x) => x.iids) : [], instancesData: t.instancesData }));
    }
    // Level colours (Level.getSmartColor in LDtk): a smart-colour level field wins, else the bg colour, lightened 45%
    for (const lv of this.allLevels()) {
      lv.__bgColor = lv.bgColor || this.json.defaultLevelBgColor;
      let c = null;
      for (const fd of this.defs.levelFields) {
        const fi = (lv.fieldInstances || []).find((f) => f.defUid === fd.uid);
        if (!fi || !fd.useForSmartColor) continue;
        for (const v of Array.isArray(fi.__value) ? fi.__value : [fi.__value]) {
          if (v == null) continue;
          if (/Color/.test(fd.__type)) { c = v; break; }
          const m = /Enum[.(](\w+)/.exec(fd.__type);
          const ed = m && this.defs.enums.concat(this.defs.externalEnums || []).find((e) => e.identifier === m[1]);
          const ev = ed && ed.values.find((x) => x.id === v);
          if (ev) { c = "#" + ev.color.toString(16).padStart(6, "0").toUpperCase(); break; }
        }
        if (c) break;
      }
      lv.__smartColor = toWhite(c || lv.__bgColor, 0.45);
    }
    // Neighbours (only meaningful for Free / GridVania layouts)
    for (const w of this.worlds()) {
      const layout = w.worldLayout || this.json.worldLayout;
      for (const a of w.levels) {
        if (layout !== "Free" && layout !== "GridVania") continue;
        const n = [];
        for (const b of w.levels) {
          if (a === b) continue;
          if (a.worldDepth !== b.worldDepth) {
            const overlap = a.worldX < b.worldX + b.pxWid && a.worldX + a.pxWid > b.worldX && a.worldY < b.worldY + b.pxHei && a.worldY + a.pxHei > b.worldY;
            if (overlap) n.push({ levelIid: b.iid, dir: a.worldDepth < b.worldDepth ? ">" : "<" });
            continue;
          }
          const hOverlap = a.worldY < b.worldY + b.pxHei && a.worldY + a.pxHei > b.worldY;
          const vOverlap = a.worldX < b.worldX + b.pxWid && a.worldX + a.pxWid > b.worldX;
          let dir = null;
          if (hOverlap && b.worldX + b.pxWid === a.worldX) dir = "w";
          else if (hOverlap && a.worldX + a.pxWid === b.worldX) dir = "e";
          else if (vOverlap && b.worldY + b.pxHei === a.worldY) dir = "n";
          else if (vOverlap && a.worldY + a.pxHei === b.worldY) dir = "s";
          else if (b.worldX + b.pxWid === a.worldX && b.worldY + b.pxHei === a.worldY) dir = "nw";
          else if (a.worldX + a.pxWid === b.worldX && b.worldY + b.pxHei === a.worldY) dir = "ne";
          else if (b.worldX + b.pxWid === a.worldX && a.worldY + a.pxHei === b.worldY) dir = "sw";
          else if (a.worldX + a.pxWid === b.worldX && a.worldY + a.pxHei === b.worldY) dir = "se";
          if (dir) n.push({ levelIid: b.iid, dir });
        }
        // Keep LDtk's own ordering when the set of neighbours did not change
        const key = (x) => x.levelIid + x.dir;
        const old = a.__neighbours || [];
        const same = old.length === n.length && old.every((o) => n.some((x) => key(x) === key(o)));
        if (!same) a.__neighbours = n;
      }
    }
  }

  backup() {
    const bdir = path.join(this.dir, BACKUP_DIR);
    fs.mkdirSync(bdir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const base = path.basename(this.file, ".ldtk");
    const snap = path.join(bdir, `${base}.${stamp}`);
    fs.mkdirSync(snap);
    fs.copyFileSync(this.file, path.join(snap, path.basename(this.file)));
    if (this.json.externalLevels) {
      for (const lv of this.allLevels()) {
        const rel = this.extPath.get(lv);
        if (rel && fs.existsSync(path.join(this.dir, rel))) {
          const dst = path.join(snap, rel);
          fs.mkdirSync(path.dirname(dst), { recursive: true });
          fs.copyFileSync(path.join(this.dir, rel), dst);
        }
      }
    }
    // Keep only the newest backups
    const all = fs.readdirSync(bdir).filter((d) => d.startsWith(base + ".")).sort();
    for (const old of all.slice(0, Math.max(0, all.length - MAX_BACKUPS))) fs.rmSync(path.join(bdir, old), { recursive: true, force: true });
    return snap;
  }

  listBackups() {
    const bdir = path.join(this.dir, BACKUP_DIR);
    if (!fs.existsSync(bdir)) return [];
    const base = path.basename(this.file, ".ldtk");
    return fs.readdirSync(bdir).filter((d) => d.startsWith(base + ".")).sort().map((d) => path.join(bdir, d));
  }

  restore(snapDir) {
    fs.copyFileSync(path.join(snapDir, path.basename(this.file)), this.file);
    const walk = (d) => {
      for (const f of fs.readdirSync(d, { withFileTypes: true })) {
        const full = path.join(d, f.name);
        if (f.isDirectory()) walk(full);
        else if (f.name.endsWith(".ldtkl")) {
          const rel = path.relative(snapDir, full);
          fs.mkdirSync(path.dirname(path.join(this.dir, rel)), { recursive: true });
          fs.copyFileSync(full, path.join(this.dir, rel));
        }
      }
    };
    walk(snapDir);
    this.reload();
  }

  /** Atomic write: temp file then rename. Backs up first. */
  save() {
    const cur = fs.statSync(this.file).mtimeMs;
    if (cur !== this.mtime) throw new Error("The project changed on disk since it was loaded (was it saved in the LDtk editor?). Nothing was written. Call ldtk_open_project again, then repeat the edit.");
    const snap = this.backup();
    this.rebuildDerived();
    const minified = !!this.json.minifyJson;
    const write = (file, obj) => {
      const tmp = file + ".tmp-ldtk-mcp";
      fs.writeFileSync(tmp, stringify(obj, minified));
      fs.renameSync(tmp, file);
    };
    if (this.json.externalLevels) {
      const levels = this.allLevels();
      const paths = levels.map((lv, idx) => this.extPath.get(lv) || defaultExternalPath(this, lv, idx));
      levels.forEach((lv, idx) => {
        this.extPath.set(lv, paths[idx]);
        const body = lv.__header__ ? lv : { __header__: this.json.__header__, ...lv };
        const lf = path.join(this.dir, paths[idx]);
        fs.mkdirSync(path.dirname(lf), { recursive: true });
        write(lf, body);
      });
      // Main file: same JSON, level bodies removed
      const clone = JSON.parse(JSON.stringify(this.json));
      const heads = (clone.worlds && clone.worlds.length ? clone.worlds : [clone]).flatMap((w) => w.levels);
      heads.forEach((h, i) => { delete h.__header__; h.layerInstances = null; h.externalRelPath = paths[i]; });
      write(this.file, clone);
    } else {
      write(this.file, this.json);
    }
    this.mtime = fs.statSync(this.file).mtimeMs;
    this.dirtyLevels.clear();
    return snap;
  }
}

function isLinear(w, json) {
  const l = w.worldLayout || json.worldLayout;
  return l === "LinearHorizontal" || l === "LinearVertical";
}

/** World position of a level. Linear layouts store -1 and stack levels with a 3-cell gap. */
function levelWorldPos(proj, w, lv) {
  if (!isLinear(w, proj.json)) return [lv.worldX, lv.worldY];
  const gap = (proj.json.defaultGridSize || 16) * 3;
  const horiz = (w.worldLayout || proj.json.worldLayout) === "LinearHorizontal";
  let off = 0;
  for (const l of w.levels) {
    if (l === lv) break;
    off += (horiz ? l.pxWid : l.pxHei) + gap;
  }
  return horiz ? [off, 0] : [0, off];
}

function defaultExternalPath(proj, lv, idx) {
  // LDtk: <projectName>/<identifier>.ldtkl
  const base = path.basename(proj.file, ".ldtk");
  return `${base}/${lv.identifier}.ldtkl`;
}

module.exports = { LdtkProject, uuid, BACKUP_DIR, levelWorldPos };
