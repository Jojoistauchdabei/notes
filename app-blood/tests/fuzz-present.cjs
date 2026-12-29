/* Steuergeraet und Empfaenger: dieselbe zufaellige Bedienung gegen Original und Blood. */
const fs = require('fs'), path = require('path'), vm = require('vm');
const js = path.join(__dirname, '../.repo/js/'), host = path.join(__dirname, '../host/');
const Flow = require(js + 'presentflow.js'), B = require('../host/bridge.js'), Dom = require('../host/dom.js');
let rnd = +process.argv[2] || 3; const r = (n) => (rnd = (rnd * 48271) % 2147483647) % n, pick = (a) => a[r(a.length)];
const tick = async () => { for (let i = 0; i < 4; i++) await new Promise((f) => setImmediate(f)); };
let bad = 0, n = 0;
// Jeder Lauf haengt neue Automaten ein; danach wieder freigeben.
const callText = B.callText, opened = [];
B.callText = (op, x) => { const y = callText(op, x); if (op === 500) opened.push(y); return y; };
const release = () => opened.splice(0).forEach((h) => callText(502, h));
const same = (what, a, b, input) => { n++; if (a.join('\n') === b.join('\n')) return; if (bad++ < 6) { const at = a.findIndex((x, i) => x !== b[i]); console.log(what, JSON.stringify(input).slice(0, 700), '\n  JS   ', a.slice(Math.max(0, at - 1), at + 3), '\n  Blood', b.slice(Math.max(0, at - 1), at + 3)); } };
function nodes(trace) {
  // Nur echte Aenderungen zaehlen: das Original setzt oft denselben Wert noch einmal.
  const all = {}, last = {}, note = (key, v) => { if (last[key] !== String(v)) { last[key] = String(v); trace.push(key + ' ' + v); } };
  const el = (id) => ({
    style: {}, clientWidth: 800, clientHeight: 600, children: [], _h: false, _t: '',
    get hidden() { return this._h; }, set hidden(v) { this._h = v; note(id + ' hidden', v); },
    get textContent() { return this._t; }, set textContent(v) { this._t = v; note(id + ' text', v); }, set innerHTML(v) { trace.push(id + ' html ' + v); },
    classList: { toggle(c, on) { note(id + ' ' + c, on); } }, setAttribute(k, v) { note(id + ' ' + k, v); },
    addEventListener(t, f) { this['on' + t] = f; }, appendChild() {}, querySelector: (s) => (all[s] ||= el(s)), getContext: () => new Proxy({}, { get: () => () => {}, set: () => true }),
  });
  return (id) => (all[id] ||= el(id));
}
const page = (id) => ({ id, strokes: Array.from({ length: r(3) }, () => ({ updatedAt: r(5) })), texts: r(3) ? [] : [{ x: 0, y: 0, html: 'ä' }], images: r(4) ? [] : [{ src: 'b' }], bg: pick([undefined, 'data:x']) });
async function control(file, plan) {
  const trace = [], $ = nodes(trace), pages = structuredClone(plan.pages), app = { page: plan.at }, on = {};
  const link = (name) => ({ addEventListener(t, f) { on[t] = f; }, send: (m) => trace.push(name + ' ' + m), postMessage: (m) => trace.push(name + ' ' + JSON.stringify(m)), close() { trace.push(name + ' zu'); } });
  const window = { isSecureContext: plan.secure, open: () => (plan.popup ? { focus() {}, close() { trace.push('fenster zu'); } } : null), BroadcastChannel: function () { return link('bc'); } };
  if (plan.api) window.PresentationRequest = class { getAvailability() { return Promise.resolve({ value: plan.display }); } start() { return plan.refuse ? Promise.reject(new Error('nein')) : Promise.resolve(link('conn')); } };
  const raf = [];
  const ctx = {
    window, console: { warn: (...a) => trace.push('warn ' + a.join(' ')) }, URL, setTimeout: () => 1, clearTimeout() {}, requestAnimationFrame: (f) => raf.push(f), cancelAnimationFrame() {}, FederDom: Dom, FederBlood: B,
    document: { getElementById: $, baseURI: 'https://t.invalid/' }, FederwerkPresentFlow: Flow, openBook: () => (plan.nobook ? null : { title: plan.title, paper: 'x', pages }), activePageId: () => app.page, activePaneIdx: () => 0,
    currentPage: () => pages.find((p) => p && p.id === app.page), pageDimsOf: () => ({ w: 500, h: 700 }), paneDims: () => ({ w: 10, h: 10 }), flowBoundaryFeedback: () => trace.push('rand'),
    activatePanePage(i, id) { app.page = id; trace.push('folge ' + id); window.FederwerkPresent.onPage(id); },
  };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), ctx);
  for (const [what, a, b] of plan.script) {
    trace.push('* ' + what);
    if (what === 'toggle') window.presentToggle();
    else if (what === 'stop') trace.push(String(window.presentStop()));
    else if (what === 'page') { if (pages[a]) { app.page = pages[a].id; window.FederwerkPresent.onPage(app.page); } }
    else if (what === 'canvas') window.FederwerkPresent.onCanvas();
    else if (what === 'draw') { const p = pages[a % (pages.length || 1)]; if (p) p.strokes.push({ updatedAt: b }); window.FederwerkPresent.onCanvas(); }
    else if (what === 'delete') { pages.splice(a, 1); if (!pages.some((p) => p.id === app.page) && pages[0]) app.page = pages[0].id; window.FederwerkPresent.onCanvas(); }
    else if (what === 'insert') { pages.splice(a, 0, structuredClone(b)); window.FederwerkPresent.onCanvas(); }
    else if (what === 'laser') { window.FederwerkPresent.onLaser(0, { x: a, y: 1 }); raf.splice(0).forEach((f) => f()); }
    else if (what === 'msg' && on.message) on.message({ data: a });
    else if (what === 'close' && on.close) on.close();
    if (b !== 'eilig') await tick();
  }
  await tick();
  return trace;
}
const message = () => pick([{ t: 'hello' }, { t: 'nav', dir: 1 }, { t: 'nav', dir: -1 }, { t: 'nav', dir: pick([0, 'x', '1', null]) }, { t: 'goto', n: pick([0, 1, 2, 99, -3, 1.7, '2', null, 'x']) }, { t: 'black', on: pick([true, false, 1]) }, { t: 'bye' }, { t: 'ack' }, null, 'kaputt{', 5, [], { t: 5 }]);
const ids = ['a', 'b', 'c', 'ä', 5, 'e'];
function screen(file, script) {
  const trace = [], $ = nodes(trace), on = {}, timers = [], link = {};
  const conn = { addEventListener(t, f) { link[t] = f; }, send: (m) => trace.push('-> ' + m) };
  const window = { innerWidth: 1000, innerHeight: 600, addEventListener() {}, close() { trace.push('zu'); } };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
    window, FederDom: Dom, FederBlood: B, setTimeout: (f) => timers.push(f), clearTimeout() {}, requestAnimationFrame: () => 1, cancelAnimationFrame() {},
    navigator: { presentation: { receiver: { connectionList: { then: (f) => f({ connections: [conn] }) } } } }, document: { readyState: 'complete', getElementById: $, addEventListener: (t, f) => { on[t] = f; }, createElement: () => nodes(trace)('neu'), documentElement: { requestFullscreen() { trace.push('voll'); } } },
    FederwerkPresentFlow: Flow, FederwerkInk: { drawStroke() {} }, GrimoireLaser: require(js + 'laser.js'), GrimoireSanitize: { sanitizeHtml: (h) => h },
  });
  for (const [what, a, b] of script) {
    trace.push('* ' + what);
    if (what === 'msg') link.message({ data: a });
    else if (what === 'key') on.keydown({ key: a, target: { tagName: b }, preventDefault: () => trace.push('verhindert') });
    else if (what === 'click') on.click({ clientX: a, target: { closest: (s) => s === b } });
    else if (what === 'button') $(a).onclick();
    else if (what === 'idle') timers.splice(0).slice(-1).forEach((f) => f());
  }
  return trace;
}
(async () => {
  for (let i = 0; i < 2500; i++) {
    const pages = ids.slice(0, r(6)).map(page), step = () => pick([['page', r(6)], ['page', r(6), 'eilig'], ['canvas'], ['draw', r(5), r(9)], ['delete', r(5)], ['insert', r(4), page('n' + r(3))], ['laser', r(9)], ['msg', message()], ['msg', message(), 'eilig'], ['msg', JSON.stringify(message())], ['msg', { t: 'nav', dir: pick([1, -1]) }], r(6) ? ['canvas'] : ['stop'], r(6) ? ['canvas'] : ['close'], r(6) ? ['canvas'] : ['toggle']]);
    const plan = { pages, at: pick(ids), title: pick(['T', '', undefined, 'Ü']), secure: r(12) > 0, api: r(2) > 0, display: r(4) > 0, refuse: r(10) === 0, popup: r(8) > 0, nobook: r(20) === 0, script: [['toggle'], ...Array.from({ length: 3 + r(14) }, step)] };
    same('Steuerung', await control(js + 'present.js', plan), await control(host + 'present.js', plan), plan);
    const script = Array.from({ length: 2 + r(14) }, () => pick([['msg', { t: 'deck', ids: ids.slice(0, r(6)), index: 0, title: pick(['x', '']) }], ['msg', { t: 'slide', k: pick([0, 2, 9, undefined]), strokes: [], texts: [{ html: 'x' }], images: [] }], ['msg', message()], ['msg', { t: 'black', on: pick([true, false]) }], ['key', pick(['ArrowRight', 'PageUp', ' ', 'Home', 'End', 'b', 'L', 'F', '.', 'x', 'Escape', 'ä']), pick(['BODY', 'BODY', 'INPUT', undefined])], ['click', pick([0, 249, 250, 900]), pick([null, null, '.text-box', '.present-bar'])], ['button', pick(['presentPrevBtn', 'presentNextBtn', 'presentBlackBtn', 'presentLaserBtn', 'presentFullBtn', 'presentExitBtn'])], ['idle']]));
    same('Schirm', screen(js + 'present-view.js', script), screen(host + 'present-view.js', script), script);
    release();
  }
  console.log(bad ? 'ABWEICHUNGEN ' + bad : 'identisch: ' + n + ' Ablaeufe');
  process.exit(bad ? 1 : 0);
})();
