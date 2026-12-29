'use strict';
// tests/office-sheet-slides.test.js – die zweite und dritte Stufe von SPEC-40:
// Tabellen- und Präsentationsmodell gegen die JSON-Verträge von GridCraft und
// DeckCraft (office-wasm) und die Verdrahtung in index.html.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Bridge = require('../js/office-bridge.js');

const root = path.join(__dirname, '..');

function blatt(cells, name) {
  return { id: 's1', name: name || 'Tabelle1', rows: 40, cols: 12, cells };
}

describe('office-bridge: Spalten und A1-Adressen', () => {
  it('rechnet Spaltennummern in Buchstaben und umgekehrt', () => {
    assert.equal(Bridge.spalteZuBuchstaben(0), 'A');
    assert.equal(Bridge.spalteZuBuchstaben(25), 'Z');
    assert.equal(Bridge.spalteZuBuchstaben(26), 'AA');
    assert.equal(Bridge.spalteZuBuchstaben(701), 'ZZ');
    assert.equal(Bridge.spalteAusBuchstaben('A'), 0);
    assert.equal(Bridge.spalteAusBuchstaben('AA'), 26);
    assert.equal(Bridge.spalteAusBuchstaben('!'), -1);
  });

  it('zerlegt A1-Adressen in Zeile und Spalte (0-basiert)', () => {
    assert.deepEqual(Bridge.cellRefAus('B7'), { row: 6, col: 1 });
    assert.deepEqual(Bridge.cellRefAus('$C$3'), { row: 2, col: 2 });
    assert.equal(Bridge.cellRefAus('Hallo'), null);
  });
});

describe('office-bridge: Federwerk -> GridCraft', () => {
  it('legt Zellen in 64-Zeilen-Baender', () => {
    const wb = JSON.parse(Bridge.toSheetJson({
      title: 'Budget',
      office: { kind: 'sheet', sheets: [blatt({ A1: { v: 1 }, A70: { v: 'x' } })] },
    }));
    const sheet = wb.sheets[0];
    assert.equal(sheet.name, 'Tabelle1');
    assert.ok(sheet.cells.bands['0'], 'A1 liegt in Band 0');
    assert.ok(sheet.cells.bands['1'], 'A70 liegt in Band 1');
    assert.equal(sheet.cells.bands['0'].rows['0']['0'].value.t, 'Number');
    assert.equal(sheet.cells.bands['0'].rows['0']['0'].value.v, 1);
    assert.equal(sheet.cells.bands['1'].rows['69']['0'].value.v, 'x');
    assert.equal(wb.sheets.length, 1);
    assert.equal(wb.props.title, 'Budget');
  });

  it('liefert Zahlen als Number und Text als Text', () => {
    // A1, B1, C1 liegen alle in Zeile 0, die Spalten unterscheiden sie.
    const store = Bridge.toCellStore({ A1: { v: '12' }, B1: { v: 'Wort' }, C1: { v: true } });
    assert.deepEqual(store.bands['0'].rows['0']['0'].value, { t: 'Number', v: 12 });
    assert.deepEqual(store.bands['0'].rows['0']['1'].value, { t: 'Text', v: 'Wort' });
    assert.deepEqual(store.bands['0'].rows['0']['2'].value, { t: 'Bool', v: true });
  });

  it('schreibt Formeln als Text und zählt die Zellen', () => {
    const store = Bridge.toCellStore({ A1: { v: 3 }, B1: { f: 'SUM(A1:A1)' } });
    assert.equal(store.bands['0'].rows['0']['1'].formula.text, 'SUM(A1:A1)');
    assert.equal(store.len, 2);
  });

  it('überspringt leere und unbrauchbare Einträge', () => {
    const store = Bridge.toCellStore({ A1: { v: '' }, B2: {}, C3: { v: 5 } });
    assert.equal(Object.keys(store.bands['0'].rows).length, 1);
    assert.equal(store.len, 1);
  });

  it('füllt alle Felder, die der Serde-Vertrag verlangt', () => {
    // Workbook und Sheet haben kein serde(default): fehlt ein Feld, scheitert
    // der Export in Rust. Diese Felder sind der Vertrag.
    const wb = JSON.parse(Bridge.toSheetJson({ title: 'x', office: { kind: 'sheet', sheets: [blatt({})] } }));
    for (const f of ['sheets', 'names', 'styles', 'theme', 'date_system', 'calc', 'active_sheet', 'props', 'protected_structure', 'custom_lists', 'cell_styles']) {
      assert.ok(f in wb, 'Workbook.' + f + ' fehlt');
    }
    const s = wb.sheets[0];
    for (const f of ['name', 'cells', 'cols', 'rows', 'default_col_width', 'default_row_height', 'merges', 'freeze', 'visibility', 'zoom', 'view_active', 'view_top_left']) {
      assert.ok(f in s, 'Sheet.' + f + ' fehlt');
    }
    assert.equal(s.visibility, 'Visible');
    assert.deepEqual(s.view_active, { row: 0, col: 0 });
    assert.equal(wb.styles.styles[0].num_fmt, 'General');
  });
});

