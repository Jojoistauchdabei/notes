'use strict';
// SPEC-38: Protokoll zwischen Hauptfenster (js/present.js) und Schirm.
// Fährt den Controller in einer vm-Welt mit gestubbten App-Funktionen und einem
// BroadcastChannel-Paar – also ohne Browser. Deckt den ganzen Weg ab, den ein
// Klick in der Werkzeugleiste auslöst: Start -> Deck -> Folie -> Blättern ->
// Laser -> Schwarzbild -> Ende. Zusätzlich die Fälle, die im echten Betrieb
// stillschweigend kaputtgehen: veraltetes Deck, wiederholtes Senden, Race beim
// Blättern, Abbruch im Bildschirmdialog.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const src = (f) => fs.readFileSync(path.join(root, f), 'utf8');

/* Zwei BroadcastChannel-Enden, die sich Nachrichten wirklich zustellen – mit der
 * asynchronen Zustellung über die Microtask-Queue, wie im Browser.
 * `postMessage` auf einem Ende trifft die Listener des *anderen* Endes. */
function channelPair(name) {
  const ends = {
    a: { listeners: [], posted: [], closed: false },
    b: { listeners: [], posted: [], closed: false },
  };
  const deliver = (to, data) => {
    if (to.closed) return;
    for (const fn of to.listeners.slice()) fn({ data });
  };
  const make = (selfName, peerName) => ({
    postMessage: (d) => {
      const self = ends[selfName];
      if (self.closed) return;
      self.posted.push(d);
      queueMicrotask(() => deliver(ends[peerName], d));
    },
    addEventListener: (ev, fn) => { if (ev === 'message') ends[selfName].listeners.push(fn); },
    close: () => { ends[selfName].closed = true; },
  });
  return { a: make('a', 'b'), b: make('b', 'a'), ends };
}

function makePage(id, extra) {
  return Object.assign({ id, strokes: [], texts: [], images: [], bg: null }, extra || {});
}

/* Eine App-Welt, in der js/present.js läuft.
 *
 * Orientierung: der Controller (Hauptfenster) bekommt das Ende `b`. Was er
 * sendet, wird auf Ende `a` zugestellt – dort hängt der Schirm. `received`
 * sammelt ein, was der Schirm bekommen hätte; `fromSchirm()` tut so, als
 * hätte der Schirm gesendet. */
function boot(opts) {
  const o = opts || {};
  const pages = o.pages || [makePage('a'), makePage('b'), makePage('c')];
  const book = { id: 'book1', title: 'Mein Buch', paper: 'grid', pages };
  const received = [];
  const pair = channelPair('federwerk-present');
  pair.a.addEventListener('message', (ev) => received.push(ev.data));

  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    URL,
    JSON,
    isSecureContext: o.secure !== false,
    location: { protocol: 'https:', hostname: 'notes.example', href: 'https://notes.example/index.html' },
    document: {
      baseURI: 'https://notes.example/index.html',
      getElementById: (id) => {
        if (id === 'presentChip') return { hidden: true, textContent: '', classList: { toggle() {} } };
        if (id === 'presentBtn') return { setAttribute() {}, classList: { toggle() {} } };
        return null;
      },
    },
    // Fenster-Fallback erzwingen (Safari-Pfad): kein PresentationRequest.
    PresentationRequest: undefined,
    BroadcastChannel: function (name) { return name === 'federwerk-present' ? pair.b : null; },
    open: () => ({ focus() {}, close() { o.popupClosed = true; } }),
    requestAnimationFrame: (fn) => { fn(); return 0; },
    cancelAnimationFrame: () => {},
    // --- App-Globals, die js/app.js als Funktionsdeklarationen bereitstellt ---
    openBook: () => book,
    activePageId: () => pages[o.current || 0].id,
    currentPage: () => pages[o.current || 0],
    activePaneIdx: () => 0,
    pageDimsOf: (p) => (p && p.size) || { w: 1000, h: 1414 },
    paneDims: () => ({ w: 1000, h: 1414 }),
    activatePanePage: (_i, pageId) => { o.activated = (o.activated || []).concat(pageId); return true; },
    flowBoundaryFeedback: () => { o.edge = (o.edge || 0) + 1; },
    FederwerkPaper: { cssClasses: (id) => ['stage', id === 'grid' ? 'grid' : 'lined'] },
    GrimoireStore: { dataUrl: async (ref) => (ref === 'blob:missing' ? null : 'data:image/png;base64,' + String(ref).slice(5)) },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);

  vm.runInContext(src('js/presentflow.js'), sandbox, { filename: 'presentflow.js' });
  vm.runInContext(src('js/present.js'), sandbox, { filename: 'present.js' });

  return { sandbox, book, pages, received, opts: o, P: sandbox.FederwerkPresent,
    fromSchirm: (m) => pair.a.postMessage(m) };
}

