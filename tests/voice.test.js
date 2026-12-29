const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const V = require('../js/voice.js');
const Store = require('../js/store.js');
const { collectRefs, isDataUrl, _setForceMemBlobs, _reset } = Store._internals;
const Format = require('../js/format-doc.js');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const root = (f) => path.join(__dirname, '..', f);

const AUDIO_WAV = 'data:audio/webm;base64,' + Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3]).toString('base64');

// Strich-Helfer: Punkte als Strecke, damit bboxOf/point-Slicing greifen.
function stroke(id, pts, extra) {
  return Object.assign({
    id: id, tool: 'pen', color: '#2a1a0e', size: 3,
    points: pts.map(([x, y]) => ({ x, y, p: 0.5 })),
  }, extra || {});
}
// Seite mit drei zeitgestempelten und einem Basis-Strich.
function pageWithTake() {
  const page = {
    id: 'p1', strokes: [], texts: [], images: [], bg: null,
    audio: {
      v: 1, id: 'takeA', src: AUDIO_WAV, mime: 'audio/webm', dur: 10000,
      startedAt: 1700000000000, stt: 'webspeech', lang: 'de-DE',
      segments: [
        { from: 0, to: 2000, text: 'Erstens das Wichtigste.' },
        { from: 2000, to: 5200, text: 'Dann der Rest.' },
      ],
      peak: [0.1, 0.5, 0.9, 0.2], marks: 3,
    },
  };
  page.strokes = [
    V.stamp(stroke('a', [[10, 10], [30, 30]]), 'takeA', 500),
    V.stamp(stroke('b', [[40, 40], [60, 60]]), 'takeA', 2000),
    stroke('base', [[5, 100], [15, 100]]),
    V.stamp(stroke('c', [[70, 70], [90, 90]]), 'takeA', 4000),
  ];
  return page;
}

describe('voice/take', () => {
  it('makeTake liefert die dokumentierte Form', () => {
    const t = V.makeTake({ id: 'takeB', now: 1234, mime: 'audio/webm' });
    assert.equal(t.v, V.VERSION);
    assert.equal(t.id, 'takeB');
    assert.equal(t.startedAt, 1234);
    assert.equal(t.dur, 0);
    assert.deepEqual(t.segments, []);
    assert.deepEqual(t.peak, []);
    assert.equal(t.stt, null);
  });
  it('makeTake erzeugt ohne seed eindeutige IDs', () => {
    const a = V.makeTake({ now: 1 }), b = V.makeTake({ now: 1 });
    assert.notEqual(a.id, b.id);
    assert.ok(a.id.startsWith('t'));
  });
  it('hasAudio braucht src, nicht nur das Objekt', () => {
    assert.equal(V.hasAudio(pageWithTake()), true);
    assert.equal(V.hasAudio({ id: 'p', audio: { id: 'x' } }), false);
    assert.equal(V.hasAudio({ id: 'p' }), false);
    assert.equal(V.hasAudio(null), false);
  });
  it('takeOf prüft die Form, nicht nur die Existenz', () => {
    assert.equal(V.takeOf({ audio: { id: 'x' } }).id, 'x');
    assert.equal(V.takeOf({ audio: {} }), null);
    assert.equal(V.takeOf({ audio: 7 }), null);
  });
});

describe('voice/marken', () => {
  it('stamp setzt rec + recT, negative Werte werden geklemmt', () => {
    const s = stroke('x', [[0, 0], [1, 1]]);
    V.stamp(s, 'takeA', 1234.6);
    assert.equal(s.rec, 'takeA');
    assert.equal(s.recT, 1235);
    V.stamp(s, 'takeA', -5);
    assert.equal(s.recT, 0);
  });
  it('recTOf trennt Basis, fremde Takes und kaputte Werte', () => {
    const s = stroke('x', [[0, 0], [1, 1]]);
    assert.equal(V.recTOf(s, 'takeA'), null, 'ohne Marke = Basis');
    V.stamp(s, 'takeA', 700);
    assert.equal(V.recTOf(s, 'takeA'), 700);
    assert.equal(V.recTOf(s, 'takeB'), null, 'anderer Take zaehlt nicht');
    s.recT = 'spaet';
    assert.equal(V.recTOf(s, 'takeA'), null);
  });
  it('unstampTake raeumt genau einen Take ab, Basis bleibt', () => {
    const page = pageWithTake();
    assert.equal(V.unstampTake(page, 'takeA'), 3);
    assert.equal(page.strokes.filter(s => s.recT != null).length, 0);
    assert.equal(page.strokes.filter(s => s.id === 'base').length, 1);
    assert.equal(V.unstampTake(page, 'takeA'), 0, 'zweites Mal ist leer');
    assert.equal(V.unstampTake(null, 'takeA'), 0);
  });
});