describe('office-bridge: Federwerk -> DeckCraft', () => {
  const deck = {
    title: 'Pitch',
    office: {
      kind: 'slides',
      slides: [{ id: 'd1', name: 'Folie 1', items: [{ text: 'Hallo', x: 10, y: 20, w: 50, h: 10 }] }],
    },
  };

  it('rechnet Prozent in Punkte der Folienflaeche um', () => {
    const p = JSON.parse(Bridge.toDeckJson(deck));
    assert.deepEqual(p.slideSize, { width: 960, height: 540 });
    const sh = p.slides[0].shapes[0];
    assert.equal(sh.xfrm.x, 96);
    assert.equal(sh.xfrm.y, 108);
    assert.equal(sh.xfrm.w, 480);
    assert.equal(sh.xfrm.h, 54);
    assert.deepEqual(sh.kind, { type: 'shape' });
    assert.deepEqual(sh.geom, { kind: 'preset', name: 'rect' });
    assert.equal(sh.text.paragraphs[0].runs[0].text, 'Hallo');
  });

  it('baut einen Master mit Layout, weil Folien eines brauchen', () => {
    const p = JSON.parse(Bridge.toDeckJson(deck));
    assert.equal(p.masters.length, 1);
    assert.equal(p.masters[0].layouts.length, 1);
    assert.equal(p.slides[0].layout, p.masters[0].layouts[0].id);
    assert.equal(p.props.title, 'Pitch');
  });

  it('teilt Zeilenumbrüche auf Absätze auf', () => {
    const p = JSON.parse(Bridge.toDeckJson({
      title: 'x',
      office: { kind: 'slides', slides: [{ id: 'd', name: 'F', items: [{ text: 'eins\nzwei', x: 0, y: 0, w: 10, h: 5 }] }] },
    }));
    assert.equal(p.slides[0].shapes[0].text.paragraphs.length, 2);
  });

  it('kommt mit einer leeren Folie durch', () => {
    const p = JSON.parse(Bridge.toDeckJson({ title: 'leer', office: { kind: 'slides', slides: [{ id: 'd', name: 'F', items: [] }] } }));
    assert.equal(p.slides.length, 1);
    assert.equal(p.slides[0].shapes.length, 0);
  });
});

// Globale, die der Browser bzw. Node mitbringen - alles andere muss in der
// Datei selbst stehen.
const GLOBALS = new Set([
  'require', 'console', 'JSON', 'Object', 'Array', 'Number', 'String', 'Math', 'Date', 'RegExp', 'Error', 'isFinite', 'parseInt', 'parseFloat', 'Infinity',
  // app.js laeuft vor office-writer.js und stellt das Anlegen bereit
  'createOfficeDoc',
  'setTimeout', 'clearTimeout', 'document', 'window', 'localStorage', 'state', 'persistNow', 'renderLibrary',
  'Blob', 'File', 'URL', 'MouseEvent', 'KeyboardEvent', 'InputEvent',
  // Fenster-Dialoge des Writers
  'prompt', 'confirm', 'getSelection',
]);

/* Kleiner JS-Scanner: liefert den Quelltext ohne Kommentare und ohne
   Zeichenketten, ohne dabei Regex-Literale zu zerlegen. Ein Regex-Ansatz
   waere hier naemlich unzuverlaessig - sobald ein Slash-Paar im Code steht
   (etwa /\\/), verliert er die Spur. */
