/* Vergleicht die ganze App in Firefox: erst mit den Original-Modulen, dann mit Blood.
 *   node tests/browser/run.cjs            (braucht firefox im PATH) */
const http = require('http'), fs = require('fs'), path = require('path'), os = require('os'), { spawn } = require('child_process');
const here = path.join(__dirname, '../..');
const repo = fs.realpathSync(fs.existsSync(here + '/.repo') ? here + '/.repo' : here + '/..');
const PORTED = ['dialog', 'sync-status', 'updater', 'focus-timer', 'home-chat', 'ai-chat', 'chat-attachments', 'ux'];
const MIME = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html; charset=utf-8', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/json' };
const results = {};
let variant = 'orig';
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (req.method === 'POST' && url.pathname === '/__result') {
    let body = ''; req.on('data', (d) => { body += d; }).on('end', () => {
      results[variant] = JSON.parse(body);
      const more = variant === 'orig'; variant = 'blood';
      res.end(more ? 'next' : 'done');
      if (!more) finish();
    });
    return;
  }
  const send = (file, edit) => {
    fs.readFile(file, (e, data) => {
      if (e) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end('{}'); return; }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      res.end(edit ? edit(data.toString()) : data);
    });
  };
  if (url.pathname === '/__test.js') return send(path.join(__dirname, 'steps.js'));
  if (url.pathname.startsWith('/__blood/')) return send(path.join(here, url.pathname.endsWith('.wasm') ? 'build' : 'host', path.basename(url.pathname)));
  const file = path.normalize(path.join(repo, url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname)));
  if (!file.startsWith(repo + path.sep) || url.pathname === '/sw.js') { res.writeHead(404); res.end(); return; }
  const mod = /^\/js\/([\w-]+)\.js$/.exec(url.pathname)?.[1];
  if (variant === 'blood' && PORTED.includes(mod)) return send(path.join(here, 'host', mod + '.js'));
  if (variant === 'blood' && mod === 'app') return send(file, (s) => {
    const a = s.indexOf('(function bindFocusTimer()'), b = s.indexOf('})();', a) + 5;
    return s.slice(0, a) + 'FederBlood.whenReady(() => FederwerkFocusTimer.bind());' + s.slice(b);
  });
  if (file.endsWith('index.html')) return send(file, (s) => (variant === 'blood' ? s.replace('<head>', '<head><script src="/__blood/bridge.js"></script><script src="/__blood/dom.js"></script><script>FederBlood.load("/__blood/federapp.wasm")</script>') : s)
    .replace('</body>', '<script src="/__test.js"></script></body>'));
  send(file);
});
let fox, profile;
function finish() {
  fox.kill();
  const a = results.orig, b = results.blood;
  let bad = 0;
  const names = [...new Set([...a.shots, ...b.shots].map((s) => s[0]))];
  const get = (r, n) => r.shots.find((s) => s[0] === n)?.[1];
  for (const n of names) {
    const x = get(a, n), y = get(b, n);
    if (x === y) continue;
    bad++;
    let i = 0; while (x && y && x[i] === y[i]) i++;
    console.log(`ABWEICHUNG ${n}\n  Original …${String(x).slice(Math.max(0, i - 80), i + 160)}\n  Blood    …${String(y).slice(Math.max(0, i - 80), i + 160)}`);
  }
  for (const r of ['orig', 'blood']) if (results[r].errors.length) console.log('Fehler in ' + r + ':', [...new Set(results[r].errors)].slice(0, 12));
  console.log('Zeiten Blood:', b.times, '\nZeiten Original:', a.times);
  console.log(`Browservergleich: ${names.length} Ansichten, ${bad} Abweichungen`);
  setTimeout(() => { fs.rmSync(profile, { recursive: true, force: true }); process.exit(bad ? 1 : 0); }, 500);
}
server.listen(0, '127.0.0.1', () => {
  profile = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-fox-'));
  // Kein Netz ausser localhost: alles andere laeuft gegen einen toten Proxy.
  fs.writeFileSync(path.join(profile, 'user.js'), Object.entries({ 'network.proxy.type': 1, 'network.proxy.http': '127.0.0.1', 'network.proxy.http_port': 9, 'network.proxy.ssl': '127.0.0.1', 'network.proxy.ssl_port': 9, 'browser.shell.checkDefaultBrowser': false, 'datareporting.policy.dataSubmissionEnabled': false, 'app.update.enabled': false })
    .map(([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join('\n'));
  fox = spawn('firefox', ['--headless', '--no-remote', '--profile', profile, `http://127.0.0.1:${server.address().port}/`], { stdio: 'ignore' });
  setTimeout(() => { console.log('Zeit abgelaufen; vorhanden:', Object.keys(results)); fox.kill(); process.exit(2); }, 100000).unref();
});
