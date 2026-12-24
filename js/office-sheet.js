/* Federwerk Office Tabelle -- Blatt, Raster, Formeln, XLSX rein und raus.
 *
 * Das Modell liegt in office-doc.js: ein Buch mit office.kind === 'sheet'
 * traegt `sheets: [{ id, name, rows, cols, cells }]`, wobei `cells` flach
 * "A1" -> { v, f } fuehrt. Das ist absichtlich kein GridCraft-Modell: die
 * Bruecke nach office-wasm/jsonToXlsx() und zurueck liegt in office-bridge.js.
 *
 * Warum hier ein eigener Formelrechner: GridCraft rechnet erst beim Oeffnen in
 * Excel. Ein Blatt, das bis dahin "=A1+A2" als Text zeigt, ist im Browser
 * unbrauchbar. Der Rechner deckt den Alltagsfall ab (Zahlen, Bezuege, Rechnen,
 * SUM/AVERAGE/MIN/MAX/COUNT/COUNTA/ROUND/ABS) und meldet sich fuer alles
 * andere mit #NAME? - dann sieht man, dass die Formel zwar in der Datei steht,
 * aber hier nicht ausgewertet wird, statt eine falsche Zahl zu zeigen.
 *
 * Autosave wie im Writer: zeitversetzt ueber den Hook state.office.save.
 */
