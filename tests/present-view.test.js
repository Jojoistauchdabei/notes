'use strict';
// SPEC-38: Empfängerseite (present.html + js/present-view.js) – Verhalten.
// Statische Tests (tests/presentflow.test.js) prüfen die Verdrahtung, diese
// hier fahren die Seite wirklich: Schirm bekommt eine Folie, malt Tinte mit dem
// geteilten Renderer, blendet Texte und Bilder ein, passt die Seite ein und
// zeichnet den Laser. Mit einem kleinen Fake-DOM statt Browser – sonst wäre der
// Test von Timing und Sichtbarkeit des Tabs abhängig (Hintergrund-Tabs
// suspendieren rAF und dehnen Timer auf 1 s).
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const src = (f) => fs.readFileSync(path.join(root, f), 'utf8');

/* ------------------------------------------------------------- Fake-DOM */

function ctx2d(canvas) {
  const calls = [];
  const rec = (name) => (...a) => { calls.push(name); };
  return {
    calls,
    save: rec('save'), restore: rec('restore'),
    setTransform: (...a) => { calls.push('setTransform'); ctx2d.lastTransform = a; },
    clearRect: rec('clearRect'), beginPath: rec('beginPath'),
    moveTo: rec('moveTo'), lineTo: rec('lineTo'), quadraticCurveTo: rec('quadraticCurveTo'),
    arc: rec('arc'), fill: rec('fill'), stroke: rec('stroke'),
    setLineDash: rec('setLineDash'),
    getImageData: () => ({ data: new Uint8ClampedArray(4) }),
    _fillStyle: null, _strokeStyle: null, globalAlpha: 1, lineWidth: 1,
  };
}

function el(tag, attrs) {
  const e = {
    tagName: String(tag).toUpperCase(),
    className: (attrs && attrs.className) || '',
    id: (attrs && attrs.id) || '',
    hidden: !!(attrs && attrs.hidden),
    textContent: '',
    innerHTML: '',
    style: {},
    children: [],
    clientWidth: (attrs && attrs.clientWidth) || 1280,
    clientHeight: (attrs && attrs.clientHeight) || 800,
    listeners: {},
    classList: {
      _s: new Set(((attrs && attrs.className) || '').split(' ').filter(Boolean)),
      add(c) { this._s.add(c); }, remove(c) { this._s.delete(c); },
      contains(c) { return this._s.has(c); },
      toggle(c, force) { if (force === undefined) { if (this._s.has(c)) this._s.delete(c); else this._s.add(c); } else if (force) this._s.add(c); else this._s.delete(c); },
    },
    appendChild(c) { this.children.push(c); return c; },
    addEventListener(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); },
    removeEventListener() {},
    dispatch(ev, arg) { (this.listeners[ev] || []).forEach((f) => f(arg || { preventDefault() {}, target: e })); },
    closest(sel) { return sel === '.present-bar' && e.inBar ? e : null; },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: e.clientWidth, height: e.clientHeight }),
    getContext() { if (!e._ctx) e._ctx = ctx2d(e); return e._ctx; },
    querySelector(sel) {
      const m = /\[data-part="([^"]+)"\]/.exec(sel);
      if (!m) return null;
      return e._parts && e._parts[m[1]] ? e._parts[m[1]] : null;
    },
  };
  return e;
}

