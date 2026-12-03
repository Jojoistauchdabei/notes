/* HTTP integration test: real server, real cookie, upload, SSE. */
import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'federwerk-http-'));
process.env.FW_DATA_DIR = TMP;
process.env.FW_FILES_DIR = path.join(TMP, 'files');
process.env.FW_ARCHIVE_DIR = path.join(TMP, 'archive');
process.env.FW_HOST = '127.0.0.1';
fs.mkdirSync(process.env.FW_FILES_DIR, { recursive: true });
fs.mkdirSync(process.env.FW_ARCHIVE_DIR, { recursive: true });

const { server } = await import('../index.ts');
const db = await import('../db.ts');

let base = '';
let cookie = '';

async function call(method: string, p: string, body?: unknown, opts: { headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { ...(opts.headers || {}) };
  if (cookie) headers.cookie = cookie;
  let payload: string | FormData | undefined;
  if (body instanceof FormData) payload = body;
  else if (body !== undefined) { payload = JSON.stringify(body); headers['Content-Type'] = 'application/json'; }
  const r = await fetch(base + p, { method, headers, body: payload, redirect: 'manual' });
  const sc = r.headers.get('set-cookie');
  if (sc) cookie = sc.split(';')[0]!;
  const ct = r.headers.get('content-type') || '';
  const data = ct.includes('json') ? await r.json().catch(() => ({})) : await r.arrayBuffer();
  return { status: r.status, data: data as any, headers: r.headers };
}

test.before(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r as () => void));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

test.after(() => { server.close(); db.closeAll(); fs.rmSync(TMP, { recursive: true, force: true }); });

