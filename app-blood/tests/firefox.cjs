/* Echter Browser fuer Vergleiche Original gegen Blood, ohne Zusatzpakete: Firefox ohne
 * Fenster ueber WebDriver BiDi, eigenes Wegwerfprofil, Seiten vom eigenen kleinen Server. */
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), { spawn } = require('child_process');
const root = path.join(__dirname, '..'), repo = fs.realpathSync(fs.existsSync(path.join(root, '.repo')) ? path.join(root, '.repo') : path.join(root, '..'));
const read = (dir, f) => fs.readFileSync(path.join(dir, f), 'utf8');

/** Element mit dieser Zeichenfolge im Starttag aus HTML ausschneiden. */
function cut(html, start) {
  const at = html.indexOf(start); if (at < 0) throw new Error('fehlt: ' + start);
  const from = html.lastIndexOf('<', at), tag = /^<([\w-]+)/.exec(html.slice(from))[1];
  if (/^(input|img|br)$/.test(tag)) return html.slice(from, html.indexOf('>', from) + 1);
  const re = new RegExp('<(/?)' + tag + '\\b', 'g'); re.lastIndex = from;
  for (let depth = 0, m; (m = re.exec(html));) { depth += m[1] ? -1 : 1; if (!depth) return html.slice(from, html.indexOf('>', m.index) + 1); }
  throw new Error('offen: ' + start);
}
/* In der Seite: sichtbarer Zustand als Text, Attribute sortiert. */
const snapshot = `window.snapshot = (selectors) => {
  const show = (n) => {
    if (n.nodeType === 3) return n.nodeValue;
    if (n.nodeType !== 1) return '';
    const a = [];
    for (const { name, value } of n.attributes) {
      if (name.startsWith('on') || name === 'value' || name === 'checked' || name === 'disabled') continue;
      if (name === 'class') { const c = [...n.classList].sort().join(' '); if (c) a.push('class=' + c); continue; }
      if (name === 'style') { if (n.style.cssText) a.push('style=' + n.style.cssText); continue; }
      a.push(name + '=' + value);
    }
    for (const p of ['value', 'checked', 'disabled']) if (p in n && n[p] !== false && n[p] !== '') a.push(p + ':' + n[p]);
    return '<' + n.localName + ' ' + a.sort().join('|') + '>' + [...n.childNodes].map(show).join('') + '</' + n.localName + '>';
  };
  return selectors.map((s) => s + ' ' + [...document.querySelectorAll(s)].map(show).join('')).join('\\n');
};`;

