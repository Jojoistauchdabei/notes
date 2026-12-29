/* Reine Helfer des Stundenplans gegen das Original, danach Zeitmessung. */
const fs = require('fs'), path = require('path');
const repo = fs.realpathSync(fs.existsSync(path.join(__dirname, '../.repo')) ? path.join(__dirname, '../.repo') : path.join(__dirname, '../..'));
const O = require(path.join(repo, 'js/timetable.js')), N = require('../host/timetable.js');
let rnd = 7, bad = 0, n = 0; const r = (k) => (rnd = (rnd * 48271) % 2147483647) % k, pick = (a) => a[r(a.length)];
const dates = ['2026-01-05', '2026-01-06', '2024-02-29', '2026-02-29', '0000-01-01', '9999-12-31', '2026-1-5', '', null, undefined, 'ä026-01-05', '😀', '2026-13-01', '2026-01-05 '];
const texts = ['Mathe', 'Übung', '', null, undefined, 0, 7, 1.5, true, ['a', null, 'b'], {}, '😀 <b>', 'Zeit', 'ähnlich'];
const times = ['08:00', '8:05', '09:45', '24:00', '', null, undefined, ' 10:00 ', '10:0', '1é:00', '😀', '23:59', 930, '07:60'];
const lesson = () => { const l = { uid: r(9), date: pick(dates), start: pick(times), end: pick(times), cancelled: pick([true, false, 0, 'x', undefined]) };
  for (const k of ['subject', 'rooms', 'teachers', 'classes', 'studentGroup']) l[k] = pick(texts);
  if (r(2)) { l.startMinute = pick([480, 0, -5, 600.5, '480', null]); l.endMinute = pick([525, 1440, 480, NaN]); } return l; };
const same = (what, f, args) => { n++; const run = (m) => { try { return JSON.stringify(m[f](...args)); } catch (e) { return 'Fehler ' + e.name; } }; const a = run(O), b = run(N);
  if (a !== b && bad++ < 8) console.log(what, JSON.stringify(args).slice(0, 300), a, b); };
for (let i = 0; i < 4000; i++) {
  same('rest', 'formatRemaining', [pick([r(1e9), -r(1e6), r(1e6) / 7, NaN, null, undefined, '4500', 'x'])]);
  const d = r(3) ? new Date(Date.UTC(r(9000) + 500, r(12), r(28) + 1)).toISOString().slice(0, 10) : pick(dates);
  same('gueltig', 'isValidDate', [d]); same('label', 'formatDateLabel', [d]);
  same('schieben', 'shiftDate', [d, pick([1, -1, 365, -4000, 0, undefined, 2.7, '3', r(100000)])]);
  const l = r(20) ? lesson() : pick([null, undefined, {}]);
  for (const f of ['lessonMeta', 'lessonTime', 'lessonDuration']) same(f, f, [l]);
  const data = r(20) ? { timeZone: pick(['Europe/Berlin', '', undefined, 'America/New_York', 'X/Y']), from: pick(dates), serverDate: pick(dates), lessons: r(30) ? Array.from({ length: r(8) }, lesson) : pick([null, 'x', {}]) } : pick([null, undefined, {}]);
  same('zustand', 'computeState', [data, Date.UTC(2026, 0, 5, 0, r(1440), r(60)) + pick([0, 864e5])]);
  same('tag', 'lessonsForDate', [data, pick(dates)]);
  same('ansicht', 'gongViewLessons', [data, pick(['tag', 'woche', 'jetzt', 'ausfall', 'klausur', 'countdown', ''])]);
}
console.log(bad ? 'ABWEICHUNGEN ' + bad : 'identisch', n + ' Vergleiche');
const week = { timeZone: 'Europe/Berlin', lessons: Array.from({ length: 40 }, (_, i) => ({ uid: 'u' + i, date: '2026-01-0' + (5 + i % 5), start: '08:00', end: '08:45', startMinute: 480 + (i >> 2) * 45, endMinute: 525 + (i >> 2) * 45, subject: 'Mathe', rooms: 'R1' })) };
for (const [k, m] of [['Original', O], ['Blood', N]]) { const t = performance.now(); for (let i = 0; i < 500; i++) m.computeState(week, 1767600000000 + i); console.log('computeState 40 Stunden', k, ((performance.now() - t) / 500).toFixed(3) + ' ms'); }
process.exit(bad ? 1 : 0);
