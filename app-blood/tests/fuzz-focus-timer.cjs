const { r, pick, same, end, time, js } = require('./rnd.cjs');
const ref = require(js + 'focus-timer.js'), mine = require('../host/focus-timer.js');
const KEY = 'fw-focus-timer-v1';
const store = () => { const m = new Map(); return { m, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) }; };
const canon = (raw) => { if (raw == null) return null; try { return Object.fromEntries(Object.entries(JSON.parse(raw)).sort()); } catch { return raw; } };
const junk = [undefined, null, NaN, -1, 0, 1.5, '60', 'x', true, {}, [], 1e300, 86400, 86401];
for (let i = 0; i < 1500; i++) {
  let now = 1e12 + r(1e6);
  const sa = store(), sb = store();
  if (r(3)) {
    const rec = { scope: pick(['a', 'a', 'b']), mode: pick(['countdown', 'stopwatch', 'x']), duration: r(200) + 1, value: r(100) + (r(2) ? 0.5 : 0), started: r(2) ? null : now - r(200000), savedAt: now - r(100000) };
    if (!r(3)) rec[pick(Object.keys(rec))] = pick(junk);
    if (!r(9)) delete rec[pick(Object.keys(rec))];
    const raw = r(12) ? JSON.stringify(rec) : pick(['{', 'null', '[]', '1', '""', '']);
    sa.setItem(KEY, raw); sb.setItem(KEY, raw);
  }
  const log = [];
  const a = mine.create(() => now, { storage: sa, scope: 'a' }), b = ref.create(() => now, { storage: sb, scope: 'a' });
  for (let k = r(9); k >= 0; k--) {
    now += pick([0, 1, 250, 999, 1000, 30500, 3600000]);
    const op = pick(['snapshot', 'toggle', 'reset', 'configure']), args = op === 'configure' ? [pick(['countdown', 'stopwatch', 'nix']), r(3) ? r(300) : pick(junk)] : [];
    log.push([op, args, now]);
    const go = (t) => { try { return t[op](...args); } catch (e) { return [e.name, e.message]; } };
    const x = go(a), y = go(b);
    same('Schritt', Object.entries(x).sort(), Object.entries(y).sort(), log);
    same('Speicher', canon(sa.getItem(KEY)), canon(sb.getItem(KEY)), log);
  }
}
for (let i = 0; i < 3000; i++) { const s = pick([r(100000), r(9999) / 7, -r(50), NaN]); same('format', mine.format(s), ref.format(s) === 'NaN:NaN' ? '00:00' : ref.format(s), s); }
const t = mine.create(), o = ref.create();
time('snapshot Blood', () => t.snapshot()); time('snapshot JS', () => o.snapshot());
end('focus-timer');
