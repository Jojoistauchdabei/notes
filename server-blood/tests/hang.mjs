// Haengende Fremdserver duerfen normale Anfragen nicht aufhalten. Aufruf: node hang.mjs <binary>
import { spawn } from 'node:child_process'; import { mkdtempSync, readFileSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path'; import net from 'node:net';
const d = mkdtempSync(join(tmpdir(), 'fwhang-')), port = 18900 + Math.floor(Math.random() * 90), U = `http://127.0.0.1:${port}`, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let open = 0; const dead = net.createServer((s) => { open++; s.on('error', () => {}); }); await new Promise((r) => dead.listen(0, '127.0.0.1', r));
const p = spawn('taskset', ['-c', '0', process.argv[2]], { env: { ...process.env, FW_HOST: '127.0.0.1', FW_PORT: String(port), FW_DATA_DIR: d, FW_FILES_DIR: d, FW_APP_DIR: d, FW_SESSION_SECRET: 's', FW_ISERV_ALLOW_LOCAL: '1' }, stdio: 'ignore' }); await sleep(700);
const h = { 'content-type': 'application/json' };
h.cookie = (await fetch(U + '/api/auth/register', { method: 'POST', headers: h, body: '{"email":"e@x.de","password":"passwort1"}' })).headers.get('set-cookie').split(';')[0];
const stop = new AbortController(); let quick = 0;
for (let i = 0; i < 60; i++) fetch(U + '/api/iserv/connect', { method: 'POST', headers: h, signal: stop.signal, body: JSON.stringify({ server: `http://127.0.0.1:${dead.address().port}`, username: 'u' + i, password: 'p' }) }).then(() => quick++, () => {});
await sleep(1500);
const t = performance.now(); let ok = 0;
for (let i = 0; i < 50; i++) if ((await fetch(U + '/api/docs', { headers: h, signal: AbortSignal.timeout(3000) }).catch(() => ({}))).status === 200) ok++;
const ms = performance.now() - t;
console.log(`${open} haengende Verbindungen, ${quick} sofort abgewiesen, 50 Abrufe: ${ok} ok in ${ms.toFixed(0)} ms auf einem Kern, RSS ${/VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${p.pid}/status`, 'utf8'))[1] >> 10} MB`);
stop.abort(); const s = performance.now(); p.kill('SIGTERM'); await new Promise((r) => p.on('exit', r)); console.log(`Beenden: ${(performance.now() - s).toFixed(0)} ms`);
dead.close(); process.exit(ok === 50 && ms < 1500 ? 0 : 1);