(function () {
  'use strict';

  const D = () => (typeof window !== 'undefined' ? window.FederwerkOfficeDoc : null);
  /* Die Bruecke kommt im Fenster als Globale, unter `node --test` als Modul -
   * deshalb dieser Zugriff, damit die reine Logik ohne Browser lauffaehig
   * bleibt (siehe tests/office-sheet-slides.test.js). */
  let brueckeInNode = null;
  function B() {
    if (typeof window !== 'undefined' && window.FederwerkOfficeBridge) return window.FederwerkOfficeBridge;
    if (typeof module !== 'undefined' && module.exports) {
      if (!brueckeInNode) brueckeInNode = require('./office-bridge.js');
      return brueckeInNode;
    }
    return null;
  }

  const SAVE_DEBOUNCE = 600;
  const KEY_COL = 'fw-sheet-active';
  const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

  function el(id) { return document.getElementById(id); }

  function currentView() {
    if (typeof state === 'undefined') return null;
    const id = state.openOfficeId;
    if (!id) return null;
    return (state.books || []).find((b) => b && b.id === id) || null;
  }

  function requestSave(book) {
    book.updatedAt = Date.now();
    const ctx = (typeof state !== 'undefined' && state.office) ? state.office : null;
    if (ctx && typeof ctx.save === 'function') { ctx.save(book); return; }
    if (typeof persistNow === 'function') persistNow();
  }

  /* -- Formeln ----------------------------------------------------------- */

  const FUNKTIONEN = {
    SUM: (a) => summe(a),
    AVERAGE: (a) => (a.length ? summe(a) / a.length : 0),
    MIN: (a) => (a.length ? Math.min.apply(null, a) : 0),
    MAX: (a) => (a.length ? Math.max.apply(null, a) : 0),
    COUNT: (a) => a.length,
    COUNTA: (a) => a.filter((z) => z !== null && z !== '').length,
    ROUND: (a) => (a.length < 2 ? 0 : runden(a[0], a[1])),
    ABS: (a) => Math.abs(a[0] || 0),
    SQRT: (a) => Math.sqrt(a[0] || 0),
  };

  function summe(zahlen) { return zahlen.reduce((s, z) => s + z, 0); }
  function runden(x, stellen) {
    const f = Math.pow(10, Math.max(0, Math.min(15, stellen | 0)));
    return Math.round((Number(x) || 0) * f) / f;
  }

  /* Zerlegt eine Formel in Zahlen, Zeichenketten, Bezuege und Operatoren. */
  function tokenisieren(text) {
    const tokens = [];
    const s = String(text == null ? '' : text);
    let i = 0;
    while (i < s.length) {
      const ch = s[i];
      if (/\s/.test(ch)) { i += 1; continue; }
      const rest = s.slice(i);
      let m = /^"([^"]*)"/.exec(rest);
      if (m) { tokens.push({ t: 'zahl', v: m[1] }); i += m[0].length; continue; }
      m = /^\$?([A-Za-z]{1,3})\$?(\d{1,7})(?::\$?([A-Za-z]{1,3})\$?(\d{1,7}))?/.exec(rest);
      if (m) {
        const von = { row: parseInt(m[2], 10) - 1, col: B().spalteAusBuchstaben(m[1]) };
        if (m[3]) {
          tokens.push({
            t: 'bereich',
            von,
            bis: { row: parseInt(m[4], 10) - 1, col: B().spalteAusBuchstaben(m[3]) },
          });
        } else tokens.push({ t: 'bezug', ref: von });
        i += m[0].length;
        continue;
      }
      m = /^[A-Za-zÄÖÜäöü_][A-Za-zÄÖÜäöü_0-9.]*(?=\()/.exec(rest);
      if (m) { tokens.push({ t: 'name', v: m[0].toUpperCase() }); i += m[0].length; continue; }
      m = /^\d+(\.\d+)?([eE][+-]?\d+)?/.exec(rest);
      if (m) { tokens.push({ t: 'zahl', v: parseFloat(m[0]) }); i += m[0].length; continue; }
      m = /^(<=|>=|<>)/.exec(rest);
      if (m) { tokens.push({ t: 'op', v: m[0] }); i += m[0].length; continue; }
      if ('+-*/^&<>=%,():'.indexOf(ch) >= 0) { tokens.push({ t: 'op', v: ch }); i += 1; continue; }
      // Unbekanntes Zeichen: Formel ab hier nicht mehr parsebar.
      return tokens.concat([{ t: 'kaputt' }]);
    }
    return tokens;
  }

  /* Ein winziger Parser: Vergleich > Verkettung > Summe > Produkt > Potenz >
   * Vorzeichen > Primärwert. Reicht fuer Alltagsformeln und ist in
   * tests/office-sheet.test.js nachvollziehbar geprüft. */
  function auswerten(text, zellen, tiefe) {
    tiefe = tiefe || 0;
    const tokens = tokenisieren(text);
    let pos = 0;

    function lesen() { return tokens[pos++]; }
    function istOp(v) {
      const t = tokens[pos];
      return t && t.t === 'op' && t.v === v;
    }

    function zelle(ref) {
      const key = B().cellRefA1(ref);
      const roh = (zellen && zellen[key]) || null;
      if (!roh) return null;
      // Formelzellen werden mitgerechnet, sonst zeigte das Blatt nur Text.
      // Tiefenbegrenzung: A1 -> A2 -> A1 darf den Tab blockieren.
      if (roh.f) return tiefe > 32 ? null : auswerten(roh.f, zellen, tiefe + 1).wert;
      return roh.v;
    }

    

    function vergleich() {
      let l = verkettung();
      while (istOp('<') || istOp('>') || istOp('=') || istOp('<=') || istOp('>=') || istOp('<>')) {
        const op = lesen().v;
        const r = verkettung();
        const a = Number(l);
        const b = Number(r);
        const beideZahlen = isFinite(a) && isFinite(b);
        l = op === '=' ? (String(l) === String(r))
          : op === '<>' ? String(l) !== String(r)
          : op === '<' ? (beideZahlen ? a < b : String(l) < String(r))
          : op === '>' ? (beideZahlen ? a > b : String(l) > String(r))
          : op === '<=' ? (beideZahlen ? a <= b : String(l) <= String(r))
          : (beideZahlen ? a >= b : String(l) >= String(r));
      }
      return l;
    }

    function verkettung() {
      let l = addition();
      while (istOp('&')) { lesen(); l = String(ohneNull(l)) + String(ohneNull(addition())); }
      return l;
    }

    function addition() {
      let l = multiplikation();
      while (istOp('+') || istOp('-')) {
        const op = lesen().v;
        const r = multiplikation();
        // Eine leere Zelle zaehlt als 0, wie in Excel - sonst waere
        // SUM(A1:A9)+A20 ein Fehler, nur weil A20 noch leer ist.
        const ln = l === null || l === '' ? 0 : l;
        const rn = r === null || r === '' ? 0 : r;
        if (!beideZahl(ln, rn)) return { fehler: true };
        l = op === '+' ? Number(ln) + Number(rn) : Number(ln) - Number(rn);
      }
      return l;
    }

    function multiplikation() {
      let l = potenz();
      while (istOp('*') || istOp('/')) {
        const op = lesen().v;
        const r = potenz();
        if (!beideZahl(l, r)) return { fehler: true };
        if (op === '/' && Number(r) === 0) return { fehler: true };
        l = op === '*' ? Number(l) * Number(r) : Number(l) / Number(r);
      }
      return l;
    }

    function potenz() {
      const l = vorzeichen();
      if (istOp('^')) {
        lesen();
        return Math.pow(Number(ohneNull(l)), Number(ohneNull(potenz())));
      }
      return l;
    }

    function vorzeichen() {
      if (istOp('-')) { lesen(); const v = vorzeichen(); return beideZahl(v, 0) ? -Number(v) : { fehler: true }; }
      if (istOp('+')) { lesen(); return vorzeichen(); }
      return primaer();
    }

    function primaer() {
      const t = lesen();
      if (!t) return { fehler: true };
      if (t.t === 'zahl') return t.v;
      if (t.t === 'bezug') return zelle(t.ref);
      if (t.t === 'name' && istOp('(')) {
        lesen();
        const args = [];
        if (!istOp(')')) {
          for (;;) {
            const a = vergleichung();
            if (a && a.fehler) return { fehler: true };
            if (a && a.bereich) args.push.apply(args, a.bereich);
            else args.push(a);
            if (istOp(',')) { lesen(); continue; }
            break;
          }
        }
        if (!istOp(')')) return { fehler: true };
        lesen();
        const fn = FUNKTIONEN[t.v];
        if (!fn) return { fehler: true, name: t.v };
        try { return fn(args); } catch (e) { return { fehler: true }; }
      }
      if (t.t === 'bereich') {
        // Bereich ausserhalb einer Funktion: nur die linke obere Ecke zaehlt.
        return zelle(t.von);
      }
      if (t.t === 'op' && t.v === '(') {
        const v = vergleichung();
        if (!istOp(')')) return { fehler: true };
        lesen();
        if (v && v.bereich) return zelle(v.bereich[0] && v.bereich[0].von);
        return v;
      }
      return { fehler: true };
    }

    // Ein Bereich in einer Argumentliste: alle Zahlen des Bereichs.
    function vergleichung() {
      const t = tokens[pos];
      if (t && t.t === 'bereich') {
        lesen();
        const out = [];
        for (let r = Math.min(t.von.row, t.bis.row); r <= Math.max(t.von.row, t.bis.row); r++) {
          for (let c = Math.min(t.von.col, t.bis.col); c <= Math.max(t.von.col, t.bis.col); c++) {
            const v = zelle({ row: r, col: c });
            if (v !== null && v !== '') out.push(Number(v) || 0);
          }
        }
        return { bereich: out };
      }
      return vergleich();
    }

    function beideZahl(a, b) {
      if (a && a.fehler) return false;
      if (b && b.fehler) return false;
      if (typeof a === 'boolean' || typeof b === 'boolean') return false;
      return a !== null && a !== '' && b !== null && b !== '' && isFinite(Number(a)) && isFinite(Number(b));
    }

    function ohneNull(v) { return (v === null || v === undefined) ? '' : v; }

    const ergebnis = vergleichung();
    // `false` ist ein gueltiges Ergebnis (A1>9), kein Fehler - deshalb wird
    // auf undefined/null geprueft und nicht auf truthy.
    if (ergebnis === undefined || ergebnis === null || (typeof ergebnis === 'object' && ergebnis.fehler)) {
      return { ok: false, fehler: (ergebnis && ergebnis.name) ? '#NAME?' : '#WERT?' };
    }
    if (ergebnis && ergebnis.bereich) {
      return { ok: false, fehler: '#WERT?' };
    }
    return { ok: true, wert: ergebnis };
  }

  /* Was in der Zelle steht: Zahl, Text oder die Formel als Text. */
  function zelleAnzeigen(zelle) {
    if (!zelle) return '';
    if (zelle.f) {
      const r = auswerten(zelle.f, zelle.__map || null);
      if (!r.ok) return r.fehler;
      if (typeof r.wert === 'number') return String(runden(r.wert, 6));
      return String(r.wert == null ? '' : r.wert);
    }
    if (zelle.v === null || zelle.v === undefined) return '';
    return String(zelle.v);
  }

  /* Wert einer Zelle inklusive Formelaufloesung - fuer den Export. */
  function wertAusgeben(zelle, map) {
    if (!zelle) return '';
    if (zelle.f) {
      const r = auswerten(zelle.f, map || null);
      if (r.ok) return r.wert;
      return zelle.f;
    }
    return zelle.v === null || zelle.v === undefined ? '' : zelle.v;
  }

  /* -- Raster ------------------------------------------------------------ */

  let saveTimer = null;
  let host = null;      // #officeBlocks
  let gridEl = null;
  let formelFeld = null;
  let tabsEl = null;
  let auswahl = 'A1';
  let bearbeitet = null; // { key, td, eingabe }
  let start = { row: 1, col: 1 };

  function scheduleSave(book) {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      requestSave(book);
    }, SAVE_DEBOUNCE);
  }

  function flushSave(book) {
    if (!saveTimer) return;
    clearTimeout(saveTimer); saveTimer = null;
    if (book) requestSave(book);
  }

  function blattVon(book, key) {
    const k = key || KEY_COL;
    const idx = Number(localStorage.getItem(k));
    const sheets = book.office.sheets || [];
    return sheets[idx] || sheets[0] || null;
  }

  function blattIndex(book, blatt) {
    return Math.max(0, (book.office.sheets || []).indexOf(blatt));
  }

  function speichereBlattIndex(book) {
    try { localStorage.setItem(KEY_COL, String(blattIndex(book, blattVon(book)))); } catch (e) { /* privatmodus */ }
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function kopf(row) { return String(row + 1); }

  /* Baut das sichtbare Stueck des Rasters. Grosse Blaetter werden nur im
   * benutzten Bereich plus 20 Zeilen/Spalten gerendert - 40x12 ist die
   * Vorbelegung, ein importiertes Blatt kann aber 1000 Zeilen haben. */
  function zeilenUndSpalten(blatt) {
    let maxRow = start.row;
    let maxCol = start.col;
    for (const key of Object.keys(blatt.cells || {})) {
      const ref = B().cellRefAus(key);
      if (!ref) continue;
      if (ref.row + 1 >= maxRow) maxRow = ref.row + 1;
      if (ref.col + 1 >= maxCol) maxCol = ref.col + 1;
    }
    return {
      rows: Math.max(blatt.rows || 40, Math.min(1000, maxRow + 12)),
      cols: Math.max(blatt.cols || 12, Math.min(100, maxCol + 3)),
    };
  }

  function zelleKey(row, col) { return B().spalteZuBuchstaben(col) + (row + 1); }

  function zeichneGrid(book) {
    const blatt = blattVon(book);
    if (!blatt) return;
    if (!blatt.cells) blatt.cells = {};
    const size = zeilenUndSpalten(blatt);
    const frag = document.createDocumentFragment();
    const tabelle = document.createElement('table');
    tabelle.className = 'fw-sheet-grid';
    tabelle.setAttribute('role', 'grid');

    const kopfZeile = document.createElement('tr');
    const ecke = document.createElement('th');
    ecke.className = 'fw-sheet-corner';
    ecke.textContent = '';
    kopfZeile.appendChild(ecke);
    for (let c = 0; c < size.cols; c++) {
      const th = document.createElement('th');
      th.className = 'fw-sheet-kopf';
      th.textContent = B().spalteZuBuchstaben(c);
      kopfZeile.appendChild(th);
    }
    tabelle.appendChild(kopfZeile);

    for (let r = 0; r < size.rows; r++) {
      const tr = document.createElement('tr');
      const th = document.createElement('th');
      th.className = 'fw-sheet-kopf';
      th.textContent = kopf(r);
      tr.appendChild(th);
      for (let c = 0; c < size.cols; c++) {
        const key = zelleKey(r, c);
        const td = document.createElement('td');
        td.className = 'fw-sheet-zelle';
        td.dataset.key = key;
        td.dataset.row = String(r);
        td.dataset.col = String(c);
        td.setAttribute('role', 'gridcell');
        td.textContent = zelleAnzeigen(mitMap(blatt, blatt.cells[key]));
        tr.appendChild(td);
      }
      tabelle.appendChild(tr);
    }
    frag.appendChild(tabelle);
    gridEl.innerHTML = '';
    gridEl.appendChild(frag);
    zeichneTabs(book);
    markiereAuswahl();
  }

  /* Eine Zelle braucht zum Rechnen das ganze Blatt - deshalb wird der Bezug
   * hier einmal drangehaengt statt in jedem Zugriff neu gebaut. */
  function mitMap(blatt, zelle) {
    if (!zelle) return zelle;
    return Object.assign({}, zelle, { __map: blatt.cells });
  }

  function markiereAuswahl() {
    if (!gridEl) return;
    for (const td of gridEl.querySelectorAll('td.fw-sheet-aktiv')) td.classList.remove('fw-sheet-aktiv');
    const td = gridEl.querySelector('td[data-key="' + auswahl + '"]');
    if (td) {
      td.classList.add('fw-sheet-aktiv');
      td.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
    const blatt = currentView() && blattVon(currentView());
    const zelle = blatt && blatt.cells ? blatt.cells[auswahl] : null;
    if (formelFeld) formelFeld.value = zelle ? (zelle.f ? '=' + zelle.f : String(zelle.v == null ? '' : zelle.v)) : '';
    const bezug = el('sheetRef');
    if (bezug) bezug.textContent = auswahl;
  }

  function zeichneTabs(book) {
    if (!tabsEl) return;
    tabsEl.innerHTML = '';
    (book.office.sheets || []).forEach((s, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'fw-sheet-tab' + (s === blattVon(book) ? ' is-active' : '');
      b.textContent = s.name;
      b.onclick = () => {
        if (bearbeitet) beendenBearbeitung(true);
        state.officeBlatt = i;
        speichereBlattIndex(book);
        auswahl = 'A1';
        zeichneGrid(book);
      };
      b.ondblclick = () => umbenennen(book, i);
      tabsEl.appendChild(b);
    });
    const plus = document.createElement('button');
    plus.type = 'button';
    plus.className = 'fw-sheet-tab fw-sheet-neu';
    plus.textContent = '+ Blatt';
    plus.onclick = () => {
      if (bearbeitet) beendenBearbeitung(true);
      book.office.sheets.push({ id: B().fileName({}, 'x') + Date.now().toString(36), name: 'Tabelle' + (book.office.sheets.length + 1), rows: 40, cols: 12, cells: {} });
      state.officeBlatt = book.office.sheets.length - 1;
      speichereBlattIndex(book);
      auswahl = 'A1';
      requestSave(book);
      zeichneGrid(book);
      sag('Blatt angelegt. Doppelklick auf den Reiter benennt ihn um.');
    };
    tabsEl.appendChild(plus);
  }

  function umbenennen(book, i) {
    const s = (book.office.sheets || [])[i];
    if (!s) return;
    const name = window.prompt('Name des Blattes', s.name);
    if (name == null) return;
    const n = String(name).trim().slice(0, 31);
    if (!n) return;
    if ((book.office.sheets || []).some((x, j) => j !== i && x.name.toLowerCase() === n.toLowerCase())) {
      sag('Dieser Blattname ist schon vergeben.');
      return;
    }
    s.name = n;
    requestSave(book);
    zeichneTabs(book);
  }

  function sag(text) {
    const s = el('officeStatus');
    if (s) s.textContent = text;
  }

  /* -- Bearbeiten -------------------------------------------------------- */

  function beginneBearbeitung(td, startwert) {
    if (bearbeitet) beendenBearbeitung(true);
    const book = currentView();
    const blatt = blattVon(book);
    if (!blatt) return;
    const eingabe = document.createElement('input');
    eingabe.type = 'text';
    eingabe.className = 'fw-sheet-eingabe';
    eingabe.value = startwert;
    td.textContent = '';
    td.appendChild(eingabe);
    eingabe.focus();
    eingabe.setSelectionRange(eingabe.value.length, eingabe.value.length);
    bearbeitet = { td, eingabe, key: td.dataset.key, alt: td.textContent };
    eingabe.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') { ev.preventDefault(); beendenBearbeitung(true); verschiebe(1, 0); }
      else if (ev.key === 'Tab') { ev.preventDefault(); beendenBearbeitung(true); verschiebe(0, ev.shiftKey ? -1 : 1); }
      else if (ev.key === 'Escape') { ev.preventDefault(); beendenBearbeitung(false); }
    });
    eingabe.addEventListener('blur', () => { if (bearbeitet && bearbeitet.eingabe === eingabe) beendenBearbeitung(true); });
  }

  function beendenBearbeitung(uebernehmen) {
    const b = bearbeitet;
    if (!b) return;
    bearbeitet = null;
    const roh = b.eingabe.value;
    b.eingabe.remove();
    const book = currentView();
    const blatt = blattVon(book);
    if (!blatt) return;
    if (uebernehmen) {
      const text = roh.trim();
      if (text.charAt(0) === '=') {
        blatt.cells[b.key] = { f: text.slice(1) };
      } else if (text === '') {
        delete blatt.cells[b.key];
      } else {
        const n = Number(text);
        blatt.cells[b.key] = isFinite(n) && text !== '' ? { v: n } : { v: text };
      }
      scheduleSave(book);
    }
    zeichneGrid(book);
  }

  function verschiebe(dRow, dCol) {
    const td = gridEl && gridEl.querySelector('td[data-key="' + auswahl + '"]');
    if (!td) return;
    const r = Number(td.dataset.row) + dRow;
    const c = Number(td.dataset.col) + dCol;
    const size = zeilenUndSpalten(blattVon(currentView()));
    if (r < 0 || c < 0 || r >= size.rows || c >= size.cols) return;
    const ziel = gridEl.querySelector('td[data-key="' + zelleKey(r, c) + '"]');
    if (!ziel) return;
    auswahl = ziel.dataset.key;
    markiereAuswahl();
    ziel.focus();
  }

  function zelleLoeschen(book, blatt) {
    delete blatt.cells[auswahl];
    scheduleSave(book);
    zeichneGrid(book);
  }

  /* -- Ereignisse -------------------------------------------------------- */

  function onMauszeiger(ev) {
    if (bearbeitet) return;
    const td = ev.target.closest && ev.target.closest('td.fw-sheet-zelle');
    if (!td) return;
    auswahl = td.dataset.key;
    markiereAuswahl();
    const book = currentView();
    const blatt = blattVon(book);
    const zelle = blatt.cells[td.dataset.key];

    if (ev.detail === 2 || ev.altKey) {
      beginneBearbeitung(td, zelle ? (zelle.f ? '=' + zelle.f : String(zelle.v == null ? '' : zelle.v)) : '');
    }
  }

  function onTasten(ev) {
    if (bearbeitet) return;
    const grid = ev.target && ev.target.closest && ev.target.closest('.fw-sheet-grid');
    if (!grid) return;
    const book = currentView();
    const blatt = blattVon(book);
    if (!blatt) return;
    if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 's') { ev.preventDefault(); beendenBearbeitung(true); flushSave(book); return; }
    if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'z') { ev.preventDefault(); sag('Rückgängig gibt es im Blatt nicht – die Datei speichert den Stand.'); return; }
    // Einfache Taste tippt direkt in die markierte Zelle, wie in Excel.
    // F2/Enter öffnen die Zelle mit dem bestehenden Inhalt zum Bearbeiten.
    if (!ev.ctrlKey && !ev.metaKey && !ev.altKey && ev.key.length === 1) {
      const td = grid.querySelector('td[data-key="' + auswahl + '"]');
      if (td) { ev.preventDefault(); beginneBearbeitung(td, ''); }
      return;
    }
    if (ev.key === 'Delete' || ev.key === 'Backspace') { ev.preventDefault(); zelleLoeschen(book, blatt); return; }
    if (ev.key === 'Enter' || ev.key === 'F2') {
      ev.preventDefault();
      const td = grid.querySelector('td[data-key="' + auswahl + '"]');
      if (!td) return;
      // Bearbeiten heisst: der Inhalt steht in der Formelzeile, nicht das
      // gerechnete Ergebnis - sonst wuerde =A1+B1 beim Bearbeiten zu 10.
      const zelle = blatt.cells[auswahl];
      const startwert = zelle ? (zelle.f ? '=' + zelle.f : String(zelle.v == null ? '' : zelle.v)) : '';
      beginneBearbeitung(td, startwert);
      return;
    }
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp' || ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') {
      ev.preventDefault();
      verschiebe(ev.key === 'ArrowDown' ? 1 : ev.key === 'ArrowUp' ? -1 : 0, ev.key === 'ArrowRight' ? 1 : ev.key === 'ArrowLeft' ? -1 : 0);
    }
  }

  function onFormelLeiste() {
    if (!formelFeld) return;
    const book = currentView();
    const blatt = blattVon(book);
    if (!blatt) return;
    if (bearbeitet) beendenBearbeitung(true);
    const text = formelFeld.value.trim();
    if (text.charAt(0) === '=') blatt.cells[auswahl] = { f: text.slice(1) };
    else if (text === '') delete blatt.cells[auswahl];
    else {
      const n = Number(text);
      blatt.cells[auswahl] = isFinite(n) ? { v: n } : { v: text };
    }
    scheduleSave(book);
    zeichneGrid(book);
  }

  /* -- XLSX -------------------------------------------------------------- */

  function pruefeArt(book) {
    if (!book) { sag('Keine Tabelle geöffnet.'); return false; }
    if (!book.office || book.office.kind !== 'sheet') { sag('XLSX gibt es nur für Tabellen.'); return false; }
    return true;
  }

  async function importXlsx(datei) {
    const book = currentView();
    if (!pruefeArt(book)) return;
    const engine = window.FederwerkOfficeEngine;
    const bridge = window.FederwerkOfficeBridge;
    if (!engine || !bridge) { sag('Office-Engine fehlt – bitte Seite neu laden.'); return; }
    sag('XLSX wird gelesen …');
    const r = await engine.xlsxToJson(new Uint8Array(await datei.arrayBuffer()));
    if (!r.ok) { sag('Import fehlgeschlagen: ' + r.error); return; }
    let uebertragen;
    try {
      uebertragen = bridge.fromSheetJson(r.value);
    } catch (e) {
      sag('Import fehlgeschlagen: ' + (e && e.message ? e.message : String(e)));
      return;
    }
    book.office.sheets = uebertragen.sheets;
    if (uebertragen.title) book.title = uebertragen.title;
    requestSave(book);
    auswahl = 'A1';
    state.officeBlatt = 0;
    speichereBlattIndex(book);
    zeichneGrid(book);
    const titelFeld = el('officeTitle');
    if (titelFeld) titelFeld.textContent = book.title;
    sag('Importiert: ' + uebertragen.sheets.length + ' Blatt/Blätter aus ' + datei.name +
        (uebertragen.warnungen.length ? ' – ' + uebertragen.warnungen[0] : ''));
  }

  async function exportXlsx() {
    const book = currentView();
    if (!pruefeArt(book)) return;
    const engine = window.FederwerkOfficeEngine;
    const bridge = window.FederwerkOfficeBridge;
    if (!engine || !bridge) { sag('Office-Engine fehlt – bitte Seite neu laden.'); return; }
    if (bearbeitet) beendenBearbeitung(true);
    flushSave(book);
    sag('XLSX wird erzeugt …');
    const r = await engine.jsonToXlsx(bridge.toSheetJson(book));
    if (!r.ok) { sag('Export fehlgeschlagen: ' + r.error); return; }
    const name = bridge.fileName(book, 'xlsx');
    const blob = new Blob([r.value], { type: XLSX_MIME });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
    sag('Exportiert: ' + name);
    return name;
  }

  /* -- Aufbau ------------------------------------------------------------ */

  function aufbauen(book) {
    host = el('officeBlocks');
    if (!host) return;
    host.innerHTML = '';

    const leiste = document.createElement('div');
    leiste.className = 'fw-sheetleiste';

    const ref = document.createElement('span');
    ref.className = 'fw-sheet-ref';
    ref.id = 'sheetRef';
    ref.textContent = 'A1';
    leiste.appendChild(ref);

    formelFeld = document.createElement('input');
    formelFeld.type = 'text';
    formelFeld.className = 'fw-sheet-formel';
    formelFeld.placeholder = 'Wert oder =SUM(A1:A9)';
    formelFeld.setAttribute('aria-label', 'Formelzeile');
    formelFeld.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') { ev.preventDefault(); onFormelLeiste(); }
    });
    leiste.appendChild(formelFeld);

    const entwurf = document.createElement('span');
    entwurf.className = 'fw-sheet-entwurf';
    entwurf.textContent = 'Formeln rechnen hier Zahl, Text, + - * / ^ und SUM/AVERAGE/MIN/MAX/COUNT/COUNTA/ROUND/ABS/SQRT.';
    leiste.appendChild(entwurf);
    host.appendChild(leiste);

    gridEl = document.createElement('div');
    gridEl.className = 'fw-sheet-scroll';
    gridEl.tabIndex = 0;
    host.appendChild(gridEl);

    tabsEl = document.createElement('div');
    tabsEl.className = 'fw-sheet-tabs';
    host.appendChild(tabsEl);

    gridEl.addEventListener('click', onMauszeiger);
    gridEl.addEventListener('dblclick', onMauszeiger);
    gridEl.addEventListener('keydown', onTasten);
    formelFeld.addEventListener('blur', onFormelLeiste);

    zeichneGrid(book);
  }

  /* Von office-writer.js aufgerufen, wenn die Art wechselt. */
  function open(book) {
    if (!book || !book.office || book.office.kind !== 'sheet') return false;
    host = el('officeBlocks');
    if (!host) return false;
    if (typeof state !== 'undefined') state.officeBlatt = Number(localStorage.getItem(KEY_COL) || 0);
    aufbauen(book);
    sag('Tabelle: Zelle anklicken und tippen, Doppelklick bearbeitet, Tab/Enter wandern.');
    return true;
  }

  function close() {
    if (bearbeitet) beendenBearbeitung(true);
    const book = currentView();
    if (book) flushSave(book);
  }

  if (typeof window !== 'undefined') {
    window.FederwerkOfficeSheet = {
      open, close, auswerten, zelleAnzeigen, wertAusgeben, tokenisieren,
      importXlsx, exportXlsx, XLSX_MIME, SAVE_DEBOUNCE,
      zelleKey, zeilenUndSpalten,
    };
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      auswerten, tokenisieren, zelleAnzeigen, wertAusgeben, zelleKey, zeilenUndSpalten,
      XLSX_MIME, SAVE_DEBOUNCE,
    };
  }
})();