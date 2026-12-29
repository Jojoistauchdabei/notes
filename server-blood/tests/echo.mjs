// Eigenes Echo unterdruecken, ausser ein zweiter Tab derselben Sitzung ist offen.
import { spawn } from 'node:child_process'; import { mkdtempSync, mkdirSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path';
const d = mkdtempSync(join(tmpdir(), 'fwecho-')); mkdirSync(join(d, 'f')); const port = 18100 + Math.floor(Math.random() * 500);
const p = spawn(process.argv[2], [], { env: { ...process.env, FW_HOST: '127.0.0.1', FW_PORT: String(port), FW_DATA_DIR: join(d, 'd'), FW_FILES_DIR: join(d, 'f'), FW_APP_DIR: d }, stdio: 'ignore' });
const U = `http://127.0.0.1:${port}`, sleep = (ms) => new Promise((r) => setTimeout(r, ms)); await sleep(500);
const post = (u, b, h = {}) => fetch(U + u, { method: u.includes('auth') ? 'POST' : 'PUT', headers: { 'content-type': 'application/json', ...h }, body: JSON.stringify(b) });
const login = async (path) => (await post(path, { email: 'e@x.de', password: 'passwort1' })).headers.get('set-cookie').split(';')[0];
const s1 = await login('/api/auth/register'), s2 = await login('/api/auth/login'), A = 'a'.repeat(32), B = 'b'.repeat(32), C = 'c'.repeat(32);
function listen(cookie, client) { const x = { n: 0, stop: new AbortController() }; fetch(`${U}/api/events?client=${client}`, { headers: { cookie }, signal: x.stop.signal }).then(async (r) => { for await (const c of r.body) x.n += (Buffer.from(c).toString().match(/event: change/g) || []).length; }).catch(() => {}); return x; }
const a = listen(s1, A), c = listen(s2, C); await sleep(300);
let bad = 0; const is = (n, g, w) => { const ok = JSON.stringify(g) === JSON.stringify(w); if (!ok) bad++; console.log(ok ? 'OK  ' : 'FAIL', n, g, ok ? '' : w); };
const put = async (id) => { const r = await post('/api/docs', { id, title: 't', content: 'x' }, { cookie: s1, 'x-federwerk-client': A }); await sleep(300); return r.status; };
is('PUT', await put('d1'), 200); is('nur das andere Geraet', [a.n, c.n], [0, 1]);
const b = listen(s1, B); await sleep(300); await put('d2'); is('zweiter Tab: Echo an alle', [a.n, b.n, c.n], [1, 1, 2]);
is('leerer Speicher', (await (await fetch(U + '/api/health')).json()).live.clients, 3);
for (const x of [a, b, c]) x.stop.abort(); await sleep(300); is('Verbindungen abgeraeumt', (await (await fetch(U + '/api/health')).json()).live.clients, 0);
p.kill('SIGTERM'); const code = await new Promise((r) => p.on('exit', r)); is('sauberes Ende', code, 0); process.exit(bad ? 1 : 0);