function ohneKommentareUndStrings(src) {
  let out = '';
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    const zwei = src.slice(i, i + 2);
    if (ch === '/' && zwei === '//') {
      while (i < src.length && src[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && zwei === '/*') {
      i += 2;
      while (i < src.length && src.slice(i, i + 2) !== '*/') i += 1;
      i += 2;
      out += ' ';
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      const schluss = ch;
      i += 1;
      while (i < src.length && src[i] !== schluss) {
        if (src[i] === '\\') i += 1;
        i += 1;
      }
      i += 1;
      out += '""';
      continue;
    }
    // Regex-Literal: von einem Wortzeichen, Klammer, Komma oder = gefolgt.
    if (ch === '/' && !/[A-Za-z0-9_$)\]]/.test(src[i - 1] || '')) {
      let j = i + 1;
      let inKlasse = false;
      while (j < src.length) {
        const c = src[j];
        if (c === '\\') { j += 2; continue; }
        if (c === '[') inKlasse = true;
        else if (c === ']') inKlasse = false;
        else if (c === '/' && !inKlasse) break;
        else if (c === '\n') break;
        j += 1;
      }
      if (src[j] === '/' && !inKlasse) {
        i = j + 1;
        while (i < src.length && /[a-z]/.test(src[i])) i += 1;
        out += ' /RE/ ';
        continue;
      }
    }
    out += ch;
    i += 1;
  }
  return out;
}

describe('Office-Dateien sind in sich geschlossen', () => {
  // Regression: im Bundle kostet ein Tippfehler in einem Bezeichner nichts
  // (`node --check` ist gruen, esbuild minifiziert), erst der Klick im Browser
  // wirft ReferenceError - zum Beispiel "zaehler ist nicht definiert". Diese
  // Pruefung faengt genau solche faelle ohne Browser.
  for (const datei of ['office-bridge.js', 'office-writer.js']) {
    it(datei + ' kennt jeden Bezeichner, den es aufruft', () => {
      const roh = fs.readFileSync(path.join(root, 'js', datei), 'utf8');
      // Kommentare und Zeichenketten raus: dort stehen Schemata, Fliesstext
      // und deutsche Woerter, die wie Aufrufe aussehen ("leere(r) Textfeld",
      // "save(book)") und nichts mit dem Code zu tun haben. Ein echter
      // Scanner statt Regex: Regexe zerlegen Code wie /'\\/' an den
      // falschen Stellen.
      const src = ohneKommentareUndStrings(roh);
      const deklariert = new Set([
        ...src.matchAll(/function\s+([A-Za-z0-9_$]+)/g),
        ...src.matchAll(/(?:const|let|var)\s+([A-Za-z0-9_$]+)/g),
        ...src.matchAll(/for\s*\(\s*(?:const|let|var)\s+([A-Za-z0-9_$]+)/g),
        ...src.matchAll(/\(([A-Za-z0-9_$,\s]*)\)\s*=>/g),
        ...src.matchAll(/(?:const|let|var)\s*[{]([^}]*)[}]\s*=/g),
      ].flatMap((m) => (m.length > 1 && m[1] && m[1].includes(',') && !m[0].startsWith('function')
        ? m[1].split(',') : [m[1] || '']))
        .map((s) => s.split(/[=:]/)[0].trim())
        .filter(Boolean));
      // Nur Aufrufe von Bezeichnern, die es im Projekt sonst nirgends gibt -
      // Methodennamen (appendChild, querySelector) sind ausgenommen, weil sie
      // Member sind und nicht im Dateiscope stehen.
      const aufrufe = new Set([
        ...src.matchAll(/appendChild\(([A-Za-z0-9_$]+)\(/g),
        ...src.matchAll(/(?<![.\w$])([a-z][A-Za-z0-9_$]*)\((?![)])/g),
      ].map((m) => m[1]));
      for (const name of aufrufe) {
        if (deklariert.has(name) || GLOBALS.has(name)) continue;
        assert.fail(datei + ': unbekannter Bezeichner ' + JSON.stringify(name));
      }
    });
  }
});