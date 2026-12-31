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

function page(stored, id = 'u_1', session = {}) {
  const store = new Map(Object.entries(stored)), tab = new Map(Object.entries(session)), log = [], scripts = [], body = [];
  const element = () => ({ append() {}, setAttribute() {}, addEventListener() {}, remove() {} });
  const localStorage = new Proxy({ getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) }, { ownKeys: () => [...store.keys()], getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }) });
  const box = { checked: false };
  const window = { FederwerkScope: { id } };
  const context = { window, localStorage, sessionStorage: { getItem: k => tab.get(k) ?? null, setItem: (k, v) => tab.set(k, v), removeItem: k => tab.delete(k) }, addEventListener() {}, console,
    document: { getElementById: n => ({ analyticsChoice: box }[n] || null), createElement: element, head: { append() {}, appendChild: s => scripts.push(s) }, body: { append: c => body.push(c) } } };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), context);
  const load = known => {
    window.posthog = Object.fromEntries(['init', 'identify', 'reset', 'register', 'capture', 'opt_out_capturing', 'opt_in_capturing'].map(n => [n, (...a) => log.push([n, ...a])]));
    window.posthog.get_property = () => known;
    scripts[0].onload();
  };
  return { window, store, tab, log, scripts, body, box, load };
}

test('ohne Zustimmung wird weder geladen noch nachgefragt', () => {
  for (const [stored, id] of [[{}, 'u_1'], [{}, ''], [{ 'fw-analytics': 'no' }, 'u_1']]) {
    const p = page(stored, id);
    assert.equal(p.scripts.length + p.body.length, 0); assert.equal(p.window.posthog, undefined); assert.equal(p.box.checked, false);
  }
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
  const { before_send } = p.log.find(l => l[0] === 'init')[2], event = () => ({ event: '$web_vitals', properties: { title: 'x', a: 1 } });
  assert.deepEqual(Object.keys(before_send(event()).properties), ['a']);
  p.window.FederwerkAnalytics.set(false);
  assert.equal(before_send(event()), null, 'die geladene Bibliothek darf nach dem Widerruf nichts mehr senden');
  assert.equal(p.window.posthog, undefined); assert.ok(p.log.some(l => l[0] === 'opt_out_capturing'));
  assert.deepEqual([...p.store.keys()], ['fw-analytics', 'notiz']); assert.equal(p.store.get('fw-analytics'), 'no');
  const late = page({ 'fw-analytics': 'yes' }); late.window.FederwerkAnalytics.set(false); late.load();
  assert.ok(!late.log.some(l => l[0] === 'capture'));
});

test('Gast- und Infoseiten bleiben ohne Statistik', () => {
  for (const f of ['guest-web', 'shared-office', 'present', 'datenschutz', 'support', 'agent', 'code/index']) assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '..', f + '.html'), 'utf8'), /analytics\.js|posthog\.init/);
});

test('Der Hinweis zu PostHog steht direkt beim Anmeldeknopf', () => {
  const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
  assert.match(html, /Mit WorkOS anmelden<\/a>\s*<p class="fw-login-note">Mit der Anmeldung stimmst du zu[^<]*PostHog[^<]*<a href="datenschutz\.html"/);
});

test('Wahl bei der Kontoerstellung: nur ein ausdrueckliches Ja schaltet ein', () => {
  for (const answer of [false, undefined, 'on']) {
    const p = page({}, ''); p.window.FederwerkAnalytics.decide(answer);
    assert.equal(p.store.get('fw-analytics'), 'no');
    const next = page(Object.fromEntries(p.store), 'u_9', Object.fromEntries(p.tab));
    assert.equal(p.scripts.length + next.scripts.length, 0); assert.equal(next.window.posthog, undefined);
  }
  const p = page({}, ''); p.window.FederwerkAnalytics.decide(true);
  assert.equal(p.scripts.length, 0, 'erst nach dem Neuladen, mit dem neuen Konto');
  const next = page(Object.fromEntries(p.store), 'u_9', Object.fromEntries(p.tab)); next.load();
  assert.deepEqual(next.log.filter(l => ['identify', 'capture'].includes(l[0])).map(l => l[1]), ['u_9', '$pageview', 'user_signed_up']);
  assert.ok(!next.tab.has('fw-new-account'));
});

