/* legacy-import hat im Repo keinen Test: beide Fassungen in einem nachgebauten Fenster, gleiche Klicks. */
const { r, pick, some, N, load, done } = require('./fuzzkit-import.cjs');
const lib = require('./fuzzkit-import.cjs'), fs = require('fs'), path = require('path'), vm = require('vm');
const src = ['../.repo/js/legacy-import.js', '../host/legacy-import.js'].map((p) => new vm.Script(fs.readFileSync(path.join(__dirname, p), 'utf8')));
const FederImport = require('../host/import-pack.js');
function el() { const e = { hidden: false, checked: false, disabled: false, textContent: '', value: '', kids: [], append(...k) { e.kids.push(...k); }, replaceChildren() { e.kids = []; }, showModal() { e.open = true; }, close() { e.open = false; }, contains: () => true, querySelectorAll: () => [], querySelector: () => null }; return e; }
async function play(script, c) {
  const els = {}, get = (id) => (els[id] ||= el());
  get('legacyKind').value = c.kind;
  const scope = c.scope && { ...c.scope, active: () => c.active, signal: { addEventListener() {} } };
  const g = { FederImport, FederwerkScope: scope, document: { getElementById: get, createElement: el }, location: { origin: 'https://hier' },
    localStorage: { getItem: (k) => (k === 'federwerkSyncOwnerV1' ? c.owner : c.store) }, addEventListener() {}, AbortController, DOMException, Error, JSON, console,
    FederwerkApi: { session: async () => c.user }, indexedDB: { open() { const q = { transaction: { abort: () => setImmediate(() => q.onerror()) } }; setImmediate(() => q.onupgradeneeded()); return q; } } };
  g.window = g; vm.createContext(g); script.runInContext(g);
  els.legacyOpen.onclick(); await els.legacyNext.onclick();
  return JSON.stringify([els.legacyStatus.textContent, els.legacyTarget.textContent, els.legacyNext.textContent, els.legacyConsent.hidden, els.legacyList.kids.map((k) => k.kids[1])]);
}
(async () => {
  const seen = {}, n = Math.min(N, 10000);
  for (let i = 0; i < n; i++) {
    const id = pick(['', '7', 'ü"x', undefined]), base = pick([undefined, 'https://a', '']);
    const right = JSON.stringify(JSON.stringify([base || 'https://hier', id]));
    const c = { kind: pick(['markdown', 'books']), active: r(20) > 0, scope: r(30) ? { id, base } : undefined, owner: pick([null, right, right, right.replace('7', '8'), '"x"', '{', '[]', '5', 'null', '']),
      user: pick([{ id, email: 'a@b' }, { id }, { id: 'anders' }, null]), store: pick([null, '[]', JSON.stringify([{ title: 'T', source: 'x' }, null, { source: 1 }]), JSON.stringify({ books: [{ title: '', pages: [1] }, { pages: [], _guestSession: 1 }] }), '{"books":5}', 'kaputt']) };
    const [a, b] = [await play(src[0], c), await play(src[1], c)];
    const k = JSON.parse(a)[0]; seen[k] = (seen[k] || 0) + 1;
    lib.cmp('klick', () => a, () => b, c);
  }
  console.log(seen); done('legacy-import');
})();
