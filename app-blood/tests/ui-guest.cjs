/* Gastseiten ohne Konto (guest-web.html, shared-office.html) gegen das Original. */
const { T, compare } = require('./editor-kit.cjs');
const body = (f) => T.read(T.repo, f).replace(/<script\b[^>]*><\/script>/g, '');
const TOKEN = 'Ab_-5'.repeat(9).slice(0, 43), OWNER = 'ow_' + 'a1'.repeat(16);
const prepare = () => {
  // Zeitgeber nur auf Befehl; das Original und Blood fragen sonst zu verschiedenen Zeiten.
  window.beats = new Map(); let id = 0;
  window.setInterval = (f, ms) => { note('Takt', ms); beats.set(++id, f); return id; }; window.clearInterval = (n) => { beats.delete(n); };
  window.server = { revision: 1, mode: 'edit', title: 'Übung <b>', text: 'Hallo' };
  const err = (status) => Object.assign(new Error('Fehler ' + status), { status });
  const held = [];
  window.hold = false; window.free = () => held.splice(0).forEach((f) => f()); window.broken = 0;
  const call = (name, fn) => async (...a) => { note(name, a); const code = broken; if (hold) await new Promise((f) => held.push(f)); if (code) throw err(code); return structuredClone(fn(...a)); };
  const put = ({ text, baseRevision }) => { if (baseRevision !== server.revision) throw err(409); server = { ...server, revision: server.revision + 1, text }; return server; };
  window.FederwerkApi = {
    guestJoin: call('join', () => ({ kind: window.kind, token: 'sitzung' })),
    guestWebStatus: call('status', () => ({})), guestWebContent: call('content', () => ({ title: server.title, revision: server.revision, source: server.text })),
    guestOfficeGet: call('get', () => server), sharedOfficeGet: call('get', () => server),
    guestOfficeSave: call('put', (t, i) => put(i)), sharedOfficeSave: call('put', (t, i) => put(i)),
    sharedOfficeLinks: call('links', () => window.rows), sharedOfficeInvite: call('invite', () => ({ invitationToken: 'T'.repeat(43) })), shareRevoke: call('revoke', () => ({})),
  };
  window.rows = []; window.kind = document.querySelector('#sharedText') ? 'office' : 'web';
  Object.defineProperty(navigator.clipboard, 'writeText', { value: async (t) => { note('kopiert', t); if (broken) throw err(1); } });
  HTMLAnchorElement.prototype.click = function () { note('Datei', this.download); };
};
const TEXTS = ['a', 'ä', '😀', ' ', '<b>x</b>'];
const act = async (p, [what, a]) => {
  switch (what) {
    case 'type': return p.keyboard.insertText(a);
    case 'key': return p.keyboard.press(a);
    case 'focus': return p.evaluate((n) => { const t = document.querySelector('#sharedText'); if (t && t.offsetParent) { t.focus(); t.setSelectionRange(n, n + 1); } }, a);
    case 'click': return p.evaluate((s) => { const b = document.querySelector(s); if (b && b.checkVisibility()) b.click(); }, a);
    case 'beat': return p.evaluate(() => [...beats.values()].forEach((f) => f()));
    case 'visible': return p.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    case 'server': return p.evaluate((s) => { server = { ...server, ...s, revision: server.revision + (s.text ? 1 : 0) }; }, a);
    case 'broken': return p.evaluate((n) => { broken = n; }, a);
    case 'hold': return p.evaluate((on) => { hold = on; if (!on) free(); }, a);
    case 'rows': return p.evaluate((n) => { rows = Array.from({ length: n }, (_, i) => ({ shareId: 's' + i, mode: i % 2 ? 'edit' : 'read', expiresAt: 1.8e12 + i * 1e6 })); }, a);
    case 'kind': return p.evaluate((k) => { kind = k; }, a);
  }
};
const common = { prepare, act, state: () => ({ server, url: location.href, beats: beats.size, frames: document.querySelectorAll('iframe').length }) };
const plans = [];
const steps = (own) => (r, pick) => pick([...own(r, pick),
  () => ['beat'], () => ['beat'], () => ['visible'], () => ['broken', r(40) === 0 ? pick([401, 403, 404]) : pick([0, 0, 0, 500])], () => ['broken', 0],
  () => ['hold', r(2) === 0], () => ['hold', false], () => ['server', { text: pick(['neu ', 'anders 😀', 'x\r\ny']) + r(9) }]])();
for (const hash of ['#guest=' + TOKEN, '#guest=' + TOKEN, '#guest=' + TOKEN + '=', '#guest=' + TOKEN.slice(1), '', '#owner=' + OWNER]) plans.push({
  ...common, name: 'guest-web ' + hash.slice(0, 8), url: 'http://localhost/guest-web.html' + hash, html: body('guest-web.html'), modules: ['web-document.js', 'guest-web.js'], selectors: ['body'],
  step: steps((r, pick) => [() => ['click', '#guestWebJoin'], () => ['click', '#guestWebRun'], () => ['click', '#guestWebRun'], () => ['kind', pick(['web', 'web', 'web', 'office'])]]),
});
for (const hash of ['#guest=' + TOKEN, '#guest=' + TOKEN, '#owner=' + OWNER, '#owner=' + OWNER, '#owner=' + OWNER, '#owner=' + OWNER.toUpperCase(), '#guest=kurz']) plans.push({
  ...common, name: 'shared-office ' + hash.slice(0, 8), url: 'http://localhost/shared-office.html' + hash, html: body('shared-office.html'), modules: ['shared-office.js'], selectors: ['body'],
  step: steps((r, pick) => [() => ['click', '#sharedJoin'], () => ['type', pick(TEXTS)], () => ['type', pick(TEXTS)], () => ['type', pick(TEXTS)], () => ['key', pick(['Backspace', 'ArrowLeft', 'Home', 'Control+z', 'Enter'])], () => ['focus', r(6)],
    () => ['click', '#sharedSave'], () => ['click', '#sharedSave'], () => ['click', '#sharedReload'], () => ['click', pick(['#sharedExport', '#sharedCopy', '#sharedLinks button'])], () => ['click', '#sharedInvite'],
    () => ['server', { mode: pick(['edit', 'edit', 'edit', 'read']) }], () => ['rows', r(4)], () => ['kind', pick(['office', 'office', 'office', 'web'])]]),
});
// ONLY=nummer: nur dieser Plan.
if (process.env.ONLY) plans.splice(0, plans.length, plans[process.env.ONLY]);
(async () => {
  let bad = 0;
  for (let i = 0; i < plans.length; i += 4) bad += (await Promise.all(plans.slice(i, i + 4).map((p) => compare(p, { runs: 5, length: Number(process.env.STEPS || 120) })))).reduce((a, b) => a + b, 0);
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.log(e.stack.slice(0, 800)); process.exit(1); });