describe('voice/timeline', () => {
  it('sortiert Marken nach recT, Basis bleibt Basis', () => {
    const tl = V.timeline(pageWithTake());
    assert.deepEqual(tl.marks.map(m => m.id ?? m.stroke.id), ['a', 'b', 'c']);
    assert.deepEqual(tl.base.map(s => s.id), ['base']);
    assert.equal(tl.duration, 10000, 'gemessene Aufnahme schlaegt Strich + Schweif');
  });
  it('gleiche Zeit wird nach Array-Reihenfolge aufgeloest (stabil)', () => {
    const page = { id: 'p', strokes: [], audio: { id: 't', dur: 5000 } };
    page.strokes = [
      V.stamp(stroke('s1', [[0, 0], [1, 1]]), 't', 100),
      V.stamp(stroke('s2', [[2, 2], [3, 3]]), 't', 100),
    ];
    const tl = V.timeline(page);
    assert.deepEqual(tl.marks.map(m => m.stroke.id), ['s1', 's2']);
    assert.deepEqual(tl.marks.map(m => m.i), [0, 1]);
  });
  it('durationOf faellt auf letzten Strich + Schweif zurueck', () => {
    const page = { id: 'p', strokes: [], audio: { id: 't', dur: 0 } };
    assert.equal(V.durationOf(page, 0), 0);
    assert.equal(V.durationOf(page, 3000), 3600, '3000 + tail 600');
    page.audio.segments = [{ from: 0, to: 8000, text: 'lang' }];
    assert.equal(V.durationOf(page, 3000), 8000, 'Transkriptende gilt, wenn laenger');
  });
  it('timeline ueberlebt kaputte Seiten', () => {
    assert.deepEqual(V.timeline(null).marks, []);
    assert.deepEqual(V.timeline({}).base, []);
    assert.deepEqual(V.timeline({ strokes: null }).base, []);
    assert.equal(V.timeline({ strokes: [null, 5] }).base.length, 2);
  });
});

describe('voice/renderPlan', () => {
  const tl = V.timeline(pageWithTake());
  const ids = (plan) => plan.done.map(s => s.id);

  it('Basis ist ab t=0 komplett sichtbar', () => {
    const plan = V.renderPlan(tl, 0);
    assert.deepEqual(plan.base.map(s => s.id), ['base']);
    assert.deepEqual(ids(plan), []);
  });
  it('Striche werden genau dann fertig, wenn ihre Zeit da ist', () => {
    assert.deepEqual(ids(V.renderPlan(tl, 499)), []);
    // 'a' bei 500ms, Fenster = min(max 900, Luecke 1500) = 900 -> fertig bei 1400
    assert.deepEqual(ids(V.renderPlan(tl, 1400)), ['a']);
    assert.deepEqual(ids(V.renderPlan(tl, 5000)), ['a', 'b', 'c']);
  });
  it('hoechstens ein Strich waechst sichtbar nach', () => {
    const plan = V.renderPlan(tl, 2400);
    assert.equal(plan.partialIndex, 1);
    assert.equal(plan.partial.id, 'b');
    assert.equal(plan.partial.points.length, 1, 'nach der Haelfte nur die ersten Punkte');
    assert.deepEqual(ids(plan), ['a']);
    assert.ok(plan.frac > 0 && plan.frac < 1);
  });
  it('sliceStroke erhaelt die Formfelder des Strichs', () => {
    const s = stroke('sh', [[0, 0], [1, 0], [2, 0], [3, 0]], { closed: true, fill: '#eee', dash: [2, 2], alpha: 0.5 });
    const half = V.sliceStroke(s, 0.5);
    assert.equal(half.points.length, 2);
    assert.equal(half.color, s.color);
    assert.equal(half.closed, true);
    assert.equal(half.fill, '#eee');
    assert.deepEqual(half.dash, [2, 2]);
    assert.equal(half.alpha, 0.5);
    assert.equal(s.points.length, 4, 'Original unangetastet');
    assert.equal(V.sliceStroke(s, 1), s, 'frac 1 = Original');
    assert.equal(V.sliceStroke(s, 0).points.length, 1);
    assert.equal(V.sliceStroke(s, 5).points.length, 4, 'frac > 1 geklemmt');
  });
  it('paintOrder = Basis zuerst, dann zeitlich sortiert', () => {
    assert.deepEqual(V.paintOrder(tl).map(s => s.id), ['base', 'a', 'b', 'c']);
  });
  it('countUpTo zaeht binaer, windowFor nutzt die Luecke', () => {
    assert.equal(V.countUpTo(tl.marks, 0), 0);
    assert.equal(V.countUpTo(tl.marks, 500), 1);
    assert.equal(V.countUpTo(tl.marks, 99999), 3);
    assert.equal(V.windowFor(tl.marks, 0), 900, 'Luecke 1500 -> max 900');
    assert.equal(V.windowFor(tl.marks, 2), 600, 'letzter Strich -> tail');
    assert.equal(V.windowFor([], 0), 900);
  });
  it('eigene Optionen steuern das Fenster', () => {
    assert.equal(V.windowFor(tl.marks, 0, { min: 300, max: 300, tail: 50 }), 300);
    assert.equal(V.windowFor(tl.marks, 2, { min: 100, max: 900, tail: 42 }), 100, 'tail unter min');
    assert.equal(V.fracAt(tl.marks, 0, 950, { min: 120, max: 900, tail: 600 }), 0.5);
  });
});

