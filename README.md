# zdraw

Minimal, self-hosted Excalidraw-like infinite canvas built on **Cloudflare Workers + SQLite Durable Objects**, with real-time WebSocket sync, **Pele** Mermaid rendering, and a built-in **Remote MCP server (`/mcp`)** so AI agents can draw directly onto your boards.

## Features

- **Minimal infinite canvas:** Shapes (rectangle, ellipse, diamond, frame), bound arrows (straight, curved, orthogonal), freehand drawing, inline text, Sketch (Rough.js) or Crisp mode, light/dark themes, and SVG / PNG / JSON export.
- **Cloudflare-native storage (Free Tier friendly):** SQLite-backed Durable Objects (`BoardDO` per board + `BoardDirectoryDO` index) with WebSocket Hibernation for real-time updates.
- **Agent plugin via Remote MCP (`/mcp`) & REST API:** Agents connect over Streamable HTTP and call `create_board`, `layout_diagram`, `draw_elements`, `connect_elements`, `import_mermaid`, `update_elements`, `delete_elements`, and `get_board`. Updates appear live on open canvases.
- **Mermaid support:** Import flowcharts as editable native shapes or embed any Mermaid diagram type (sequence, ER, gantt, state, etc.) as a live themed SVG block rendered by `pele`.
- **Single-owner auth + read-only sharing:** Secret token (`ZDRAW_TOKEN`) protects the UI, REST API, and MCP endpoint; optional `/s/<token>` links allow live read-only viewing.

## Local Development

```bash
pnpm install
cp .dev.vars.example .dev.vars
# Edit .dev.vars if you want a custom local token (default QA token can be any secret)
pnpm dev
```

Open `http://localhost:5173` and sign in with the `ZDRAW_TOKEN` from `.dev.vars`.

## Deploy to Cloudflare Workers

SQLite-backed Durable Objects run on both the **Workers Free** and **Workers Paid** plans.

1. Set your secret access token:

```bash
npx wrangler secret put ZDRAW_TOKEN
```

2. Build and deploy:

```bash
pnpm deploy
```

## Connect an AI Agent (Remote MCP)

Point any MCP client that supports Streamable HTTP to your deployed `/mcp` endpoint with your `ZDRAW_TOKEN`:

```json
{
  "mcpServers": {
    "zdraw": {
      "url": "https://zdraw.<your-subdomain>.workers.dev/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_ZDRAW_TOKEN"
      }
    }
  }
}
```

### Quick REST / MCP curl Example

```bash
curl -X POST "http://localhost:5173/mcp" \
  -H "Authorization: Bearer dev-local-token" \
  -H "Content-Type: application/json" \
  -d '{
    "jsonrpc": "2.0",
    "id": 1,
    "method": "tools/call",
    "params": {
      "name": "layout_diagram",
      "arguments": {
        "boardId": "<boardId>",
        "direction": "LR",
        "nodes": [
          { "id": "client", "label": "Browser", "group": "Edge" },
          { "id": "worker", "label": "CF Worker", "group": "Edge" },
          { "id": "do", "label": "BoardDO (SQLite)" }
        ],
        "edges": [
          { "from": "client", "to": "worker", "label": "HTTPS / WS" },
          { "from": "worker", "to": "do", "label": "RPC" }
        ]
      }
    }
  }'
```
