# LDtk MCP Lite

A free, read-only [MCP](https://modelcontextprotocol.io) server that lets AI assistants
(Claude Code, Claude Desktop, Cursor, Windsurf, VS Code Copilot) **look at your
[LDtk](https://ldtk.io) levels**.

Ask "show me Level_3", "where are all the Enemy entities?" or "is anything broken in
this project?", and the assistant reads your `.ldtk` file directly. It also renders levels
to images, using your real tilesets and auto-tiles, with a coordinate grid.

![LDtk MCP](docs/cover.png)

*An unofficial community tool, not affiliated with LDtk or deepnight.*

## Tools

| Tool | What it does |
|---|---|
| `ldtk_open_project` | Project overview: worlds, levels, layers, IntGrid values, entity types and fields, tilesets, enums |
| `ldtk_get_level` | Level details: fields, neighbours, entities with their field values, IntGrid layers as ASCII maps |
| `ldtk_find_entities` | Search entities across all levels by type, tag or field value |
| `ldtk_render_level` | Picture of a level, with an optional grid, entity name tags, layer filtering and an IntGrid view |
| `ldtk_render_world` | Picture of the whole world map |
| `ldtk_render_tileset` | A tileset with tile edges marked |
| `ldtk_validate` | Finds duplicate ids, wrong layer sizes, out-of-bounds entities, empty required fields, broken references and overlapping levels |

It never writes to your project. It supports multi-world projects, every world layout, and
separate level files. It needs Node.js 18 or newer and has no dependencies.

## Want the AI to edit levels too?

**[LDtk MCP (full edition)](https://strelizas.itch.io/ldtk-mcp)** adds 11 editing tools:

- **Painting:** IntGrid and tiles. Auto-layer tiles are regenerated **exactly as the LDtk editor would**, using a port of LDtk's own rule engine checked tile for tile against the official sample projects.
- **Entities:** add, move, update and delete, with typed fields.
- **Levels:** create, duplicate, resize and delete.
- **Safety:** backups, undo, dry runs and LDtk-identical JSON output.

## Install

**Claude Desktop, the easy way:** download the `.mcpb` file from the [releases page](https://github.com/helloworldiesc/ldtk-mcp-lite/releases) and double-click it, then click Install. It uses Claude Desktop's built-in Node.js.

**Any other client:**

1. Install [Node.js](https://nodejs.org) 18 or newer.
2. Download or clone this folder.
3. Add it to your client. Replace `/path/to` with the real path:

```
claude mcp add ldtk -- node /path/to/ldtk-mcp-lite/src/server.js
```

Or, in a JSON config (Claude Desktop, Cursor, Windsurf, and others):

```json
{ "mcpServers": { "ldtk": { "command": "node", "args": ["/path/to/ldtk-mcp-lite/src/server.js"] } } }
```

On Windows, use forward slashes, for example `C:/tools/ldtk-mcp-lite/src/server.js`.

## Licence

MIT. See `LICENSE`.
