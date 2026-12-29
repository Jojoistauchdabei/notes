const { r, pick, text, same, end, time, js, tracked } = require('./rnd.cjs');
const vm = require('vm'), fs = require('fs'), B = require('../host/bridge.js'), { Dom, closeAll } = tracked(require('../host/dom.js'));
const { document: fake } = require('./fake-dom.cjs');
const txt = (n) => (n.nodeValue !== undefined ? n.nodeValue : n.childNodes.map(txt).join(''));
function world(file, box) {
  const on = {}, shown = { side: null, top: null };
  const mk = (top) => {
    const el = fake.createElement('div');
    for (const t of top ? ['span'] : ['span', 'b', 'small']) el.appendChild(fake.createElement(t));
    el.dataset = {}; el.isConnected_ = true;
    el.classList = { contains: (c) => c === (top ? 'dash-top-status' : 'dash-sync') };
    el.querySelector = (t) => { const c = el.childNodes.find((x) => x.tag === t); if (c && !c._w) { c._w = 1; Object.defineProperty(c, 'textContent', { set(s) { c.childNodes = [fake.createTextNode(String(s))]; } }); } return c; };
    const plain = el.replaceChildren;
    el.replaceChildren = function (...kids) { plain.call(el); for (const k of kids) el.childNodes.push(typeof k === 'string' ? fake.createTextNode(k) : k); };
    Object.defineProperty(el, 'isConnected', { value: true });
    return el;
  };
  const side = mk(false), top = mk(true);
  const window = { addEventListener: (t, f) => { on[t] = f; }, FederwerkApi: { session: () => (box.fail !== null ? Promise.reject(new Error(box.fail)) : Promise.resolve(box.me)) }, FederwerkSyncUI: { boot() { boots++; } } };
  let boots = 0;
  const ctx = { window, navigator: box.nav, document: { addEventListener: (t, f) => { on[t] = f; }, querySelectorAll: (q) => [side, top].filter((e) => (q.includes('.dash-sync') && e === side) || (q.includes('.dash-top-status') && e === top)) }, setInterval() {}, FederBlood: B, FederDom: Dom, Date, Error, console };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), ctx);
  const one = (el) => [txt(el), el.dataset.syncState ?? el.attrs.get('data-sync-state') ?? '', el.attrs.get('aria-label') ?? ''];
  return { on, shot: () => [one(side), one(top), top.title ?? top.attrs.get('title') ?? '', boots] };
}
(async () => {
  for (let i = 0; i < 1200; i++) {
    const box = { me: { id: 'a' }, fail: null, nav: { onLine: true } };
    const W = [world(require('path').join(__dirname, '../host/sync-status.js'), box), world(js + 'sync-status.js', box)], log = [];
    const go = async (type, detail) => { log.push([type, detail, { ...box, nav: box.nav.onLine }]); for (const w of W) w.on[type]?.({ detail }); await new Promise((f) => setImmediate(f)); same('Status', W[0].shot(), W[1].shot(), log); };
    await go('DOMContentLoaded');
    for (let k = 4 + r(10); k > 0; k--) {
      box.me = pick([null, { id: 'a' }, { id: 'a' }, { id: 'b' }]); box.fail = r(5) ? null : text(3);
      const t = pick(['federwerk:sync-status', 'federwerk:sync-status', 'federwerk:sync-status', 'federwerk:local-change', 'federwerk:account-change', 'online', 'offline']);
      if (t === 'online' || t === 'offline') box.nav.onLine = t === 'online';
      await go(t, t !== 'federwerk:sync-status' ? undefined : pick([undefined, { state: 'changed' }, { state: 'pending' }, { state: 'success', at: 1.7e12 + r(1e9) }, { state: 'error', error: text() }, { state: 'realtime', enabled: true, connected: !!r(2) }, { state: 'nix' }]));
    }
    closeAll();
  }
  const el = fake.createElement('div'), c = Dom.mount(el, 'sync-status');
  time('Statuswechsel', (i) => c.send('sync', { state: i % 2 ? 'pending' : 'success', time: '10:00' }));
  end('sync-status');
})();