test('http integration', async () => {
  // health
  let r = await call('GET', '/api/health');
  assert.strictEqual(r.status, 200); assert.strictEqual(r.data.ok, true);
  assert.strictEqual(r.data.filesVerified, true);

  // auth
  r = await call('GET', '/api/docs');
  assert.strictEqual(r.status, 401, 'no cookie -> 401');

  r = await call('POST', '/api/auth/register', { email: 'x@example.org', password: 'passwort123', name: 'X' });
  assert.strictEqual(r.status, 201, JSON.stringify(r.data));
  assert.ok(cookie, 'cookie set');
  assert.ok(/HttpOnly/i.test(r.headers.get('set-cookie') || ''), 'HttpOnly');

  r = await call('GET', '/api/auth/me');
  assert.strictEqual(r.status, 200); assert.strictEqual(r.data.user.email, 'x@example.org');

  r = await call('POST', '/api/auth/register', { email: 'kurz', password: 'kurz' });
  assert.strictEqual(r.status, 400);

  r = await call('POST', '/api/auth/login', { email: 'x@example.org', password: 'falsch' });
  assert.strictEqual(r.status, 401);

  // docs + LWW
  const jetzt = Date.now();
  r = await call('PUT', '/api/docs', { id: 'b1', title: 'Heft', content: '{"v":1,"pages":[]}', updatedAt: jetzt });
  assert.strictEqual(r.status, 200); assert.strictEqual(r.data.doc.title, 'Heft');

  r = await call('GET', '/api/docs?since=0&kind=note');
  assert.strictEqual(r.status, 200); assert.strictEqual(r.data.items.length, 1);

  r = await call('PUT', '/api/docs', { id: 'b1', title: 'Alt', content: 'ALT', updatedAt: jetzt - 60000 });
  r = await call('GET', '/api/docs/b1');
  assert.strictEqual(r.data.doc.content, '{"v":1,"pages":[]}', 'LWW keeps newer');

  r = await call('PUT', '/api/docs', { id: '../traversal', title: 'x', content: 'x' });
  assert.strictEqual(r.status, 400, 'path escape rejected');

  // folders
  r = await call('PUT', '/api/folders', { id: 'f1', name: 'Schule', updatedAt: jetzt });
  assert.strictEqual(r.status, 200); assert.strictEqual(r.data.folder.name, 'Schule');
  r = await call('GET', '/api/folders');
  assert.strictEqual(r.data.items.length, 1);

  r = await call('DELETE', '/api/docs/b1');
  assert.strictEqual(r.status, 200); assert.ok(r.data.deletedAt > 0);

  // files
  const inhalt = Buffer.from('ein bild, das man nicht sieht');
  const sha = crypto.createHash('sha256').update(inhalt).digest('hex');
  const fd = new FormData();
  fd.append('sha256', sha); fd.append('mime', 'image/png'); fd.append('file', new Blob([inhalt]), 'bild.png');
  r = await call('POST', '/api/files', fd);
  assert.strictEqual(r.status, 201); assert.strictEqual(r.data.deduplicated, false);

  const fd2 = new FormData();
  fd2.append('sha256', sha); fd2.append('mime', 'image/png'); fd2.append('file', new Blob([inhalt]), 'bild.png');
  r = await call('POST', '/api/files', fd2);
  assert.strictEqual(r.status, 200); assert.strictEqual(r.data.deduplicated, true);

  r = await call('GET', `/api/files/${sha}`);
  assert.strictEqual(r.status, 200);
  assert.ok(Buffer.from(r.data as ArrayBuffer).equals(inhalt), 'exact bytes');
  assert.ok((r.headers.get('etag') || '').includes(sha), 'ETag is hash');

  const falscherHash = crypto.createHash('sha256').update(Buffer.from('anders')).digest('hex');
  const fd3 = new FormData();
  fd3.append('sha256', falscherHash); fd3.append('mime', 'image/png'); fd3.append('file', new Blob([inhalt]), 'x.png');
  r = await call('POST', '/api/files', fd3);
  assert.strictEqual(r.status, 422, 'hash fraud rejected');

  // corrupt -> 500, repaired -> 200
  const ziel = path.join(process.env.FW_FILES_DIR!, sha.slice(0, 2), sha.slice(2, 4), sha + '.png');
  const saved = fs.readFileSync(ziel);
  fs.writeFileSync(ziel, 'BESCHAEDIGT');
  r = await call('GET', `/api/files/${sha}`);
  assert.strictEqual(r.status, 500, 'corrupt not served');
  fs.writeFileSync(ziel, saved);
  r = await call('GET', `/api/files/${sha}`);
  assert.strictEqual(r.status, 200, 'readable after repair');

  // reference index
  r = await call('PUT', '/api/docs', { id: 'mitbild', title: 'M', content: JSON.stringify({ src: 'awfile:' + sha }), updatedAt: jetzt });
  const d = db.docs('__probe__'); void d;
  const me = await call('GET', '/api/auth/me');
  const userId = me.data.user.id;
  const userDb = db.docs(userId);
  assert.strictEqual((userDb.prepare('SELECT count(*) n FROM file_refs WHERE doc_id=?').get('mitbild') as { n: number }).n, 1);

  // shares
  r = await call('POST', '/api/shares', { bookId: 'b1', title: 'Liveshare', mode: 'edit' });
  const code = r.data.share.shareId;
  assert.strictEqual(r.status, 201); assert.ok(/^s[a-z0-9]{11}$/.test(code));
  r = await call('GET', `/api/shares/${code}`);
  assert.strictEqual(r.status, 200); assert.strictEqual(r.data.share.bookId, 'b1');
  r = await call('POST', `/api/shares/${code}/events`, { kind: 'stroke-add', payload: { pts: 5 } });
  assert.strictEqual(r.status, 201);
  r = await call('POST', `/api/shares/${code}/events`, { kind: 'boese' });
  assert.strictEqual(r.status, 400);
  r = await call('GET', `/api/shares/${code}/events?after=0`);
  assert.strictEqual(r.data.items.length, 1); assert.strictEqual(r.data.items[0].kind, 'stroke-add');

  // SSE
  {
    const ac = new AbortController();
    const resp = await fetch(base + '/api/events?channels=docs', { headers: { cookie }, signal: ac.signal });
    assert.ok(/text\/event-stream/.test(resp.headers.get('content-type') || ''), 'SSE type');
    assert.strictEqual(resp.headers.get('x-accel-buffering'), 'no', 'no proxy buffer');

    await new Promise((res) => setTimeout(res, 200));
    await call('PUT', '/api/docs', { id: 'sse-test', title: 'Pusch', content: 'x', updatedAt: Date.now() });

    let gesammelt = '';
    const reader = resp.body!.getReader();
    const dec = new TextDecoder();
    const lesen = (async () => {
      while (gesammelt.length < 4000) {
        const { value, done } = await reader.read();
        if (done) break;
        gesammelt += dec.decode(value, { stream: true });
        if (/event: change/.test(gesammelt)) break;
      }
    })();
    await Promise.race([lesen, new Promise((res) => setTimeout(res, 3000))]);
    ac.abort();
    assert.ok(/event: change/.test(gesammelt), 'SSE change event: ' + JSON.stringify(gesammelt.slice(0, 150)));
    assert.ok(!/sse-test/.test(gesammelt), 'no payload leak');
  }

  // origin
  let rr = await fetch(base + '/api/docs', { headers: { cookie, origin: 'https://boese.example' } });
  assert.strictEqual(rr.status, 403, 'foreign origin');
  rr = await fetch(base + '/api/docs', { headers: { cookie, origin: base } });
  assert.strictEqual(rr.status, 200, 'same origin');

  // logout
  r = await call('POST', '/api/auth/logout');
  assert.strictEqual(r.status, 200);
  r = await call('GET', '/api/docs');
  assert.strictEqual(r.status, 401, 'after logout 401');
});
