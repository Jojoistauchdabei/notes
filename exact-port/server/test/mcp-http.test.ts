/* MCP over HTTP: real server, real session, real note. Verifies per-request
 * user binding (deps built per request, not frozen to the first user). */
import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'federwerk-mcp-'));
process.env.FW_DATA_DIR = TMP;
process.env.FW_FILES_DIR = path.join(TMP, 'files');
process.env.FW_ARCHIVE_DIR = path.join(TMP, 'archive');
process.env.FW_HOST = '127.0.0.1';
fs.mkdirSync(process.env.FW_FILES_DIR, { recursive: true });
fs.mkdirSync(process.env.FW_ARCHIVE_DIR, { recursive: true });

const { server } = await import('../index.ts');
const db = await import('../db.ts');

let base = '';

function client() {
  let cookie = '';
  return {
    async call(method: string, p: string, body?: unknown) {
      const headers: Record<string, string> = {};
      if (cookie) headers.cookie = cookie;
      let payload: string | FormData | undefined;
      if (body instanceof FormData) payload = body;
      else if (body !== undefined) { payload = JSON.stringify(body); headers['Content-Type'] = 'application/json'; }
      const r = await fetch(base + p, { method, headers, body: payload, credentials: 'same-origin' });
      const sc = r.headers.get('set-cookie');
      if (sc) cookie = sc.split(';')[0]!;
      const ct = r.headers.get('content-type') || '';
      return { status: r.status, data: (ct.includes('json') ? await r.json() : null) as any };
    },
    rpc(method: string, params?: unknown, id = 1) {
      return this.call('POST', '/api/mcp', { jsonrpc: '2.0', id, method, params: params || {} });
    },
  };
}

const textOf = (res: any) => (res.data.result?.content || []).map((c: any) => c.text).join('\n');

test.before(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r as () => void));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
test.after(() => { server.close(); db.closeAll(); fs.rmSync(TMP, { recursive: true, force: true }); });

test('MCP over HTTP', async () => {
  // access
  let a = client();
  let r = await a.rpc('tools/list');
  assert.ok(r.data.error, 'no session rejected: ' + JSON.stringify(r.data).slice(0, 90));

  await a.call('POST', '/api/auth/register', { email: 'a@example.org', password: 'passwort123', name: 'A' });
  let b = client();
  await b.call('POST', '/api/auth/register', { email: 'b@example.org', password: 'passwort123', name: 'B' });

  // tool list
  r = await a.rpc('tools/list');
  const tools = r.data.result?.tools || [];
  assert.ok(tools.length > 0, 'tools/list responds');
  assert.ok(tools.some((t: any) => t.name === 'list_documents'), 'list_documents present');
  assert.ok(tools.some((t: any) => t.name === 'create_document'), 'create_document present');

  // write + read
  r = await a.rpc('tools/call', { name: 'create_document', arguments: { title: 'Von A' } });
  assert.ok(!r.data.error, JSON.stringify(r.data).slice(0, 140));
  const idA = (textOf(r).match(/"id"\s*:\s*"([^"]+)"/) || [])[1];
  assert.ok(idA, 'doc id returned');

  r = await b.rpc('tools/call', { name: 'create_document', arguments: { title: 'Von B' } });
  const idB = (textOf(r).match(/"id"\s*:\s*"([^"]+)"/) || [])[1];
  assert.ok(idB && idB !== idA, 'second user has own id');

  // isolation - the actual point
  r = await a.rpc('tools/call', { name: 'list_documents', arguments: { limit: 50 } });
  const listA = textOf(r);
  assert.ok(listA.includes('Von A') && !listA.includes('Von B'), 'A sees only own note');

  r = await b.rpc('tools/call', { name: 'list_documents', arguments: { limit: 50 } });
  const listB = textOf(r);
  assert.ok(listB.includes('Von B') && !listB.includes('Von A'), 'B sees only own note');

  r = await a.rpc('tools/call', { name: 'get_document', arguments: { id: idB } });
  assert.ok(r.data.error || !textOf(r).includes('Von B'), 'A cannot reach B doc');

  // search + folders
  r = await a.rpc('tools/call', { name: 'search_documents', arguments: { query: 'Von A' } });
  assert.ok(!r.data.error && textOf(r).includes('Von A'), 'search finds it');

  r = await a.rpc('tools/call', { name: 'create_folder', arguments: { name: 'Schule' } });
  assert.ok(!r.data.error, JSON.stringify(r.data).slice(0, 120));
  r = await a.rpc('tools/call', { name: 'list_folders', arguments: {} });
  assert.ok(textOf(r).includes('Schule'), 'folder listed');

  // error paths
  r = await a.rpc('tools/call', { name: 'gibt_es_nicht', arguments: {} });
  assert.ok(r.data.error, 'unknown tool error');
  r = await a.rpc('unsupported/method');
  assert.ok(r.data.error, 'unknown method error');
});
