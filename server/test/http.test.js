'use strict';
/* HTTP-Integrationstest: startet den echten Server auf einem freien Port
 * und spricht ihn mit fetch an - inklusive Cookie, Auth, Upload, SSE.
 *
 *   node server/test/http.test.js
 *
 * Bewusst kein node:test-Runner drumherum: der Server laeuft im selben
 * Prozess, und ein Wegwerf-Datenverzeichnis wird am Ende entfernt. Als
 * eigenes Skript laeuft er ausserhalb von `npm test`, damit die bestehende
 * Suite unberuehrt bleibt.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'federwerk-http-'));
process.env.FW_DATA_DIR = TMP;
process.env.FW_FILES_DIR = path.join(TMP, 'files');
process.env.FW_ARCHIVE_DIR = path.join(TMP, 'archive');
process.env.FW_APP_DIR = path.join(TMP, 'app');
process.env.FW_HOST = '127.0.0.1';

const { server } = require('../index.js');

let base = '';
let cookie = '';
let failed = 0;
ok('Sync-Requests haben kein Zeitlimit', server.requestTimeout === 0, 'requestTimeout=' + server.requestTimeout);

function ok(name, cond, extra) {
  if (cond) console.log(`  OK   ${name}`);
  else { console.log(`  FAIL ${name}${extra ? '  -> ' + extra : ''}`); failed++; }
}

async function call(method, p, body, opts = {}) {
  const headers = Object.assign({}, opts.headers || {});
  if (cookie) headers.cookie = cookie;
  let payload;
  if (body instanceof FormData) payload = body;
  else if (body !== undefined) { payload = JSON.stringify(body); headers['Content-Type'] = 'application/json'; }
  const r = await fetch(base + p, { method, headers, body: payload, redirect: 'manual' });
  const sc = r.headers.get('set-cookie');
  if (sc) cookie = sc.split(';')[0];
  const ct = r.headers.get('content-type') || '';
  const data = ct.includes('json') ? await r.json().catch(() => ({})) : await r.arrayBuffer();
  return { status: r.status, data, headers: r.headers };
}

(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  console.log(`== HTTP-Test gegen ${base} ==\n`);

  console.log('== Health ==');
  let r = await call('GET', '/api/health');
  ok('health antwortet', r.status === 200 && r.data.ok === true, JSON.stringify(r.data));
  ok('Hash-Pruefung aktiv', r.data.filesVerified === true);

  console.log('\n== Woerterbuecher ==');
  fs.mkdirSync(path.join(TMP, 'app', 'dist'), { recursive: true });
  for (const f of ['de.dic', 'de.aff']) {
    fs.writeFileSync(path.join(TMP, 'app', 'dist', f), 'Wörter\n');
    r = await call('GET', '/' + f);
    ok(f + ' kommt als komprimierbarer Text', r.status === 200 && r.headers.get('content-type') === 'text/plain; charset=utf-8', r.headers.get('content-type'));
  }

  console.log('\n== Statische Dateien (ETag) ==');
  {
    const dist = path.join(process.env.FW_APP_DIR, 'dist');
    fs.mkdirSync(path.join(dist, 'js'), { recursive: true });
    const shell = path.join(dist, 'index.html');
    // Alte ctime laesst sich nicht setzen; nach gut 1 s wird der Hash gemerkt.
    fs.writeFileSync(shell, '<p>alt</p>');
    fs.writeFileSync(path.join(dist, 'js', 'app-0123456789ab.js'), 'x');
    await new Promise((done) => setTimeout(done, 1100));
    const get = (p, tag, method = 'GET') => fetch(base + p, { method, headers: tag ? { 'If-None-Match': tag } : {} });

    r = await get('/index.html');
    const etag = r.headers.get('etag');
    const sha = crypto.createHash('sha256').update('<p>alt</p>').digest('hex');
    ok('200 mit Inhalts-ETag', r.status === 200 && etag === `W/"${sha.slice(0, 32)}"` && await r.text() === '<p>alt</p>', etag);
    ok('kein Last-Modified', !r.headers.has('last-modified'));
    ok('Shell bleibt must-revalidate', r.headers.get('cache-control') === 'must-revalidate');
    for (const [name, tag] of [['schwach', etag], ['stark', etag.slice(2)], ['Liste', `"x", ${etag}`], ['*', '*']]) {
      r = await get('/index.html', tag);
      ok(`304 bei ${name}`, r.status === 304 && await r.text() === '' && r.headers.get('etag') === etag &&
        r.headers.get('cache-control') === 'must-revalidate' && !r.headers.has('last-modified'), 'status=' + r.status);
    }
    r = await get('/index.html', '"x"');
    ok('200 bei fremdem ETag', r.status === 200 && await r.text() === '<p>alt</p>');

    r = await get('/index.html', null, 'HEAD');
    ok('HEAD liefert ETag und Laenge ohne Koerper', r.status === 200 && r.headers.get('etag') === etag &&
      r.headers.get('content-length') === '10' && await r.text() === '');
    r = await get('/index.html', etag, 'HEAD');
    ok('HEAD 304', r.status === 304);
    r = await get('/irgendwo');
    ok('SPA-Fallback liefert die Shell', r.status === 200 && r.headers.get('etag') === etag && await r.text() === '<p>alt</p>');
    r = await get('/irgendwo', etag);
    ok('SPA-Fallback 304', r.status === 304);
    r = await get('/js/app-0123456789ab.js');
    ok('Hash-Datei bleibt immutable', r.headers.get('cache-control') === 'public, max-age=31536000, immutable' && r.headers.has('etag'));

    const gone = new (require('stream').Writable)();
    gone.writeHead = () => {};
    gone.destroy();
    r = await require('../index.js').serveStatic({ method: 'GET', headers: {} }, gone, '/index.html').catch((e) => e);
    ok('abgebrochener Abruf wirft nicht', r === true, String(r));

    const mtime = fs.statSync(shell).mtime;
    fs.utimesSync(shell, new Date(), new Date(Date.now() + 60000));
    r = await get('/index.html', etag);
    ok('gleicher Inhalt mit neuer mtime 304', r.status === 304, 'status=' + r.status);
    fs.writeFileSync(shell, '<p>neu</p>');
    fs.utimesSync(shell, mtime, mtime);
    r = await get('/index.html', etag);
    ok('neuer Inhalt gleicher Groesse und mtime 200', r.status === 200 && r.headers.get('etag') !== etag &&
      await r.text() === '<p>neu</p>', 'status=' + r.status);
  }

  console.log('\n== Auth ==');
  r = await call('GET', '/api/docs');
  ok('ohne Cookie 401', r.status === 401, 'status=' + r.status);

  r = await call('POST', '/api/auth/register', { email: 'x@example.org', password: 'passwort123', name: 'X' });
  ok('Registrierung 201', r.status === 201, JSON.stringify(r.data));
  ok('Cookie gesetzt', !!cookie, 'kein Set-Cookie');
  ok('Cookie ist HttpOnly', /HttpOnly/i.test(r.headers.get('set-cookie') || ''), r.headers.get('set-cookie'));

  r = await call('GET', '/api/auth/me');
  ok('me liefert den Nutzer', r.status === 200 && r.data.user.email === 'x@example.org');

  r = await call('PUT', '/api/docs', {id:'stale',title:'old'}, {headers:{'X-Federwerk-Account':'other'}});
  ok('Falscher Besitzer verhindert verspäteten Upload', r.status === 409);
  r = await call('GET', '/api/docs/stale');
  ok('Abgewiesener Upload hinterlässt kein Dokument', r.data.doc === null);
  r = await call('GET', '/api/iserv/thumbnail?fwAccount=other');
  ok('Fremde Thumbnail-Anforderung vor IServ abgewiesen', r.status === 409);

  r = await call('POST', '/api/auth/register', { email: 'kurz', password: 'kurz' });
  ok('schwaches Passwort abgelehnt', r.status === 400, 'status=' + r.status);

  r = await call('POST', '/api/auth/login', { email: 'x@example.org', password: 'falsch' });
  ok('falsches Passwort 401', r.status === 401, 'status=' + r.status);

  console.log('\n== Stundenplan (WebUntis) ==');
  cookie = '';
  r = await call('GET', '/api/timetable/config');
  ok('Zeitplan ohne Session 401', r.status === 401, 'status=' + r.status);
  r = await call('POST', '/api/auth/login', { email: 'x@example.org', password: 'passwort123' });
  ok('Login fuer Zeitplan-Test', r.status === 200, JSON.stringify(r.data));
  r = await call('GET', '/api/timetable/config');
  ok('Zeitplan-Konfiguration default', r.status === 200 && r.data.config.configured === false &&
    r.data.config.enabled === true && r.data.config.lessonTimer === false, JSON.stringify(r.data));
  r = await call('GET', '/api/timetable/current');
  ok('Zeitplan ohne Einrichtung 409', r.status === 409, 'status=' + r.status);
  r = await call('PUT', '/api/timetable/preferences', { enabled: 'nein' });
  ok('Ungueltige Preference 400', r.status === 400, 'status=' + r.status);
  r = await fetch(base + '/api/timetable/preferences', { method: 'PUT', headers: { cookie }, body: JSON.stringify({ enabled: false }) });
  ok('Zeitplan-Put ohne JSON-Content-Type 415', r.status === 415, 'status=' + r.status);
  r = await call('PUT', '/api/timetable/preferences', { enabled: false });
  ok('Preference deaktiviert', r.status === 200 && r.data.config.enabled === false, JSON.stringify(r.data));
  r = await call('GET', '/api/timetable/config');
  ok('Konfiguration nach Deaktivierung', r.data.config.enabled === false, JSON.stringify(r.data));
  r = await call('GET', '/api/timetable/current');
  ok('Aktueller Stundenplan gesperrt, wenn deaktiviert', r.status === 409, 'status=' + r.status);
  r = await call('PUT', '/api/timetable/preferences', { enabled: true, lessonTimer: true });
  ok('Preference Timer aktiviert', r.status === 200 && r.data.config.lessonTimer === true, JSON.stringify(r.data));
  r = await call('PUT', '/api/timetable/preferences', { gongEnabled: true, gongDesign: 'hell' });
  ok('Gong-Ansichten aktiviert', r.status === 200 && r.data.config.gongEnabled === true && r.data.config.gongDesign === 'hell', JSON.stringify(r.data));
  r = await call('PUT', '/api/timetable/preferences', { gongDesign: 'invalid' });
  ok('Ungueltiges Gong-Design 400', r.status === 400, 'status=' + r.status);
  r = await call('PUT', '/api/timetable/config', { server: 'https://example.invalid' });
  ok('Konfiguration ohne Zugangswort 400', r.status === 400, 'status=' + r.status);

  console.log('\n== IServ-Messenger Medienproxy ==');
  const iservApi = require('../iserv.js');
  const originalMessageMedia = iservApi.messageMedia, originalEncryptedMessageMedia = iservApi.encryptedMessageMedia, originalFileContent = iservApi.fileContent, originalPreview = iservApi.preview;
  iservApi.messageMedia = async () => ({ bytes: Buffer.from('fake-jpeg'), mime: 'image/jpeg' });
  iservApi.encryptedMessageMedia = async () => ({ bytes: Buffer.from('ciphertext'), mime: 'application/octet-stream' });
  iservApi.fileContent = async () => ({ bytes: Buffer.from('%PDF fake'), mime: 'application/pdf', filename: 'Übung – „Heft“ 1.pdf' });
  iservApi.preview = async () => ({ data: Buffer.from('%PDF fake').toString('base64'), mime: 'application/pdf' });
  cookie = '';
  r = await call('GET', '/api/iserv/matrix-session');
  ok('Matrix-Zugangsdaten ohne Session 401', r.status === 401, 'status=' + r.status);
  r = await call('GET', '/api/iserv/messages/encrypted-media?mxc=mxc%3A%2F%2Fschool%2Fopaque');
  ok('Verschlüsseltes Matrix-Medium ohne Session 401', r.status === 401, 'status=' + r.status);
  r = await call('GET', '/api/iserv/messages/media?mxc=mxc%3A%2F%2Fschule.example%2Fmedia123');
  ok('Bildproxy ohne Session 401', r.status === 401, 'status=' + r.status);
  r = await call('GET', '/api/iserv/content?path=Wolke%2FHeft.pdf');
  ok('Dateilink ohne Session 401', r.status === 401, 'status=' + r.status);
  r = await call('GET', '/api/iserv/preview?path=Wolke%2FHeft.pdf');
  ok('Dateivorschau ohne Session 401', r.status === 401, 'status=' + r.status);
  r = await call('POST', '/api/auth/login', { email: 'x@example.org', password: 'passwort123' });
  ok('Login fuer Medienproxy', r.status === 200);
  r = await call('GET', '/api/iserv/messages/media?mxc=mxc%3A%2F%2Fschule.example%2Fmedia123');
  ok('Bildproxy liefert Bildbytes und MIME', r.status === 200 && Buffer.from(r.data).equals(Buffer.from('fake-jpeg')) && r.headers.get('content-type') === 'image/jpeg');
  ok('Bildproxy ist privat und nosniff', r.headers.get('cache-control') === 'private, max-age=60' && r.headers.get('vary') === 'Cookie' && r.headers.get('x-content-type-options') === 'nosniff');
  r = await call('GET', '/api/iserv/messages/encrypted-media?mxc=mxc%3A%2F%2Fschule.example%2Fciphertext');
  ok('E2EE-Medienproxy liefert Ciphertext ohne Cache-Freigabe', r.status === 200 && Buffer.from(r.data).toString() === 'ciphertext' && r.headers.get('content-type') === 'application/octet-stream' && r.headers.get('vary') === 'Cookie' && r.headers.get('cache-control') === 'private, max-age=60');
  r = await call('GET', '/api/iserv/content?path=Wolke%2FHeft.pdf');
  ok('Originaldatei-Link liefert PDF mit Cookie-Cachebindung', r.status === 200 && Buffer.from(r.data).toString() === '%PDF fake' && r.headers.get('vary') === 'Cookie' && r.headers.get('cache-control') === 'private, max-age=60');
  ok('Dateiname mit Umlaut und Gedankenstrich kommt an',
    r.headers.get('content-disposition') === `inline; filename="_bung _ _Heft_ 1.pdf"; filename*=UTF-8''${encodeURIComponent('Übung – „Heft“ 1.pdf')}`, r.headers.get('content-disposition'));
  r = await call('GET', '/api/iserv/preview?path=Wolke%2FHeft.pdf');
  ok('Vorschau-JSON ist an Cookie gebunden', r.status === 200 && r.data.mime === 'application/pdf' && r.headers.get('vary') === 'Cookie');
  iservApi.messageMedia = originalMessageMedia; iservApi.encryptedMessageMedia = originalEncryptedMessageMedia; iservApi.fileContent = originalFileContent; iservApi.preview = originalPreview;

  console.log('\n== ChatGPT-Konfiguration ==');
  process.env.FW_CHATGPT_MODE = 'disabled';
  r = await call('POST', '/api/ai/chatgpt/status', {}, {headers:{origin:base}});
  ok('Hosting ohne Freigabe deaktiviert', r.status === 200 && r.data.disabled && !r.data.connected);
  r = await call('POST', '/api/ai/chatgpt/start', {port:4321}, {headers:{origin:base}});
  ok('Keine dynamische Anmeldung im Hosting', r.status === 503);
  process.env.FW_CHATGPT_MODE = 'local';
  process.env.FW_CHATGPT_ORIGIN = base;
  r = await call('POST', '/api/ai/chatgpt/start', {port:4321}, {headers:{origin:base}});
  ok('Explizite lokale Anmeldung', r.status === 200 && new URL(r.data.url).searchParams.get('redirect_uri') === 'http://127.0.0.1:4321/auth/callback');
  delete process.env.FW_CHATGPT_MODE;
  delete process.env.FW_CHATGPT_ORIGIN;
  r = await call('GET','/api/ai/chatgpt/callback?state=bad&code=synthetic-secret');
  ok('Ungültiger Callback leitet ohne Zugangsdaten zurück', r.status === 303 && r.headers.get('location') === '/#chatgpt-result=failed');

  console.log('\n== Dokumente ==');
  const jetzt = Date.now();
  r = await call('PUT', '/api/docs', { id: 'b1', title: 'Heft', content: '{"v":1,"pages":[]}', updatedAt: jetzt });
  ok('Dokument angelegt', r.status === 200 && r.data.doc.title === 'Heft', JSON.stringify(r.data));

  r = await call('GET', '/api/docs?since=0&kind=note');
  ok('Delta-Pull liefert es zurueck', r.status === 200 && r.data.items.length === 1);
  r = await call('GET', '/api/docs?since=0&kind=note&metadata=1');
  ok('Sync-Metadaten lassen den großen Dokumentinhalt aus', r.status === 200 && r.data.items.length === 1 && !Object.hasOwn(r.data.items[0], 'content'));

  r = await call('PUT', '/api/docs', { id: 'b1', title: 'Alt', content: 'ALT', updatedAt: jetzt - 60000 });
  r = await call('GET', '/api/docs/b1');
  ok('LWW haelt den neueren Inhalt', r.data.doc.content === '{"v":1,"pages":[]}', r.data.doc.content);

  r = await call('PUT', '/api/docs', { id: '../traversal', title: 'x', content: 'x' });
  ok('Pfad-Ausbruch abgelehnt', r.status === 400, 'status=' + r.status);

  r = await call('PUT', '/api/folders', { id: 'f1', name: 'Schule', updatedAt: jetzt });
  ok('Ordner angelegt', r.status === 200 && r.data.folder.name === 'Schule');
  r = await call('GET', '/api/folders');
  ok('Ordner auflistbar', r.data.items.length === 1);

  r = await call('DELETE', '/api/docs/b1');
  ok('Loeschen als Grabstein', r.status === 200 && r.data.deletedAt > 0);

  r = await call('GET', '/api/docs?since=0&limit=1000&metadata=1');
  ok('Dokumentliste einer kleinen Ablage ist vollstaendig', r.data.next === null && r.data.items.length === 1, JSON.stringify(r.data).slice(0, 120));
  await call('PUT', '/api/docs', { id: 'b2', title: 'Zwei', content: '', updatedAt: jetzt });
  r = await call('GET', '/api/docs?limit=1&metadata=1');
  const first = r.data;
  r = await call('GET', '/api/docs?limit=1&metadata=1&after=' + encodeURIComponent(first.next));
  ok('Dokumentliste blaettert ueber next/after', [first.items[0].id, r.data.items[0].id].join() === 'b1,b2' && r.data.next === null, JSON.stringify([first, r.data]).slice(0, 200));
  r = await call('GET', '/api/docs?after=%25%25');
  ok('ungueltiger Cursor -> 400', r.status === 400, 'status=' + r.status);

  console.log('\n== Dateien ==');
  const inhalt = Buffer.from('ein bild, das man nicht sieht');
  const sha = crypto.createHash('sha256').update(inhalt).digest('hex');
  const fd = new FormData();
  fd.append('sha256', sha);
  fd.append('mime', 'image/png');
  fd.append('file', new Blob([inhalt]), 'bild.png');
  r = await call('POST', '/api/files', fd);
  ok('Upload 201', r.status === 201 && r.data.deduplicated === false, JSON.stringify(r.data));

  const fd2 = new FormData();
  fd2.append('sha256', sha); fd2.append('mime', 'image/png');
  fd2.append('file', new Blob([inhalt]), 'bild.png');
  r = await call('POST', '/api/files', fd2);
  ok('zweiter Upload ist Dedupe (200)', r.status === 200 && r.data.deduplicated === true);

  r = await call('GET', `/api/files/${sha}`);
  ok('Download liefert exakt die Bytes',
    r.status === 200 && Buffer.from(r.data).equals(inhalt));
  ok('ETag ist der Hash', (r.headers.get('etag') || '').includes(sha));

  const falscherHash = crypto.createHash('sha256').update(Buffer.from('anders')).digest('hex');
  const fd3 = new FormData();
  fd3.append('sha256', falscherHash); fd3.append('mime', 'image/png');
  fd3.append('file', new Blob([inhalt]), 'x.png');
  r = await call('POST', '/api/files', fd3);
  ok('Hash-Betrug abgelehnt (422)', r.status === 422, 'status=' + r.status + ' ' + JSON.stringify(r.data));

  // Datei hinter dem Namen beschaedigen -> Lesen muss es merken.
  const ziel = path.join(process.env.FW_FILES_DIR, sha.slice(0, 2), sha.slice(2, 4), sha + '.png');
  const saved = fs.readFileSync(ziel);
  fs.writeFileSync(ziel, 'BESCHAEDIGT');
  r = await call('GET', `/api/files/${sha}`);
  ok('beschaedigte Datei wird nicht ausgeliefert', r.status === 500, 'status=' + r.status);
  fs.writeFileSync(ziel, saved);
  r = await call('GET', `/api/files/${sha}`);
  ok('nach Reparatur wieder lesbar', r.status === 200);

  console.log('\n== Referenzindex ==');
  r = await call('PUT', '/api/docs', { id: 'mitbild', title: 'M', content: JSON.stringify({ src: 'awfile:' + sha }), updatedAt: jetzt });
  const { execFileSync } = require('child_process');
  const gc = JSON.parse(execFileSync(process.execPath, [path.join(__dirname, '..', 'gc.js'), '--data', TMP, '--json'], { env: process.env }).toString());
  ok('GC sieht die Datei als referenziert', gc.users[0] && gc.users[0].coldCandidateCount + gc.users[0].orphanCount === 0, JSON.stringify(gc.users[0]));

  console.log('\n== Freigaben ==');
  r = await call('POST', '/api/shares', { bookId: 'b1', title: 'Liveshare', mode: 'edit' });
  const code = r.data.share.shareId;
  ok('Freigabe erstellt', r.status === 201 && /^s/.test(code), JSON.stringify(r.data));
  r = await call('GET', `/api/shares/${code}`);
  ok('Freigabe lesbar', r.status === 200 && r.data.share.bookId === 'b1');
  r = await call('POST', `/api/shares/${code}/events`, { kind: 'stroke-add', payload: { pts: 5 } });
  ok('Event angehaengt', r.status === 201);
  r = await call('POST', `/api/shares/${code}/events`, { kind: 'boese' });
  ok('unbekannte Ereignisart abgelehnt', r.status === 400);
  r = await call('GET', `/api/shares/${code}/events?after=0`);
  ok('Event abrufbar', r.data.items.length === 1 && r.data.items[0].kind === 'stroke-add');

  // Real HTTP paths: different account, read/edit permissions and no leakage.
  const ownerCookie = cookie;
  r = await call('POST', '/api/shares', { bookId: 'b1', mode: 'read' });
  const readCode = r.data.share.shareId;
  const sync = require('../../js/appwrite-sync.js');
  const officeDocs = [
    {kind:'doc', blocks:[{type:'p', html:'Hallo'}]},
    {kind:'sheet', sheets:[{name:'Tabelle1', cells:{A1:'42'}}]},
    {kind:'slides', slides:[{items:[{text:'Folie'}]}]}
  ];
  for (const office of officeDocs) {
    const id = 'craft-' + office.kind;
    const book = {title: id, pages: [], office};
    const content = JSON.stringify(sync.bookEnvelope(book));
    r = await call('PUT', '/api/docs', { id, title: id, content, updatedAt: Date.now() });
    ok(id + ' gespeichert', r.status === 200);
  }
  cookie = '';
  r = await call('GET', '/api/shares/' + readCode);
  ok('unangemeldeter Link bleibt geschützt', r.status === 401);
  r = await call('POST', '/api/auth/register', { email: 'guest@example.org', password: 'passwort123', name: 'Gast' });
  ok('separater Nutzer registriert', r.status === 201);
  r = await call('GET', '/api/shares/' + readCode);
  ok('angemeldeter Fremdnutzer hat Leserecht', r.status === 200);
  r = await call('POST', '/api/shares/' + readCode + '/events', { kind: 'stroke-add' });
  ok('Lesefreigabe lehnt Schreibversuch ab', r.status === 403);
  r = await call('POST', '/api/shares/' + readCode + '/events', { kind: 'sync-request' });
  ok('Gast darf Sync anfordern', r.status === 201);
  r = await call('POST', '/api/shares/' + code + '/events', { kind: 'sync-state' });
  ok('Edit-Gast darf keinen Owner-Snapshot fälschen', r.status === 403);
  r = await call('POST', '/api/shares/' + code + '/events', { kind: 'stroke-add' });
  ok('Edit-Gast darf schreiben', r.status === 201);
  r = await call('GET', '/api/docs?since=0');
  ok('Gast sieht keine privaten Office-Dokumente', r.status === 200 && r.data.items.length === 0);
  cookie = '';
  r = await call('POST', '/api/auth/login', { email: 'x@example.org', password: 'passwort123' });
  ok('zweite Owner-Session', r.status === 200);
  r = await call('GET', '/api/docs?since=0');
  for (const office of officeDocs) {
    const row = r.data.items.find(doc => doc.id === 'craft-' + office.kind);
    const received = row && sync.parseEnvelope(row.content);
    ok(office.kind + ' via zweiter Session vollständig synchronisiert',
      JSON.stringify(received && received.office) === JSON.stringify(office));
  }
  cookie = ownerCookie;

  console.log('\n== Kontolose, eng begrenzte Gastfreigaben ==');
  const joinGuest = async (invite) => {
    cookie = '';
    return call('POST', '/api/guest/join', { invitationToken: invite });
  };
  const makeGuest = async (mode, extra={}) => {
    cookie = ownerCookie;
    return call('POST', '/api/guest-shares', { bookId:'b1', pageId:'p1', mode,
      expiresAt:Date.now()+3600000, snapshot:'{"pageId":"p1","strokes":[],"texts":[]}', ...extra });
  };
  const gRead = await makeGuest('read');
  const gEdit = await makeGuest('edit');
  ok('zwei getrennte eindeutige Einladungen', gRead.status === 201 && gEdit.status === 201 &&
     gRead.data.invitationToken !== gEdit.data.invitationToken &&
     gRead.data.share.shareId !== gEdit.data.share.shareId && gRead.data.invitationToken.length === 43);
  r = await call('GET','/api/guest-shares');
  ok('Eigentümer kann aktive Gastlinks ohne Geheimnis auflisten',r.status===200 &&
     r.data.items.some(x=>x.shareId===gRead.data.share.shareId) &&
     !JSON.stringify(r.data).includes(gRead.data.invitationToken));
  const noExpiry = await makeGuest('edit', { expiresAt:null });
  ok('Gastlink ohne Ablauf abgelehnt', noExpiry.status===400);
  const tooLong = await makeGuest('edit', { expiresAt:Date.now()+8*86400000 });
  ok('Gastlink länger als sieben Tage abgelehnt', tooLong.status===400);
  const invalid = await joinGuest('A'.repeat(43));
  ok('erratener Token abgelehnt', invalid.status===403);
  const gr = await joinGuest(gRead.data.invitationToken);
  const ge = await joinGuest(gEdit.data.invitationToken);
  ok('Gast tritt ohne Account oder Cookie bei', gr.status===200 && ge.status===200 && !cookie && !gr.headers.get('set-cookie'));
  const rHead = {headers:{Authorization:'Bearer '+gr.data.token}};
  const eHead = {headers:{Authorization:'Bearer '+ge.data.token}};
  r = await call('GET','/api/guest/share',undefined,rHead);
  ok('Gast sieht nur eigene Freigabe und Leserechte', r.status===200 && r.data.share.shareId===gRead.data.share.shareId && r.data.share.mode==='read');
  const mutation = {kind:'stroke-add',payload:{pageId:'p1',stroke:{id:'s1',tool:'pen',points:[{x:1,y:2}]},isOwner:true}};
  r = await call('POST','/api/guest/events',mutation,rHead);
  ok('Lesegast kann keine Striche schreiben',r.status===403);
  r = await call('POST','/api/guest/events',mutation,eHead);
  ok('Edit-Gast darf auf freigegebener Seite schreiben',r.status===201);
  r = await call('POST','/api/guest/events',{...mutation,payload:{...mutation.payload,pageId:'fremd'}},eHead);
  ok('Edit-Gast kann keine andere Seite adressieren',r.status===400);
  r = await call('POST','/api/guest/events',{kind:'sync-state',payload:{isOwner:true}},eHead);
  ok('Edit-Gast kann keinen Eigentümer-Snapshot schreiben',r.status===403);
  r = await call('GET','/api/guest/events?share='+gEdit.data.share.shareId,undefined,rHead);
  ok('Gastbearer beschränkt auf eine Freigabe, auch mit fremder ID',r.status===200 && r.data.items.length===0 &&
    r.data.share.shareId===gRead.data.share.shareId);
  for(const path of ['/api/docs','/api/files','/api/shares','/api/events','/api/auth/me']) {
    r = await call('GET',path,undefined,eHead);
    ok('Gastbearer kein Accountzugriff: '+path,r.status===401);
  }
  r = await call('GET','/api/guest-shares',undefined,eHead);
  ok('Gastbearer darf Gastlink-Liste nicht sehen',r.status===401);
  r = await call('POST','/api/guest-shares',{bookId:'x'},eHead);
  ok('Gast darf keine eigenen Gastlinks ausstellen',r.status===401);
  cookie=ownerCookie;
  r=await call('GET','/api/shares/'+gEdit.data.share.shareId+'/events');
  const ev=r.data.items[0];
  ok('Eigentümer sieht authentischen Gaststrich',r.status===200 && ev.userId===ge.data.guest.id &&
    JSON.parse(ev.payload).isOwner===false && ev.userName===ge.data.guest.name);
  // A read invitation cannot be upgraded by later changing the account-share role.
  await call('PATCH','/api/shares/'+gRead.data.share.shareId,{mode:'edit'});
  cookie='';
  r=await call('POST','/api/guest/events',mutation,rHead);
  ok('Leselink darf auch nach Moduswechsel nicht schreiben',r.status===403);
  cookie=ownerCookie;
  await call('PATCH','/api/shares/'+gEdit.data.share.shareId,{mode:'read'});
  cookie='';
  r=await call('POST','/api/guest/events',mutation,eHead);
  ok('Herabstufung sperrt vorhandene Sitzung sofort',r.status===403);
  cookie=ownerCookie;
  await call('DELETE','/api/shares/'+gEdit.data.share.shareId);
  cookie='';
  r=await call('GET','/api/guest/events',undefined,eHead);
  ok('Widerruf sperrt bereits beigetretenen Gast',r.status===403);
  r=await joinGuest(gEdit.data.invitationToken);
  ok('Widerruf sperrt erneuten Beitritt',r.status===403);
  const social=require('../db.js').social();
  social.prepare('UPDATE guest_invites SET expires_at=? WHERE share_id=?').run(Date.now()-1,gRead.data.share.shareId);
  r=await call('GET','/api/guest/share',undefined,rHead);
  ok('Ablauf sperrt vorhandene Gastsitzung',r.status===403);
  r=await joinGuest(gRead.data.invitationToken);
  ok('Ablauf sperrt erneuten Beitritt',r.status===403);
  const rawTokenRows=JSON.stringify(social.prepare('SELECT * FROM guest_invites').all());
  ok('Einladung nur als SHA-256-Hash gespeichert',!rawTokenRows.includes(gRead.data.invitationToken));
  const rawSessionRows=JSON.stringify(social.prepare('SELECT * FROM guest_sessions').all());
  ok('Sitzung nur als SHA-256-Hash gespeichert',!rawSessionRows.includes(ge.data.token));
  const expiringSession=await makeGuest('read');
  const shortSession=await joinGuest(expiringSession.data.invitationToken);
  social.prepare('UPDATE guest_sessions SET expires_at=? WHERE guest_id=?').run(Date.now()-1,shortSession.data.guest.id);
  r=await call('GET','/api/guest/share',undefined,{headers:{Authorization:'Bearer '+shortSession.data.token}});
  ok('Gastsitzungsablauf sperrt auch bei weiter gültiger Einladung',r.status===403);
  const gLimited=await makeGuest('read');
  for(let i=0;i<30;i++) await joinGuest(gLimited.data.invitationToken);
  r=await joinGuest(gLimited.data.invitationToken);
  ok('Einladungs-Austausch ist rate-limitiert',r.status===429);
  cookie=ownerCookie;

  console.log('\n== HTML-Gastlink: unveränderliche Lesekopie ==');
  const html='<h1>Mathe-Übung</h1><script>document.body.dataset.ready="yes"</script>';
  r=await call('POST','/api/guest-web-shares',{bookId:'web1',title:'Mathe',revision:4,source:html,expiresAt:Date.now()+3600000,mode:'edit',previous:'secret'});
  ok('Website-Lesefreigabe erstellt',r.status===201 && r.data.kind==='web' && r.data.share.mode==='read');
  const webInvitation=r.data.invitationToken, webShare=r.data.share.shareId;
  r=await joinGuest(webInvitation);
  ok('Kontoloser HTML-Beitritt ist getrennt',r.status===200 && r.data.kind==='web' && !r.data.share.snapshot);
  const wHead={headers:{Authorization:'Bearer '+r.data.token}};
  r=await call('GET','/api/guest-web/content',undefined,wHead);
  ok('HTML-Gast sieht genau freigegebene Revision',r.status===200 && r.data.source===html && r.data.revision===4 && !JSON.stringify(r.data).includes('secret'));
  r=await call('GET','/api/guest-web/status',undefined,wHead);
  ok('Status-Poll enthält keinen Quelltext',r.status===200 && !('source' in r.data));
  r=await call('POST','/api/guest-web/content',{source:'changed'},wHead);
  ok('HTML-Gast kann Quelltext nicht bearbeiten',r.status===403);
  r=await call('GET','/api/guest/events',undefined,wHead);
  ok('HTML-Gast kein Notizbuch-Ereigniszugriff',r.status===403);
  r=await call('GET','/api/docs',undefined,wHead);
  ok('HTML-Gast kein Dokumentkonto',r.status===401);
  const notebook=await makeGuest('read');
  const ng=await joinGuest(notebook.data.invitationToken);
  r=await call('GET','/api/guest-web/content',undefined,{headers:{Authorization:'Bearer '+ng.data.token}});
  ok('Notizbuchgast erhält keine fremde HTML-Seite',r.status===403);
  cookie=ownerCookie;
  r=await call('GET','/api/guest-shares');
  ok('HTML-Gastlink ist beim Eigentümer verwaltbar',r.status===200 && r.data.items.some(x=>x.shareId===webShare && x.kind==='web' && x.bookId==='web1'));
  await call('DELETE','/api/shares/'+webShare);
  cookie='';
  r=await call('GET','/api/guest-web/content',undefined,wHead);
  ok('HTML-Lesekopie nach Widerruf nicht mehr abrufbar',r.status===403);
  cookie=ownerCookie;

  console.log('\n== WordCraft gemeinsame Textkopie mit Revisionen ==');
  const sourceBefore=await call('GET','/api/docs/craft-doc');
  const docCopy=await call('POST','/api/shared-office',{bookId:'craft-doc',title:'Klassenarbeit',text:'Ausgangstext',mode:'edit',expiresAt:Date.now()+3600000,hidden:'secret'});
  ok('Owner erstellt separate gemeinsame Kopie und Edit-Link',docCopy.status===201&&docCopy.data.kind==='office'&&docCopy.data.copy.revision===1);
  const sharedId=docCopy.data.copy.id, editShare=docCopy.data.share.shareId;
  const readLink=await call('POST','/api/shared-office/'+sharedId+'/invite',{mode:'read',expiresAt:Date.now()+3600000});
  ok('unabhängiger Leselink für dieselbe Textkopie',readLink.status===201&&readLink.data.share.shareId!==editShare);
  r=await call('GET','/api/shared-office/'+sharedId+'/links');
  ok('beide Links unabhängig verwaltbar, Geheimnisse fehlen',r.status===200&&r.data.items.length===2&&!JSON.stringify(r.data).includes('invitationToken'));
  r=await call('GET','/api/shared-office?bookId=craft-doc');
  ok('Eigentümer findet Kopie nach Neuladen',r.status===200&&r.data.items.some(x=>x.id===sharedId));
  cookie='';
  const editJoin=await joinGuest(docCopy.data.invitationToken), readJoin=await joinGuest(readLink.data.invitationToken);
  const editHdr={headers:{Authorization:'Bearer '+editJoin.data.token}}, readHdr={headers:{Authorization:'Bearer '+readJoin.data.token}};
  r=await call('GET','/api/guest-office/content',undefined,editHdr);
  ok('kontoloser Edit-Gast bekommt exakt gemeinsame Textkopie',r.status===200&&r.data.copy.id===sharedId&&r.data.copy.text==='Ausgangstext'&&!JSON.stringify(r.data).includes('secret'));
  const rcopy=await call('GET','/api/guest-office/content',undefined,readHdr);
  ok('Lesegast sieht dieselbe Revision',rcopy.status===200&&rcopy.data.copy.revision===1&&rcopy.data.copy.mode==='read');
  r=await call('PUT','/api/guest-office/content',{text:'Angriff',baseRevision:1},readHdr);
  ok('Lesegast darf nicht schreiben',r.status===403);
  const saves=await Promise.all([
    call('PUT','/api/guest-office/content',{text:'Änderung A',baseRevision:1},editHdr),
    call('PUT','/api/guest-office/content',{text:'Änderung B',baseRevision:1},editHdr)
  ]);
  ok('zwei parallele Saves: exakt einer erfolgreich, einer Konflikt',saves.map(s=>s.status).sort().join(',')==='200,409');
  const winner=saves.find(s=>s.status===200).data.copy;
  r=await call('GET','/api/guest-office/content',undefined,readHdr);
  ok('Gewinnertext und Revision 2 sichtbar',r.data.copy.revision===2&&r.data.copy.text===winner.text);
  r=await call('GET','/api/guest/events',undefined,editHdr);ok('Office-Gast hat keine Notebook-Pfade',r.status===403);
  r=await call('GET','/api/guest-web/content',undefined,editHdr);ok('Office-Gast kann kein HTML lesen',r.status===403);
  r=await call('GET','/api/shared-office/'+sharedId,undefined,editHdr);ok('Office-Gast kann Owner-API nicht nutzen',r.status===401);
  r=await call('GET','/api/docs',undefined,editHdr);ok('Office-Gast erhält keine Kontodokumente',r.status===401);
  cookie='';r=await call('POST','/api/auth/login',{email:'guest@example.org',password:'passwort123'});
  ok('Fremdkonto angemeldet',r.status===200);
  r=await call('GET','/api/shared-office/'+sharedId);ok('Fremdkonto kann Copy-ID nicht lesen',r.status===404);
  r=await call('PUT','/api/shared-office/'+sharedId,{text:'Fremd',baseRevision:2});ok('Fremdkonto kann Kopie nicht schreiben',r.status===404);
  r=await call('POST','/api/shared-office/'+sharedId+'/invite',{mode:'edit',expiresAt:Date.now()+3600000});ok('Fremdkonto kann keine Einladung ausstellen',r.status===404);
  cookie=ownerCookie;r=await call('PUT','/api/shared-office/'+sharedId,{text:'Owner alt',baseRevision:1});
  ok('Owner sieht Konflikt bei veralteter Revision',r.status===409);
  r=await call('PUT','/api/shared-office/'+sharedId,{text:'Owner final',baseRevision:2});
  ok('Owner kann bewusst auf aktueller Revision schreiben',r.status===200&&r.data.copy.revision===3);
  const sourceAfter=await call('GET','/api/docs/craft-doc');
  ok('Original WordCraft-Dokument unverändert',sourceAfter.status===200&&sourceBefore.data.doc.content===sourceAfter.data.doc.content);
  await call('DELETE','/api/shares/'+editShare);cookie='';
  r=await call('PUT','/api/guest-office/content',{text:'Zu spät',baseRevision:3},editHdr);ok('Widerruf sperrt Edit-Gast',r.status===403);
  r=await call('GET','/api/guest-office/content',undefined,readHdr);ok('andere Einladung bleibt aktiv und sieht Owner-Text',r.status===200&&r.data.copy.text==='Owner final');
  social.prepare('UPDATE guest_invites SET expires_at=? WHERE share_id=?').run(Date.now()-1,readLink.data.share.shareId);
  r=await call('GET','/api/guest-office/content',undefined,readHdr);ok('Ablauf sperrt Lesegast sofort',r.status===403);
  cookie=ownerCookie;

  console.log('\n== Live-Kanal (SSE) ==');
  const ac = new AbortController();
  const sse = fetch(base + '/api/events?channels=docs', { headers: { cookie }, signal: ac.signal });
  const resp = await sse;
  ok('SSE liefert den richtigen Typ', /text\/event-stream/.test(resp.headers.get('content-type') || ''),
     resp.headers.get('content-type'));
  ok('Proxy-Puffer abgeschaltet', resp.headers.get('x-accel-buffering') === 'no');

  await new Promise((res) => setTimeout(res, 200));
  await call('PUT', '/api/docs', { id: 'sse-test', title: 'Pusch', content: 'x', updatedAt: Date.now() });

  // Gelesen werden muss chunkweise: resp.text() wuerde auf das Ende des
  // Stroms warten, und ein SSE-Strom endet nie.
  let gesammelt = '';
  const reader = resp.body.getReader();
  const dec = new TextDecoder();
  const lesen = (async () => {
    while (gesammelt.length < 4000) {
      const { value, done } = await reader.read();
      if (done) break;
      gesammelt += dec.decode(value, { stream: true });
      if (/event: change/.test(gesammelt)) break;
    }
  })();
  await Promise.race([lesen, new Promise((r) => setTimeout(r, 3000))]);
  ac.abort();

  ok('SSE liefert ein change-Ereignis', /event: change/.test(gesammelt), JSON.stringify(gesammelt.slice(0, 150)));
  ok('Ereignis traegt keine Nutzdaten', !/sse-test/.test(gesammelt), 'Nutzlast im Kanal waere ein Leck');

  console.log('\n== Live-Kanal ohne eigenes Echo ==');
  {
    const page = 'a'.repeat(32), other = 'b'.repeat(32), mine = cookie;
    const account = async (action, email) => {
      const res = await fetch(base + '/api/auth/' + action, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password: 'passwort123', name: 'Y' }) });
      return res.headers.get('set-cookie').split(';')[0];
    };
    const device = await account('login', 'x@example.org');
    const stranger = await account('register', 'echo@example.org');
    const listen = async (ck, client) => {
      const stop = new AbortController();
      const res = await fetch(base + '/api/events?channels=docs,folders' + (client ? '&client=' + client : ''),
        { headers: { cookie: ck }, signal: stop.signal });
      const l = { text: '', close: () => stop.abort() };
      (async () => { for await (const part of res.body) l.text += Buffer.from(part); })().catch(() => {});
      return l;
    };
    const pause = () => new Promise((res) => setTimeout(res, 150));
    // Schreibt mit `client` und liefert je Verbindung die Zahl der Ereignisse.
    const count = async (list, client, write = ['PUT', '/api/docs', { id: 'echo', title: 'E', content: 'x' }]) => {
      await pause();
      for (const l of list) l.text = '';
      const w = await call(...write, { headers: client ? { 'X-Federwerk-Client': client } : {} });
      await pause();
      return w.status + ':' + list.map((l) => l.text.split('event: change').length - 1).join();
    };

    const list = [await listen(mine, page), await listen(device, other), await listen(device), await listen(stranger, page)];
    for (const write of [undefined, ['DELETE', '/api/docs/echo', undefined],
      ['PUT', '/api/folders', { id: 'echo', name: 'E' }], ['DELETE', '/api/folders/echo', undefined]]) {
      const got = await count(list, page, write);
      ok('eigene Seite still, Zweitgeraet und Client ohne Kennung gemeldet: ' + (write || ['PUT', '/api/docs']).slice(0, 2).join(' '),
         got === '200:0,1,1,0', got);
    }
    let got = await count(list);
    ok('Schreiben ohne Kennung meldet an alle eigenen Verbindungen', got === '200:1,1,1,0', got);
    cookie = stranger;
    got = await count(list, page);
    ok('gleiche Kennung bei anderem Nutzer laesst nur dessen Seite aus', got === '200:0,0,0,0', got);
    got = await count(list, other);
    ok('anderer Nutzer wird normal gemeldet', got === '200:0,0,0,1', got);
    cookie = mine;
    const tab = await listen(mine, other);
    got = await count([...list, tab], page);
    ok('zweiter Tab derselben Sitzung behaelt das Echo', got === '200:1,1,1,0,1', got);
    tab.close();
    got = await count(list, page);
    ok('nach dem Schliessen des Tabs wieder still', got === '200:0,1,1,0', got);
    for (const l of list) l.close();

    for (const bad of ['kurz', 'A'.repeat(32), 'a'.repeat(33), 'a'.repeat(4000)]) {
      const l = await listen(mine, bad);
      got = await count([l], bad);
      ok('ungueltige Kennung ignoriert (' + bad.length + ' Zeichen)', got === '200:1', got);
      l.close();
    }
    r = await fetch(base + '/api/docs', { method: 'OPTIONS', headers: { origin: base } });
    ok('Preflight erlaubt die Kennung', /X-Federwerk-Client/.test(r.headers.get('access-control-allow-headers')));
  }

  console.log('\n== Fremde Herkunft ==');
  r = await fetch(base + '/api/docs', { headers: { cookie, origin: 'https://boese.example' } });
  ok('fremde Herkunft 403', r.status === 403, 'status=' + r.status);
  r = await fetch(base + '/api/docs', { headers: { cookie, origin: base } });
  ok('eigene Herkunft erlaubt', r.status === 200, 'status=' + r.status);

  console.log('\n== Sitzung endet, waehrend der Rumpf noch unterwegs ist ==');
  {
    const auth = require('../auth.js');
    const victim = auth.createUser('langsam@example.org', 'passwort123');
    const { token } = auth.issue(victim.id);
    /* Kopf und erstes Byte senden, Sitzung wie bei der SSO-Uebernahme beenden, dann den Rest. */
    const slow = (method, p, body, type = 'application/json') => new Promise((resolve, reject) => {
      const req = require('http').request(base + p, { method, headers: {
        cookie: auth.COOKIE + '=' + token, 'content-type': type, 'content-length': Buffer.byteLength(body) } }, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      });
      req.on('error', reject);
      req.write(body.slice(0, 1));
      pending.push(() => req.end(body.slice(1)));
    });
    const pending = [];
    const json = JSON.stringify;
    const sha = crypto.createHash('sha256').update('x').digest('hex');
    const upload = `--B\r\nContent-Disposition: form-data; name="sha256"\r\n\r\n${sha}\r\n--B\r\nContent-Disposition: form-data; name="file"\r\n\r\nx\r\n--B--\r\n`;
    let accepted = 0;
    const count = (req) => { if (/^\/api\//.test(req.url) && req.headers.cookie?.includes(token)) accepted++; };
    server.on('request', count);
    const guest = { bookId: 'b1', pageId: 'p1', mode: 'edit', title: 'T', expiresAt: Date.now() + 3600000 };
    const requests = {
      mcp: slow('POST', '/api/mcp', json({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_documents', arguments: {} } })),
      gastfreigabe: slow('POST', '/api/guest-shares', json(guest)),
      freigabe: slow('POST', '/api/shares', json({ bookId: 'b1' })),
      textkopie: slow('POST', '/api/shared-office', json({ ...guest, text: 'x' })),
      dokument: slow('PUT', '/api/docs', json({ id: 'fremd', title: 'x', content: 'x' })),
      ordner: slow('PUT', '/api/folders', json({ id: 'fremd', name: 'x' })),
      mobil: slow('POST', '/api/mobile/notes', json({ id: 'fremd' })),
      stundenplan: slow('PUT', '/api/timetable/config', json({})),
      iserv: slow('POST', '/api/iserv/connect', json({})),
      datei: slow('POST', '/api/files', upload, 'multipart/form-data; boundary=B'),
    };
    while (accepted < pending.length) await new Promise((r) => setTimeout(r, 5));
    server.off('request', count);
    auth.createFederatedUser('langsam@example.org', 'Echt');
    for (const finish of pending) finish();
    for (const [name, request] of Object.entries(requests)) {
      const status = await request;
      ok('beendete Sitzung: ' + name + ' -> 401', status === 401, 'status=' + status);
    }
    ok('nichts wurde geschrieben', require('../docs.js').page(victim.id).items.length === 0 &&
      require('../shares.js').listOwned(victim.id).length === 0 && require('../files.js').list(victim.id).length === 0);
  }

  console.log('\n== Abmelden ==');
  r = await call('POST', '/api/auth/logout');
  ok('Logout 200', r.status === 200);
  r = await call('GET', '/api/docs');
  ok('nach Logout 401', r.status === 401, 'status=' + r.status);

  server.close();
  require('../db.js').closeAll();
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(`\n${failed === 0 ? 'ERGEBNIS: alle HTTP-Pruefungen bestanden' : `ERGEBNIS: ${failed} Pruefung(en) fehlgeschlagen`}`);
  process.exit(failed === 0 ? 0 : 1);
})().catch((e) => { console.error('ABBRUCH:', e); process.exit(1); });
