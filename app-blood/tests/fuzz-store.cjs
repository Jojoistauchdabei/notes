/* Start mit zwei verschieden alten Kopien: beide Fassungen muessen dieselbe waehlen,
 * dasselbe zurueckschreiben und beim naechsten Speichern dasselbe tun. */
const T = require('./fuzz-lib.cjs'), { r, pick, junk, report, clock } = T, path = require('path');
const files = [path.join(T.repo, 'store.js'), require.resolve('../host/store.js')];
const books = () => Array.from({ length: r(4) }, () => ({ id: pick(['a', 'b', 'c', 'd']), title: pick(['T', '', 'Ä']), updatedAt: r(4), pages: [], _tmp: 1 }));
const stamp = () => (r(8) ? 1766999999000 + r(4) : pick([undefined, null, '1766999999001', 'x', 0, -1]));
const copy = () => (r(8) ? JSON.stringify({ books: books(), savedAt: stamp(), ...(r(3) ? {} : { idbMissed: { base: stamp(), books: ['a', 'b'].slice(r(3)) } }) }) : pick([null, 'kaputt{', '{}', '5']));
function database(kv, broken) {
  const later = (f) => queueMicrotask(f), request = (result) => { const q = { result }; later(() => q.onsuccess && q.onsuccess()); return q; };
  const db = { objectStoreNames: { contains: () => true }, transaction: () => { const tx = { objectStore: () => ({ get: (k) => request(kv.get(k)), put: (v, k) => { kv.set(k, v); return request(k); } }) }; later(() => later(() => tx.oncomplete && tx.oncomplete())); return tx; } };
  return { open: () => { const q = { result: db }; later(() => (broken ? q.onerror() : q.onsuccess())); return q; } };
}
async function boot(file, idb, local, change) {
  T.reset(); clock.now = 1767000000000;
  const kv = new Map(idb.value == null ? [] : [['state', idb.value]]), values = new Map(local == null ? [] : [['grimoire-dnd-v1', local]]), log = [];
  T.define('localStorage', { getItem: (k) => values.get(k) ?? null, setItem: (k, v) => values.set(k, v), removeItem: (k) => values.delete(k) });
  T.define('indexedDB', idb.mode === 'fehlt' ? undefined : database(kv, idb.mode === 'defekt'));
  const fresh = () => { delete require.cache[require.resolve(file)]; return require(file); };
  for (const again of [0, 1]) {
    // Der zweite Start sieht, was der erste geschrieben hat, und eine wieder lesbare Datenbank.
    if (again && idb.mode === 'defekt') T.define('indexedDB', database(kv, false));
    const store = fresh();
    try {
      const state = (await store.init()) || { books: [] };
      log.push(structuredClone(state), store.backupOnly());
      if (state.books[0]) state.books[0].updatedAt = change;
      clock.now += 5; await store.saveNow(state); log.push([...kv], [...values]);
    } catch (e) { log.push(e.name + e.message); }
  }
  return log;
}
(async () => {
  const seen = {};
  for (let i = 0; i < 12000; i++) {
    const idb = { mode: pick(['ok', 'ok', 'ok', 'defekt', 'fehlt']), value: copy() }, local = copy(), change = r(6);
    const x = await boot(files[0], idb, local, change), y = await boot(files[1], idb, local, change);
    seen[idb.mode] = (seen[idb.mode] || 0) + 1; report('Start', [idb, local], x, y);
  }
  console.log('Starts', JSON.stringify(seen)); T.done();
})();