/* Baut die Empfängerseite so auf, wie present.html sie beschreibt. */
function bootReceiver(opts) {
  const o = opts || {};
  const byId = {};
  const make = (id, attrs) => { const e = el('div', Object.assign({ id }, attrs)); byId[id] = e; return e; };

  const rootEl = make('presentRoot', { className: 'present-root' });
  make('presentFit', {});
  const pageEl = make('presentPage', { className: 'stage present-page' });
  const bgEl = make('bg', { className: 'present-bg' });
  const drawEl = make('drawCanvas', { className: 'present-canvas' });
  const imgEl = make('imgLayer', { className: 'present-layer' });
  const textEl = make('textLayer', { className: 'present-layer' });
  const laserEl = make('presentLaser', {});
  pageEl._parts = { bgLayer: bgEl, drawCanvas: drawEl, imgLayer: imgEl, textLayer: textEl };

  make('presentBar', { hidden: true }).inBar = true;
  make('presentCount', {});
  make('presentTitle', {});
  const waitEl = make('presentWait', {});
  make('presentPrevBtn', {});
  make('presentNextBtn', {});
  make('presentBlackBtn', {});
  make('presentLaserBtn', {});
  make('presentFullBtn', {});
  make('presentExitBtn', {});

  /* Kanal: Der Empfänger legt beim Start selbst einen an. Alle erzeugten
   * Instanzen werden hier festgehalten, damit der Test Nachrichten von
   * "aussen" zustellen kann (so, wie es das Hauptfenster täte). */
  const created = [];
  const senders = [];
  const BC = function (name) {
    if (name !== 'federwerk-present') return null;
    const self = {
      name,
      listeners: [],
      closed: false,
      postMessage: (d) => { senders.push(d); queueMicrotask(() => self.listeners.slice().forEach((f) => f({ data: d }))); },
      addEventListener(ev, fn) { if (ev === 'message') self.listeners.push(fn); },
      close() { self.closed = true; },
    };
    created.push(self);
    return self;
  };

  const docListeners = {};
  const document = {
    readyState: 'complete',
    fullscreenElement: null,
    documentElement: { requestFullscreen() { document.fullscreenElement = {}; } },
    createElement: (t) => el(t),
    addEventListener: (ev, fn) => { (docListeners[ev] = docListeners[ev] || []).push(fn); },
    getElementById: (id) => byId[id] || null,
    querySelector: () => null,
  };

  const timers = [];
  const winListeners = {};
  const sandbox = {
    console, JSON, URL, isFinite, Math, Date, document,
    navigator: { presentation: undefined },
    BroadcastChannel: BC,
    requestAnimationFrame: (fn) => { fn(); return 0; },
    cancelAnimationFrame: () => {},
    // Timer werden aufgezeichnet statt ausgefuehrt: so laesst sich der
    // Verblass- und der Leisten-Timer gezielt feuern.
    setTimeout: (fn, ms) => { const id = { fn, ms, cancelled: false, fired: false }; timers.push(id); return id; },
    clearTimeout: (id) => { if (id) id.cancelled = true; },
    innerWidth: 1280,
    innerHeight: 800,
    devicePixelRatio: 1,
    screen: null,
    location: { protocol: 'https:', href: 'https://notes.example/present.html' },
    addEventListener: (ev, fn) => { (winListeners[ev] = winListeners[ev] || []).push(fn); },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);

  vm.runInContext(src('js/presentflow.js'), sandbox, { filename: 'presentflow.js' });
  vm.runInContext(src('js/inkdraw.js'), sandbox, { filename: 'inkdraw.js' });
  vm.runInContext(src('js/laser.js'), sandbox, { filename: 'laser.js' });
  vm.runInContext(src('js/present-view.js'), sandbox, { filename: 'present-view.js' });

  const fire = (pending) => {
    const todo = timers.filter((t) => !t.cancelled && !t.fired && (!pending || t.ms >= pending));
    todo.forEach((t) => { t.fired = true; t.fn(); });
    return todo.length;
  };

  return {
    sandbox, byId, pageEl, bgEl, drawEl, imgEl, textEl, laserEl, waitEl,
    timers, docListeners, winListeners, document, created, senders,
    /* Nachricht, als käme sie vom Hauptfenster. */
    feed: (msg) => created.forEach((c) => c.listeners.slice().forEach((f) => f({ data: msg }))),
    fire,
    key: (k, tag) => (docListeners.keydown || []).forEach((f) => f({ key: k, target: { tagName: tag || 'BODY' }, preventDefault() {} })),
  };
}

const slideOf = (over) => Object.assign({
  t: 'slide', k: 0, n: 2, total: 2, title: 'Buch', w: 1000, h: 1414,
  paper: ['stage', 'lined'], bg: null, strokes: [], texts: [], images: [],
}, over);