describe('voice/transkript', () => {
  it('segmentAt findet den Satz an der Zeit (binaer)', () => {
    const segs = [{ from: 0, text: 'a' }, { from: 1000, text: 'b' }, { from: 4000, text: 'c' }];
    assert.equal(V.segmentAt(segs, 0).index, 0);
    assert.equal(V.segmentAt(segs, 1500).index, 1);
    assert.equal(V.segmentAt(segs, 999999).index, 2);
    assert.equal(V.segmentAt(segs, 0).seg.text, 'a');
  });
  it('segmentAt ist vor dem ersten Satz ratenlos', () => {
    const segs = [{ from: 500, text: 'a' }];
    assert.equal(V.segmentAt(segs, 100).index, -1);
    assert.equal(V.segmentAt(segs, 100).seg, null);
    assert.equal(V.segmentAt([], 10).index, -1);
    assert.equal(V.segmentAt(null, 10).seg, null);
  });
  it('normalizeSegments sortiert, klemmt auf dur und wirft Leeres weg', () => {
    const out = V.normalizeSegments([
      { from: 9000, text: 'zu spaet', to: 9500 },
      { from: 4000, text: '  ', to: 4200 },
      { from: 3000.4, text: ' b ', to: 3500 },
      { from: -50, text: 'frueh', to: 100 },
      { from: 1000, to: 1200, text: 'a' },
      null,
    ], 8000);
    assert.deepEqual(out.map(s => s.text), ['frueh', 'a', 'b']);
    assert.deepEqual(out.map(s => s.from), [0, 1000, 3000]);
    assert.equal(out[2].to, 3500);
    assert.equal(out[0].to, 100);
  });
  it('normalizeSegments verschmilzt gleiche Texte hintereinander', () => {
    const out = V.normalizeSegments([
      { from: 0, to: 1000, text: 'Hallo' },
      { from: 1000, to: 2000, text: 'Hallo' },
      { from: 2000, to: 3000, text: 'Welt' },
    ], 5000);
    assert.deepEqual(out.map(s => s.text), ['Hallo', 'Welt']);
    assert.equal(out[0].to, 2000);
  });
  it('to <= from wird auf from gesetzt', () => {
    const out = V.normalizeSegments([{ from: 700, to: 100, text: 'x' }], 0);
    assert.equal(out[0].to, 700);
  });
  it('transcriptText fuegt mit Absaetzen und ignoriert Leertext', () => {
    assert.equal(V.transcriptText([{ text: 'a' }, { text: ' ' }, { text: 'b' }]), 'a\n\nb');
    assert.equal(V.transcriptText([{ text: 'a' }, { text: 'b' }], ' '), 'a b');
    assert.equal(V.transcriptText(null), '');
  });
});

