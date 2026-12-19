"use strict";
// Read-only queries on an LdtkProject: overview, level details, ASCII maps, validation.
const { levelWorldPos } = require("./project");

// ---------------------------------------------------------------- helpers
function isLinear(proj, w) {
  const l = (w && w.worldLayout) || proj.json.worldLayout;
  return l === "LinearHorizontal" || l === "LinearVertical";
}

function colorToInt(hex) { return parseInt(String(hex).replace("#", ""), 16); }
function intToColor(n) { return "#" + (n >>> 0).toString(16).toUpperCase().padStart(6, "0"); }

function baseType(fd) {
  // "Array<LocalEnum.Foo>" -> "LocalEnum.Foo"
  const t = fd.__type;
  return fd.isArray ? t.slice(6, -1) : t;
}

function enumValues(proj, fd) {
  const t = baseType(fd);
  if (!/Enum\./.test(t)) return null;
  const ed = proj.enumDef(enumUidFromType(proj, fd));
  return ed ? ed.values.map((v) => v.id) : [];
}

function enumUidFromType(proj, fd) {
  // fd.type is like "F_Enum(12)"
  const m = /F_Enum\((\d+)\)/.exec(fd.type);
  return m ? Number(m[1]) : null;
}


// ---------------------------------------------------------------- reading
function summary(proj) {
  const d = proj.defs;
  return {
    file: proj.file,
    ldtkVersion: proj.json.jsonVersion,
    worldLayout: proj.json.worldLayout,
    externalLevels: !!proj.json.externalLevels,
    defaultGridSize: proj.json.defaultGridSize,
    worlds: proj.worlds().map((w) => ({
      identifier: w.identifier,
      layout: w.worldLayout || proj.json.worldLayout,
      levels: w.levels.map((l) => {
        const [wx, wy] = levelWorldPos(proj, w, l);
        return { identifier: l.identifier, iid: l.iid, pxWid: l.pxWid, pxHei: l.pxHei, worldX: wx, worldY: wy, worldDepth: l.worldDepth };
      }),
    })),
    layers: d.layers.map((l) => ({
      identifier: l.identifier, type: l.__type, gridSize: l.gridSize,
      intGridValues: l.__type === "IntGrid" ? l.intGridValues.map((v) => ({ value: v.value, name: v.identifier, color: v.color })) : undefined,
      tileset: l.tilesetDefUid != null ? (proj.tilesetDef(l.tilesetDefUid) || {}).identifier : undefined,
      autoRules: (l.autoRuleGroups || []).length ? (l.autoRuleGroups || []).reduce((n, g) => n + g.rules.length, 0) : undefined,
      autoSourceLayer: l.autoSourceLayerDefUid != null ? (d.layers.find((x) => x.uid === l.autoSourceLayerDefUid) || {}).identifier : undefined,
    })),
    entities: d.entities.map((e) => ({
      identifier: e.identifier, width: e.width, height: e.height, pivot: [e.pivotX, e.pivotY], tags: e.tags.length ? e.tags : undefined,
      maxCount: e.maxCount || undefined,
      fields: e.fieldDefs.map((f) => ({ name: f.identifier, type: f.__type, canBeNull: f.canBeNull, values: enumValues(proj, f) || undefined })),
    })),
    levelFields: d.levelFields.map((f) => ({ name: f.identifier, type: f.__type })),
    tilesets: d.tilesets.map((t) => ({ identifier: t.identifier, uid: t.uid, image: t.relPath, tileSize: t.tileGridSize, columns: t.__cWid, rows: t.__cHei })),
    enums: d.enums.map((e) => ({ identifier: e.identifier, values: e.values.map((v) => v.id) })),
  };
}

const ASCII = ".123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