const tick = () => new Promise((r) => setTimeout(r, 0));
/* Mehrere Runden: buildSlide() verkettet Promise-Stufen (Bilder -> dataURL). */
const settle = async () => { for (let i = 0; i < 8; i++) await tick(); };

const last = (arr, t) => [...arr].reverse().find((m) => m.t === t);

describe('SPEC-38 Protokoll: Start', () => {
  it('Start schickt Deck und aktuelle Seite an den Schirm', async () => {
    const w = makePage('a', { strokes: [{ id: 's', tool: 'pen', color: '#000', size: 3, points: [{ x: 1, y: 2, p: 0.5 }] }] });
    const t = boot({ pages: [w, makePage('b')] });
    assert.equal(t.P.supported(), true, 'Fenster-Fallback ist verfügbar');
    await t.P.start();
    await tick();

    const deck = last(t.received, 'deck');
    assert.ok(deck, 'Deck ankommt');
    // Array.from: die Folie entsteht in der vm-Welt, ihr Array-Prototyp ist
    // ein anderer als im Test – deepEqual würde an der Referenz scheitern.
    assert.deepEqual(Array.from(deck.ids), ['a', 'b']);
    assert.equal(deck.count, 2);
    assert.equal(deck.title, 'Mein Buch');

    const slide = last(t.received, 'slide');
    assert.ok(slide, 'Folie ankommt');
    assert.equal(slide.k, 0);
    assert.equal(slide.w, 1000);
    assert.equal(slide.h, 1414);
    assert.equal(slide.strokes.length, 1, 'Tinte ist dabei');
    assert.deepEqual(Array.from(slide.paper), ['stage', 'grid'], 'Papier-Klassen des Dokuments');
    assert.equal(t.P.isActive(), true);
  });

  it('Deck und Folie gehen raus, BEVOR der Schirm sich meldet (kein Race auf hello)', async () => {
    // Hätte js/present.js nur auf das `hello` des Schirms gewartet, bliebe der
    // Bildschirm schwarz, wenn dieses einmal verlorengeht.
    const t = boot({ pages: [makePage('a'), makePage('b')] });
    await t.P.start();
    await settle();
    assert.ok(t.received.some((m) => m.t === 'deck'), 'Deck ohne Zutun gesendet');
    assert.ok(t.received.some((m) => m.t === 'slide'), 'Folie ohne Zutun gesendet');
  });

  it('die Show startet bei der gerade gelesenen Seite, nicht vorne', async () => {
    const t = boot({ pages: [makePage('a'), makePage('b'), makePage('c')] });
    t.opts.current = 1;
    await t.P.start();
    await tick();
    assert.equal(last(t.received, 'deck').index, 1);
    assert.equal(last(t.received, 'slide').k, 1);
  });

  it('die nächste Seite wird vorgecacht, aber nicht angezeigt', async () => {
    const t = boot({ pages: [makePage('a'), makePage('b'), makePage('c')] });
    await t.P.start();
    await tick();
    const pre = last(t.received, 'prefetch');
    assert.ok(pre, 'Prefetch läuft');
    assert.equal(pre.slide.k, 1, 'die NÄCHSTE Seite');
    assert.ok(last(t.received, 'slide').k === 0, 'angezeigt bleibt die aktuelle');
  });

  it('ohne Dokument startet nichts, und der Zustand bleibt sauber', async () => {
    const t = boot({ pages: [] });
    assert.equal(await t.P.start(), false);
    assert.equal(t.P.isActive(), false);
  });
});