test('Neues Konto ohne Statistik beendet eine fruehere Zustimmung auf demselben Geraet', () => {
  const p = page({ 'fw-analytics': 'yes', ph_x: '1' }, '', { 'fw-new-account': '1' }); p.load();
  p.window.FederwerkAnalytics.decide(false);
  assert.equal(p.window.posthog, undefined); assert.ok(p.log.some(l => l[0] === 'opt_out_capturing'));
  assert.deepEqual([...p.store], [['fw-analytics', 'no']]); assert.equal(p.tab.size, 0);
});

test('Die Statistik ist im Dialog eine eigene, leere Auswahl', () => {
  const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
  const dialog = html.match(/<div id="fwConsent">[\s\S]*?<\/div>/)[0], box = dialog.match(/<label[^>]*><input[^>]*id="consentAnalytics"[^>]*>[^<]*<\/label>/)[0];
  assert.match(box, /type="checkbox"/); assert.doesNotMatch(box, /\s(checked|required)\b/); assert.match(box, /Freiwillig: Nutzungsstatistik/);
  assert.match(dialog, /<button type="button" id="consentAccept">Konto erstellen<\/button>/);
  // Der Kontenabgleich haengt nicht an der Auswahl und muss als eigener Zweck dastehen.
  assert.match(dialog.match(/<p class="fw-login-copy">[^<]*/)[0], /Kontodaten \(E-Mail, Name\)[^<]*PostHog/); assert.doesNotMatch(dialog.match(/<p class="fw-login-copy">[^<]*/)[0], /tatistik/);
});

test('Neues Konto: erst Zustimmung, dann Anlegen, Statistik nur nach eigener Wahl', async () => {
  const run = async (hash, reply, { tick, blocked } = {}) => {
    const calls = [], on = {}, classes = new Set(), button = { disabled: false, addEventListener: (n, f) => { on.click = f; } }, hint = { textContent: '' };
    const analytics = { checked: true, focus: () => calls.push('fokus') }; // alter Haken aus dem Browser
    const window = { FederwerkFilesUI: { openSettings: () => calls.push('auf') }, FederwerkScope: { change: (_, id) => calls.push(id) } };
    if (!blocked) window.FederwerkAnalytics = { decide: allowed => calls.push(['statistik', allowed]) };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../js/signup.js'), 'utf8'), { window, location: { hash, pathname: '/', search: '' }, history: { replaceState() {} }, addEventListener: (n, f) => { on[n] = f; },
      document: { querySelector: () => ({ focus: () => calls.push('anmelden') }), getElementById: n => ({ awOverlay: { classList: { add: c => classes.add(c), remove: c => classes.delete(c) } }, consentAccept: button, consentHint: hint, consentAnalytics: analytics }[n]) },
      fetch: async (url, o) => { calls.push(url + o.body); if (reply instanceof Error) throw reply; return { ok: reply.ok, json: async () => reply }; } });
    if (on.load) { on.load(); assert.ok(classes.has('fw-consenting')); if (tick) analytics.checked = true; await on.click(); }
    return { calls, hint, button, open: classes.has('fw-consenting') };
  };
  const good = { ok: true, user: { id: 'u_9' } }, start = ['auf', 'fokus', '/api/auth/workos/confirm{"consent":true}'];
  assert.deepEqual((await run('', {})).calls, []);
  assert.deepEqual((await run('#konto-neu', good)).calls, [...start, ['statistik', false], 'u_9']);
  assert.deepEqual((await run('#konto-neu', good, { tick: true })).calls, [...start, ['statistik', true], 'u_9']);
  const blocked = await run('#konto-neu', good, { blocked: true });
  assert.deepEqual(blocked.calls, [...start, 'u_9']); assert.equal(blocked.hint.textContent, '');
  for (const reply of [{ ok: false, error: 'Anmeldung abgelaufen.' }, new Error('Anmeldung abgelaufen.')]) {
    const bad = await run('#konto-neu', reply, { tick: true });
    assert.equal(bad.hint.textContent, 'Anmeldung abgelaufen.'); assert.ok(!bad.open); assert.equal(bad.button.disabled, false);
    assert.deepEqual(bad.calls, [...start, 'anmelden']);
  }
});
