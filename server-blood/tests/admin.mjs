// Verwaltungsansicht: Zugang, Zaehlung je Konto und Freigabe, Neustart. Aufruf: node admin.mjs <binary> [html-ausgabe]
import { spawn } from 'node:child_process'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import crypto from 'node:crypto'; import { DatabaseSync } from 'node:sqlite';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fwadm-')), port = 19400 + Math.floor(Math.random() * 90), U = `http://127.0.0.1:${port}`, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
for (const d of ['data', 'files', 'app/dist']) fs.mkdirSync(path.join(dir, d), { recursive: true });
const start = async () => { const p = spawn(process.argv[2], [], { env: { PATH: process.env.PATH, FW_HOST: '127.0.0.1', FW_PORT: String(port), FW_DATA_DIR: path.join(dir, 'data'), FW_FILES_DIR: path.join(dir, 'files'), FW_APP_DIR: path.join(dir, 'app'), FW_SESSION_SECRET: 's', FW_ADMIN_EMAILS: 'chef@x.de, Zweite@x.de' }, stdio: ['ignore', 'ignore', 'inherit'] }); await sleep(600); return p; };
const stop = (p) => new Promise((r) => { p.on('exit', r); p.kill('SIGTERM'); });
let p = await start(); process.on('exit', () => p.kill('SIGKILL'));
let bad = 0; const ok = (n, c, x = '') => { if (!c) bad++; console.log((c ? '  OK   ' : '  FAIL ') + n + (x === '' ? '' : ' (' + x + ')')); };
const req = async (method, u, body, headers = {}) => { const r = await fetch(U + u, { method, redirect: 'manual', headers: { ...(typeof body === 'string' ? { 'content-type': 'application/json' } : {}), ...headers }, body }); return { status: r.status, headers: r.headers, text: await r.text() }; };
const user = async (email, name) => ({ cookie: (await req('POST', '/api/auth/register', JSON.stringify({ email, password: 'passwort1', name }))).headers.get('set-cookie').split(';')[0] });
const sql = (file, text, ...args) => { const db = new DatabaseSync(path.join(dir, 'data', file)); db.exec('PRAGMA busy_timeout=5000'); const r = db.prepare(text).all(...args); db.close(); return r; };
try {
  const boss = await user('chef@x.de', 'Chefin'), anna = await user('anna@x.de', '<b>Anna</b>'), list = '/api/admin';
  ok('/admin leitet weiter', (await req('GET', '/admin')).headers.get('location') === list);
  ok('ohne Anmeldung 401', (await req('GET', list)).status === 401);
  ok('unbestaetigte Admin-Adresse sieht 404', (await req('GET', list, undefined, boss)).status === 404);
  sql('auth.db', "UPDATE users SET email_verified_at = 1 WHERE 1");
  const other = await req('GET', list, undefined, anna), unknown = await req('GET', '/api/admln', undefined, anna);
  ok('andere Konten: dieselbe 404 wie sonst', other.status === 404 && other.text.replace('admin', 'admln') === unknown.text, other.text);
  ok('auch die Kontoseite', (await req('GET', list + '/user?id=x', undefined, anna)).status === 404);

  await req('PUT', '/api/docs', JSON.stringify({ id: 'd1', title: 'Geheimer Titel', content: 'x'.repeat(300000) }), anna);
  const bytes = crypto.randomBytes(200000), sha = crypto.createHash('sha256').update(bytes).digest('hex'), form = new FormData(); form.append('sha256', sha); form.append('mime', 'image/png'); form.append('file', new Blob([bytes]), 'blob');
  ok('Datei hochgeladen', (await req('POST', '/api/files', form, anna)).status === 201);
  await req('GET', '/api/files/' + sha, undefined, anna);
  await req('GET', '/api/ping', undefined, { ...anna, 'x-federwerk-ping': '40' }); await req('GET', '/api/ping', undefined, { ...anna, 'x-federwerk-ping': '60' }); await req('GET', '/api/ping', undefined, { ...anna, 'x-federwerk-ping': '-9' });
  const share = JSON.parse((await req('POST', '/api/shares', JSON.stringify({ bookId: 'b', title: '<i>Mathe</i>', mode: 'edit', snapshot: 'y'.repeat(5000) }), anna)).text).share.shareId;
  await req('GET', `/api/shares/${share}/events?after=0`, undefined, { ...boss, 'x-federwerk-ping': '25' });
  const guest = JSON.parse((await req('POST', '/api/guest-shares', JSON.stringify({ bookId: 'b', title: 'Gastseite', mode: 'read', pageId: 'p', expiresAt: Date.now() + 3600e3, snapshot: '' }), anna)).text);
  const token = JSON.parse((await req('POST', '/api/guest/join', JSON.stringify({ invitationToken: guest.invitationToken }))).text).token;
  await req('GET', '/api/guest/events?after=0', undefined, { authorization: 'Bearer ' + token, 'x-federwerk-ping': '77' });

  const page = await req('GET', list, undefined, boss), t = page.text;
  ok('Admin bekommt die Seite', page.status === 200 && t.length > 3000, t.length);
  ok('streng abgesichert', /default-src 'none'/.test(page.headers.get('content-security-policy')) && page.headers.get('cache-control') === 'no-store');
  ok('fremder Text bleibt Text', t.includes('&lt;i&gt;Mathe') && !t.includes('<i>Mathe') && !t.includes('<b>Anna'));
  ok('keine Codes, keine privaten Titel', !t.includes(share) && !t.includes(token) && !t.includes('Geheimer Titel'));
  const id = sql('auth.db', "SELECT id FROM users WHERE email='anna@x.de'")[0].id, sum = (w, ...a) => sql('social.db', `SELECT SUM(bytes_in) i, SUM(bytes_out) o, SUM(ping_sum) s, SUM(ping_count) c, SUM(requests) n FROM usage_daily WHERE ${w}`, ...a)[0];
  const a = sum('user_id=?', id), s = sum('share_id=?', share), g = sum('share_id=?', guest.share.shareId);
  // Das Speichern liefert das Dokument zurueck, daher zaehlt es in beide Richtungen.
  ok('Upload und Download gezaehlt', a.i > 500000 && a.i < 520000 && a.o > 500000 && a.o < 520000, JSON.stringify(a));
  ok('Ping: nur gueltige Werte', a.s === 100 && a.c === 2);
  ok('Ping je Freigabe', s.s === 25 && s.c === 1 && g.s === 77 && g.c === 1, JSON.stringify([s, g]));
  ok('Durchschnitt auf der Seite', t.includes('Ø 50 ms') && t.includes('77 ms'));
  const one = await req('GET', `${list}/user?id=${id}`, undefined, boss);
  ok('Kontoseite', one.status === 200 && one.text.includes('anna@x.de') && one.text.includes('Mathe') && one.text.includes('node'));
  ok('unbekanntes Konto', (await req('GET', list + '/user?id=nix', undefined, boss)).status === 404);
  ok('Suche', !(await req('GET', list + '?q=CHEF', undefined, boss)).text.includes('user?id=' + id + '">&lt;b'));
  ok('Uebersicht legt nichts an', !fs.existsSync(path.join(dir, 'data/users/nix')));
  if (process.argv[3]) { fs.writeFileSync(process.argv[3], t); fs.writeFileSync(process.argv[3].replace('.html', '-konto.html'), one.text); }
  const before = sum('1').n; await req('GET', '/api/ping', undefined, anna); await req('GET', '/api/ping', undefined, anna);
  ok('sauberes Ende', (await stop(p)) === 0); ok('Neustart verliert nichts', sum('1').n >= before + 2, `${before} -> ${sum('1').n}`);
} catch (e) { bad++; console.log('ABBRUCH', e); }
p.kill('SIGKILL'); fs.rmSync(dir, { recursive: true, force: true }); process.exit(bad ? 1 : 0);
