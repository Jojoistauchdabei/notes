'use strict';
// tests/office-sheet-slides.test.js – die zweite und dritte Stufe von SPEC-40:
// Tabellen- und Präsentationsmodell gegen die JSON-Verträge von GridCraft und
// DeckCraft (office-wasm), dazu der kleine Formelrechner aus office-sheet.js
// und die Verdrahtung in index.html.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Bridge = require('../js/office-bridge.js');
const Sheet = require('../js/office-sheet.js');
const Doc = require('../js/office-doc.js');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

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
    assert.equal(Bridge.cellRefA1({ row: 0, col: 0 }), 'A1');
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

describe('office-bridge: GridCraft -> Federwerk', () => {
  it('liest Baender zurueck in A1-Schluessel', () => {
    const out = Bridge.fromCellStore({
      bands: { 0: { rows: { 0: { 0: { value: { t: 'Number', v: 7 }, formula: null, style: 0 },
                            1: { value: { t: 'Empty' }, formula: { text: 'A1*2', array: null }, style: 0 } } } } },
      len: 2,
    });
    assert.deepEqual(out.A1, { v: 7 });
    assert.deepEqual(out.B1, { f: 'A1*2' });
  });

  it('round-trippt eine Tabelle ohne Verlust von Werten', () => {
    const book = Doc.create('sheet', 'Runden');
    book.office.sheets[0].cells = { A1: { v: 10 }, A2: { v: 'Mitte' }, B1: { f: 'A1*2' } };
    const json = Bridge.toSheetJson(book);
    const zurueck = Bridge.fromSheetJson(json);
    assert.equal(zurueck.sheets.length, 1);
    assert.equal(zurueck.title, 'Runden');
    assert.deepEqual(zurueck.sheets[0].cells.A1, { v: 10 });
    assert.deepEqual(zurueck.sheets[0].cells.A2, { v: 'Mitte' });
    assert.deepEqual(zurueck.sheets[0].cells.B1, { f: 'A1*2' });
  });

  it('erkennt auch das blosse Workbook-Objekt', () => {
    const out = Bridge.fromSheetJson({ sheets: [{ name: 'A', cells: { bands: {} }, default_row_height: 20 }] });
    assert.equal(out.sheets[0].name, 'A');
  });

  it('vergrößert das Blatt um den benutzten Bereich', () => {
    const out = Bridge.fromSheetJson({ sheets: [{ name: 'A', cells: Bridge.toCellStore({ E40: { v: 1 } }) }] });
    assert.ok(out.sheets[0].rows >= 40, 'Zeilen decken den Inhalt ab');
    assert.ok(out.sheets[0].cols >= 8);
  });

  it('lehnt etwas ab, das keine Arbeitsmappe ist', () => {
    assert.throws(() => Bridge.fromSheetJson('{"nope":1}'), /Arbeitsmappe/);
  });

  it('reicht Warnungen des Readers durch', () => {
    const out = Bridge.fromSheetJson({ workbook: { sheets: [{ name: 'A', cells: { bands: {} } }] }, warnings: ['Pivot unlesbar'] });
    assert.deepEqual(out.warnungen, ['Pivot unlesbar']);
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

describe('office-bridge: DeckCraft -> Federwerk', () => {
  it('holt Punkte zurück in Prozent und den Text aus den Runs', () => {
    const p = JSON.parse(Bridge.toDeckJson({
      title: 'Rueck',
      office: { kind: 'slides', slides: [{ id: 'd', name: 'F', items: [{ text: 'Zeile1\nZeile2', x: 10, y: 20, w: 50, h: 10 }] }] },
    }));
    const zurueck = Bridge.fromDeckJson(p);
    const it0 = zurueck.slides[0].items[0];
    assert.equal(it0.text, 'Zeile1\nZeile2');
    assert.equal(Math.round(it0.x), 10);
    assert.equal(Math.round(it0.h), 10);
    assert.equal(zurueck.title, 'Rueck');
  });

  it('meldet leere Textfelder, statt sie zu verschlucken', () => {
    const zurueck = Bridge.fromDeckJson({ slides: [{ name: 'F', shapes: [{ kind: { type: 'shape' }, xfrm: { x: 0, y: 0, w: 10, h: 10 }, text: { paragraphs: [] } }] }] });
    assert.equal(zurueck.slides[0].items.length, 1);
    assert.match(zurueck.warnungen[0], /Bilder und Diagramme/);
  });

  it('legt für eine Präsentation ohne Folien eine an', () => {
    const zurueck = Bridge.fromDeckJson({ slides: [] });
    assert.equal(zurueck.slides.length, 1);
  });

  it('lehnt etwas ab, das kein Deck ist', () => {
    assert.throws(() => Bridge.fromDeckJson('{"nope":1}'), /Präsentation/);
  });
});

describe('office-sheet: Formelrechner', () => {
  const zellen = { A1: { v: 4 }, A2: { v: 6 }, A3: { v: 'Text' }, A4: { f: 'A1*A2' }, B1: { v: 10 } };

  const wert = (f) => {
    const r = Sheet.auswerten(f, zellen);
    return r.ok ? r.wert : r.fehler;
  };

  it('rechnet Zahlen und Bezüge', () => {
    assert.equal(wert('1+2*3'), 7);
    assert.equal(wert('(1+2)*3'), 9);
    assert.equal(wert('A1+A2'), 10);
    assert.equal(wert('A1^2'), 16);
    assert.equal(wert('-A1'), -4);
    assert.equal(wert('A4'), 24, 'Formelzelle wird mit gerechnet');
  });

  it('verkettet mit & und vergleicht', () => {
    assert.equal(wert('"a"&"b"'), 'ab');
    assert.equal(wert('A1>2'), true);
    assert.equal(wert('A1>99'), false);
    assert.equal(wert('A3="Text"'), true);
  });

  it('rechnet Bereiche in den üblichen Funktionen', () => {
    assert.equal(wert('SUM(A1:B1)'), 14);
    assert.equal(wert('AVERAGE(A1:B1)'), 7);
    assert.equal(wert('MIN(A1:B1)'), 4);
    assert.equal(wert('MAX(A1:B1)'), 10);
    assert.equal(wert('COUNT(A1:B1)'), 2);
    assert.equal(wert('COUNTA(A1:B1)'), 2);
    assert.equal(wert('ROUND(A1/3,2)'), 1.33);
    assert.equal(wert('ABS(0-A1)'), 4);
    assert.equal(wert('SQRT(A1)'), 2);
  });

  it('zählt Text nicht als Zahl mit', () => {
    assert.equal(wert('SUM(A1:A3)'), 10);
  });

  it('meldet statt zu raten', () => {
    assert.equal(wert('A1/0'), '#WERT?');
    assert.equal(wert('A1+"x"'), '#WERT?');
    assert.equal(wert('WURZEL(A1)'), '#NAME?');
    assert.equal(wert('A1+'), '#WERT?');
  });

  it('kennt eine Zelle ohne Inhalt als leer', () => {
    assert.equal(wert('SUM(A1:A2)+Z9'), 10);
  });

  it('zerlegt eine Formel in überschaubare Stücke', () => {
    const t = Sheet.tokenisieren('SUM(A1:A2)+3');
    assert.deepEqual(t.map((x) => x.t), ['name', 'op', 'bereich', 'op', 'op', 'zahl']);
    assert.equal(t[0].v, 'SUM');
    assert.deepEqual(t[2].von, { row: 0, col: 0 });
  });

  it('zeigt in der Zelle den gerechneten Wert statt der Formel', () => {
    assert.equal(Sheet.zelleAnzeigen({ f: 'A1+A2', __map: zellen }), '10');
    assert.equal(Sheet.zelleAnzeigen({ v: 'klar' }), 'klar');
    assert.equal(Sheet.zelleAnzeigen(null), '');
  });
});

describe('office-sheet: Blattgeometrie', () => {
  it('bildet den A1-Schlüssel einer Zelle', () => {
    assert.equal(Sheet.zelleKey(0, 0), 'A1');
    assert.equal(Sheet.zelleKey(9, 27), 'AB10');
  });

  it('deckt benutzte Zellen mit dem Raster ab', () => {
    const size = Sheet.zeilenUndSpalten({ rows: 40, cols: 12, cells: { D60: { v: 1 } } });
    assert.ok(size.rows >= 60, 'Zeile 60 ist sichtbar');
    assert.ok(size.cols >= 12);
  });

  it('hält das Raster in GridCrafts Grenzen', () => {
    const size = Sheet.zeilenUndSpalten({ rows: 40, cols: 12, cells: { A5000: { v: 1 } } });
    assert.ok(size.rows <= 1000);
  });
});

describe('office-bridge: echte Engine-Ausgabe', () => {
  // Die beiden Fixtures sind echte Ausgaben von gridcraft_xlsx::read_xlsx und
  // deckcraft_pptx::import - also das, was im Browser wirklich ankommt und
  // nicht das, was wir selbst schreiben. Ohne sie prueft der Test nur sich
  // selbst; mit ihm bricht er, sobald sich ein Upstream-Feld aendert.
  it('liest eine echte Arbeitsmappe in Federwerk-Zellen', () => {
    const roh = JSON.parse(fs.readFileSync(path.join(root, 'tests', 'fixtures', 'gridcraft-workbook.json'), 'utf8'));
    const out = Bridge.fromSheetJson(roh);
    assert.equal(out.sheets.length, 1);
    assert.equal(out.sheets[0].name, 'Tabelle1');
    assert.deepEqual(out.sheets[0].cells.A1, { v: 4 });
    assert.deepEqual(out.sheets[0].cells.B1, { v: 'Wort' });
    assert.deepEqual(out.sheets[0].cells.A2, { f: 'SUM(A1:A1)' });
  });

  it('liest eine echte Präsentation in Folien mit Textfeldern', () => {
    const roh = JSON.parse(fs.readFileSync(path.join(root, 'tests', 'fixtures', 'deckcraft-presentation.json'), 'utf8'));
    const out = Bridge.fromDeckJson(roh);
    assert.equal(out.slides.length, 1);
    const item = out.slides[0].items[0];
    assert.equal(item.text, 'Hallo');
    assert.equal(Math.round(item.x), 10);
    assert.equal(Math.round(item.y), 20);
    assert.equal(Math.round(item.w), 50);
    assert.equal(Math.round(item.h), 10);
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
   (etwa /\\/ in office-sheet.js), verliert er die Spur. */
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
  for (const datei of ['office-sheet.js', 'office-slides.js', 'office-bridge.js', 'office-writer.js']) {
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

describe('Office Tabelle und Präsentation sind verdrahtet', () => {
  it('index.html lädt beide Editoren nach der Brücke', () => {
    const bruecke = html.indexOf('js/office-bridge.js');
    assert.ok(bruecke > 0, 'office-bridge.js fehlt in index.html');
    for (const datei of ['js/office-sheet.js', 'js/office-slides.js']) {
      const pos = html.indexOf(datei);
      assert.ok(pos > 0, datei + ' fehlt in index.html');
      assert.ok(pos > bruecke, datei + ' muss nach der Brücke laden');
    }
  });

  it('der Writer kennt beide Editoren und schickt sie an', () => {
    const writer = fs.readFileSync(path.join(root, 'js', 'office-writer.js'), 'utf8');
    assert.match(writer, /FederwerkOfficeSheet/);
    assert.match(writer, /FederwerkOfficeSlides/);
    assert.doesNotMatch(writer, /ist für Stufe 2\/3 vorgesehen/, 'der Platzhalter-Hinweis ist raus');
  });

  it('die Datei-Wahl nennt alle drei Office-Arten', () => {
    const writer = fs.readFileSync(path.join(root, 'js', 'office-writer.js'), 'utf8');
    for (const teil of ['.docx', '.xlsx', '.pptx']) assert.ok(writer.includes(teil), teil + ' fehlt');
  });
});