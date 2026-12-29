'use strict';
/* Federwerk: zeichnet Dokumentseiten fuer den Blood-Server (src/mcp_view.blood).
 *
 * stdin:  {userId, firstPage, paper, pages}
 * stdout: eine Zeile JSON {pageWidth, missing} bzw. {error}, danach das JPEG.
 *
 * FW_PAGE_RENDER zeigt auf server/page-render.js, falls die App woanders liegt. Dessen
 * Umgebung (FW_DATA_DIR, FW_FILES_DIR, ...) ist die des Servers.
 */
const path = require('node:path');

const NOT_INSTALLED = 'Seitenansicht auf diesem Server nicht installiert (npm ci und js/ pruefen).';

async function main() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const job = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  let renderSheet;
  try {
    ({ renderSheet } = require(process.env.FW_PAGE_RENDER || path.join(__dirname, '../server/page-render.js')));
  } catch (e) {
    console.error('[federwerk] Seitenansicht nicht verfuegbar:', e && e.message);
    throw new Error(NOT_INSTALLED);
  }
  const sheet = await renderSheet(job.userId, job.pages, job.firstPage, job.paper);
  return [{ pageWidth: sheet.pageWidth, missing: sheet.missing }, sheet.jpeg];
}

main().catch((e) => [{ error: (e && e.message) || 'MCP request failed' }]).then(([info, jpeg]) => {
  process.stdout.write(Buffer.concat([Buffer.from(JSON.stringify(info) + '\n'), jpeg || Buffer.alloc(0)]), () => process.exit(0));
});
