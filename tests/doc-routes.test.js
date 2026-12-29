'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { createMcpHandler } = require('../mcpserver/index.js');

describe('doku-dateien', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const root = path.join(__dirname, '..');

  it('agent.html verlinkt die KI-Anleitung und zurück in die App', () => {
    const html = fs.readFileSync(path.join(root, 'agent.html'), 'utf8');
    // Relative Links, damit die Seite auch aus Tauri/file:// funktioniert;
    // die kanonische Online-Adresse /mcp wird per JS eingesetzt.
    assert.match(html, /href="MCP_AI\.md"/, 'Link auf die KI-Anleitung');
    assert.match(html, /location\.origin/, 'Online-Adresse aus location.origin');
    assert.match(html, /id="originMcp"/, 'Anzeige der kanonischen /mcp-Adresse');
    assert.match(html, /href="\.\/"/, 'Link zurück zur App');
    assert.match(html, /login\.js/, 'Einrichtungsbefehl genannt');
  });

  it('MCP_AI.md beschreibt Installation, Anmeldung und alle Tools', async () => {
    const md = fs.readFileSync(path.join(root, 'MCP_AI.md'), 'utf8');
    assert.match(md, /login\.js/);
    assert.match(md, /mcpServers/);
    const { result } = await createMcpHandler()({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    assert.ok(result.tools.length > 0);
    for (const { name } of result.tools) {
      assert.ok(md.includes('`' + name + '`'), 'Tool ' + name + ' dokumentiert');
    }
    assert.match(md, /Passwort/, 'Passwort-Hinweis');
  });

  it('die App verlinkt auf die Agent-Seite', () => {
    const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    assert.match(html, /href="agent\.html"/);
  });
});
