const T = require('./fuzz-lib.cjs'), { r, pick, str, num, junk, maybe, check, report, clock } = T;
const [A, B] = T.load('appwrite-sync.js'), [FA, FB] = T.load('folders.js');
const sha = (b) => require('crypto').createHash('sha256').update(b).digest('hex');
const both = (name, ...args) => check(name, A[name], B[name], ...args);
const id = () => pick(['a', 'b', 'c', 'd', 'e', '1', '2', 'ä b', '__x']);
const stamp = () => pick([1, 2, 3, 3, 0, undefined, null, '2', '10', 'x', NaN, true, 2.5]);
const hash = () => pick(['h1', 'h1', 'h2', undefined, null, '']);
const table = (f) => { const o = {}; for (let k = r(7); k > 0; k--) o[id()] = r(15) ? f() : pick([null, undefined, 0]); return o; };
const list = (f, n) => Array.from({ length: r(n) }, f);
const cards = () => list(() => (r(8) ? { id: maybe(() => str(1)), front: maybe(str), back: maybe(str), due: num() } : junk()), 4);
const log = () => list(() => (r(8) ? { t: maybe(num), g: pick(['again', 'good', 'x', 'constructor', undefined]), id: junk() } : junk()), 6);
const book = () => ({ id: id(), title: maybe(() => str(4)), folderId: junk(), pages: pick([[], [{ id: 'p1', images: [] }], undefined]), kind: pick(['notebook', 'flashcards', 'deck', 'pdf', undefined]), office: pick([undefined, undefined, null, { kind: 'doc' }]), drawing: pick([undefined, undefined, '', '{"type":"excalidraw","elements":[]}', 5]), conflictSource: pick([undefined, undefined, 'x']), cards: maybe(cards), deckOptions: maybe(() => ({ newPerDay: junk(), maxReviewsPerDay: junk() })), reviewLog: maybe(log) });
const pageRow = () => { const p = (n) => pick([undefined, { id: 'p' + n, v: r(3) }]), n = r(5); return { cloud: p(n), local: p(n), changed: !!r(2) }; };
const merge = (api) => (rows, choices) => { let n = 0; return api.mergePages(rows, choices, () => 'neu' + n++); };
for (let i = 0; i < 25000; i++) {
  both('planRows', table(() => ({ hash: hash(), updatedAtMs: stamp() })), table(() => ({ updatedAtMs: stamp(), deletedAtMs: pick([null, null, 5, 0, undefined]) })), table(() => ({ rowId: 'x', hash: hash(), remoteUpdatedAtMs: stamp() })));
  both('rowIdForBook', pick([str(12), str(3), 'x'.repeat(30 + r(12)) + str(2), junk()]));
  both('isConflictTitle', pick(['', 'A ']) + pick(['(Konflikt ', '(Konflikt', '(konflikt ', '']) + str(3) + pick([')', ') ', ')\n', '']) + pick(['', '', str(2)]));
  both('normDeckOptions', maybe(() => ({ newPerDay: junk(), maxReviewsPerDay: maybe(num) }))); both('normReviewLog', maybe(log)); both('bookEnvelope', maybe(book)); both('hashableBook', book());
  both('applyEnvelopeToBook', book(), maybe(book));
  check('mergePages', merge(A), merge(B), list(pageRow, 5), list(() => pick(['cloud', 'local', 'both', 'cloud', undefined, 'constructor']), 6));
}
// Laengerer Verlauf als der Deckel.
for (let i = 0; i < 20; i++) both('normReviewLog', Array.from({ length: 1100 + r(300) }, () => ({ t: num(), g: pick(['again', 'good', 'x']) })));

/* Ganze Abgleiche: zwei Geraete, ein Server, Bearbeiten, Loeschen, verlorene Eintraege,
 * Loeschmarken, Netzfehler. Nach jedem Schritt muessen alle Staende gleich sein. */
