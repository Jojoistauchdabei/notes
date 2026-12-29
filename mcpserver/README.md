# @federwerk/mcpserver

> Doku (Setup, Speicherformat, Troubleshooting): [`docs/mcp.md`](../docs/mcp.md).
> Werkzeuge mit Parametern: [`MCP_AI.md`](../MCP_AI.md), Abschnitt 3.

Stateless Model Context Protocol (MCP) server core for Federwerk notes.

This package implements the JSON-RPC 2.0 MCP protocol specifications and can run:
1. As the protocol engine inside the Appwrite Function (`mcp/index.js`)
2. As a standalone local MCP server over `stdio` (for Claude Desktop, Cursor, Antigravity, etc.)
3. As a local HTTP server (`--http [port]`)

Shared helpers: `content.js` (Markdown-lite, v1/v2/v3 content envelope, SM-2,
query search, wikilink graph – dependency-free, also bundled into the
Appwrite Function via `npm run build:mcp`). Never `require()` `../js/*`
from here – the Function package contains only `mcp/` + `mcpserver/`.

## Local Usage

```bash
node mcpserver/cli.js              # stdio
node mcpserver/cli.js --http 3000  # HTTP
```

Login und Client-Konfiguration: [`docs/mcp.md`](../docs/mcp.md), Kapitel 3.