function intGridAscii(proj, level, li) {
  const ld = proj.layerDef(li.layerDefUid);
  const legend = { ".": 0 };
  const charOf = new Map([[0, "."]]);
  ld.intGridValues.forEach((v, i) => {
    const ch = v.value < ASCII.length ? ASCII[v.value] : ASCII[Math.min(i + 1, ASCII.length - 1)];
    charOf.set(v.value, ch);
    legend[ch] = `${v.value}${v.identifier ? " " + v.identifier : ""}`;
  });
  const rows = [];
  for (let y = 0; y < li.__cHei; y++) {
    let r = "";
    for (let x = 0; x < li.__cWid; x++) r += charOf.get(li.intGridCsv[x + y * li.__cWid]) || "?";
    rows.push(r);
  }
  return { legend, rows };
}

function levelInfo(proj, levelRef, opts = {}) {
  const level = proj.level(levelRef);
  const w = proj.worldOfLevel(level);
  const [wx, wy] = levelWorldPos(proj, w, level);
  const out = {
    identifier: level.identifier, iid: level.iid, pxWid: level.pxWid, pxHei: level.pxHei, worldX: wx, worldY: wy,
    fields: Object.fromEntries(level.fieldInstances.map((f) => [f.__identifier, f.__value])),
    neighbours: (level.__neighbours || []).map((n) => ({ dir: n.dir, level: (proj.allLevels().find((l) => l.iid === n.levelIid) || {}).identifier })),
    layers: [],
  };
  for (const li of level.layerInstances) {
    const L = { identifier: li.__identifier, type: li.__type, gridSize: li.__gridSize, cWid: li.__cWid, cHei: li.__cHei };
    if (li.__type === "IntGrid") {
      L.filledCells = li.intGridCsv.filter((v) => v !== 0).length;
      if (opts.ascii !== false && li.__cWid * li.__cHei <= (opts.maxAsciiCells || 6000)) L.map = intGridAscii(proj, level, li);
    }
    if (li.__type === "Entities") L.entities = li.entityInstances.map((e) => ({
      iid: e.iid, type: e.__identifier, cell: e.__grid, px: e.px, size: [e.width, e.height],
      fields: Object.fromEntries(e.fieldInstances.map((f) => [f.__identifier, f.__value])),
    }));
    if (li.__type === "Tiles") L.tiles = li.gridTiles.length;
    if (li.autoLayerTiles && li.autoLayerTiles.length) L.autoTiles = li.autoLayerTiles.length;
    out.layers.push(L);
  }
  return out;
}


