const { r, pick, text, same, end, js, tracked } = require('./rnd.cjs');
const vm = require('vm'), fs = require('fs'), path = require('path'), B = require('../host/bridge.js'), { Dom, closeAll } = tracked(require('../host/dom.js'));
const { document: fake } = require('./fake-dom.cjs');
const plain = (h) => h.replace(/<[^>]*>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
const href = (h) => (/href="([^"]*)"/.exec(h) || [])[1]?.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&') ?? null;
const txt = (n) => (n.nodeValue !== undefined ? n.nodeValue : n.childNodes.map(txt).join(''));
const link = (n) => (n.attrs?.get('href') !== undefined ? n.attrs.get('href') : (n.childNodes || []).map(link).find((x) => x != null) ?? null);
const orig = fs.readFileSync(js + 'updater.js', 'utf8').replace('function showBanner(html) {', 'function showBanner(html) { window.shown = html; return;');
const host = fs.readFileSync(path.join(__dirname, '../host/updater.js'), 'utf8');
async function run(code, rel, current, last, now) {
  const store = new Map(last === null ? [] : [['federwerk-update-last-check', last]]);
  let later, asked = 0;
  const body = fake.createElement('body'); body.isBody = true; Object.defineProperty(body, 'firstChild', { get: () => body.childNodes[0] || null });
  const window = { dispatchEvent() {}, __TAURI__: {} };
  const D = class extends Date { static now() { return now; } };
  vm.runInNewContext(code, { window, URL, CustomEvent: class {}, Date: D, console, FederBlood: B, FederDom: Dom, navigator: { userAgent: 'Android Tauri', onLine: true }, setTimeout: (f) => { later = f; }, localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) }, fetch: async () => { asked++; return { ok: true, json: async () => structuredClone(rel) }; }, document: { ...fake, body, querySelector: () => ({ textContent: 'v' + current + ' · BUILD' }), getElementById: () => null, addEventListener() {} } });
  later();
  await new Promise((f) => setImmediate(f)); await new Promise((f) => setImmediate(f));
  if (code === orig) return [asked, window.shown === undefined ? null : [plain(window.shown), href(window.shown)]];
  const bar = body.childNodes[0];
  return [asked, bar ? [txt(bar).replace(/✕$/, ''), link(bar)] : null];
}
(async () => {
  const num = () => String(pick([0, 1, 2, 9, 10, 11]));
  const ver = () => `${num()}.${num()}.${num()}`;
  const urls = ['https://github.com/x/a.apk', 'https://www.github.com/a', 'https://objects.githubusercontent.com/a?b="c"&d', 'https://evilgithubusercontent.com/', 'http://github.com/a', 'https://github.com@evil.com/a', 'https://evil.com\\@github.com/a', ' https://GITHUB.com/a', 'javascript:alert(1)', 'https://github.com.evil.de/', '', null, 'https://'];
  for (let i = 0; i < 10000; i++) {
    const v = ver(), current = ver();
    const rel = { tag_name: pick(['v' + v, v, 'v' + v + '-rc.1', v + '+b', v + '<img>', 'v' + v + '-', 'vv' + v, text(3), '', undefined, v + ' x', v + '.4']), name: pick([v, 'v' + v, text(2), undefined]) };
    if (r(8)) rel.assets = Array.from({ length: r(4) }, () => ({ name: pick(['a.apk', 'fw-arm64.apk', 'FW-ARM64.APK', 'fw-universal.apk', 'x.exe', 'arm64.zip', undefined, 'ä.apk']), browser_download_url: pick(urls) }));
    const now = 1e12, last = pick([null, null, '0', String(now - r(2e8)), 'x', '', '12abc', String(now + 5e8)]);
    const a = [rel, current, last, now];
    same('Update', await run(host, ...a), await run(orig, ...a), a);
    closeAll();
  }
  end('updater');
})();
