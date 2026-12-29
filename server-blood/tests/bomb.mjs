// 50 MB aus lauter Kleinstwerten duerfen den Speicher nicht sprengen.
import { spawn } from 'node:child_process'; import { mkdtempSync, readFileSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path';
const d = mkdtempSync(join(tmpdir(), 'fwbomb-')), port = 18700 + Math.floor(Math.random() * 200), U = `http://127.0.0.1:${port}`;
const p = spawn(process.argv[2], [], { env: { ...process.env, FW_HOST: '127.0.0.1', FW_PORT: String(port), FW_DATA_DIR: d, FW_FILES_DIR: d, FW_APP_DIR: d }, stdio: 'ignore' }); await new Promise((r) => setTimeout(r, 500));
const h = { 'content-type': 'application/json' };
h.cookie = (await fetch(U + '/api/auth/register', { method: 'POST', headers: h, body: '{"email":"e@x.de","password":"passwort1"}' })).headers.get('set-cookie').split(';')[0];
const peak = () => +/VmHWM:\s+(\d+)/.exec(readFileSync(`/proc/${p.pid}/status`, 'utf8'))[1] / 1024;
let bad = 0;
for (const [n, body, want] of [['Zahlen', '[' + '0,'.repeat(25e6) + '0]', 413], ['Objekte', '{"a":[' + '{},'.repeat(16e6) + '{}]}', 413], ['langer Text', JSON.stringify({ bookId: 'b', title: 't', mode: 'read', snapshot: 'x'.repeat(40e6) }), 201]]) {
  const s = (await fetch(U + '/api/shares', { method: 'POST', headers: h, body })).status; console.log(n, s, 'Spitze', peak().toFixed(0), 'MB'); if (s !== want || peak() > 260) bad++;
}
p.kill(); process.exit(bad);
