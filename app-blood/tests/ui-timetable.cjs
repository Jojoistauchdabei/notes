/* Zufallsvergleich der Stundenplan-Oberflaeche: gleiche Bedienung, gleiche Antworten, gleiches DOM. */
const T = require('./browser-ui.cjs');
const html = T.read(T.repo, 'index.html');
const body = ['id="timetableTopbarBtn"', 'id="timetableWidget"', 'id="timetableSettingsSection"', 'id="timetableOverlay"'].map((s) => T.cut(html, s)).join('\n');
const ROUNDS = Number(process.env.ROUNDS || 30), STEPS = 40;

const setup = () => {
  const T0 = Date.UTC(2026, 0, 5, 7, 0, 0), Real = Date;
  window.now = T0;
  window.Date = class extends Real { constructor(...a) { if (a.length) super(...a); else super(window.now); } static now() { return window.now; } };
  window.timers = new Map(); let id = 0;
  window.setInterval = (f, ms) => { timers.set(++id, [f, ms]); return id; };
  window.clearInterval = (i) => { timers.delete(i); };
  window.fire = (ms) => { for (const [f, m] of [...timers.values()]) if (m === ms) f(); };
  window.calls = []; window.next = {};
  const answer = (name) => async (arg) => {
    calls.push(name + JSON.stringify(arg === undefined ? null : arg));
    const r = next[name];
    // Dauerhaft 409 liesse beide Fassungen endlos nachladen.
    if (r && r.status === 409) next[name] = { fail: 'spaeter', status: 500 };
    if (r && r.fail) { const e = new Error(r.fail); e.status = r.status; throw e; }
    const data = r === undefined ? null : structuredClone(r.data);
    if (name === 'timetableCurrent' && data && window.skew !== undefined) data.serverNow = Date.now() + window.skew;
    return data;
  };
  window.FederwerkApi = {};
  for (const n of ['timetableConfig', 'saveTimetableConfig', 'testTimetableConfig', 'deleteTimetableConfig', 'saveTimetablePreferences', 'timetableCurrent']) FederwerkApi[n] = answer(n);
  window.FederwerkDialog = { confirm: async () => next.confirm };
  window.openSettingsPage = () => calls.push('settings');
};

let rnd = Number(process.env.SEED || 11); const r = (n) => (rnd = (rnd * 48271) % 2147483647) % n, pick = (a) => a[r(a.length)];
// Eindeutig: ohne UID erkennt das Original einen Stundenwechsel nicht.
let serial = 0;
const day = (i) => '2026-01-0' + (3 + i);
const word = () => pick(['Mathe', 'Übung <b>', '😀 & "x"', '', 'Kunst', undefined, null, 7, 'Raum 1, 2']);
function lesson(i) {
  const a = 420 + r(14) * 45, b = a + pick([45, 90, 0, -10]), t = (m) => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
  const l = { uid: 'u' + serial++, date: day(r(5)), start: t(a), end: t(Math.max(0, b)), subject: word(), rooms: word(), teachers: word(), classes: word(), studentGroup: word(), note: word(), cancelled: r(5) === 0, irregular: r(5) === 0 };
  if (r(3)) { l.startMinute = a; l.endMinute = b; }
  return l;
}
// Je Lauf fest: aendert sie sich zwischen zwei Antworten, zeigt das Original bis zum
// naechsten Stundenwechsel den alten Stand, Blood sofort den neuen.
let serverDate = day(2), skew = 0;
const plan = () => (r(25) === 0 ? {} : r(30) === 0 ? null : {
  from: pick([day(2), day(2), day(1), '']), serverDate, timeZone: pick(['Europe/Berlin', '', 'America/New_York', 'Quatsch/Zone', undefined]),
  fetchedAt: pick([undefined, 1767596400000, 'kaputt']), lessons: Array.from({ length: r(12) }, (_, i) => lesson(i)),
});
const config = () => ({ configured: r(6) > 0, enabled: pick([true, true, true, true, false, undefined]), lessonTimer: r(2) === 0, gongEnabled: r(2) === 0, gongDesign: pick([undefined, 'ozean', 'glas']), server: pick(['https://a.webuntis.com', '']), school: 'Schüle', username: 'anna' });
const reply = (make) => (r(6) === 0 ? { fail: pick(['Failed to fetch', 'Kaputt <i>', '', 'TypeError: NetworkError x']), status: pick([401, 409, 500, 0]) } : { data: make() });
function step() {
  const next = { timetableConfig: reply(config), saveTimetableConfig: reply(() => pick([config(), null])), testTimetableConfig: reply(() => ({})), deleteTimetableConfig: reply(() => pick([config(), null])), saveTimetablePreferences: reply(() => pick([config(), null])), timetableCurrent: reply(plan), confirm: r(3) > 0 };
  const on = r(2) === 0;
  const [fn, ...args] = pick([['open'], ['open'], ['close'], ['shiftDay', pick([1, -1])], ['goToday'], ['setDate', pick([day(1), '2026-13-01', '', 'ä', '2026-02-29'])], ['refresh', true], ['refresh'], ['openSettings'], ['onSettingsOpen'],
    ['saveCredentials'], ['testCredentials'], ['disconnect'], ['setEnabled', on], ['setLessonTimer', on], ['setGongEnabled', on], ['setGongDesign', pick(['auto', 'wald'])], ['setGongView', pick(['jetzt', 'tag', 'woche', 'countdown', 'ausfall', 'klausur', 'x'])],
    ['#tick', pick([1, 30, 600, 3000])], ['#tick', 1], ['#tick', 60], ['#poll', 61], ['#visible', 70], ['#type', pick(['', ' server ', 'x']), pick(['', 'geheim'])], ['#escape'], ['#button']]);
  return { next, fn, args };
}
const act = async ({ next, fn, args, skew }) => {
  window.skew = skew;
  window.next = next; window.calls.length = 0;
  const F = window.FederwerkTimetable;
  if (fn === '#tick') { window.now += args[0] * 1000; fire(1000); }
  else if (fn === '#poll') { window.now += args[0] * 1000; fire(60000); }
  else if (fn === '#visible') { window.now += args[0] * 1000; document.dispatchEvent(new Event('visibilitychange')); }
  else if (fn === '#type') { timetableServer.value = timetableSchool.value = timetableUsername.value = args[0]; timetablePassword.value = args[1]; }
  else if (fn === '#escape') document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
  else if (fn === '#button') document.querySelector('.active #timetableBody button')?.click();
  else {
    // Der Nutzer hat den Schalter selbst schon umgelegt.
    const box = { setEnabled: 'timetableEnabled', setLessonTimer: 'timetableLessonTimer', setGongEnabled: 'gongEnabled' }[fn];
    if (box) document.getElementById(box).checked = args[0];
    if (fn === 'setGongDesign') gongDesign.value = args[0];
    F[fn](...args);
  }
  const busy = document.getElementById('timetableSettingsStatus').textContent;
  await new Promise((d) => { const c = new MessageChannel(); let n = 0; c.port1.onmessage = () => (++n > 3 ? d() : c.port2.postMessage(0)); c.port2.postMessage(0); });
  return [busy, calls.slice().sort().join('\n'), snapshot(['#timetableTopbarBtn', '#timetableWidget', '#timetableSettingsSection', '#timetableOverlay'])];
};