describe('SPEC-38 Empfänger: Folie', () => {
  it('zeichnet Tinte mit dem geteilten Renderer (FederwerkInk)', () => {
    const w = bootReceiver();
    const stroke = { id: 's', tool: 'pen', color: '#2a1a0e', size: 4, points: [{ x: 100, y: 200, p: 0.8 }, { x: 300, y: 400, p: 0.9 }] };
    // Der Renderer wird ueber drawCanvas' Kontext gezogen.
    w.feed({ t: 'deck', ids: ['a', 'b'], count: 2, start: 0, title: 'Buch', index: 0 });
    w.feed(slideOf({ strokes: [stroke] }));
    assert.equal(w.drawEl.getContext('2d').calls.filter((c) => c === 'stroke' || c === 'fill').length > 0, true,
      'mindestens ein Zeichenbefehl');
    assert.equal(typeof w.sandbox.FederwerkInk.drawStroke, 'function', 'Renderer geladen');
  });

  it('setzt die Papier-Klassen des Dokuments und blendet den Wartetext aus', () => {
    const w = bootReceiver();
    w.feed({ t: 'deck', ids: ['a'], count: 1, start: 0, title: 'Buch', index: 0 });
    w.feed(slideOf({ paper: ['stage', 'grid'] }));
    // render() setzt className als String (nicht ueber classList).
    assert.match(w.pageEl.className, /(^|\s)stage(\s|$)/, 'Papier-Klasse bleibt');
    assert.match(w.pageEl.className, /(^|\s)grid(\s|$)/, 'Vorlagen-Klasse gesetzt');
    assert.match(w.pageEl.className, /present-page/, 'Praesentationsklasse bleibt');
    assert.equal(w.waitEl.hidden, true);
    assert.equal(w.byId.presentCount.textContent, '1 / 1');
    assert.equal(w.byId.presentTitle.textContent, 'Buch');
  });

  it('Textfelder: Position in Prozent, HTML wie geliefert', () => {
    const w = bootReceiver();
    w.feed(slideOf({ texts: [{ id: 't', x: 0.25, y: 0.4, html: '<h2>Titel</h2>', fontSize: 22, color: '#a33', align: 'center' }] }));
    const box = w.textEl.children[0];
    assert.ok(box, 'Textbox angelegt');
    assert.equal(box.className, 'text-box');
    assert.equal(box.style.left, '25%');
    assert.equal(box.style.top, '40%');
    assert.equal(box.style.fontSize, '22px');
    assert.equal(box.style.color, '#a33');
    assert.equal(box.style.textAlign, 'center');
    assert.equal(box.innerHTML, '<h2>Titel</h2>');
  });

  it('Bilder: Position, Breite und Quelle', () => {
    const w = bootReceiver();
    w.feed(slideOf({ images: [{ x: 0.1, y: 0.2, w: 0.4, src: 'data:image/png;base64,AAA' }] }));
    const item = w.imgEl.children[0];
    assert.ok(item);
    assert.equal(item.style.left, '10%');
    assert.equal(item.style.width, '40%');
    assert.equal(item.children[0].src, 'data:image/png;base64,AAA');
  });

  it('müll von der Leitung bringt die Seite nicht um (safeDims)', () => {
    const w = bootReceiver();
    w.feed(slideOf({ w: 1, h: 1, strokes: [{ tool: 'pen', color: '#000', size: 2, points: [] }] }));
    assert.equal(w.waitEl.hidden, true);
    assert.ok(w.pageEl.style.width && Number.parseInt(w.pageEl.style.width, 10) > 1, 'Fallback-Größe');
  });
});

