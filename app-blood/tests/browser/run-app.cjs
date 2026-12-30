/* Vergleicht die ganze App in Firefox: Original und Port nebeneinander, dieselben Schritte
 * (steps-app.js), danach jede Ansicht als Text. node tests/browser/run-app.cjs   (braucht firefox)
 * Nur 127.0.0.1; alles andere laeuft gegen einen toten Proxy. */
const http = require('http'), fs = require('fs'), path = require('path'), os = require('os'), { spawn } = require('child_process');
const here = path.join(__dirname, '../..'), repo = fs.realpathSync(fs.existsSync(here + '/.repo') ? here + '/.repo' : here + '/..');
const MIME = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.html': 'text/html; charset=utf-8', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/json' };
const PARTS = require('../app-source.cjs').names, CORE = ['bridge', 'dom', 'pack', ...PARTS.slice(0, -1).map((n) => n.replace('.js', ''))];
const LIMIT = 55000;

function start(variant) {
  return new Promise((resolve) => {
    let fox, timer;
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-main-fox-'));
    const done = (r) => { clearTimeout(timer); fox?.kill(); server.close(); server.closeAllConnections?.(); setTimeout(() => { fs.rmSync(profile, { recursive: true, force: true }); resolve(r); }, 400); };
    const server = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://x');
      if (req.method === 'POST' && url.pathname === '/__result') { let body = ''; req.on('data', (d) => { body += d; }).on('end', () => { res.end('ok'); done(JSON.parse(body)); }); return; }
      const send = (file, edit) => fs.readFile(file, (e, data) => {
        if (e) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end('{}'); return; }
        res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
        res.end(edit ? edit(data.toString()) : data);
      });
      if (url.pathname === '/__steps.js') return send(path.join(__dirname, process.env.STEPS || 'steps-app.js'));
      if (url.pathname.startsWith('/__blood/')) return send(path.join(here, url.pathname.endsWith('.wasm') ? 'build' : 'host', path.basename(url.pathname)));
      const file = path.normalize(path.join(repo, url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname)));
      if (!file.startsWith(repo + path.sep) || url.pathname === '/sw.js') { res.writeHead(404); res.end('{}'); return; }
      if (variant === 'port' && /^\/js\/(app|split)\.js$/.test(url.pathname)) return send(path.join(here, 'host', path.basename(url.pathname)));
      if (file.endsWith('index.html')) return send(file, (s) => (variant === 'port' ? s.replace('<script src="js/app.js"></script>', CORE.map((n) => `<script src="/__blood/${n}.js"></script>`).join('') + '<script>FederBlood.load("/__blood/federapp.wasm")</script><script src="js/app.js"></script>') : s).replace('</body>', '<script src="/__steps.js"></script></body>'));
      send(file);
    });
    server.listen(0, '127.0.0.1', () => {
      fs.writeFileSync(path.join(profile, 'user.js'), Object.entries({ 'network.proxy.type': 1, 'network.proxy.http': '127.0.0.1', 'network.proxy.http_port': 9, 'network.proxy.ssl': '127.0.0.1', 'network.proxy.ssl_port': 9, 'browser.shell.checkDefaultBrowser': false, 'datareporting.policy.dataSubmissionEnabled': false, 'app.update.enabled': false, 'gfx.canvas.accelerated': false, 'privacy.reduceTimerPrecision': false, 'privacy.baselineFingerprintingProtection': false, 'privacy.fingerprintingProtection': false, 'privacy.resistFingerprinting': false }).map(([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join('\n'));
      fox = spawn('firefox', ['--headless', '--no-remote', '--window-size', '1300,900', '--profile', profile, `http://127.0.0.1:${server.address().port}/`], { stdio: 'ignore' });
      timer = setTimeout(() => done({ shots: [], errors: ['Zeit abgelaufen'], times: {} }), LIMIT);
    });
  });
}
(async () => {
  const [a, b] = await Promise.all([start('orig'), start(process.env.CONTROL ? 'orig' : 'port')]);
  const get = (r, n) => r.shots.find((s) => s[0] === n)?.[1], names = [...new Set([...a.shots, ...b.shots].map((s) => s[0]))];
  let bad = 0;
  for (const n of names) {
    const x = get(a, n), y = get(b, n); if (x === y) continue;
    if (bad++ > 8) continue;
    let i = 0; while (x && y && x[i] === y[i]) i++;
    console.log(`ABWEICHUNG ${n}\n  Original …${String(x).slice(Math.max(0, i - 100), i + 200)}\n  Port     …${String(y).slice(Math.max(0, i - 100), i + 200)}`);
  }
  for (const [n, r] of [['Original', a], ['Port', b]]) if (r.errors.length) console.log('Fehler ' + n + ':', [...new Set(r.errors)].slice(0, 10));
  console.log('Zeiten Original:', a.times, '\nZeiten Port:    ', b.times);
  console.log(`Browservergleich: ${names.length} Ansichten, ${bad} Abweichungen`);
  process.exit(bad || !names.length || b.errors.length > a.errors.length ? 1 : 0);
})();