describe('voice/peak + bbox', () => {
  it('peakFrom mittelt je Bucket auf n Balken', () => {
    assert.deepEqual(V.peakFrom([0, 1, 0.5, 0.25], 2), [1, 0.5]);
    assert.deepEqual(V.peakFrom([], 3), [0, 0, 0]);
    assert.equal(V.peakFrom([0.1, 0.2, 0.3], 8).length, 8);
    assert.deepEqual(V.peakFrom(null, 4), [0, 0, 0, 0]);
    assert.deepEqual(V.peakFrom([5, -5], 2), [1, 0], 'ausserhalb 0..1 geklemmt');
  });
  it('bboxOf umschliesst alle Punkte plus Radius', () => {
    const b = V.bboxOf(stroke('s', [[10, 20], [40, 60]], { size: 2 }));
    assert.deepEqual(b, { x: 8, y: 18, w: 34, h: 44 });
    assert.equal(V.bboxOf(stroke('s', [[1, 1], [2, 2]], { size: 1 })).x, 0);
    assert.equal(V.bboxOf(stroke('s', [[1, 1], [2, 2]])).x, -2, 'Radius = size');
    assert.equal(V.bboxOf({ points: [] }), null);
    assert.equal(V.bboxOf(null), null);
  });
  it('hitStroke liefert den obersten (zuletzt gemalten) Treffer', () => {
    const strokes = [
      stroke('unter', [[10, 10], [20, 20]], { size: 2 }),
      stroke('ueber', [[14, 14], [16, 16]], { size: 2 }),
    ];
    assert.equal(strokes[V.hitStroke(strokes, 15, 15, 6)].id, 'ueber');
    assert.equal(strokes[V.hitStroke(strokes, 19, 19, 0)].id, 'unter', 'ohne Padding nur der grobe Treffer');
    assert.equal(V.hitStroke(strokes, 500, 500, 6), -1);
    assert.equal(V.hitStroke(null, 0, 0), -1);
  });
});

describe('voice/formatierung', () => {
  it('fmtTime', () => {
    assert.equal(V.fmtTime(0), '0:00');
    assert.equal(V.fmtTime(7000), '0:07');
    assert.equal(V.fmtTime(83000), '1:23');
    assert.equal(V.fmtTime(3723000), '1:02:03');
    assert.equal(V.fmtTime(-5), '0:00');
    assert.equal(V.fmtTime(NaN), '0:00');
    assert.equal(V.fmtTime(undefined), '0:00');
  });
  it('fmtBytes', () => {
    assert.equal(V.fmtBytes(500), '500 B');
    assert.equal(V.fmtBytes(2048), '2 KB');
    assert.equal(V.fmtBytes(3 * 1024 * 1024), '3.0 MB');
    assert.equal(V.fmtBytes(null), '0 B');
  });
});

describe('voice/speicherung (js/store.js)', () => {
  it('collectRefs nimmt page.audio.src mit', () => {
    const book = { pages: [{ images: [], bg: null, audio: { id: 't', src: AUDIO_WAV } }, { images: [], bg: null }] };
    assert.deepEqual(collectRefs(book), [AUDIO_WAV]);
  });
  it('isDataUrl erkennt jetzt auch data:audio/', () => {
    assert.equal(isDataUrl(AUDIO_WAV), true);
    assert.equal(isDataUrl('data:audio/webm;base64,AAA'), true);
    assert.equal(isDataUrl('https://x/y.webm'), false);
    assert.equal(isDataUrl('blob:b1'), false);
  });
  it('extract -> inline Roundtrip erhaelt die Aufnahme als Ref bzw. dataURL', async () => {
    _reset(); _setForceMemBlobs(true);
    const book = { id: 'b', pages: [{ id: 'p', images: [], bg: null, audio: { id: 't', src: AUDIO_WAV, dur: 1000 } }] };
    await Store.extractBook(book);
    const ref = book.pages[0].audio.src;
    assert.match(ref, /^blob:/, 'Audio landet im Blob-Store, nicht inline im State');
    const back = await Store.inlineBook(book);
    assert.equal(back.pages[0].audio.src, AUDIO_WAV, 'Export ist wieder portabel');
    _reset();
  });
  it('Seite ohne audio bleibt unberuehrt', async () => {
    _reset(); _setForceMemBlobs(true);
    const book = { pages: [{ id: 'p', images: [], bg: null, strokes: [] }] };
    await Store.extractBook(book);
    assert.equal(book.pages[0].audio, undefined);
    _reset();
  });
});