describe('SPEC-38 Empfänger: Einpassen', () => {
  it('die Seite passt vollständig in den Schirm, Seitenverhältnis gewahrt', () => {
    const w = bootReceiver();
    w.feed(slideOf({ w: 1000, h: 1414 }));
    const b = w.pageEl.style;
    assert.equal(b.width, '531px', 'contain in 1280x800 mit 24px Rand');
    assert.equal(b.height, '752px');
  });

  it('Querformat: Breite passt, nichts ragt heraus', () => {
    const w = bootReceiver();
    w.feed(slideOf({ w: 1414, h: 1000 }));
    const wd = Number.parseInt(w.pageEl.style.width, 10);
    const ht = Number.parseInt(w.pageEl.style.height, 10);
    assert.ok(wd <= 1280 && ht <= 800, 'beide Achsen passen');
    assert.ok(Math.abs(wd / ht - 1.414) < 0.01, 'Seitenverhältnis');
  });

  it('der Canvas rechnet in Seitenkoordinaten, nicht in Bildschirmpixeln', () => {
    const w = bootReceiver();
    w.feed(slideOf({ w: 1000, h: 1414 }));
    // sizeCanvas setzt die Skalierung Seite -> Backing.
    const calls = w.drawEl.getContext('2d').calls;
    assert.ok(calls.includes('setTransform'), 'Transform gesetzt');
    assert.ok(w.drawEl.width >= 1000, 'Backing mindestens Seitenbreite');
  });
});

describe('SPEC-38 Empfänger: Laser', () => {
  const laserOn = (w) => w.byId.presentLaserBtn.dispatch('click');

  it('ohne Einschalten zeichnet der Schirm keinen Laser', () => {
    const w = bootReceiver();
    w.feed(slideOf({}));
    w.timers.forEach((t) => { if (!t.cancelled) t.fn(); });
    const before = w.laserEl.getContext('2d').calls.length;
    w.feed({ t: 'laser', nx: 0.5, ny: 0.5 });
    const after = w.laserEl.getContext('2d').calls.length;
    assert.equal(after, before, 'kein Zeichenbefehl, solange der Laser aus ist');
  });

  it('eingeschaltet zeichnet der Laser-Punkt sofort – ohne auf einen Frame zu warten', () => {
    // rAF wird in Hintergrund-Fenstern suspendiert und Timer dort auf 1 s
    // gedehnt; die Verblasszeit ist nur 700 ms. Deshalb muss der Punkt im
    // selben Ereignis erscheinen.
    const w = bootReceiver();
    w.feed(slideOf({}));
    laserOn(w);
    assert.ok(w.byId.presentLaserBtn.classList.contains('picked'), 'Laser aktiv');
    const ctx = w.laserEl.getContext('2d');
    ctx.calls.length = 0;
    w.feed({ t: 'laser', nx: 0.5, ny: 0.5 });
    assert.ok(ctx.calls.includes('arc'), 'Punkt gezeichnet');
    assert.ok(ctx.calls.includes('fill'), 'Punkt gefuellt');
    assert.ok(ctx.calls.includes('stroke') === false, 'ein Punkt -> keine Linie');
  });

  it('zwei Positionen ergeben einen Strich', () => {
    const w = bootReceiver();
    w.feed(slideOf({}));
    laserOn(w);
    const ctx = w.laserEl.getContext('2d');
    ctx.calls.length = 0;
    w.feed({ t: 'laser', nx: 0.3, ny: 0.4 });
    w.feed({ t: 'laser', nx: 0.6, ny: 0.45 });
    assert.ok(ctx.calls.includes('stroke'), 'Trail gezeichnet');
  });

  it('Punkte werden in Seitenkoordinaten umgerechnet (Schirm unbekannter Groesse)', () => {
    const w = bootReceiver();
    w.feed(slideOf({ w: 1000, h: 1414 }));
    laserOn(w);
    const ctx = w.laserEl.getContext('2d');
    ctx.calls.length = 0;
    ctx.arc = (...a) => { ctx.calls.push('arc'); ctx.lastArc = a; };
    w.feed({ t: 'laser', nx: 0.5, ny: 0.5 });
    assert.deepEqual(ctx.lastArc.slice(0, 2), [500, 707], 'Mitte der Seite');
  });

  it('Wird der Laser ausgeschaltet, hält der Timer an', () => {
    const w = bootReceiver();
    w.feed(slideOf({}));
    laserOn(w);
    w.feed({ t: 'laser', nx: 0.5, ny: 0.5 });
    const laufend = w.timers.filter((t) => !t.cancelled).length;
    assert.ok(laufend > 0, 'Verblass-Timer laeuft');
    laserOn(w);
    const ctx = w.laserEl.getContext('2d');
    ctx.calls.length = 0;
    w.feed({ t: 'laser', nx: 0.5, ny: 0.5 });
    assert.equal(ctx.calls.length, 0, 'ausgeschaltet: nichts gezeichnet');
  });
});