describe('SPEC-38 Protokoll: Blättern', () => {
  it('ein Seitenwechsel im Hauptfenster schiebt die Show mit', async () => {
    const t = boot({ pages: [makePage('a'), makePage('b'), makePage('c')] });
    await t.P.start();
    await tick();
    // Das ist der Haken aus app.js, den activatePanePage (Scrollen/Blättern)
    // und setActivePageId (Programm/Undo) aufrufen.
    t.P.onPage('c');
    await tick();
    assert.equal(t.P.currentIndex(), 2);
    assert.equal(last(t.received, 'slide').k, 2, 'Schirm zeigt Seite 3');
  });

  it('ein Content-Update ohne Seitenwechsel ersetzt nur die Folie', async () => {
    const t = boot({ pages: [makePage('a'), makePage('b')] });
    await t.P.start();
    await tick();
    t.P.onCanvas();
    await tick();
    assert.equal(t.received.filter((m) => m.t === 'slide').length, 1, 'unveränderte Seite wird nicht neu gesendet');

    t.pages[0].strokes.push({ id: 'neu', tool: 'pen', color: '#000', size: 2, updatedAt: 9, points: [{ x: 3, y: 4 }] });
    t.P.onCanvas();
    await tick();
    const slides = t.received.filter((m) => m.t === 'slide');
    assert.equal(slides.length, 2, 'echte Änderung wird gesendet');
    assert.equal(slides[1].strokes.length, 1);
  });

  it('Blättern vom Schirm her bewegt Hauptfenster und Schirm gemeinsam', async () => {
    const t = boot({ pages: [makePage('a'), makePage('b'), makePage('c')] });
    await t.P.start();
    await tick();
    t.P.onPage('b');
    await tick();
    t.received.length = 0;
    // Der Schirm schickt {t:'nav', dir:1}.
    t.fromSchirm({ t: 'nav', dir: 1 });
    await tick();
    assert.equal(t.P.currentIndex(), 2);
    assert.deepEqual(t.opts.activated, ['c'], 'Hauptfenster folgt dem Schirm');
    assert.equal(last(t.received, 'slide').k, 2);
  });

  it('am Rand bricht es ab und meldet es der Statuszeile – kein Rundlauf', async () => {
    const t = boot({ pages: [makePage('a'), makePage('b')] });
    await t.P.start();
    await tick();
    t.P.onPage('b');
    await tick();
    t.P.onPage('b');
    await tick();
    t.received.length = 0;
    t.fromSchirm({ t: 'nav', dir: 1 });
    await tick();
    assert.equal(t.P.currentIndex(), 1, 'bleibt auf der letzten Seite');
    assert.ok(!t.received.some((m) => m.t === 'slide'), 'nichts wird neu gesendet');
    assert.equal(t.opts.edge, 1, 'Rand-Rückmeldung in der Statuszeile');
  });

  it('Direktsprung vom Schirm (Pos1/Ende)', async () => {
    const t = boot({ pages: [makePage('a'), makePage('b'), makePage('c'), makePage('d')] });
    await t.P.start();
    await tick();
    t.fromSchirm({ t: 'goto', n: 3 });
    await tick();
    assert.equal(t.P.currentIndex(), 3);
    t.fromSchirm({ t: 'goto', n: 99 });
    await tick();
    assert.equal(t.P.currentIndex(), 3, 'ausserhalb wird geklemmt, nicht abgestuerzt');
  });
});

