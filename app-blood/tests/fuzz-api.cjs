/* Wiederholen und Blaettern: dieselben Serverantworten, dieselben Pausen, dieselben URLs. */
const T = require('./fuzz-lib.cjs'), { r, pick, junk, report } = T;
const [A, B] = T.load('api.js');
const answer = () => pick([
  () => ({ status: pick([500, 502, 503, 408, 425, 429, 500, 404, 401, 422, 499, 599, 304]), body: { error: 'x' } }), () => ({ throw: pick([undefined, 0, 503, 404, '500', NaN]) }), () => ({ status: 200, body: null, broken: true }),
  () => ({ status: 200, body: { items: Array.from({ length: r(4) }, (_, i) => i), next: pick([undefined, null, '', 'a', 'b', 'c', 0]) } }), () => ({ status: 200, body: pick([null, {}, { items: junk() }]) }),
])();
async function play(api, script, limit) {
  const log = []; let at = 0;
  T.define('setTimeout', (f, ms) => { log.push(ms); queueMicrotask(f); });
  T.define('fetch', async (url) => {
    log.push(url); const s = script[at++] || { status: 200, body: { items: [] , next: null } };
    if ('throw' in s) throw Object.assign(new Error('Netz'), s.throw === undefined ? {} : { status: s.throw });
    return { ok: s.status < 300, status: s.status, headers: { get: () => 'application/json' }, json: async () => { if (s.broken) throw new SyntaxError('abgeschnitten'); return structuredClone(s.body); }, arrayBuffer: async () => new ArrayBuffer(3) };
  });
  try { log.push(await api.listDocs(junkSince, limit, true)); } catch (e) { log.push(e.message, e.status); }
  at = Math.max(0, script.length - 3);
  try { log.push((await api.getFile('h')).bytes.length); } catch (e) { log.push(e.message, e.status, e.corrupt); }
  return log;
}
let junkSince = 0;
(async () => {
  for (let i = 0; i < 12000; i++) {
    const script = Array.from({ length: r(12) }, answer), limit = pick([0, 1, 2, 3, 1000, undefined]); junkSince = pick([0, 5, '7', 'x', null]);
    report('Liste und Datei', [script, limit], await play(A, script, limit), await play(B, script, limit));
  }
  T.done();
})();