describe('SPEC-38 Empfänger: Navigation', () => {
  it('←/→ melden nav an das Hauptfenster statt selbst zu blättern', () => {
    const w = bootReceiver();
    // Ohne Deck blättert der Schirm nicht: er kennt die Seiten nicht und
    // erfindet auch keine – das Hauptfenster entscheidet.
    w.key('ArrowRight');
    assert.equal(w.senders.filter((m) => m.t === 'nav').length, 0, 'ohne Deck keine Navigation');

    w.feed({ t: 'deck', ids: ['a', 'b'], count: 2, start: 0, title: 'x', index: 0 });
    w.key('ArrowRight');
    w.key('ArrowLeft');
    w.key('PageDown');
    const navs = w.senders.filter((m) => m.t === 'nav');
    assert.equal(navs.length, 3);
    assert.equal(navs[0].dir, 1);
    assert.equal(navs[1].dir, -1);
  });

  it('Pos1/Ende melden goto mit dem Index', () => {
    const w = bootReceiver();
    w.feed({ t: 'deck', ids: ['a', 'b', 'c'], count: 3, start: 0, title: 'x', index: 0 });
    const key = (k) => (w.docListeners.keydown || []).forEach((f) => f({ key: k, target: { tagName: 'BODY' }, preventDefault() {} }));
    key('End');
    key('Home');
    const gotos = w.senders.filter((m) => m.t === 'goto');
    assert.equal(gotos[0].n, 2, 'letzte Seite');
    assert.equal(gotos[1].n, 0, 'erste Seite');
  });

  it('B blendet schwarz ein und meldet es', () => {
    const w = bootReceiver();
    (w.docListeners.keydown || []).forEach((f) => f({ key: 'b', target: { tagName: 'BODY' }, preventDefault() {} }));
    assert.ok(w.byId.presentRoot.classList.contains('present-black'), 'Seite ausgeblendet');
    const blacks = w.senders.filter((m) => m.t === 'black');
    assert.ok(blacks.length && blacks[blacks.length - 1].on === true);
  });

  it('F fordert Vollbild an', () => {
    const w = bootReceiver();
    (w.docListeners.keydown || []).forEach((f) => f({ key: 'f', target: { tagName: 'BODY' }, preventDefault() {} }));
    assert.ok(w.document.fullscreenElement, 'requestFullscreen gerufen');
  });

  it('in Eingabefeldern wird nicht geblättert', () => {
    const w = bootReceiver();
    (w.docListeners.keydown || []).forEach((f) => f({ key: 'ArrowRight', target: { tagName: 'INPUT' }, preventDefault() {} }));
    assert.equal(w.senders.filter((m) => m.t === 'nav').length, 0);
  });

  it('die Leiste blendet sich nach Ruhe selbst aus', () => {
    const w = bootReceiver();
    w.feed({ t: 'deck', ids: ['a'], count: 1, start: 0, title: 'x', index: 0 });
    w.feed(slideOf({}));
    assert.equal(w.byId.presentBar.hidden, false, 'sichtbar, solange es etwas zu zeigen gibt');
    // Alle aufgezeichneten Timer feuern, bis die Leiste verschwunden ist.
    let guard = 0;
    while (w.byId.presentBar.hidden === false && guard++ < 12) {
      if (w.fire() === 0) break;
    }
    assert.equal(w.byId.presentBar.hidden, true, 'ausgeblendet');
  });
});
