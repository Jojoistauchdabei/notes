const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), vm = require('vm'), path = require('path');
const file = path.join(__dirname, '../js/analytics.js'), { sanitize } = require(file);

test('Ereignisse verlieren Codes, Titel und zitierte Inhalte', () => {
  const out = JSON.stringify(sanitize({ event: 'x', properties: {
    $current_url: 'https://a.de/index.html?api=x#share=sabc12345678', $referrer: 'https://b.de/?q=1', title: 'Mein Tagebuch', $pathname: '/index.html', kind: 'notebook',
    $exception_list: [{ type: 'SyntaxError', value: 'Unexpected token L in JSON "Liebe Oma"', stacktrace: { frames: [{ filename: 'https://a.de/js/app.js?v=1#guest=geheim', lineno: 3 }] } }],
    $exception_values: ['Liebe Oma'],
  }, $set_once: { $initial_current_url: 'https://a.de/#guest=geheim', $initial_referrer: 'x' } }));
  for (const secret of ['sabc', 'geheim', 'Tagebuch', 'Oma', 'b.de', 'api=']) assert.ok(!out.includes(secret), secret);
  for (const kept of ['"https://a.de/index.html"', 'notebook', 'SyntaxError', 'Unexpected token L in JSON', 'js/app.js', '"lineno":3']) assert.ok(out.includes(kept), kept);
  assert.equal(sanitize(null), null);
});

function page(stored, id = 'u_1', hash = '') {
  const store = new Map(Object.entries(stored)), log = [], scripts = [], body = [];
  const element = () => ({ append() {}, setAttribute() {}, addEventListener() {}, remove() {} });
  const localStorage = new Proxy({ getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) }, { ownKeys: () => [...store.keys()], getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }) });
  const box = { checked: false }, on = {}, hint = { hidden: true }, required = { checked: false, focus() {}, addEventListener: (n, f) => { on.change = f; } }, link = { addEventListener: (n, f) => { on.click = f; } };
  const window = { FederwerkScope: { id } };
  const context = { window, localStorage, sessionStorage: {}, addEventListener: (n, f) => { on[n] = f; }, console, location: { hash, pathname: '/', search: '' }, history: { replaceState: () => { on.cleared = true; } },
    document: { getElementById: n => ({ workosSignup: link, analyticsChoice: box, consentRequired: required, consentHint: hint }[n] || null), createElement: element, head: { append() {}, appendChild: s => scripts.push(s) }, body: { append: c => body.push(c) } } };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), context);
  const load = known => {
    window.posthog = Object.fromEntries(['init', 'identify', 'reset', 'register', 'capture', 'opt_out_capturing', 'opt_in_capturing'].map(n => [n, (...a) => log.push([n, ...a])]));
    window.posthog.get_property = () => known;
    scripts[0].onload();
  };
  return { window, store, log, scripts, body, box, load, on, hint, required };
}

test('ohne Zustimmung wird nichts geladen, nur gefragt', () => {
  const p = page({});
  assert.equal(p.scripts.length, 0); assert.equal(p.body.length, 1); assert.equal(p.window.posthog, undefined);
  assert.equal(page({}, '').body.length, 0);
  const no = page({ 'fw-analytics': 'no' }); assert.equal(no.scripts.length + no.body.length, 0);
});

test('Zustimmung laedt ohne Aufzeichnung, nur mit Konto-ID', () => {
  const p = page({ 'fw-analytics': 'yes' }); p.load('u_alt');
  const config = p.log.find(l => l[0] === 'init')[2];
  assert.equal(config.autocapture, false); assert.equal(config.disable_session_recording, true); assert.equal(config.advanced_disable_flags, true); assert.equal(config.capture_pageview, false);
  assert.deepEqual(p.log.filter(l => l[0] === 'identify').map(l => l.slice(1)), [['u_1']]);
  assert.ok(p.log.findIndex(l => l[0] === 'reset') < p.log.findIndex(l => l[0] === 'identify'), 'anderes Konto zuerst trennen');
  assert.ok(p.box.checked);
});

test('Widerruf stoppt sofort und raeumt auf', () => {
  const p = page({ 'fw-analytics': 'yes', ph_x: '1', notiz: '2' }); p.load();
  p.window.FederwerkAnalytics.set(false);
  assert.equal(p.window.posthog, undefined); assert.ok(p.log.some(l => l[0] === 'opt_out_capturing'));
  assert.deepEqual([...p.store.keys()], ['fw-analytics', 'notiz']); assert.equal(p.store.get('fw-analytics'), 'no');
  const late = page({ 'fw-analytics': 'yes' }); late.window.FederwerkAnalytics.set(false); late.load();
  assert.ok(!late.log.some(l => l[0] === 'capture'));
});

test('Gast- und Infoseiten bleiben ohne Statistik', () => {
  for (const f of ['guest-web', 'shared-office', 'present', 'datenschutz', 'support', 'agent', 'code/index']) assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '..', f + '.html'), 'utf8'), /analytics\.js|posthog\.init/);
});

test('Neues Konto nur mit Zustimmung', () => {
  const p = page({}, ''); let blocked = 0; const e = { preventDefault: () => blocked++ };
  p.on.click(e); assert.equal(blocked, 1); assert.equal(p.hint.hidden, false); assert.equal(p.scripts.length, 0);
  p.required.checked = true; p.on.change(); p.on.click(e);
  assert.equal(blocked, 1); assert.equal(p.hint.hidden, true); assert.equal(p.store.get('fw-analytics'), 'yes');
  assert.equal(page({ 'fw-analytics': 'yes' }, '').required.checked, true);
});

test('Anmelden ohne Konto fuehrt zur Kontoerstellung', () => {
  const p = page({}, '', '#konto-fehlt'); let opened = 0; p.window.FederwerkFilesUI = { openSettings: () => opened++ };
  p.on.load(); assert.equal(opened, 1); assert.ok(p.on.cleared); assert.equal(p.hint.hidden, false); assert.equal(p.scripts.length, 0);
  const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
  assert.ok(html.indexOf('workos/login') < html.indexOf('consentRequired'), 'Anmelden steht vor der Zustimmung');
});
