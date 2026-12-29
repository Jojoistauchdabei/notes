// Erzeugt src/mcp_tools.blood aus der Node-Vorlage: node tools/gen-mcp-tools.mjs
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire(import.meta.url);
const { createMcpHandler } = require('../.ref/mcpserver/index.js');
const res = await createMcpHandler({ viewPages() {} })({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
const json = JSON.stringify(res.result.tools);
if (json.includes('"##')) throw new Error('Rohtext-Ende im JSON');
fs.writeFileSync(new URL('../src/mcp_tools.blood', import.meta.url),
  `/// Erzeugt von tools/gen-mcp-tools.mjs aus mcpserver/index.js - nicht von Hand aendern.
namespace federwerk.mcp

/// \`tools/list\`, Byte fuer Byte wie \`JSON.stringify\` in Node.
priv const TOOLS: str = r##"${json}"##
`);
console.log(res.result.tools.length, 'Werkzeuge,', json.length, 'Zeichen');
