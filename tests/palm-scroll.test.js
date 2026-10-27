'use strict';
/* SPEC-40: Scrollen waehrend des Zeichnens mit dem Apple Pencil, Plus der
 * Stift-Knopf mit Kontextmenue. Getestet wird die reine Logik aus js/pencil.js
 * (DOM-frei), das DOM-Glue liegt in js/app.js. */
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const P = require('../js/pencil.js');

function memStore(initial) {
  const data = Object.assign({}, initial);
  return {
    getItem(k) { return Object.prototype.hasOwnProperty.call(data, k) ? data[k] : null; },
    setItem(k, v) { data[k] = String(v); },
    _data: data,
  };
}

describe('Palm-Scroll: laufender Stift-Strich wird nicht abgebrochen', () => {
  it('Stift schreibt + Finger scrollt: KEIN Abbruch', () => {
    assert.equal(P.shouldAbortStroke('pen', { pointerType: 'touch' }), false);
  });
  it('Stift + zweiter Finger / Maus: KEIN Abbruch', () => {
    assert.equal(P.shouldAbortStroke('pen', { pointerType: 'touch' }), false);
    assert.equal(P.shouldAbortStroke('pen', { pointerType: 'mouse', button: 0, buttons: 1 }), false);
  });
  it('Finger laeuft + zweiter Finger: Abbruch (SPEC-25 Zwei-Finger-Tap)', () => {
    assert.equal(P.shouldAbortStroke('touch', { pointerType: 'touch' }), true);
  });
  it('Maus laeuft + Touch: Abbruch', () => {
    assert.equal(P.shouldAbortStroke('mouse', { pointerType: 'touch' }), true);
  });
  it('Stift kommt dazu, Finger laeuft: KEIN Abbruch (Stift hat Vorrang)', () => {
    assert.equal(P.shouldAbortStroke('touch', { pointerType: 'pen' }), false);
  });
  it('nichts laufend -> nichts abzubrechen', () => {
    assert.equal(P.shouldAbortStroke(null, { pointerType: 'touch' }), false);
  });
  it('Profile statt Strings gehen auch', () => {
    const pen = P.getPointerProfile({ pointerType: 'pen' });
    const touch = P.getPointerProfile({ pointerType: 'touch' });
    assert.equal(P.shouldAbortStroke(pen, touch), false);
    assert.equal(P.shouldAbortStroke(touch, touch), true);
  });
  it('der Scroll laeuft unabhaengig: Finger erzeugt keinen Ink', () => {
    // Der Finger darf waehrend des Stift-Strichs scrollen und darf dabei
    // trotzdem keinen zweiten Strich erzeugen.
    assert.equal(P.shouldInkForPointer({ pointerType: 'pen' }, P.DEFAULT_INPUT_PREFS), true);
    assert.equal(P.shouldInkForPointer({ pointerType: 'touch' }, P.DEFAULT_INPUT_PREFS), false);
  });
});

describe('Eingabe-Modi (Stift-Knopf)', () => {
  it('Default ist "pen": nur der Stift schreibt', () => {
    assert.equal(P.modeFromPrefs(P.sanitizeInputPrefs(null)), 'pen');
  });
  it('pen <-> finger', () => {
    assert.deepEqual(P.INPUT_MODES, ['pen', 'finger']);
    assert.equal(P.nextMode('pen'), 'finger');
    assert.equal(P.nextMode('finger'), 'pen');
  });
  it('nextMode ist idempotent (zwei Tippen = zurueck)', () => {
    const start = 'pen';
    assert.equal(P.nextMode(P.nextMode(start)), start);
  });
  it('unbekannter Modus faellt auf "pen" zurueck', () => {
    assert.equal(P.sanitizeInputMode('kratz'), 'pen');
    assert.equal(P.sanitizeInputMode(null), 'pen');
    assert.equal(P.sanitizeInputMode('FINGER'), 'finger');
    assert.equal(P.modeFromPrefs({ fingerDraw: 1 }), 'finger');
  });
  it('prefsFromMode setzt beide Richtungen konsistent', () => {
    const p = P.prefsFromMode('finger');
    assert.deepEqual(p, { fingerDraw: true, penOnly: false, palmGuard: true });
    const q = P.prefsFromMode('pen', p);
    assert.deepEqual(q, { fingerDraw: false, penOnly: true, palmGuard: true });
  });
  it('palmGuard bleibt beim Moduswechsel erhalten', () => {
    const p = P.prefsFromMode('finger', { palmGuard: false });
    assert.equal(p.palmGuard, false);
    assert.equal(p.fingerDraw, true);
  });
  it('Roundtrip ueber localStorage', () => {
    const s = memStore();
    P.setInputPrefs(P.prefsFromMode('finger'), s);
    assert.equal(P.modeFromPrefs(P.getInputPrefs(s)), 'finger');
    assert.equal(JSON.parse(s._data[P.INPUT_PREFS_KEY]).palmGuard, true);
  });
});

describe('Palm-Guard als Option', () => {
  it('Palm-Guard-Fenster nur bei eingeschalteter Sperre', () => {
    const g = P.createPalmGuard(1200);
    g.markPen(1000);
    assert.equal(g.isPalmTouch(1500), true);
    assert.equal(g.isPalmTouch(5000), false);
  });
  it('Sperre aus: der Finger ist sofort wieder frei (Scrollen)', () => {
    // App-Glue (palmGuardBlocksTouch) fragt erst das Praef, dann den Guard –
    // hier die Vorbedingung: ohne Zeitfenster gibt es nichts zu sperren.
    const off = P.sanitizeInputPrefs({ fingerDraw: false, palmGuard: false });
    assert.equal(off.palmGuard, false);
    assert.equal(P.shouldInkForPointer({ pointerType: 'touch' }, off), false);
  });
});