async function launch() {
  const pages = new Map(), profile = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-voice-'));
  fs.writeFileSync(path.join(profile, 'user.js'), ['app.normandy.enabled', 'app.update.enabled', 'datareporting.policy.dataSubmissionEnabled', 'network.captive-portal-service.enabled', 'network.connectivity-service.enabled', 'browser.safebrowsing.malware.enabled'].map((k) => `user_pref("${k}", false);`).join('\n'));
  const server = http.createServer((q, s) => {
    const body = pages.get(q.url.split('?')[0]);
    if (body === undefined) { s.writeHead(404); s.end(); return; }
    s.writeHead(200, { 'content-type': q.url.endsWith('.js') ? 'text/javascript; charset=utf-8' : 'text/html; charset=utf-8' }); s.end(body);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  // Eigener Ursprung je Seite, sonst teilen sich beide Fassungen den localStorage.
  let origin = 0;
  const base = () => 'http://p' + ++origin + '.localhost:' + server.address().port;
  const ff = spawn('firefox', ['--headless', '--no-remote', '--profile', profile, '--remote-debugging-port', '0'], { stdio: ['ignore', 'ignore', 'pipe'] });
  process.once('exit', () => ff.kill());
  const close = async () => { ff.kill(); await new Promise((r) => (ff.exitCode !== null || ff.signalCode ? r() : ff.once('exit', r))); server.close(); server.closeAllConnections(); fs.rmSync(profile, { recursive: true, force: true }); };
  const url = await new Promise((resolve, reject) => {
    let log = '';
    ff.stderr.on('data', (d) => { log += d; const m = /WebDriver BiDi listening on (ws:\S+)/.exec(log); if (m) resolve(m[1]); });
    ff.once('exit', () => reject(new Error('Firefox beendet: ' + log.slice(-400))));
  });
  const ws = new WebSocket(url + '/session'), waiting = new Map();
  await new Promise((r, x) => { ws.onopen = r; ws.onerror = x; });
  let id = 0;
  ws.onmessage = (e) => { const m = JSON.parse(e.data), w = waiting.get(m.id); if (!w) return; waiting.delete(m.id); if (m.type === 'error') w[1](new Error(m.error + ': ' + m.message)); else w[0](m.result); };
  const cmd = (method, params) => new Promise((r, x) => { waiting.set(++id, [r, x]); ws.send(JSON.stringify({ id, method, params })); });
  await cmd('session.new', { capabilities: {} });

  const newTab = async () => (await cmd('browsingContext.create', { type: 'tab' })).context;
  /** Seite mit Koerper `html`; `run(fn, ...args)` fuehrt fn dort aus und liefert den JSON-Wert. */
  async function page(html, tab) {
    const context = tab || await newTab();
    const name = '/' + context;
    pages.set(name, '<!doctype html><meta charset="utf-8"><title>t</title><body>' + html + '</body>');
    await cmd('browsingContext.navigate', { context, url: base() + name, wait: 'complete' });
    const raw = async (expression) => {
      const r = await cmd('script.evaluate', { expression, target: { context }, awaitPromise: true });
      if (r.type === 'exception') throw new Error(r.exceptionDetails.text);
      return r.result.value;
    };
    const p = {
      run: async (fn, ...args) => JSON.parse(await raw(`(async () => JSON.stringify({ v: await (${fn})(...${JSON.stringify(args)}) }))()`)).v,
      // Als <script>, damit const/function wie im Bundle global werden.
      script: (code) => p.run((c) => { const s = document.createElement('script'); s.textContent = c; document.head.appendChild(s); }, code),
      async blood(...modules) {
        await p.script(read(root, 'host/bridge.js'));
        await p.run((b64) => { FederBlood.loadSync(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))); }, fs.readFileSync(path.join(root, 'build/federapp.wasm')).toString('base64'));
        await p.script(read(root, 'host/dom.js'));
        for (const m of modules) await p.script(read(root, 'host/' + m + '.js'));
      },
      async original(...modules) { for (const m of modules) await p.script(read(repo, 'js/' + m + '.js')); },
    };
    await p.script(snapshot);
    return p;
  }
  return { page, newTab, close };
}
/** Erste Abweichung zweier Texte mit Umgebung. */
const diff = (a, b) => { let i = 0; while (i < a.length && a[i] === b[i]) i++; return i === a.length && a.length === b.length ? null : { original: a.slice(Math.max(0, i - 90), i + 160), blood: b.slice(Math.max(0, i - 90), i + 160) }; };

/** Spielt dieselben Schritte in beiden Fassungen ab. `act` laeuft in der Seite und liefert Text. */
async function compare({ expect = [], name, body, setup, original, blood, steps, act, rounds = 1, before }) {
  const b = await launch();
  let n = 0, bad = 0;
  const seen = new Map(expect.map((x) => [x, 0]));
  try {
    const plans = Array.from({ length: rounds }, (_, i) => steps(i));
    const play = async (kind, round, tab) => {
      const p = await b.page(body, tab);
      await p.run(require('./clock.cjs'));
      await p.run(setup, round);
      if (before) await p.script(before);
      if (kind === 'original') await p.original(...original); else await p.blood(...blood);
      const out = await p.run(new Function('return async (plan) => { const act = ' + act + '; const out = []; for (const s of plan) { try { out.push(String(await act(s))); } catch (e) { out.push("Fehler " + e.message); } } return out; }')(), plans[round]);
      return out;
    };
    const work = async (tab) => {
      for (let round; (round = next++) < rounds;) {
        const plan = plans[round], out = [await play('original', round, tab), await play('blood', round, tab)];
        for (let i = 0; i < plan.length; i++) {
          n++;
          for (const x of expect) if (out[0][i].includes(x)) seen.set(x, seen.get(x) + 1);
          const d = diff(out[0][i], out[1][i]);
          if (d) { if (bad++ < 3) console.log('ABWEICHUNG', name, 'Runde', round, 'Schritt', i, JSON.stringify(plan.slice(Math.max(0, i - 2), i + 1)), d); break; }
        }
      }
    };
    let next = 0;
    const tabs = [];
    for (let i = 0; i < 6; i++) tabs.push(await b.newTab());
    await Promise.all(tabs.map(work));
  } finally { await b.close(); }
  console.log(name + ': ' + (bad ? bad + ' ABWEICHUNGEN von ' : 'identisch: ') + n + ' Schritte im Browser');
  if (expect.length) console.log('  erreicht: ' + [...seen].map(([k, v]) => k + ' ' + v).join(' | '));
  if (bad || [...seen.values()].includes(0)) process.exitCode = 1;
}
let state = Number(process.env.SEED) || 11;
const r = (n) => (state = (state * 48271) % 2147483647) % n;
module.exports = { launch, compare, cut, read, repo, root, r, pick: (a) => a[r(a.length)], html: () => read(repo, 'index.html') };
