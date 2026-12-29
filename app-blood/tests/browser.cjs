/* Vergleicht Vorlage und Huelle in echtem Firefox (headless, eigenes Wegwerfprofil):
 *   node tests/browser.cjs        Der DOM-Weg des Sanitizers laesst sich nur so pruefen. */
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path'), { spawn } = require('child_process');
const root = path.join(__dirname, '..'), js = require('./fuzzkit-text.cjs').js;
const files = { '/': null, '/wasm': root + '/build/federapp.wasm', '/bridge.js': root + '/host/bridge.js', '/cases.js': __dirname + '/sanitize-cases.js' };
for (const m of ['sanitize', 'markdown', 'md-render']) { files['/o/' + m] = js + '/' + m + '.js'; files['/p/' + m] = root + '/host/' + m + '.js'; }
files['/vendor/markdown.js'] = js + '/vendor/markdown.js'; files['/vendor/markdown.wasm'] = js + '/vendor/markdown.wasm'; files['/markdown.wasm'] = files['/vendor/markdown.wasm'];
const page = `<!doctype html><meta charset=utf-8><script src=/bridge.js></script><script src=/cases.js></script><script src=/vendor/markdown.js></script><script>
onerror = (m) => fetch('/fertig', { method: 'POST', body: JSON.stringify({ fehler: String(m) }) });
(async () => { try {
  await FederBlood.load('/wasm');
  const load = async (w, m, g) => new Function((await (await fetch('/' + w + '/' + m)).text()) + '\\n;return ' + g)();
  const O = await load('o', 'sanitize', 'GrimoireSanitize'), P = await load('p', 'sanitize', 'GrimoireSanitize');
  const X = SanitizeCases, out = { faelle: 0, abweichungen: [], anders: 0, zeiten: {} };
  let rnd = 5; const r = (n) => (rnd = (rnd * 48271) % 2147483647) % n;
  const time = (f, n) => { for (let i = 0; i < 5; i++) f(i); const t = performance.now(); for (let i = 5; i < 5 + n; i++) f(i); return +((performance.now() - t) / n).toFixed(3); };
  const end = performance.now() + 25000;
  while (out.faelle < 40000 && performance.now() < end) {
    let s = ''; for (let k = r(9); k >= 0; k--) s += X.html[r(X.html.length)];
    const a = O.sanitizeHtml(s), b = P.sanitizeHtml(s); out.faelle++;
    if (a !== s) out.anders++;
    if (a !== b) { if (out.abweichungen.length < 5) out.abweichungen.push([s, b, a]); else out.mehr = (out.mehr || 0) + 1; }
  }
  await markdown.ready; globalThis.markdown = window.markdown;
  globalThis.GrimoireSanitize = O; const MO = await load('o', 'md-render', 'FederwerkMarkdown');
  const doc = ${JSON.stringify(require('./fuzzkit-text.cjs').DOC)}.repeat(20);
  const html = MO.render(doc, { sanitize: (x) => x });
  out.kb = (html.length / 1024).toFixed(0);
  out.zeiten.sanitizeJS = time((i) => O.sanitizeHtml(html + '<b>' + i), 30); out.zeiten.sanitizeBlood = time((i) => P.sanitizeHtml(html + '<b>' + i), 30);
  out.zeiten.kleinJS = time((i) => O.sanitizeHtml('<p class="a">Hallo <b>Welt</b>' + i), 400); out.zeiten.kleinBlood = time((i) => P.sanitizeHtml('<p class="a">Hallo <b>Welt</b>' + i), 400);
  out.zeiten.renderJS = time((i) => MO.render(doc + i), 20); const h1 = MO.render(doc);
  GrimoireSanitize = P; const MP = await load('p', 'md-render', 'FederwerkMarkdown');
  out.zeiten.renderBlood = time((i) => MP.render(doc + 'x' + i), 20);
  out.renderGleich = MP.render(doc) === h1; out.serializeGleich = MO.serialize(h1) === MP.serialize(h1);
  await fetch('/fertig', { method: 'POST', body: JSON.stringify(out) });
} catch (e) { await fetch('/fertig', { method: 'POST', body: JSON.stringify({ fehler: String(e) + e.stack }) }); } })();
</script>`;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-ff-'));
fs.writeFileSync(path.join(dir, 'user.js'), 'user_pref("browser.shell.checkDefaultBrowser",false);user_pref("datareporting.policy.dataSubmissionEnabled",false);user_pref("toolkit.telemetry.enabled",false);user_pref("app.update.enabled",false);');
let ff;
const stop = (code) => { clearTimeout(limit); ff && ff.kill(); server.close(); server.closeAllConnections(); setTimeout(() => { fs.rmSync(dir, { recursive: true, force: true }); process.exit(code); }, 800); };
const server = http.createServer((q, a) => {
  if (q.method === 'POST') { let b = ''; q.on('data', (d) => (b += d)); q.on('end', () => { a.end(); const o = JSON.parse(b); console.log(JSON.stringify(o, null, 1)); stop(o.fehler || o.abweichungen.length || !o.renderGleich || !o.serializeGleich ? 1 : 0); }); return; }
  if (q.url === '/') { a.setHeader('content-type', 'text/html'); return a.end(page); }
  const f = files[q.url]; if (!f) { a.statusCode = 404; return a.end(); }
  a.setHeader('content-type', /wasm$/.test(f) ? 'application/wasm' : 'text/javascript'); a.end(fs.readFileSync(f));
}).listen(0, '127.0.0.1', () => { ff = spawn('firefox', ['--headless', '--no-remote', '--profile', dir, 'http://127.0.0.1:' + server.address().port + '/'], { stdio: 'ignore' }); });
const limit = setTimeout(() => { console.log('Zeitlimit: Firefox hat nicht geantwortet'); stop(1); }, 80000);