// ---------------------------------------------------------------- validation
function validate(proj) {
  const problems = [], warnings = [];
  const uids = new Map();
  const note = (uid, where) => { if (uids.has(uid)) problems.push(`Duplicate uid ${uid}: ${uids.get(uid)} and ${where}`); else uids.set(uid, where); };
  for (const l of proj.defs.layers) note(l.uid, `layer ${l.identifier}`);
  for (const e of proj.defs.entities) { note(e.uid, `entity ${e.identifier}`); for (const f of e.fieldDefs) note(f.uid, `field ${e.identifier}.${f.identifier}`); }
  for (const t of proj.defs.tilesets) note(t.uid, `tileset ${t.identifier}`);
  for (const lv of proj.allLevels()) note(lv.uid, `level ${lv.identifier}`);
  const iids = new Set();
  for (const lv of proj.allLevels()) {
    if (iids.has(lv.iid)) problems.push(`Duplicate iid ${lv.iid} (level ${lv.identifier})`); iids.add(lv.iid);
    if (!lv.layerInstances) { problems.push(`Level ${lv.identifier} has no layer data`); continue; }
    if (lv.layerInstances.length !== proj.defs.layers.length) problems.push(`Level ${lv.identifier} has ${lv.layerInstances.length} layers but the project defines ${proj.defs.layers.length}`);
    for (const li of lv.layerInstances) {
      const cw = Math.ceil((lv.pxWid - (li.pxOffsetX || 0)) / li.__gridSize), ch = Math.ceil((lv.pxHei - (li.pxOffsetY || 0)) / li.__gridSize);
      if (li.__cWid !== cw || li.__cHei !== ch) problems.push(`${lv.identifier}/${li.__identifier}: layer is ${li.__cWid}x${li.__cHei} cells, LDtk expects ${cw}x${ch}`);
      if (li.__type === "IntGrid" && li.intGridCsv.length !== li.__cWid * li.__cHei) problems.push(`${lv.identifier}/${li.__identifier}: IntGrid has ${li.intGridCsv.length} cells, expected ${li.__cWid * li.__cHei}`);
      for (const e of li.entityInstances) {
        if (iids.has(e.iid)) problems.push(`Duplicate entity iid ${e.iid}`); iids.add(e.iid);
        const ed = proj.defs.entities.find((d) => d.uid === e.defUid);
        if (!ed) { problems.push(`${lv.identifier}: entity ${e.__identifier} uses a missing definition`); continue; }
        if (!ed.allowOutOfBounds && (e.px[0] < 0 || e.px[1] < 0 || e.px[0] > lv.pxWid || e.px[1] > lv.pxHei)) problems.push(`${lv.identifier}: ${e.__identifier} ${e.iid} is outside the level`);
        for (const f of e.fieldInstances) {
          const fd = ed.fieldDefs.find((x) => x.uid === f.defUid);
          if (!fd) problems.push(`${lv.identifier}: ${e.__identifier} has a value for a deleted field`);
          else if (!fd.canBeNull && !fd.isArray && f.__value === null) warnings.push(`${lv.identifier}: ${e.__identifier}.${fd.identifier} is required but empty`);
          if (/EntityRef/.test(f.__type)) for (const v of [].concat(f.__value || [])) if (v && !proj.allLevels().some((l) => (l.layerInstances || []).some((x) => x.entityInstances.some((y) => y.iid === v.entityIid)))) problems.push(`${lv.identifier}: ${e.__identifier}.${f.__identifier} points to a missing entity`);
        }
      }
    }
  }
  for (const w of proj.worlds()) {
    if (isLinear(proj, w)) continue;
    for (const a of w.levels) for (const b of w.levels) if (a !== b && a.uid < b.uid && (a.worldDepth || 0) === (b.worldDepth || 0) && a.worldX < b.worldX + b.pxWid && a.worldX + a.pxWid > b.worldX && a.worldY < b.worldY + b.pxHei && a.worldY + a.pxHei > b.worldY)
      problems.push(`Levels ${a.identifier} and ${b.identifier} overlap in the world`);
  }
  return { ok: problems.length === 0, problems, warnings };
}

/** Search entities across the project. filter: { type?, level?, tag?, fields?: {name: value} } */
function findEntities(proj, filter = {}) {
  const type = filter.type && String(filter.type).toLowerCase();
  const tag = filter.tag && String(filter.tag).toLowerCase();
  const levels = filter.level ? [proj.level(filter.level)] : proj.allLevels();
  const out = [];
  for (const lv of levels)
    for (const li of lv.layerInstances || [])
      for (const e of li.entityInstances || []) {
        if (type && e.__identifier.toLowerCase() !== type) continue;
        if (tag && !e.__tags.some((t) => t.toLowerCase() === tag)) continue;
        const fields = Object.fromEntries(e.fieldInstances.map((f) => [f.__identifier, f.__value]));
        if (filter.fields && !Object.entries(filter.fields).every(([k, v]) => JSON.stringify(fields[k]) === JSON.stringify(v))) continue;
        out.push({ level: lv.identifier, layer: li.__identifier, iid: e.iid, type: e.__identifier, cell: e.__grid, px: e.px, fields });
        if (out.length >= (filter.limit || 200)) return { count: out.length, truncated: true, entities: out };
      }
  return { count: out.length, entities: out };
}

module.exports = { findEntities, summary, levelInfo, intGridAscii, validate, isLinear, colorToInt, intToColor, baseType, enumValues, enumUidFromType, ASCII };
