const A = require('../.repo/js/liveshare.js'), B = require('../host/liveshare.js');
let rnd = 11; const r = (n) => (rnd = (rnd * 48271) % 2147483647) % n, pick = (a) => a[r(a.length)];
let bad = 0, n = 0;
const run = (f) => { try { return JSON.stringify(f(), (k, v) => (v === undefined ? '~undef' : typeof v === 'number' && !Number.isFinite(v) ? '~' + v : v)) ?? '~undef'; } catch (e) { return 'WURF ' + e.name + ': ' + e.message; } };
const same = (what, fa, fb, input) => { n++; const a = run(fa), b = run(fb); if (a !== b && bad++ < 12) console.log(what, JSON.stringify(input), '\n  JS   ', a.slice(0, 300), '\n  Blood', b.slice(0, 300)); };
const both = (name, ...args) => same(name, () => A[name](...structuredClone(args)), () => B[name](...structuredClone(args)), args);

const code = 's0123456789a', tok = 'Ab_-'.repeat(11).slice(0, 43);
const bits = [code, 's', 'sabcdefghij', 'S', '#', '&', '?', 'share=', 'guest=', '#guest=' + tok, tok, '%73', '%', '%E4', '%C3%A4', '%F0%9F%98%80', '%ED%A0%80', '%C0%80', ' ', '\n', '\u00a0', 'ä', '😀', '/', '0', 'https://x.y/', '=', '\ufeff'];
const text = () => { let s = ''; for (let k = r(6); k >= 0; k--) s += pick(bits); return s; };
const odd = () => pick([undefined, null, 0, 1, '', NaN, true, false, {}, [], 'x', -5, 12.5, Infinity, text(), text()]);
const times = [undefined, null, '', 'quatsch', '1970-01-01T00:00:00.000Z', '1969-01-01', '2026-01-01T00:00:00Z', 1767225600000, '2026-13-01', true];
const ats = [undefined, null, 0, 1, -1, NaN, Infinity, -Infinity, 1767225599999, 1767225600000, 1767225600001, '1767225600000', 'x'];
const kind = () => pick([...A.KINDS, 'nope', '', null, undefined, 5, ['cursor'], 'Cursor']);
const id = () => pick(['a', 'b', 'c', 'ä', '😀', '\ud83d', '\ude00', '', 0, 1, '1', null, undefined, true, 'true', NaN, 'null', 'constructor', '__proto__', 'sa', '\u0000']);
const stamp = () => pick([undefined, null, 0, 1, 2, 3, '2', 'x', NaN, Infinity, -1, 1e300, 2.5, true]);
const item = () => pick([null, undefined, 5, 'x', ...Array(14).fill(0)]) || { id: id(), updatedAt: stamp(), html: pick(['<b>x', 'ä', undefined, 5]), n: r(1000) };
const list = () => Array.from({ length: r(9) }, item);

for (let i = 0; i < 15000; i++) {
  const s = r(5) ? text() : odd();
  for (const f of ['isValidShareCode', 'normalizeCode', 'parseShareCode', 'parseShareCodeFromHash', 'parseGuestInvitation', 'pickColor']) both(f, s);
  both('encodeShareLink', pick(['https://a.b/', 'https://a.b', '', null]), pick(['/', '', undefined, '/x']), s);
  const row = pick([null, undefined, {}]) || { shareId: pick([code, '', undefined]), $id: pick([code, undefined]), revoked: odd(), expiresAt: pick(times), mode: pick(['edit', 'read', 'Edit', undefined, null, 5]) };
  const at = pick(ats.slice(2)), owner = odd(), k = kind();
  both('shareUsable', row, at); both('isExpired', pick(times), at); both('canSendKind', k, owner, row && row.mode); both('isEventAllowed', row, owner, k, at);
  const ev = pick([null, 5, 'x', ...Array(9).fill(0)]) || { shareId: pick([code, code, code, ' ' + code, 'x', null]), userId: pick(['u', 'u', 5, '', null]), userName: pick(['ä', 'x'.repeat(70), null, 7]), userColor: pick(['#123456', undefined]), kind: k, payload: pick([undefined, null, {}, { a: 1 }, 'text', '', 5, [1]]), createdAt: 'fest' };
  both('buildEvent', ev === 5 || ev === 'x' ? {} : ev && { ...ev }); both('validateEvent', ev);
  const L = list(), one = item(), gone = pick([null, 'a', ...Array(6).fill(0)]) || Array.from({ length: r(4) }, id);
  both('mergeStroke', L, one); both('mergeText', L, one); both('applyStrokeDeletes', L, gone); both('applyTextDeletes', L, gone);
  const page = { strokes: pick([undefined, L]), texts: list() }, snap = pick([null, undefined]) || { strokes: pick([undefined, list()]), texts: list() };
  same('applyPageSnapshot', () => { const p = structuredClone(page); A.applyPageSnapshot(p, structuredClone(snap)); return p; }, () => { const p = structuredClone(page); B.applyPageSnapshot(p, structuredClone(snap)); return p; }, [page, snap]);
}
for (const k of Object.keys(A)) if (!(k in B) || (typeof A[k] !== 'function' && JSON.stringify(A[k]) !== JSON.stringify(B[k]))) { bad++; console.log('fehlt/anders:', k); }
console.log(bad ? 'ABWEICHUNGEN ' + bad + ' von ' + n : 'identisch: ' + n + ' Vergleiche');

const time = (f, k) => { for (let i = 0; i < k; i++) f(); const t = performance.now(); for (let i = 0; i < k; i++) f(); return ((performance.now() - t) / k * 1000).toFixed(1) + ' µs'; };
const big = Array.from({ length: 5000 }, (_, i) => ({ id: 'stm' + (i * 7919).toString(36), updatedAt: i + 1 }));
const late = big.map((s) => ({ ...s, updatedAt: s.updatedAt + (s.updatedAt % 2) }));
for (const [name, L] of [['JS', A], ['Blood', B]]) {
  console.log(name, 'Strich in 5000:', time(() => L.mergeStroke(big.slice(), { ...big[4999], updatedAt: 1e9 }), 300),
    '| Schnappschuss 5000 auf 5000:', time(() => L.applyPageSnapshot({ strokes: big.slice(), texts: [] }, { strokes: late }), 4),
    '| Cursor-Ereignis bauen:', time(() => L.buildEvent({ shareId: code, userId: 'u', userName: 'n', kind: 'cursor', payload: { nx: 0.5, ny: 0.5 } }), 3000));
}
process.exit(bad ? 1 : 0);