function world(Sync, Folders) {
  const rows = new Map(), folders = new Map(); let tick = 1000, failAt = -1, calls = 0;
  const net = () => { if (++calls === failAt) throw new Error('Netz weg'); };
  const devices = [0, 1].map(() => { const store = new Map(); return { store, state: { books: [], folders: [] }, storage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) } }; });
  const api = {
    listDocs: async () => { net(); return [...rows.values()].map(({ content, ...x }) => x); }, listFolders: async () => { net(); return [...folders.values()].map((f) => ({ ...f })); },
    getDoc: async (i) => { net(); return rows.has(i) ? { ...rows.get(i) } : null; },
    putDoc: async ({ expectedUpdatedAt, ...d }) => { net(); const old = rows.get(d.id); if ((old ? old.updatedAt : 0) !== expectedUpdatedAt) return { ...old }; rows.set(d.id, { ...d, updatedAt: ++tick }); return { ...rows.get(d.id) }; },
    putFolder: async (f) => { net(); folders.set(f.id, { ...f, updatedAt: ++tick }); return f; }, deleteFolder: async (i) => { net(); folders.set(i, { ...folders.get(i), id: i, deletedAt: ++tick, updatedAt: tick }); },
  };
  return async (step) => {
    const [name, d, a, b, c] = step, dev = devices[d]; let out;
    T.define('localStorage', dev.storage);
    T.define('window', { state: dev.state, location: { origin: 'https://test.invalid' }, federwerkReady: Promise.resolve(), persistNow() {}, renderAll() {}, dispatchEvent() {}, GrimoireFolders: Folders, FederwerkApi: api,
      FederwerkFiles: { loadConfig: () => ({ base: 'x' }), session: async () => ({ id: 'ich' }), sha256Hex: async (x) => sha(x), dataUrlToBytes: () => { throw new Error('keine Bilder'); } } });
    const at = dev.state.books[a % Math.max(1, dev.state.books.length)];
    if (name === 'neu') dev.state.books.push({ id: b, title: 'T' + c, folderId: null, updatedAt: clock.now, pages: [{ id: 'p', texts: [c] }], ...(c % 3 ? {} : { kind: 'flashcards', cards: [{ id: 'k', front: 'F' + c, back: '' }] }) });
    if (name === 'bearbeiten' && at) { at.title = 'T' + c; at.pages[0].texts = [c]; at.updatedAt = clock.now; }
    if (name === 'loeschen' && at) { Sync.markDeleted(at.id); dev.state.books.splice(dev.state.books.indexOf(at), 1); }
    if (name === 'verlieren' && at) dev.state.books.splice(dev.state.books.indexOf(at), 1);
    if (name === 'karte weg') { const m = JSON.parse(dev.store.get('federwerkRowMapV1') || '{}'); delete m[Object.keys(m)[a % 3]]; dev.store.set('federwerkRowMapV1', JSON.stringify(m)); }
    if (name === 'server weg') rows.delete([...rows.keys()][a % 3]);
    if (name === 'ordner') { const f = dev.state.folders[a % 3]; if (f && c % 2) { f.name = 'O' + c; f.updatedAt = clock.now; } else dev.state.folders.push({ id: 'o' + c % 5, name: 'O' + c, parentId: c % 3 ? null : 'o1', createdAt: 1, updatedAt: clock.now }); }
    if (name === 'ordner weg') { const m = Sync.loadFolders(), k = Object.keys(m)[a % 3]; if (k) { m[k].deleted = true; Sync.saveFolders(m); dev.state.folders = dev.state.folders.filter((f) => f.id !== k); } }
    if (name === 'sync') { failAt = c % 5 ? -1 : calls + 1 + b % 6; try { out = await Sync.syncNow(); } catch (e) { out = e.message; } failAt = -1; }
    return structuredClone({ out, rows: [...rows], folders: [...folders], devices: devices.map((x) => [x.state, [...x.store]]) });
  };
}
(async () => {
  let syncs = 0; const seen = {};
  for (let i = 0; i < 1500; i++) {
    const a = world(A, FA), b = world(B, FB), steps = [];
    // Haeufig mit einem gemeinsamen Stand beginnen, sonst gibt es kaum Pulls und Konflikte.
    const plan = r(4) ? [['neu', 0, 0, 'x', 1], ['neu', 0, 0, 'y', 3], ['sync', 0, 0, 0, 1], ['sync', 1, 0, 0, 1]] : [];
    for (let k = 10 + r(14); k > 0; k--) {
      // Beide Geraete aendern dieselbe Datei und gleichen dann ab.
      if (!r(5)) { const n = r(3); plan.push(['bearbeiten', 0, n, 0, r(100)], ['bearbeiten', 1, n, 0, r(100)], ['sync', 0, 0, 0, 1], ['sync', 1, 0, 0, 1]); }
      const name = pick(['neu', 'neu', 'bearbeiten', 'bearbeiten', 'loeschen', 'verlieren', 'karte weg', 'server weg', 'ordner', 'ordner', 'ordner weg', 'sync', 'sync', 'sync', 'sync', 'sync', 'sync']);
      plan.push([name, r(2), r(9), name === 'neu' ? pick(['x', 'y', 'z', 'Buch ä', 'w' + r(99)]) : r(9), r(100)]);
    }
    for (const step of plan) {
      const name = step[0]; steps.push(step);
      clock.now += r(5000);
      T.reset(); const x = await a(steps.at(-1)); T.reset(); const y = await b(steps.at(-1));
      if (name === 'sync') { syncs++; for (const key of ['pushed', 'pulled', 'downloaded', 'deleted']) seen[key] = (seen[key] || 0) + (x.out[key] || 0); seen.konflikte = (seen.konflikte || 0) + (x.out.conflicts?.length || 0); for (const e of typeof x.out === 'string' ? [x.out] : x.out.errors) { const k = e.replace(/ [^ ]*:/, ''); seen[k] = (seen[k] || 0) + 1; } }
      if (!report('Abgleich', steps, x, y)) break;
    }
  }
  console.log(syncs + ' ganze Abgleiche, darin', JSON.stringify(seen));
  const ids = Array.from({ length: 1000 }, (_, i) => 'buch-' + i), of = (f) => Object.fromEntries(ids.map((k, i) => [k, f(i)]));
  const l = of((i) => ({ hash: 'h' + i, updatedAtMs: i })), re = of((i) => ({ updatedAtMs: i % 9, deletedAtMs: null })), m = of((i) => ({ hash: 'h' + (i - i % 2), remoteUpdatedAtMs: i % 7 }));
  T.time('planRows, 1000 Dateien', () => A.planRows(l, re, m), () => B.planRows(l, re, m));
  const books = ids.map((k) => ({ id: k, title: 'Notizen vom ' + k }));
  T.time('listLiveConflictCopies, 1000 Titel', () => A.listLiveConflictCopies(books), () => B.listLiveConflictCopies(books));
  T.time('rowIdForBook, 1000', () => ids.forEach(A.rowIdForBook), () => ids.forEach(B.rowIdForBook));
  T.done();
})();
