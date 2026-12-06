/* Federwerk Office Bridge -- Mapping zwischen Federwerks Office-Modell und dem
 * JSON-Vertrag der WordCraft-Crates (office-wasm).
 *
 * office-engine.js kann Bytes in JSON wandeln und zurueck, weiss aber nichts
 * ueber Federwerks Blockstruktur. Dieses Modul ist die Uebersetzung:
 *
 *   toDocJson(buch)      -> JSON-String fuer jsonToDocx()
 *   fromDocJson(json)    -> { title, blocks, warnungen } fuer den Writer
 *
 * Bewusst reines Logikmodul ohne DOM-Zugriff, damit es unter `node --test`
 * lauffaehig ist und dieselbe Datei im Browser laedt.
 *
 * Der JSON-Vertrag ist aus wordcraft-doc @ db0cfed festgeschrieben:
 *   Document { body: [Block], core: CoreProps, ... }   serde(default, camelCase)
 *   Block     = { kind: "para" | "table", ... }        intern getaggte Enum
 *   Paragraph { text: String, runs: [{ len, props }], props: { style, ... } }
 *   CharProps { bold, italic, strike, ... }             Option<bool>
 *
 * Was bewusst nicht abgebildet wird und warum:
 * - Unterstreichung: CharProps.underline ist eine Enum, deren Variante hier
 *   nicht verifiziert ist. Rate ich nicht, also geht sie beim Export verloren
 *   (der Text bleibt, die Linie nicht).
 * - Tabellen: Block::Table traegt Zeilen/Cells, deren Serialize-Form hier nicht
 *   geoeffnet wurde. Beim Import werden sie flach als Text uebernommen und
 *   gemeldet, statt Zeilen zu erfinden.
 * - Numbering fuer ol: ParaProps.numbering braucht eine vollstaendige
 *   Numbering-Definition. Statt zu raten, gehen beide Listentypen als
 *   ListParagraph raus (gueltiger eingebauter Style) und kommen als ul zurueck.
 */