describe('SPEC-38 Protokoll: Randfälle', () => {
  it('Seitenliste ändert sich während der Show -> Deck wird neu gebaut', async () => {
    // Sonst bliebe deck.ids stehen und eine frisch importierte Seite käme auf
    // dem Schirm nie an – der Nutzer stünde vor einem schwarzen Bildschirm.
    const t = boot({ pages: [makePage('a'), makePage('b')] });
    await t.P.start();
    await tick();
    t.P.onPage('b');
    await tick();

    // So meldet die App eine Seitenlisten-Änderung: touchBook() in js/app.js.
    t.pages.splice(1, 0, makePage('neu'));
    t.P.syncDeck();
    await settle();

    assert.deepEqual(Array.from(last(t.received, 'deck').ids), ['a', 'neu', 'b'], 'Deck kennt die neue Seite');
    assert.equal(t.P.currentIndex(), 2, 'Position bleibt auf derselben Seite');
    assert.equal(last(t.received, 'slide').k, 2);
  });

  it('eine gelöschte Seite entriegt die Show nicht (sauberer Rand)', async () => {
    const t = boot({ pages: [makePage('a'), makePage('b')] });
    await t.P.start();
    await tick();
    t.P.onPage('b');
    await tick();
    t.pages.splice(1, 1);    // letzte Seite gelöscht
    t.P.syncDeck();
    await settle();
    assert.equal(t.P.currentIndex(), 0, 'fällt auf eine gültige Seite zurück');
    const deck = last(t.received, 'deck');
    assert.equal(deck.count, 1);
  });

  it('Race: weiterblättern, während die Folie noch aufgelöst wird', async () => {
    // buildSlide() ist asynchron (Bilder werden zu dataURLs aufgelöst). Wer in
    // der Zwischenzeit weiterblättert, darf die alte Folie nicht mehr sehen.
    const t = boot({ pages: [makePage('a'), makePage('b'), makePage('c')] });
    await t.P.start();
    await tick();
    t.received.length = 0;
    t.P.onPage('b');
    t.P.onPage('c');     // sofort weiter, noch bevor 'b' fertig war
    await tick();
    const slides = t.received.filter((m) => m.t === 'slide');
    assert.ok(slides.length >= 1);
    assert.equal(slides[slides.length - 1].k, 2, 'die zuletzt gesendete Folie ist die aktuelle');
    assert.ok(!slides.some((m) => m.k === 0), 'keine überholte Folie mehr im Umlauf');
  });

  it('Laser wird normiert gesendet – Pixelkoordinaten taugen auf dem Schirm nichts', async () => {
    const t = boot({ pages: [makePage('a')] });
    await t.P.start();
    await tick();
    t.received.length = 0;
    t.P.onLaser(0, { x: 500, y: 707 });   // Mitte einer 1000×1414-Seite
    await tick();
    const m = last(t.received, 'laser');
    assert.ok(m, 'Laser kommt an');
    assert.ok(Math.abs(m.nx - 0.5) < 0.001, 'nx normiert');
    assert.ok(Math.abs(m.ny - 0.5) < 0.001, 'ny normiert');
  });

  it('Schwarzbild wird durchgereicht und lässt sich vom Schirm schalten', async () => {
    const t = boot({ pages: [makePage('a')] });
    await t.P.start();
    await tick();
    t.received.length = 0;
    t.fromSchirm({ t: 'black', on: true });
    await tick();
    assert.equal(last(t.received, 'black').on, true, 'wird bestätigt');
    t.P.setBlack(false);
    await tick();
    assert.equal(last(t.received, 'black').on, false);
  });

  it('Bilder und Hintergründe kommen als dataURL, nicht als blob:-Ref', async () => {
    // blob:-URLs sind an das erzeugende Dokument gebunden – im Schirmfenster
    // wären sie tot. Genau daran scheitert ein naiv gebauter Cast.
    const t = boot({
      pages: [makePage('a', {
        bg: 'blob:bg1',
        images: [{ id: 'i1', x: 0.1, y: 0.2, w: 0.4, src: 'blob:img1' }],
      })],
    });
    await t.P.start();
    await tick();
    const slide = last(t.received, 'slide');
    assert.match(slide.bg, /^data:image\//);
    assert.match(slide.images[0].src, /^data:image\//);
    assert.equal(slide.images[0].x, 0.1);
    assert.equal(slide.images[0].w, 0.4);
  });

  it('ein kaputtes Bild blockiert die Folie nicht', async () => {
    const t = boot({ pages: [makePage('a', { bg: 'blob:missing', images: [{ id: 'i', x: 0, y: 0, w: 0.3, src: 'blob:missing' }] })] });
    await t.P.start();
    await tick();
    const slide = last(t.received, 'slide');
    assert.equal(slide.bg, null, 'kein Hintergrund statt kaputtem');
    assert.equal(slide.images[0].src, null);
  });

  it('Textfelder werden vor dem Senden sanitized', async () => {
    const t = boot({
      pages: [makePage('a', { texts: [{ id: 't', x: 0.1, y: 0.1, html: '<h2>ok</h2><script>alert(1)</script>' }] })],
    });
    let sanitizeCalls = 0;
    t.sandbox.GrimoireSanitize = {
      sanitizeHtml: (h) => { sanitizeCalls++; return String(h).replace(/<script>[\s\S]*?<\/script>/g, ''); },
    };
    await t.P.start();
    await tick();
    const slide = last(t.received, 'slide');
    assert.equal(sanitizeCalls, 1);
    assert.ok(!slide.texts[0].html.includes('<script>'), 'kein Script im Textfeld');
  });
});

describe('SPEC-38 Protokoll: Ende', () => {
  it('Ende meldet bye, schließt Fenster und räumt auf', async () => {
    const t = boot({ pages: [makePage('a'), makePage('b')] });
    await t.P.start();
    await tick();
    t.received.length = 0;
    assert.equal(t.P.stop(), true);
    await tick();
    assert.ok(t.received.some((m) => m.t === 'bye'), 'bye geht raus');
    assert.equal(t.opts.popupClosed, true, 'Popup wird geschlossen');
    assert.equal(t.P.isActive(), false);
    // Danach darf nichts mehr fliegen.
    t.received.length = 0;
    t.P.onPage('b');
    t.P.onCanvas();
    t.P.onLaser(0, { x: 1, y: 1 });
    await tick();
    assert.equal(t.received.length, 0);
  });

  it('bricht der Empfänger ab, ist die Show auch vorbei', async () => {
    const t = boot({ pages: [makePage('a')] });
    await t.P.start();
    await tick();
    t.fromSchirm({ t: 'bye' });
    await tick();
    assert.equal(t.P.isActive(), false);
  });

  it('toggle() schaltet um und meldet, wenn es nicht geht', async () => {
    const t = boot({ pages: [makePage('a')] });
    t.P.toggle();
    await tick();
    assert.equal(t.P.isActive(), true);
    t.P.toggle();
    await tick();
    assert.equal(t.P.isActive(), false);

    const nix = boot({ pages: [makePage('a')], secure: false });
    nix.P.toggle();
    await tick();
    assert.equal(nix.P.isActive(), false, 'ohne sicheren Kontext läuft keine Show');
  });

  it('unsicherer Kontext: Presentation API UND Fenster fallen aus', async () => {
    const t = boot({ pages: [makePage('a')], secure: false });
    assert.equal(t.P.supported(), false);
    assert.equal(await t.P.start(), false);
  });
});
