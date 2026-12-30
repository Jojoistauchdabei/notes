/* Zwei Tabs auf derselben Bibliothek: ein fremder Stand kommt herein, waehrend hier geaendert wurde.
 * Zustand, Rueckgabe, Objektidentitaet und das naechste Speichern muessen gleich sein. */
const T = require('./fuzz-lib.cjs'), { r, pick, junk, report, clock } = T, path = require('path');
const files = [path.join(T.repo, 'store.js'), require.resolve('../host/store.js')];
const KEY = 'grimoire-dnd-v1', STAMP = 'grimoire-saved-at';
const id = () => pick(['a', 'b', 'c', 'd', 'e', '1', '__proto__', 'ä']);
const time = () => pick([1, 2, 2, 3, undefined, null, 0, '2', '10', 'x']);
const book = () => (r(25) ? { id: id(), title: pick(['T', 'U', '', undefined, 'Ä😀', '\ud83d']), updatedAt: time(), folderId: pick([null, 'f', undefined]), pages: [{ id: 'p' + r(3) }], ...(r(5) ? {} : { cloudRowId: 'r' + r(3) }), ...(r(9) ? {} : { _tmp: 1 }), ...(r(12) ? {} : { _guestSession: true }) } : pick([null, {}, { id: '' }]));
const folder = () => (r(20) ? { id: id(), name: pick(['N', 'M', '']), updatedAt: time(), parentId: pick([null, 'a']) } : null);
const list = (f, n) => Array.from({ length: r(n) }, f);
const state = () => ({ books: list(book, 7), ...(r(8) ? { folders: list(folder, 6) } : {}) });
/* Folgen von Aenderungen: als Rezept, damit beide Fassungen eigene Objekte bekommen. */
const edit = () => ({ kind: pick(['books', 'books', 'folders']), at: r(6), what: pick(['touch', 'touch', 'title', 'drop', 'new']), v: r(5), item: structuredClone(r(2) ? book() : folder()) });
function apply(s, edits) {
  for (const e of edits) {
    const l = (s[e.kind] ||= []), x = l[e.at % (l.length || 1)];
    if (e.what === 'drop') l.splice(e.at % (l.length || 1), 1);
    else if (e.what === 'new') l.push(structuredClone(e.item));
    else if (x && e.what === 'touch') x.updatedAt = e.v;
    else if (x) x[e.kind === 'books' ? 'title' : 'name'] = 'neu' + e.v;
  }
}
async function play(file, plan) {
  T.reset(); clock.now = 1767000000000;
  const values = new Map([[KEY, JSON.stringify({ ...plan.start, savedAt: 5 })]]), log = [];
  T.define('localStorage', { getItem: (k) => values.get(k) ?? null, setItem: (k, v) => values.set(k, String(v)), removeItem: (k) => values.delete(k) });
  T.define('indexedDB', undefined);
  delete require.cache[require.resolve(file)];
  const store = require(file), mine = (await store.init()) || { books: [] };
  for (const step of plan.steps) {
    const before = mine.books.slice(), other = JSON.parse(values.get(KEY));
    apply(mine, step.here); apply(other, step.there);
    clock.now += 10; other.savedAt = clock.now;
    values.set(KEY, JSON.stringify(other)); values.set(STAMP, String(clock.now + step.lag));
    try {
      const changed = step.absorb ? await store.absorbOtherTab(mine) : store.mergeOtherTab(mine);
      log.push(changed && [...changed], structuredClone(mine), mine.books.map((b) => before.indexOf(b)));
      if (step.save) { clock.now += 5; await store.saveNow(mine); log.push([...values]); }
    } catch (e) { log.push(e.name + ': ' + e.message); }
  }
  return log;
}
(async () => {
  let merged = 0, copies = 0;
  for (let i = 0; i < 20000; i++) {
    const plan = { start: state(), steps: list(() => ({ here: list(edit, 5), there: list(edit, 5), lag: pick([0, 0, 0, 0, 50]), absorb: !r(3), save: r(2) }), 5) };
    const a = await play(files[0], plan), b = await play(files[1], plan);
    merged += a.filter((x) => Array.isArray(x) && x.length).length ? 1 : 0; copies += JSON.stringify(a).includes('(Konflikt') ? 1 : 0;
    report('Tabs', plan, a, b);
  }
  console.log('mit Abgleich', merged, 'mit Konfliktkopie', copies); T.done();
})();