describe('voice/format (js/format-doc.js)', () => {
  it('die Feld-Doku nennt audio, rec und recT (LLM-Hinweis im Export)', () => {
    const docs = Format.fieldDocs();
    assert.match(docs.audio, /recT/);
    assert.match(docs.strokes, /recT/);
    assert.match(Format.aiHint().promptHint, /recT/);
    assert.match(Format.aiHint().promptHint, /audio/);
  });
});

describe('voice/verdrahtung', () => {
  const html = read('index.html');
  const app = read('js/app.js');

  it('die drei Skripte sind in index.html eingebunden (Bare-Tags fuer build-dist)', () => {
    for (const f of ['js/voice.js', 'js/voice-rec.js', 'js/voice-view.js']) {
      assert.ok(html.includes('<script src="' + f + '"></script>'), f + ' fehlt in index.html');
    }
  });
  it('die Skripte kommen vor app.js (die Knoepfe brauchen sie beim syncToolbar)', () => {
    assert.ok(html.indexOf('js/voice.js') < html.indexOf('js/app.js'));
    assert.ok(html.indexOf('js/voice-view.js') < html.indexOf('js/app.js'));
  });
  it('openReplay() ohne Argument nimmt die Seite des aktiven Pane', () => {
    // Der Knopf in der Werkzeugleiste ruft ohne Argument auf; `currentPage` ist
    // in den Modul-IIFEs nicht sichtbar, also ueber window. auflösen – beides
    // stand schon einmal als Bug in der Kette (Overlay ging nicht auf).
    const src = read('js/voice-view.js');
    assert.match(src, /function activePage\(\)/, 'voice-view braucht einen eigenen activePage-Helfer');
    assert.match(src, /w\.currentPage\(\)/);
    assert.match(src, /API\.open\(p\)/);
    assert.ok(src.indexOf('function activePage()') < src.indexOf('API.open(p)'), 'Helfer muss vor dem Aufruf definiert sein');
    assert.ok(read('index.html').includes('FederwerkVoice.openReplay()'), 'Knopf ruft ohne Argument auf');
  });
  it('die Overlays der Aufnahme und des Replays existieren mit allen IDs', () => {
    for (const id of ['voiceOverlay', 'voiceCanvas', 'voiceStageBox', 'voiceAudio', 'voiceRange',
      'voicePeaks', 'voiceSegs', 'voiceMeta', 'voiceTime', 'voicePlayBtn', 'voicePlayLabel',
      'voiceStartBtn', 'voiceBackBtn', 'voiceFwdBtn', 'voiceRate', 'voiceCloseBtn',
      'voiceRecAgainBtn', 'voiceTrashBtn', 'voiceSaveBtn', 'voiceBoxBtn', 'voiceWhisperBtn',
      'voiceWhisperModel', 'voiceSttNote', 'voiceRecBtn', 'voiceReplayBtn', 'voiceChip',
      'voiceMeterFill', 'voiceChipText']) {
      assert.ok(html.includes('id="' + id + '"'), 'index.html: #' + id + ' fehlt');
    }
    // Der Aufnahme-Chip behaelt den Pegelbalken als Kind-Element – deshalb muss
    // die Beschriftung in #voiceChipText geschrieben werden, nicht per
    // textContent auf den Chip selbst (sonst waere der Balken sofort weg).
    const chip = html.match(/<span class="voice-chip" id="voiceChip"[^>]*>([\s\S]*?)<\/span>\s*<\/div>/);
    assert.ok(chip, 'voiceChip-Markup nicht gefunden');
    assert.match(chip[1], /id="voiceMeterFill"/);
    assert.match(chip[1], /id="voiceChipText"/);
    // Auskommentiert wird der Hinweis, der genau das Verbotene nennt.
    const rec = read('js/voice-rec.js')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:])\/\/.*$/gm, '$1');
    assert.ok(!/chip\.textContent\s*=/.test(rec), 'voice-rec darf den Chip nicht per textContent leeren');
    assert.match(rec, /text2\(\$\('voiceChipText'\)/);
    assert.ok(html.includes('<audio id="voiceAudio"'), 'Replay-Uhr ist ein <audio>-Element');
  });
  it('app.js zeichnet jeden Strich mit (Zeit-Haken im Commit-Zweig)', () => {
    assert.match(app, /FederwerkVoice\?\.noteStroke\?\.\(p, clean\)/);
    assert.ok(app.indexOf('noteStroke?.(p, clean)') < app.indexOf('p.strokes.push(clean)'),
      'die Marke muss vor Speichern und Live-Versand am Strich haengen');
  });
  it('app.js beendet die Aufnahme beim Seitenwechsel und raeumt sie beim Leeren ab', () => {
    assert.match(app, /FederwerkVoice\?\.onPageChange/);
    assert.match(app, /FederwerkVoice\?\.onPageCleared/);
    assert.ok(app.indexOf('p.strokes = []; p.texts = []; p.images = [];') < app.indexOf('onPageCleared?.(p)'),
      'die Seite ist zu diesem Zeitpunkt bereits geleert');
  });
  it('das Replay-Overlay sperrt die Werkzeug-Kuerzel (sonst schreibt man in die Aufnahme hinein)', () => {
    assert.match(app, /\$\('voiceOverlay'\)\?\.classList\.contains\('active'\)/);
  });
  it('syncToolbar zieht den Replay-Knopf nach', () => {
    assert.match(app, /FederwerkVoice\?\.syncChrome/);
  });
  it('kein dynamischer Import im Quelltext (build-dist.minifiziert mit --target=es2020)', () => {
    // Auskommentiert wird vorher weg: sonst matcht der eigene Hinweis im
    // Kommentar von voice-rec.js genau das, was verboten ist.
    for (const f of ['js/voice.js', 'js/voice-rec.js', 'js/voice-view.js']) {
      const code = fs.readFileSync(root(f), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/(^|[^:])\/\/.*$/gm, '$1');
      assert.ok(!/[^.\w]import\s*\(/.test(code), f + ' darf kein import() benutzen (esbuild wuerde den Bundle verwerfen)');
    }
  });
  it('Schema und Format-Doku kennen den Take', () => {
    const schema = JSON.parse(read('federwerk.schema.json'));
    assert.ok(schema.$defs.speechTake, 'federwerk.schema.json: $defs.speechTake fehlt');
    assert.ok(schema.$defs.speechSegment, 'federwerk.schema.json: $defs.speechSegment fehlt');
    assert.ok(schema.$defs.page.properties.audio, 'federwerk.schema.json: page.audio fehlt');
    assert.ok(schema.$defs.stroke.properties.recT, 'federwerk.schema.json: stroke.recT fehlt');
    assert.match(read('FEDERWERK_FORMAT.md'), /### Take \(Sprachaufnahme/);
    assert.match(read('css/styles.css'), /\.voice-modal/);
  });
  it('der Cloud-Sync nimmt die Aufnahme mit (push + pull)', () => {
    const { rewriteRefs, missingRefs } = require('../js/appwrite-sync.js');
    const hash = 'a'.repeat(64), page = { id: 'p', audio: { id: 't', src: 'blob:ton' } };
    assert.deepEqual([...missingRefs([page], {})], ['blob:ton']);
    const push = rewriteRefs([page], { 'blob:ton': hash }, 'push').pages[0];
    assert.equal(push.audio.src, 'awfile:' + hash);
    assert.equal(rewriteRefs([push], { [hash]: 'blob:neu' }, 'pull').pages[0].audio.src, 'blob:neu');
    assert.equal('audio' in rewriteRefs([push], {}, 'pull').pages[0], false, 'ohne Ton keine leere Aufnahme');
    assert.equal(page.audio.src, 'blob:ton', 'Original bleibt unveraendert');
    // Ein Geraet ohne die Tondatei darf die Aufnahme auf dem Server nicht ersetzen.
    const { healRefs } = require('../js/appwrite-sync.js');
    healRefs([page], [push], new Set(['blob:ton']));
    assert.equal(page.audio.src, 'awfile:' + hash);
  });
  it('dataURLs mit Codec-Angabe sind lesbar (sonst bliebe der Ton beim Sync liegen)', () => {
    const url = 'data:audio/webm;codecs=opus;base64,QUJD';
    for (const api of [require('../js/store.js')._internals, require('../js/appwrite-files.js')]) {
      const { bytes, mime } = api.dataUrlToBytes(url);
      assert.equal(Buffer.from(bytes).toString(), 'ABC');
      assert.equal(mime, 'audio/webm');
    }
  });
});