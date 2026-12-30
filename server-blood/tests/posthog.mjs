// Was geht an PostHog? Nur Messwerte, nie Inhalte oder Konten. Aufruf: node posthog.mjs <binary>
import { spawn } from 'node:child_process'; import fs from 'node:fs'; import http from 'node:http'; import os from 'node:os'; import path from 'node:path';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fwph-')), port = 19300 + Math.floor(Math.random() * 90), U = `http://127.0.0.1:${port}`, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
for (const d of ['data', 'files', 'app/dist']) fs.mkdirSync(path.join(dir, d), { recursive: true });
const got = [], listen = (f) => new Promise((r) => { const s = http.createServer((q, w) => { let b = ''; q.on('data', (d) => (b += d)); q.on('end', () => f(q, w, b)); }); s.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${s.address().port}`)); });
const hog = await listen((q, w, b) => { got.push([q.url, JSON.parse(b)]); w.end('{"status":1}'); });
let broken = false; const ai = await listen((q, w, b) => {
  if (broken) { w.writeHead(500); return w.end('Fehler zu GEHEIM'); }
  if (JSON.parse(b).stream) { w.writeHead(200, { 'content-type': 'text/event-stream' }); return w.end('data: {"choices":[{"delta":{"content":"Antwort GEHEIM"}}]}\n\ndata: [DONE]\n\n'); }
  w.writeHead(200, { 'content-type': 'application/json' }); w.end(JSON.stringify({ model: 'tutor-1', choices: [{ message: { content: 'Antwort GEHEIM' } }], usage: { prompt_tokens: 11, completion_tokens: 4 } }));
});
const p = spawn(process.argv[2], [], { env: { PATH: process.env.PATH, FW_HOST: '127.0.0.1', FW_PORT: String(port), FW_DATA_DIR: path.join(dir, 'data'), FW_FILES_DIR: path.join(dir, 'files'), FW_APP_DIR: path.join(dir, 'app'), FW_SESSION_SECRET: 's', FW_AI_URL: ai, FW_AI_MODEL: 'chat-1', DEEPSEEK_BASE_URL: ai, DEEPSEEK_API_KEY: 'k', FW_POSTHOG_PROJECT_TOKEN: 'phc_test', FW_POSTHOG_HOST: hog + '/' }, stdio: ['ignore', 'ignore', 'ignore'] }); await sleep(600);
process.on('exit', () => p.kill('SIGKILL'));
let bad = 0; const ok = (n, c, x = '') => { if (!c) bad++; console.log((c ? '  OK   ' : '  FAIL ') + n + (x === '' ? '' : ' (' + x + ')')); };
try {
  const post = (u, b, h = {}) => fetch(U + u, { method: 'POST', headers: { 'content-type': 'application/json', ...h }, body: JSON.stringify(b) });
  const r = await post('/api/auth/register', { email: 'geheim@x.de', password: 'passwort1', name: 'GEHEIM' }), h = { cookie: r.headers.get('set-cookie').split(';')[0] }, id = (await r.json()).user.id;
  const chat = () => post('/api/ai/chat', { messages: [{ role: 'user', content: 'GEHEIM' }], chatId: 'c-1' }, h).then(async (x) => [x.status, await x.text()]);
  ok('Chat antwortet', (await chat())[1].includes('Antwort'));
  const tool = (name, args) => post('/api/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, h).then((x) => x.text());
  const asked = await tool('ask_tutor', { prompt: 'GEHEIM' }); ok('Tutor antwortet', asked.includes('Antwort'), asked.slice(0, 80));
  await tool('gibt_es_nicht', {}); broken = true; ok('Fehler des Backends', (await chat())[0] === 502); await sleep(700);
  const all = JSON.stringify(got), by = (n) => got.map((g) => g[1]).filter((e) => e.event === n), gen = by('$ai_generation'), kinds = got.map((g) => g[1].event).join();
  ok('KI-Aufrufe erfasst', gen.length === 3 && gen.some((e) => e.properties.$ai_model === 'chat-1' && e.properties.$ai_session_id === 'c-1'), kinds);
  ok('Tokens vom Tutor', gen.some((e) => e.properties.$ai_model === 'tutor-1' && e.properties.$ai_input_tokens === 11 && e.properties.$ai_output_tokens === 4));
  ok('Fehler markiert', gen.filter((e) => e.properties.$ai_is_error).length === 1, JSON.stringify(gen.map((e) => [e.properties.$ai_model, e.properties.$ai_http_status, e.properties.$ai_error])));
  ok('MCP-Aufruf mit Name und Dauer, unbekannte nicht', by('$mcp_tool_call').length === 1 && by('$mcp_tool_call')[0].properties.$mcp_tool_name === 'ask_tutor' && by('$mcp_tool_call')[0].properties.$mcp_is_error === false, JSON.stringify(by('$mcp_tool_call')[0]?.properties));
  ok('nichts Persoenliches', !/geheim/i.test(all) && !all.includes(id) && got.every((g) => g[0] === '/i/v0/e/' && g[1].distinct_id === 'server' && g[1].properties.$process_person_profile === false));
} catch (e) { bad++; console.log('ABBRUCH', e); }
p.kill('SIGTERM'); await new Promise((r) => p.on('exit', r)); fs.rmSync(dir, { recursive: true, force: true }); process.exit(bad ? 1 : 0);
