/* Markdown-Speicher: Datenbank und Spiegel mit verschiedenen Fassungen, voller Speicher, kaputte
 * Eintraege. Original und Blood spielen dieselben Ablaeufe. */
const K = require('./fuzzkit.cjs'), [js, blood] = K.pair('md-store');
const req = (fn) => { const q = {}; queueMicrotask(() => { try { q.result = fn(); q.onsuccess?.(); } catch (e) { q.error = e; q.onerror?.(); } }); return q; };
function world(docs, mirror, fullDb, fullLs) {
  const db = new Map(docs.map((d) => [d.id, d])), ls = new Map([['fw-md-docs-v1', mirror]]);
  const handle = { objectStoreNames: { contains: () => true }, transaction: () => { const tx = {}; tx.objectStore = () => ({ getAll: () => req(() => [...db.values()]), get: (id) => req(() => db.get(id)), delete: (id) => req(() => { db.delete(id); }),
    put: (d) => { queueMicrotask(() => { if (fullDb) { tx.error = new Error('voll'); tx.onabort?.(); } else { db.set(d.id, d); tx.oncomplete?.(); } }); } }); return tx; } };
  globalThis.indexedDB = docs.none ? undefined : { open: () => req(() => handle) };
  globalThis.localStorage = { getItem: (k) => ls.get(k) ?? null, setItem: (k, v) => { if (fullLs) throw new Error('voll'); ls.set(k, v); }, removeItem: (k) => ls.delete(k) };
  return () => [[...db], [...ls]];
}
const IDS = ['a', 'b', 'ä', '\ud800', '\ud801', 'c'], stamp = () => K.pick([1, 2, 2, 3, 0, '2', 'x', Infinity, -1, 1e300, null, undefined]);
const doc = () => (K.r(12) ? { id: K.pick(IDS), title: K.pick(['T', 'Ä', '', null, 5]), source: K.pick(['# x', '', '😀', undefined]) + K.r(99), createdAt: stamp(), updatedAt: stamp() } : K.junk());
(async () => {
  const now = Date.now, random = Math.random; let clock; Date.now = () => ++clock; Math.random = () => 0.123456789;
  for (let i = 0; i < 4000; i++) {
    const docs = Array.from({ length: K.r(6) }, doc).filter((d) => d && d.id), mirror = K.r(15) ? JSON.stringify(Array.from({ length: K.r(6) }, doc)) : K.pick(['{', 'null', '5', '']);
    docs.none = K.r(5) === 0; const fullDb = K.r(5) === 0, fullLs = K.r(5) === 0;
    const steps = Array.from({ length: 5 }, () => [K.pick(['list', 'list', 'get', 'get', 'put', 'remove', 'init', 'duplicate', 'create']), K.pick(IDS), doc()]);
    const play = async (lib) => { clock = 1.8e12; const shot = world(docs, mirror, fullDb, fullLs); lib._internals._reset(); const out = []; for (const [op, id, d] of steps) { let v; try { v = await (op === 'put' ? lib.put(d) : op === 'create' ? lib.create(id, 'neu') : lib[op](id)); } catch (e) { v = 'Fehler ' + e.message; } out.push([op, v, structuredClone(shot())]); } return out; };
    const a = await play(js), b = await play(blood);
    a.forEach((x, j) => K.check(steps[j][0], x, b[j], [docs, mirror, steps]));
  }
  Date.now = now; Math.random = random;
  if (process.env.TIME) for (const n of [10, 1000]) { const list = Array.from({ length: n }, (_, i) => ({ id: 'm' + i, title: 'T' + i, source: 'x'.repeat(2000), createdAt: 1, updatedAt: i })); for (const [name, lib] of [['JS', js], ['Blood', blood]]) { world(list, JSON.stringify(list), false, false); lib._internals._reset(); const t = []; for (let k = 0; k < 40; k++) { const s = performance.now(); await lib.list(); t.push(performance.now() - s); } console.log('  list ' + n + ' Dokumente', name, t.sort((x, y) => x - y)[20].toFixed(2) + ' ms'); } }
  K.done('md-store');
})();
