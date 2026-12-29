/* Zufallsvergleich host/split.js gegen js/split.js, dazu Teiler und Reparatur gegen die alte
 * Rechnung aus js/app.js. TIME=1 misst nur. */
const path = require('path'), assert = require('assert/strict');
const old = require(path.join(__dirname, '../.repo/js/split.js')), neu = require('../host/split.js'), B = require('../host/bridge.js'), P = require('../host/pack.js');
let seed = Number(process.env.SEED) || 7;
const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; }, pick = (a) => a[Math.floor(rnd() * a.length)];
const IDS = ['a', 'b', 'ü😀', '', null, undefined, 'x"\\', 'lang'.repeat(9)], IDX = [0, 1, 2, null, undefined, '1'], NUM = [0, 0.2, 0.5, 0.75, 0.8, 1, -3, NaN, Infinity, '0.4', 'x', null, undefined];
const RAW = () => pick([null, 'x', 5, {}, { panes: 'x' }, { enabled: pick([true, 0, 'ja']), active: pick(IDX), ratio: pick(NUM), panes: [pick([null, 3, { bookId: pick(IDS), pageId: pick([7, ...IDS]) }]), pick([undefined, { bookId: pick([{}, ...IDS]) }])] }]);
const STEPS = [
  () => { const [i, b, p] = [pick(IDX), pick(IDS), pick(IDS)]; return (M, s) => M.setPaneDoc(s, i, b, p); },
  () => { const [b, p] = [pick(IDS), pick(IDS)]; return (M, s) => M.enableSplit(s, b, p); }, () => { const i = pick(IDX); return (M, s) => M.disableSplit(s, i); },
  () => (M, s) => M.swapPanes(s), () => { const i = pick(IDX); return (M, s) => M.setActive(s, i); }, () => { const r = pick(NUM); return (M, s) => M.setRatio(s, r); },
  () => { const [b, f] = [pick(IDS.slice(0, 3)), pick([null, undefined, { bookId: 'n', pageId: pick(IDS) }])]; return (M, s) => M.handleBookDeleted(s, b, f); },
  () => (M, s) => M.serialize(s), () => { const i = pick(IDX); return (M, s) => M.getPane(s, i); }, () => (M, s) => [M.isEnabled(s), M.activeIndex(s)],
];
if (process.env.TIME) {
  const s = neu.createSplitState('a', '1'), t = performance.now(); for (let i = 0; i < 20000; i++) neu.setRatio(s, i / 20000);
  console.log('setRatio: ' + ((performance.now() - t) / 20).toFixed(1) + ' µs'); process.exit();
}
let n = 0;
for (let k = 0; k < 6000; k++) {
  const raw = RAW(), start = rnd() < 0.5 ? [pick(IDS), pick(IDS)] : null, a = start ? old.createSplitState(...start) : old.restore(raw), b = start ? neu.createSplitState(...start) : neu.restore(raw);
  assert.deepEqual(b, a, JSON.stringify(raw));
  for (let i = 0; i < 6; i++, n++) { const f = pick(STEPS)(); assert.deepEqual(f(neu, b), f(old, a), f.toString()); assert.deepEqual(b, a, f.toString()); }
}
const divider = (x, y, r, w) => (!r.width ? null : w <= 860 ? (!r.height ? null : (y - r.top) / r.height) : (x - r.left) / r.width);
for (let k = 0; k < 10000; k++, n++) {
  const v = () => pick([0, rnd() * 900, -rnd() * 50, Math.round(rnd() * 900)]), r = { left: v(), top: v(), width: Math.abs(v()), height: Math.abs(v()) }, x = v(), y = v(), w = pick([400, 860, 861, 1300]);
  const got = P.num(655, x, y, r.left, r.top, r.width, r.height, w); assert.equal(Number.isNaN(got) ? null : got, divider(x, y, r, w));
}
for (let k = 0; k < 8000; k++, n++) {
  const id = () => pick(['a', 'b', 'c', 'weg', null, '']), books = ['a', 'b', 'c'].map((x) => ({ id: x, pages: Array.from({ length: Math.floor(rnd() * 3) }, (_, i) => ({ id: x + i })) }));
  const make = () => split; const split = { enabled: rnd() < 0.5, active: pick([0, 1]), panes: [0, 1].map(() => { const b = id(); return { bookId: b, pageId: pick([b + '0', b + '1', 'weg', null]) }; }) }, open = [id(), pick(['p', null])];
  const want = structuredClone(make());
  for (const p of want.panes) { if (p.bookId && !books.some((b) => b.id === p.bookId)) { p.bookId = null; p.pageId = null; } if (p.bookId) { const b = books.find((x) => x.id === p.bookId); if (!b.pages.some((x) => x.id === p.pageId)) p.pageId = b.pages[0] ? b.pages[0].id : null; } }
  if (!want.panes[0].bookId) want.panes[0] = { bookId: open[0], pageId: open[1] };
  if (!want.enabled) want.active = 0;
  const panes = split.panes.map((p) => { const b = p.bookId ? books.find((x) => x.id === p.bookId) : null; return { ...p, book: !!b, page: !!b && b.pages.some((x) => x.id === p.pageId), first: b?.pages[0]?.id ?? null }; });
  const r = B.callJson(656, { enabled: split.enabled, active: split.active, panes, openBook: open[0], openPage: open[1] });
  assert.deepEqual({ enabled: split.enabled, active: r.active, panes: r.panes }, want);
}
console.log('split: ' + n + ' Vergleiche gleich');