(async () => {
  const browser = await T.launch(); let bad = 0, steps = 0, early = 0;
  const runs = Array.from({ length: ROUNDS }, () => {
    serverDate = pick([day(2), day(2), '']); skew = pick([undefined, 0, 5400000, -3600000]);
    return Array.from({ length: STEPS }, (_, i) => ({ ...step(), skew, ...(i ? {} : { fn: 'onSettingsOpen', args: [] }) }));
  });
  async function worker() {
    for (let run; (run = runs.pop());) {
      const context = await browser.newContext({ timezoneId: 'Europe/Berlin' });
      const pages = [];
      for (const which of ['original', 'blood']) {
        const page = await context.newPage(); pages.push(page);
        page.on('pageerror', (e) => { bad++; console.log(which, String(e.stack).slice(0, 400)); });
        await page.setContent('<!doctype html><body>' + body); await page.evaluate(setup); await page.evaluate(T.snapshot);
        await page.evaluate((n) => { window.next = n; }, run[0].next);
        if (which === 'original') await page.addScriptTag({ content: T.read(T.repo, 'js/timetable.js') }); else await T.blood(page, 'timetable.js');
      }
      const trace = [];
      for (const s of run) {
        trace.push(s.fn + JSON.stringify(s.args)); steps++;
        const [a, b] = await Promise.race([Promise.all(pages.map((p) => p.evaluate(act, s))), new Promise((_, no) => setTimeout(no, 5000, new Error('haengt: ' + trace.slice(-4).join(' '))).unref())]);
        // Blood zeigt eine neue Serveruhr sofort, das Original erst beim naechsten Sekundentakt.
        if (a[2] !== b[2]) {
          const again = await Promise.all(pages.map((p) => p.evaluate(act, { ...s, fn: '#tick', args: [0] })));
          if (again[0][2] === again[1][2]) { early++; b[2] = a[2]; }
        }
        const at = a.findIndex((x, i) => x !== b[i]);
        if (at >= 0) { if (bad++ < 5) console.log(['sofort', 'Aufrufe', 'DOM'][at], trace.slice(-6).join(' '), T.diff(a[at], b[at])); break; }
      }
      await context.close();
    }
  }
  await Promise.all([1, 2, 3, 4].map(worker));
  await browser.close();
  console.log(bad ? 'ABWEICHUNGEN ' + bad : 'identisch', steps + ' Schritte, davon ' + early + ' erst nach dem naechsten Takt gleich');
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.log(String(e).slice(0, 300)); process.exit(1); });