(function () {
  'use strict';

  /* WordCraft-Style-IDs der eingebauten Stylesheet. */
  const HEADING_STYLE = { h1: 'Heading1', h2: 'Heading2', h3: 'Heading3' };
  const STYLE_TYPE = { Heading1: 'h1', Heading2: 'h2', Heading3: 'h3', ListParagraph: 'ul' };
  const LIST_STYLE = 'ListParagraph';

  /* WordCraft kennt keinen Trennblock. 'hr' wird deshalb als Absatz mit genau
   * diesem Text abgebildet - im Word sieht man eine Zeile Bindestriche, und der
   * Round-Trip laesst den Block wieder zu hr werden. */
  const HR_MARK = '---';

  const BLOCK_TYPES = ['p', 'h1', 'h2', 'h3', 'ul', 'ol', 'quote', 'code', 'hr'];

  let zaehler = 0;
  function uid(prefix) {
    zaehler += 1;
    return prefix + '_b' + zaehler;
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  /* Nur die Entities, die WordCraft bzw. der Writer erzeugen. */
  function decodeEntities(s) {
    return String(s == null ? '' : s)
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&nbsp;/g, '\u00a0')
      .replace(/&amp;/g, '&');
  }

  /* Zerlegt Inline-HTML in Textstuecke mit Auszeichnung. Unbekannte Tags
   * (a, span, ...) zaehlen als transparent - ihr Text bleibt erhalten. */
  function tokensFromHtml(html) {
    const out = [];
    const st = { bold: 0, italic: 0, strike: 0 };
    const re = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)\b[^>]*>|([^<]+)/g;
    let m;
    while ((m = re.exec(String(html == null ? '' : html))) !== null) {
      if (m[3] !== undefined) {
        const t = decodeEntities(m[3]);
        if (t) out.push({ text: t, bold: st.bold > 0, italic: st.italic > 0, strike: st.strike > 0 });
        continue;
      }
      const schliessend = m[1] === '/';
      const tag = m[2].toLowerCase();
      if (tag === 'strong' || tag === 'b') st.bold = Math.max(0, st.bold + (schliessend ? -1 : 1));
      else if (tag === 'em' || tag === 'i') st.italic = Math.max(0, st.italic + (schliessend ? -1 : 1));
      else if (tag === 's' || tag === 'strike' || tag === 'del') st.strike = Math.max(0, st.strike + (schliessend ? -1 : 1));
    }
    return out;
  }

  /* Vereinheitlicht die Auszeichnung direkt benachbarter Stuecke, damit die
   * Runs nicht ueber jedes Wort zerreissen. */
  function runsFromTokens(tokens) {
    const runs = [];
    let sigs = [];
    for (const t of tokens) {
      const props = {};
      if (t.bold) props.bold = true;
      if (t.italic) props.italic = true;
      if (t.strike) props.strike = true;
      // Signatur statt Objektvergleich: die Runs bleiben schlichte Daten.
      const sig = (props.bold ? 'b' : '') + (props.italic ? 'i' : '') + (props.strike ? 's' : '');
      const last = runs[runs.length - 1];
      if (last && sigs[sigs.length - 1] === sig) last.len += t.text.length;
      else { runs.push({ len: t.text.length, props }); sigs.push(sig); }
    }
    // Ohne jede Auszeichnung gibt es nichts zu formatieren: leere Runs.
    return sigs.some((s) => s) ? runs : [];
  }

  function runsToHtml(text, runs) {
    if (!Array.isArray(runs) || !runs.length) return escapeHtml(text);
    let out = '';
    let pos = 0;
    for (const r of runs) {
      const len = Math.max(0, Number(r && r.len) || 0);
      if (!len) continue;
      const stueck = String(text).slice(pos, pos + len);
      pos += len;
      if (stueck) out += verpacken(stueck, r.props);
    }
    if (pos < String(text).length) out += escapeHtml(String(text).slice(pos));
    return out;
  }

  function verpacken(text, props) {
    let h = escapeHtml(text);
    if (!props) return h;
    if (props.strike) h = '<s>' + h + '</s>';
    if (props.italic) h = '<em>' + h + '</em>';
    if (props.bold) h = '<strong>' + h + '</strong>';
    return h;
  }

  function textAusNode(node, acc) {
    if (node == null) return acc;
    if (typeof node === 'string') { acc.push(node); return acc; }
    if (Array.isArray(node)) { for (const n of node) textAusNode(n, acc); return acc; }
    if (typeof node !== 'object') return acc;
    if (typeof node.text === 'string') acc.push(node.text);
    else if (typeof node.html === 'string') acc.push(node.html.replace(/<[^>]*>/g, ''));
    for (const k of Object.keys(node)) {
      if (k === 'text' || k === 'html' || k === 'props') continue;
      const v = node[k];
      if (v && typeof v === 'object') textAusNode(v, acc);
    }
    return acc;
  }

  /* Federwerk-Buch -> Document.body */
  function toBody(blocks) {
    const body = [];
    for (const b of blocks || []) {
      const type = BLOCK_TYPES.indexOf(b && b.type) >= 0 ? b.type : 'p';
      if (type === 'hr') {
        body.push({ kind: 'para', text: HR_MARK, runs: [] });
        continue;
      }
      const tokens = tokensFromHtml(b.html);
      const para = { kind: 'para', text: tokens.map((t) => t.text).join(''), runs: runsFromTokens(tokens) };
      const props = {};
      if (HEADING_STYLE[type]) props.style = HEADING_STYLE[type];
      else if (type === 'ul' || type === 'ol') props.style = LIST_STYLE;
      if (Object.keys(props).length) para.props = props;
      body.push(para);
    }
    if (!body.length) body.push({ kind: 'para', text: '', runs: [] });
    return body;
  }

  function toDocJson(book) {
    const o = (book && book.office) || {};
    const doc = { body: toBody(o.blocks) };
    const titel = String((book && book.title) || '').trim();
    if (titel) doc.core = { title: titel };
    return JSON.stringify(doc);
  }

  /* Document.body -> Federwerk-Bloecke */
  function toBlocks(body) {
    const blocks = [];
    let tabellen = 0;
    for (const b of body || []) {
      if (!b || typeof b !== 'object') continue;
      if (b.kind === 'table') {
        tabellen += 1;
        const text = textAusNode(b, []).join(' ').replace(/[ \t]+/g, ' ').trim();
        if (text) blocks.push({ id: uid('b'), type: 'p', html: escapeHtml(text) });
        continue;
      }
      if (b.kind !== 'para') continue;
      const text = String(b.text == null ? '' : b.text);
      if (text.trim() === HR_MARK) {
        blocks.push({ id: uid('b'), type: 'hr', html: '' });
        continue;
      }
      const style = b.props && b.props.style ? String(b.props.style) : '';
      blocks.push({
        id: uid('b'),
        type: STYLE_TYPE[style] || 'p',
        html: runsToHtml(text, Array.isArray(b.runs) ? b.runs : []),
      });
    }
    if (!blocks.length) blocks.push({ id: uid('b'), type: 'p', html: '' });
    const warnungen = [];
    if (tabellen) {
      warnungen.push(tabellen + ' Tabelle(n) als Text uebernommen - WordCraft liefert sie zurueck, der Writer zeigt sie flach.');
    }
    return { blocks, warnungen };
  }

  function fromDocJson(json) {
    const doc = typeof json === 'string' ? JSON.parse(json) : json;
    if (!doc || typeof doc !== 'object') throw new Error('Kein WordCraft-Dokument.');
    const ergebnis = toBlocks(Array.isArray(doc.body) ? doc.body : []);
    const titel = doc.core && doc.core.title ? String(doc.core.title) : '';
    return { title: titel, blocks: ergebnis.blocks, warnungen: ergebnis.warnungen };
  }

  /* Dateiname fuer den Download. */
  function fileName(book, ext) {
    const roh = String((book && book.title) || 'dokument')
      .replace(/[\\/:*?"<>|]+/g, '-')
      .replace(/\s+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 60);
    return (roh || 'dokument') + '.' + ext;
  }

  /* -- Tabelle: GridCraft --------------------------------------------------
   *
   * Der JSON-Vertrag ist aus gridcraft @ c6b6f4 festgeschrieben:
   *   Workbook { sheets: [Sheet], styles, theme, calc, props, ... }
   *   Sheet     { name, cells: CellStore, merges, freeze, ... }
   *   CellStore { bands: { "<bandNr>": { rows: { "<rowNr>": { "<colNr>": Cell } } } } }
   *   Cell      { value: Value, formula: Option<Formula>, style: StyleId }
   *   Value     = {"t":"Number","v":1.5} | {"t":"Text","v":"…"} | {"t":"Bool",…}
   *             | {"t":"Error",…} | {"t":"Empty"}
   *
   * Warum der Zellenspeicher hier von Hand gebaut wird: GridCraft speichert
   * Zellen in 64-Zeilen-Baendern, weil die Berechnung Kopien braucht. Fuer den
   * Dateicontract ist das eine reine Implementierungsdetail - der JSON-Vertrag
   * sieht es aber, also wird es geschrieben und gelesen. Federwerk speichert
   * dagegen flach "A1" -> { v, f }, siehe OfficeDoc.normalize.
   *
   * Bewusst nicht abgebildet: Formeln werden als Text durchgereicht. GridCraft
   * berechnet sie beim Oeffnen neu; Federwerk speichert nur, was getippt wurde.
   */
  const XLSX_BAND = 64;

  /* PrintSettings steht nicht auf serde(default) - es sind also alle Felder
   * Pflicht, auch wenn Federwerk das Drucken nicht anbietet. */
  const PRINT_MIN = {
    orientation: 'Portrait', paper: 'Letter',
    margins: [0.7, 0.7, 0.75, 0.75, 0.3, 0.3],
    print_area: null, title_rows: null, title_cols: null,
    scale: 100, fit_to: null,
    gridlines: false, headings: false, center_h: false, center_v: false,
    header: '', footer: '', row_breaks: [], col_breaks: [],
  };

  const SHEET_MIM = {
    cols: {}, rows: {}, default_col_width: 64.0, default_row_height: 20.0,
    merges: [], freeze: null, tab_color: null, visibility: 'Visible',
    show_gridlines: true, show_headings: true, show_formulas: false, show_zeros: true,
    right_to_left: false, zoom: 100, cond_formats: [], validations: [], tables: [],
    autofilter: null, comments: {}, hyperlinks: {}, charts: [], images: [], shapes: [],
    sparklines: [], pivots: [], protection: null,
    print: PRINT_MIN,
    view_active: { row: 0, col: 0 }, view_top_left: { row: 0, col: 0 },
  };

  /* Der Serde-Vertrag kennt kein serde(default) auf Workbook: jedes Feld hier
   * ist Pflicht, sonst scheitert der Export schon am Deserialisieren. */
  const THEME_MIN = {
    name: 'Craft',
    colors: [0xFFFFFF, 0x000000, 0xE8E8E8, 0x0E2841, 0x156082, 0xE97132,
             0x196B24, 0x0F9ED5, 0xA02B93, 0x4EA72E, 0x467886, 0x96607D],
    major_font: 'Calibri', minor_font: 'Calibri',
  };

  const WORKBOOK_MIN = {
    names: [], theme: THEME_MIN, date_system: 'D1900',
    calc: {
      mode: 'Automatic', iterative: false, max_iterations: 100,
      max_change: 0.001, precision_as_displayed: false,
    },
    active_sheet: 0, protected_structure: false, custom_lists: [], cell_styles: [],
  };

  /* Style 0 ist in GridCraft immer die Standardschrift. */
  const STYLE_MIN = {
    font: { name: 'Calibri', size: 11.0, bold: false, italic: false,
            underline: 'None', strike: false, color: 'Auto', vert: 'Baseline' },
    fill: { pattern: 'None', fg: 'Auto', bg: 'Auto' },
    borders: {
      left: { style: 'None', color: 'Auto' }, right: { style: 'None', color: 'Auto' },
      top: { style: 'None', color: 'Auto' }, bottom: { style: 'None', color: 'Auto' },
      diag_down: { style: 'None', color: 'Auto' }, diag_up: { style: 'None', color: 'Auto' },
    },
    align: { h: 'General', v: 'Bottom', wrap: false, shrink: false, indent: 0, rotation: 0 },
    num_fmt: 'General',
    protection: { locked: true, hidden: false },
  };

  /* 0 -> A, 26 -> AA. */
  function spalteZuBuchstaben(spalte) {
    let n = Number(spalte);
    if (!isFinite(n) || n < 0) return 'A';
    let s = '';
    n = Math.floor(n);
    do { s = String.fromCharCode(65 + (n % 26)) + s; n = Math.floor(n / 26) - 1; } while (n >= 0);
    return s;
  }

  function spalteAusBuchstaben(text) {
    const s = String(text == null ? '' : text).toUpperCase();
    let n = 0;
    for (const ch of s) {
      const c = ch.charCodeAt(0) - 64;
      if (c < 1 || c > 26) return -1;
      n = n * 26 + c;
    }
    return n - 1;
  }

  /* "B7" -> { row: 6, col: 1 }. -1, wenn keine A1-Adresse. */
  function cellRefAus(text) {
    const m = /^\$?([A-Za-z]+)\$?(\d+)$/.exec(String(text == null ? '' : text).trim());
    if (!m) return null;
    const col = spalteAusBuchstaben(m[1]);
    const row = parseInt(m[2], 10) - 1;
    if (col < 0 || row < 0) return null;
    return { row, col };
  }

  function cellRefA1(ref) {
    return spalteZuBuchstaben(ref && ref.col) + ((ref && ref.row != null ? ref.row : 0) + 1);
  }

  /* Ein Zelleneintrag aus Federwerk: Zahl, Text, Formel oder leer. */
  function zelleAusFederwerk(raw) {
    const zelle = (raw && typeof raw === 'object') ? raw : { v: raw };
    const formel = zelle.f != null ? String(zelle.f) : '';
    let wert = zelle.v;
    if (formel && !isFinite(Number(wert))) wert = '';
    if (wert === null || wert === undefined || wert === '') return null;
    if (typeof wert === 'boolean') return { t: 'Bool', v: wert };
    const n = typeof wert === 'number' ? wert : Number(wert);
    if (isFinite(n) && String(wert).trim() !== '') return { t: 'Number', v: n };
    return { t: 'Text', v: String(wert) };
  }

  function zelleNachFederwerk(cell) {
    const out = {};
    const wert = cell && cell.value ? cell.value : { t: 'Empty' };
    if (wert.t === 'Number') out.v = wert.v;
    else if (wert.t === 'Text') out.v = wert.v;
    else if (wert.t === 'Bool') out.v = wert.v;
    const f = cell && cell.formula && cell.formula.text ? String(cell.formula.text) : '';
    if (f) out.f = f;
    return out;
  }

  /* Federwerk-Blatt -> CellStore */
  function toCellStore(cells) {
    const bands = {};
    for (const key of Object.keys(cells || {})) {
      const ref = cellRefAus(key);
      if (!ref) continue;
      const wert = zelleAusFederwerk(cells[key]);
      const formel = (cells[key] && typeof cells[key] === 'object' && cells[key].f != null) ? String(cells[key].f) : '';
      if (!wert && !formel) continue;
      const zelle = { value: wert || { t: 'Empty' }, formula: null, style: 0 };
      if (formel) zelle.formula = { text: formel, array: null };
      const band = Math.floor(ref.row / XLSX_BAND);
      if (!bands[band]) bands[band] = { rows: {} };
      const rk = String(ref.row);
      if (!bands[band].rows[rk]) bands[band].rows[rk] = {};
      bands[band].rows[rk][String(ref.col)] = zelle;
    }
    let len = 0;
    for (const b of Object.keys(bands)) len += Object.keys(bands[b].rows).reduce((n, r) => n + Object.keys(bands[b].rows[r]).length, 0);
    return { bands, len };
  }

  /* CellStore -> Federwerk-Zellen ("A1" -> { v, f }) */
  function fromCellStore(store) {
    const out = {};
    const bands = (store && store.bands) || {};
    for (const bk of Object.keys(bands)) {
      const rows = bands[bk].rows || {};
      for (const rk of Object.keys(rows)) {
        const cols = rows[rk] || {};
        for (const ck of Object.keys(cols)) {
          const zelle = zelleNachFederwerk(cols[ck]);
          const leer = (zelle.v === undefined || zelle.v === '') && !zelle.f;
          if (leer) continue;
          out[spalteZuBuchstaben(Number(ck)) + (Number(rk) + 1)] = zelle;
        }
      }
    }
    return out;
  }

  /* Federwerk merkt sich rows/cols als Rastergroesse (40x12), GridCraft als
   * Zeilen- und Spalten-Groessen je Linie. Deshalb wird die Rastergroesse
   * nicht mitgeschickt: GridCraft legt die Flaeche aus den Zellen an, und
   * leere Zeilen/Spalten stehen in XLSX ohnehin nicht im Blatt. */
  function toSheet(sheet) {
    return Object.assign({}, SHEET_MIM, {
      name: String((sheet && sheet.name) || 'Tabelle1'),
      cells: toCellStore(sheet && sheet.cells),
    });
  }

  /* Zuordnung Federwerk-Blatt <-> GridCraft-Blatt richtet sich nach Position und
   * dann nach Name: nach einem Export kommen die Blaetter in derselben
   * Reihenfolge zurueck, ein einzelnes umbenanntes Blatt bleibt auffindbar. */
  function fromSheets(sheets, quelle) {
    const out = [];
    for (let i = 0; i < (quelle || []).length; i++) {
      const q = quelle[i];
      const cellRef = q && q.cells && q.cells[0];
      const ref = cellRef ? cellRefAus(cellRef) : null;
      const keys = ref ? Object.keys(q.cells) : [];
      let rows = 40;
      let cols = 12;
      if (keys.length) {
        let maxR = 0;
        let maxC = 0;
        for (const k of keys) {
          const r2 = cellRefAus(k);
          if (!r2) continue;
          maxR = Math.max(maxR, r2.row);
          maxC = Math.max(maxC, r2.col);
        }
        rows = Math.max(20, Math.min(1000, maxR + 20));
        cols = Math.max(8, Math.min(100, maxC + 4));
      }
      out.push({
        id: (i + 1) + '_g' + i,
        name: String(q && q.name ? q.name : 'Tabelle' + (i + 1)).slice(0, 31) || 'Tabelle' + (i + 1),
        rows, cols,
        cells: fromCellStore(q && q.cells),
      });
    }
    return out;
  }

  function toSheetJson(book) {
    const o = (book && book.office) || {};
    const wb = {
      sheets: (o.sheets || []).map(toSheet),
      styles: { styles: [STYLE_MIN] },
      theme: THEME_MIN,
      props: {
        title: String((book && book.title) || ''),
        subject: '', author: '', company: '', keywords: '', description: '',
      },
    };
    Object.assign(wb, WORKBOOK_MIN, { sheets: wb.sheets });
    return JSON.stringify(wb);
  }

  function fromSheetJson(json) {
    const roh = typeof json === 'string' ? JSON.parse(json) : json;
    const wb = (roh && roh.workbook) ? roh.workbook : roh;
    if (!wb || !Array.isArray(wb.sheets)) throw new Error('Keine GridCraft-Arbeitsmappe.');
    const sheets = fromSheets(wb.sheets, wb.sheets);
    if (!sheets.length) sheets.push({ id: '1_g0', name: 'Tabelle1', rows: 40, cols: 12, cells: {} });
    const titel = wb.props && wb.props.title ? String(wb.props.title) : '';
    const warnungen = Array.isArray(roh && roh.warnings) ? roh.warnings.map(String) : [];
    return { title: titel, sheets, warnungen };
  }

  /* -- Präsentation: DeckCraft -------------------------------------------
   *
   * Vertrag aus deckcraft @ 286ff74:
   *   Presentation { slideSize: {width,height}, slides: [Slide], masters: [Master] }
   *   Slide  { id, layout, name, shapes: [Shape] }
   *   Shape  { id, xfrm: {x,y,w,h}, kind: {"type":"shape"}, geom,
   *            text: { paragraphs: [{ runs: [{ text }] }] } }
   *
   * Alle beteiligten Structs sind serde(default), deshalb reicht fuer den
   * Export ein Master mit einem Layout. Federwerks Folien speichern Textfelder
   * in Prozent der Folienflaeche (0..100), DeckCraft in Punkten.
   */
  const DECK_W = 960;
  const DECK_H = 540;

  function textBodyAus(text) {
    const zeilen = String(text == null ? '' : text).split(/\n+/);
    return { paragraphs: zeilen.map((z) => ({ level: 0, runs: z ? [{ text: z }] : [] })) };
  }

  function textAusBody(body) {
    if (!body || !Array.isArray(body.paragraphs)) return '';
    return body.paragraphs
      .map((p) => (p && Array.isArray(p.runs) ? p.runs.map((r) => (r && r.text != null ? String(r.text) : '')).join('') : ''))
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function toShapes(items) {
    const shapes = [];
    let id = 1;
    for (const it of items || []) {
      const text = String(it && it.text != null ? it.text : '');
      const x = (Number(it && it.x) || 0) / 100 * DECK_W;
      const y = (Number(it && it.y) || 0) / 100 * DECK_H;
      const w = Math.max(4, (Number(it && it.w) || 20) / 100 * DECK_W);
      const h = Math.max(3, (Number(it && it.h) || 10) / 100 * DECK_H);
      shapes.push({
        id: id++,
        name: 'Textfeld ' + id,
        xfrm: { x, y, w, h },
        kind: { type: 'shape' },
        geom: { kind: 'preset', name: 'rect' },
        text: textBodyAus(text),
        textBox: true,
      });
    }
    return shapes;
  }

  function fromShapes(shapes) {
    const out = [];
    for (const sh of shapes || []) {
      if (!sh || typeof sh !== 'object') continue;
      const x = sh.xfrm && typeof sh.xfrm.x === 'number' ? sh.xfrm : null;
      const text = textAusBody(sh.text);
      if (!text && !x) continue;
      out.push({
        text,
        x: x ? Math.min(100, Math.max(0, x.x / DECK_W * 100)) : 8,
        y: x ? Math.min(100, Math.max(0, x.y / DECK_H * 100)) : 12,
        w: x ? Math.min(100, Math.max(4, x.w / DECK_W * 100)) : 84,
        h: x ? Math.min(100, Math.max(3, x.h / DECK_H * 100)) : 16,
      });
    }
    return out;
  }

  function toMaster() {
    return {
      id: 1,
      name: 'Federwerk',
      shapes: [],
      layouts: [{ id: 1, name: 'Leer', kind: 'blank', shapes: [], showMasterShapes: true }],
    };
  }

  function toDeckJson(book) {
    const o = (book && book.office) || {};
    const slides = (o.slides || []).map((sl, i) => ({
      id: i + 1,
      layout: 1,
      name: String(sl && sl.name ? sl.name : 'Folie ' + (i + 1)),
      shapes: toShapes(sl && sl.items),
      showMasterShapes: true,
      notes: { paragraphs: [] },
      comments: [],
      animations: [],
    }));
    const pres = {
      slideSize: { width: DECK_W, height: DECK_H },
      slides,
      masters: [toMaster()],
      sections: [],
      customShows: [],
      props: { title: String((book && book.title) || ''), revision: 0 },
      media: [],
      nextId: 1000,
    };
    return JSON.stringify(pres);
  }

  function fromDeckJson(json) {
    const p = typeof json === 'string' ? JSON.parse(json) : json;
    if (!p || !Array.isArray(p.slides)) throw new Error('Keine DeckCraft-Präsentation.');
    const slides = p.slides.map((sl, i) => ({
      id: (i + 1) + '_d' + i,
      name: String((sl && sl.name) || 'Folie ' + (i + 1)),
      items: fromShapes(sl && sl.shapes),
    }));
    if (!slides.length) slides.push({ id: '1_d0', name: 'Folie 1', items: [] });
    const titel = p.props && p.props.title ? String(p.props.title) : '';
    // Nur Shapes mit Text uebernehmen: Bilder, Diagramme und Tabellen kann der
    // Federwerk-Editor nicht anzeigen, sie verschwinden sonst lautlos.
    const ohneText = slides.reduce((n, sl) => n + sl.items.filter((it) => !it.text.trim()).length, 0);
    const warnungen = ohneText ? [ohneText + ' leere(r) Textfeld(er) importiert – Bilder und Diagramme werden nicht übernommen.'] : [];
    return { title: titel, slides, warnungen };
  }

  const Bridge = {
    toDocJson, fromDocJson, toSheetJson, fromSheetJson, toDeckJson, fromDeckJson, fileName,
    toBody, toBlocks, tokensFromHtml, runsFromTokens, runsToHtml, escapeHtml, decodeEntities,
    spalteZuBuchstaben, spalteAusBuchstaben, cellRefAus, cellRefA1,
    toCellStore, fromCellStore, toSheet, fromShapes, toShapes,
    HEADING_STYLE, STYLE_TYPE, LIST_STYLE, HR_MARK, BLOCK_TYPES,
  };

  if (typeof window !== 'undefined') window.FederwerkOfficeBridge = Bridge;
  if (typeof module !== 'undefined' && module.exports) module.exports = Bridge;
})();