#!/usr/bin/env node
"use strict";
// LDtk MCP server: stdio JSON-RPC (Model Context Protocol), zero dependencies.
const fs = require("fs");
const path = require("path");
const { LdtkProject } = require("./project");
const read = require("./read");
// The full edition ships the editing modules; the free Lite edition is read-only.
let ops = null;
try { ops = require("./ops"); } catch (e) { if (e.code !== "MODULE_NOT_FOUND") throw e; }
const EDITION = ops ? "full" : "lite";
const STORE_URL = "https://strelizas.itch.io/ldtk-mcp";
const R = require("./render");
const png = require("./png");

const VERSION = "1.2.0";
let project = null;

function getProject(args) {
  // LDTK_PROJECT may come from an extension setting left blank (empty or an unfilled ${...} placeholder)
  const envProject = /^\s*$|\$\{/.test(process.env.LDTK_PROJECT || "") ? null : process.env.LDTK_PROJECT;
  const p = args.project || (project ? project.file : envProject);
  if (!p) throw new Error("No project open. Call ldtk_open_project with the path to your .ldtk file first.");
  const full = path.resolve(p);
  if (!project || project.file !== full) project = new LdtkProject(full);
  else project.refreshIfChanged();
  return project;
}

function edit(args, fn) {
  const p = getProject(args);
  let result;
  try {
    result = fn(p);
  } catch (e) {
    p.reload(); // drop half-applied changes
    throw e;
  }
  if (args.dryRun) { p.reload(); return { dryRun: true, wouldDo: result }; }
  p.save();
  return result;
}

const S = (type, description, extra = {}) => ({ type, description, ...extra });
const levelArg = S("string", "Level identifier (e.g. Level_0), iid, or index");
const projectArg = S("string", "Path to the .ldtk file. Optional after ldtk_open_project.");
const dryRunArg = S("boolean", "Check the edit without writing anything");
const cellsArg = S("array", "List of [cx, cy] cells", { items: { type: "array", items: { type: "integer" } } });

const tools = [
  {
    name: "ldtk_open_project",
    description: "Open an LDtk project (.ldtk) and return its structure: worlds, levels, layers with IntGrid values, entity types with their fields, tilesets and enums. Call this first.",
    inputSchema: { type: "object", properties: { path: S("string", "Path to the .ldtk file") }, required: ["path"] },
    run: (a) => { project = new LdtkProject(path.resolve(a.path)); return read.summary(project); },
  },
  {
    name: "ldtk_get_level",
    description: "Read a level: size, fields, neighbours, entities with their fields, and each IntGrid layer as an ASCII map (one character per cell, legend included; '.' is empty).",
    inputSchema: { type: "object", properties: { project: projectArg, level: levelArg, ascii: S("boolean", "Include ASCII maps (default true)") }, required: ["level"] },
    run: (a) => read.levelInfo(getProject(a), a.level, { ascii: a.ascii }),
  },
  {
    name: "ldtk_find_entities",
    description: "Find entities across all levels (or one level) by type, tag and/or exact field values. Returns level, iid, cell and fields for each.",
    inputSchema: {
      type: "object",
      properties: { project: projectArg, type: S("string", "Entity identifier, e.g. Enemy"), level: S("string", "Only this level"), tag: S("string", "Entity tag"), fields: S("object", "Exact field values to match, e.g. {\"locked\": true}"), limit: S("integer", "Max results (default 200)") },
    },
    run: (a) => read.findEntities(getProject(a), a),
  },
  {
    name: "ldtk_render_level",
    description: "Render a level to an image exactly as it looks in LDtk (tiles, auto-tiles, entities). Use grid:true to overlay cell coordinates, so you can check positions before and after edits.",
    inputSchema: {
      type: "object",
      properties: {
        project: projectArg, level: levelArg,
        grid: S("boolean", "Overlay the cell grid with coordinates every 5 cells (default true)"),
        layers: S("array", "Only draw these layers", { items: { type: "string" } }),
        hide: S("array", "Hide these layers", { items: { type: "string" } }),
        showIntGrid: S("boolean", "Draw IntGrid values as coloured cells instead of their auto-tiles"),
        scale: S("number", "Zoom factor (default: fit about 1600 px)"),
        savePath: S("string", "Also write the PNG to this path"),
      },
      required: ["level"],
    },
    run: (a) => {
      const p = getProject(a);
      const lv = p.level(a.level);
      const r = R.renderLevel(p, lv, { grid: a.grid !== false, layers: a.layers, hide: a.hide, showIntGrid: a.showIntGrid, scale: a.scale });
      if (a.savePath) fs.writeFileSync(path.resolve(a.savePath), r.png);
      const note = `${lv.identifier}: ${lv.pxWid}x${lv.pxHei}px, rendered at ${+r.scale.toFixed(3)}x` + (a.grid !== false ? ". Numbers on the edges are cell coordinates." : "") + (r.missingImages.length ? `. Missing tileset images: ${r.missingImages.join(", ")}` : "");
      return { image: r.png, text: note };
    },
  },
  {
    name: "ldtk_render_world",
    description: "Render the whole world map (all levels at their world positions, one depth layer) as an image.",
    inputSchema: { type: "object", properties: { project: projectArg, world: S("string", "World identifier (default: first)"), depth: S("integer", "World depth (default 0)") } },
    run: (a) => {
      const p = getProject(a);
      const w = a.world ? p.worlds().find((x) => x.identifier === a.world) : p.worlds()[0];
      if (!w) throw new Error(`No world ${a.world}`);
      const r = R.renderWorld(p, w, { depth: a.depth });
      return { image: r.png, text: `World ${w.identifier}: ${r.levels.map((l) => l.identifier).join(", ")}` };
    },
  },
  {
    name: "ldtk_render_tileset",
    description: "Show a tileset image with each tile's id and [col,row], to choose tiles for ldtk_paint_tiles.",
    inputSchema: { type: "object", properties: { project: projectArg, tileset: S("string", "Tileset identifier or uid") }, required: ["tileset"] },
    run: (a) => {
      const p = getProject(a);
      const td = p.defs.tilesets.find((t) => t.identifier === a.tileset || String(t.uid) === String(a.tileset));
      if (!td) throw new Error(`No tileset ${a.tileset}. Tilesets: ${p.defs.tilesets.map((t) => t.identifier).join(", ")}`);
      const img = png.decode(fs.readFileSync(path.resolve(p.dir, td.relPath)));
      const scale = Math.max(1, Math.min(4, Math.floor(1400 / Math.max(img.width, img.height))));
      const c = new R.Canvas(img.width, img.height);
      c.fill([40, 40, 50]);
      c.image(img, 0, 0, img.width, img.height, 0, 0);
      const out = c.scaled(scale);
      const g = td.tileGridSize, step = (g + td.spacing) * scale;
      for (let cx = 0; cx < td.__cWid; cx++) out.rect(td.padding * scale + cx * step, 0, 1, out.h, [255, 0, 255], 90);
      for (let cy = 0; cy < td.__cHei; cy++) out.rect(0, td.padding * scale + cy * step, out.w, 1, [255, 0, 255], 90);
      return { image: out.toPng(), text: `${td.identifier}: ${td.__cWid} columns x ${td.__cHei} rows of ${g}px tiles. Tile id = col + row * ${td.__cWid}. Magenta lines mark tile edges.` };
    },
  },
  {
    name: "ldtk_paint_intgrid",
    edit: true,
    description:
      "Edit an IntGrid layer (collisions, terrain...). Auto-layer tiles that depend on it are regenerated exactly as LDtk would, then the project is saved (backup first). Values can be numbers or IntGrid value names. Operations, applied in order:\n" +
      '{"rect":[x,y,w,h],"value":1,"hollow":false} | {"cells":[[x,y],...],"value":1} | {"line":[x0,y0,x1,y1],"value":1} | ' +
      '{"rows":["1111","1..1"],"at":[x,y],"legend":{"#":"stone"}} (digits = values, "." = empty, space = unchanged) | {"replace":{"from":1,"to":2,"rect":[x,y,w,h]}} | {"clear":true}',
    inputSchema: {
      type: "object",
      properties: { project: projectArg, level: levelArg, layer: S("string", "IntGrid layer identifier"), ops: S("array", "Paint operations", { items: { type: "object" } }), dryRun: dryRunArg },
      required: ["level", "layer", "ops"],
    },
    run: (a) => edit(a, (p) => ops.paintIntGrid(p, a.level, a.layer, a.ops)),
  },
  {
    name: "ldtk_paint_tiles",
    edit: true,
    description:
      'Place or erase tiles on a Tiles layer. tile = tile id or [col,row] in the tileset (see ldtk_render_tileset). Operations: {"rect":[x,y,w,h],"tile":5} | {"cells":[[x,y]],"tile":[2,3],"flipX":true} | {"stamp":[col,row,w,h],"at":[x,y]} (copy a block of the tileset) | {"rect":[x,y,w,h],"erase":true}. Add "stack":true to layer over existing tiles.',
    inputSchema: {
      type: "object",
      properties: { project: projectArg, level: levelArg, layer: S("string", "Tiles layer identifier"), ops: S("array", "Tile operations", { items: { type: "object" } }), dryRun: dryRunArg },
      required: ["level", "layer", "ops"],
    },
    run: (a) => edit(a, (p) => ops.paintTiles(p, a.level, a.layer, a.ops)),
  },
  {
    name: "ldtk_add_entity",
    edit: true,
    description: "Place an entity. Position by grid cell or by pixel (pivot point). Fields are checked against the entity definition (enums, points as [cx,cy], colors as #RRGGBB, entity references by iid). Respects max-count limits.",
    inputSchema: {
      type: "object",
      properties: {
        project: projectArg, level: levelArg, type: S("string", "Entity identifier, e.g. Player"),
        cell: cellsArg.items, px: S("array", "[x, y] pixel position", { items: { type: "number" } }),
        fields: S("object", "Field values by field name"), layer: S("string", "Entities layer (optional)"),
        width: S("integer", "Width in px (resizable entities)"), height: S("integer", "Height in px"), dryRun: dryRunArg,
      },
      required: ["level", "type"],
    },
    run: (a) => edit(a, (p) => ops.addEntity(p, a.level, a)),
  },
  {
    name: "ldtk_update_entity",
    edit: true,
    description: "Move, resize or change fields of an entity, by iid.",
    inputSchema: {
      type: "object",
      properties: {
        project: projectArg, iid: S("string", "Entity iid"), cell: cellsArg.items, px: S("array", "[x, y]", { items: { type: "number" } }),
        fields: S("object", "Field values to set"), width: S("integer", "Width px"), height: S("integer", "Height px"), dryRun: dryRunArg,
      },
      required: ["iid"],
    },
    run: (a) => edit(a, (p) => ops.updateEntity(p, a.iid, a)),
  },
  {
    name: "ldtk_delete_entity",
    edit: true,
    description: "Delete an entity by iid. References to it from other entities are cleared.",
    inputSchema: { type: "object", properties: { project: projectArg, iid: S("string", "Entity iid"), dryRun: dryRunArg }, required: ["iid"] },
    run: (a) => edit(a, (p) => ops.deleteEntity(p, a.iid)),
  },
  {
    name: "ldtk_create_level",
    edit: true,
    description: "Create an empty level with every layer. Place it with worldX/worldY, or next to another level (side: right, left, above, below). Refuses to overlap existing levels.",
    inputSchema: {
      type: "object",
      properties: {
        project: projectArg, identifier: S("string", "New level identifier"), cWid: S("integer", "Width in cells"), cHei: S("integer", "Height in cells"),
        pxWid: S("integer", "Width in px (instead of cWid)"), pxHei: S("integer", "Height in px"), nextTo: S("string", "Existing level to attach to"),
        side: S("string", "right | left | above | below", { enum: ["right", "left", "above", "below"] }), worldX: S("integer", "World x"), worldY: S("integer", "World y"),
        worldDepth: S("integer", "World depth"), world: S("string", "World identifier (multi-world projects)"), fields: S("object", "Level field values"), bgColor: S("string", "#RRGGBB"), dryRun: dryRunArg,
      },
      required: ["identifier"],
    },
    run: (a) => edit(a, (p) => ops.createLevel(p, a)),
  },
  {
    name: "ldtk_duplicate_level",
    edit: true,
    description: "Copy a level (layers, tiles, entities with new iids and internal references re-pointed) to a new level placed next to it.",
    inputSchema: {
      type: "object",
      properties: { project: projectArg, level: levelArg, identifier: S("string", "Identifier for the copy"), nextTo: S("string", "Attach to this level instead"), side: S("string", "right | left | above | below"), worldX: S("integer", "World x"), worldY: S("integer", "World y"), dryRun: dryRunArg },
      required: ["level", "identifier"],
    },
    run: (a) => edit(a, (p) => ops.duplicateLevel(p, a.level, a)),
  },
  {
    name: "ldtk_resize_level",
    edit: true,
    description: "Resize a level, optionally shifting its content by whole cells (e.g. shiftCells [2,0] adds room on the left). Content pushed outside is removed.",
    inputSchema: {
      type: "object",
      properties: { project: projectArg, level: levelArg, cWid: S("integer", "New width in cells"), cHei: S("integer", "New height in cells"), pxWid: S("integer", "New width px"), pxHei: S("integer", "New height px"), shiftCells: S("array", "[dx, dy] in cells", { items: { type: "integer" } }), dryRun: dryRunArg },
      required: ["level"],
    },
    run: (a) => edit(a, (p) => ops.resizeLevel(p, a.level, a)),
  },
  {
    name: "ldtk_update_level",
    edit: true,
    description: "Set level fields, rename it, move it in the world, or change its background colour.",
    inputSchema: {
      type: "object",
      properties: { project: projectArg, level: levelArg, fields: S("object", "Level field values"), identifier: S("string", "New identifier"), worldX: S("integer", "World x"), worldY: S("integer", "World y"), bgColor: S("string", "#RRGGBB or null"), dryRun: dryRunArg },
      required: ["level"],
    },
    run: (a) => edit(a, (p) => ops.setLevelFields(p, a.level, a.fields, a)),
  },
  {
    name: "ldtk_delete_level",
    edit: true,
    description: "Delete a level (a backup is kept; ldtk_undo restores it).",
    inputSchema: { type: "object", properties: { project: projectArg, level: levelArg, dryRun: dryRunArg }, required: ["level"] },
    run: (a) => edit(a, (p) => ops.deleteLevel(p, a.level)),
  },
  {
    name: "ldtk_validate",
    description: "Check the project for problems: duplicate ids, wrong layer sizes, entities outside levels, required fields left empty, broken entity references, overlapping levels.",
    inputSchema: { type: "object", properties: { project: projectArg } },
    run: (a) => read.validate(getProject(a)),
  },
  {
    name: "ldtk_undo",
    edit: true,
    description: "Undo the last edit(s) made through this server by restoring the backup taken before it. steps=2 undoes two edits.",
    inputSchema: { type: "object", properties: { project: projectArg, steps: S("integer", "How many edits to undo (default 1)") } },
    run: (a) => {
      const p = getProject(a);
      const list = p.listBackups();
      const n = Math.max(1, a.steps || 1);
      if (list.length < n) throw new Error(`Only ${list.length} backup(s) available`);
      const snap = list[list.length - n];
      p.restore(snap);
      // the restored snapshots are consumed so the next undo goes further back
      for (const s of list.slice(list.length - n)) fs.rmSync(s, { recursive: true, force: true });
      return { restored: path.basename(snap), backupsLeft: list.length - n };
    },
  },
];

function available() { return tools.filter((t) => ops || !t.edit); }

// ------------------------------------------------------------------ JSON-RPC over stdio
function send(msg) { process.stdout.write(JSON.stringify(msg) + "\n"); }

function toContent(result) {
  if (result && Buffer.isBuffer(result.image)) {
    return [{ type: "image", data: result.image.toString("base64"), mimeType: "image/png" }, { type: "text", text: result.text || "" }];
  }
  return [{ type: "text", text: JSON.stringify(result, null, 1) }];
}

const SUPPORTED = ["2025-06-18", "2025-03-26", "2024-11-05"];

function handle(msg) {
  const { id, method, params } = msg;
  const reply = (result) => id !== undefined && send({ jsonrpc: "2.0", id, result });
  const fail = (code, message) => id !== undefined && send({ jsonrpc: "2.0", id, error: { code, message } });
  switch (method) {
    case "initialize": {
      const asked = params && params.protocolVersion;
      return reply({
        protocolVersion: SUPPORTED.includes(asked) ? asked : SUPPORTED[0],
        capabilities: { tools: {} },
        serverInfo: { name: ops ? "ldtk-mcp" : "ldtk-mcp-lite", version: VERSION },
        instructions: ops
          ? "Tools to read, render and edit LDtk level projects. Start with ldtk_open_project. Every edit is saved immediately with a backup; ldtk_undo reverts. Render with ldtk_render_level to check your work visually."
          : `LDtk MCP Lite: read, inspect, render and validate LDtk projects (read-only). Start with ldtk_open_project. If the user wants the assistant to edit levels, the full edition adds editing with exact auto-tiling: ${STORE_URL}`,
      });
    }
    case "ping": return reply({});
    case "tools/list": return reply({ tools: available().map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
    case "tools/call": {
      const tool = tools.find((t) => t.name === (params && params.name));
      if (tool && tool.edit && !ops) return reply({ content: [{ type: "text", text: `${tool.name} is part of the full edition of LDtk MCP (editing with exact auto-tiling, entities, levels, undo): ${STORE_URL}` }], isError: true });
      if (!tool) return fail(-32602, `Unknown tool ${params && params.name}`);
      try {
        return reply({ content: toContent(tool.run(params.arguments || {})) });
      } catch (e) {
        return reply({ content: [{ type: "text", text: "Error: " + e.message }], isError: true });
      }
    }
    case "resources/list": return reply({ resources: [] });
    case "prompts/list": return reply({ prompts: [] });
    default:
      if (method && method.startsWith("notifications/")) return;
      return fail(-32601, `Method not found: ${method}`);
  }
}

if (require.main === module) {
  let buf = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }); continue; }
      try { handle(msg); } catch (e) { process.stderr.write(String(e && e.stack) + "\n"); }
    }
  });
  process.stdin.on("end", () => process.exit(0));
}

module.exports = { tools, handle, EDITION };
