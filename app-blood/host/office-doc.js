/* Huelle um Blood (src/office.blood). Schnittstelle wie js/office-doc.js.
 * Hier bleiben Anlegen und Reparieren der Buchobjekte (IDs, Uhr, Objektidentitaet). */
(function () {
  'use strict';
  const P = typeof module !== 'undefined' && module.exports ? require('./import-pack.js') : globalThis.FederImport;

  const KINDS = { doc: 'Dokument', sheet: 'Tabelle', slides: 'Präsentation', web: 'HTML-Webseite' };
  const BLOCK_TYPES = ['p', 'h1', 'h2', 'h3', 'ul', 'ol', 'quote', 'code', 'hr'];

  let seq = 0;
  function uid(prefix) {
    seq += 1;
    return prefix + '-' + Date.now().toString(36) + '-' + seq.toString(36);
  }

  function isOfficeBook(b) {
    return !!(b && b.office && typeof b.office === 'object' && Object.hasOwn(KINDS, b.office.kind));
  }

  const stripHtml = (html) => P.text(380, String(html == null ? '' : html));

  function block(type, html) {
    return { id: uid('b'), type: BLOCK_TYPES.includes(type) ? type : 'p', html: html || '' };
  }

  /* Ein neues Office-Buch anlegen. `pages` bleibt bewusst leer: der
   * Handschrift-Pfad erwartet Seiten, Office-Bucher haben keine. */
  function create(kind, title) {
    const k = KINDS[kind] ? kind : 'doc';
    const t = String(title == null ? '' : title).trim() || (KINDS[k] + ' 1');
    const now = Date.now();
    const book = {
      id: uid('o'),
      title: t,
      createdAt: now,
      updatedAt: now,
      pages: [],
      office: { kind: k },
    };
    if (k === 'doc') book.office.blocks = [block('p', '')];
    if (k === 'sheet') book.office.sheets = [{ id: uid('s'), name: 'Tabelle1', rows: 40, cols: 12, cells: {} }];
    if (k === 'slides') book.office.slides = [{ id: uid('d'), name: 'Folie 1', items: [{ text: '', x: 8, y: 12, w: 84, h: 16 }] }];
    if (k === 'web') Object.assign(book.office, { source: '<h1>Meine Webseite</h1>\n<p>Hier beginnt deine Idee.</p>', revision: 1, previous: null });
    return book;
  }

  /* Reparatur beim Laden: alte oder von Hand bearbeitete Bucher muessen nicht
   * crashen. Fehlende Felder werden ergaenzt, kaputte Absatztypen auf 'p'
   * gesetzt. */
  function normalize(book) {
    if (!isOfficeBook(book)) return book;
    const o = book.office;
    if (o.kind === 'doc') {
      if (!Array.isArray(o.blocks) || !o.blocks.length) o.blocks = [block('p', '')];
      o.blocks = o.blocks.map((b) => {
        const t = b && BLOCK_TYPES.includes(b.type) ? b.type : 'p';
        return { id: (b && b.id) || uid('b'), type: t, html: String((b && b.html) || '') };
      });
      // Trennlinien sind nicht editierbar: sonst gaebe es nichts zum Tippen.
      if (o.blocks.every((b) => b.type === 'hr')) o.blocks.push(block('p', ''));
    } else if (o.kind === 'sheet') {
      if (!Array.isArray(o.sheets) || !o.sheets.length) {
        o.sheets = [{ id: uid('s'), name: 'Tabelle1', rows: 40, cols: 12, cells: {} }];
      }
      o.sheets = o.sheets.map((s) => ({
        id: (s && s.id) || uid('s'),
        name: String((s && s.name) || 'Tabelle1'),
        rows: clampInt((s && s.rows) || 40, 1, 1000, 40),
        cols: clampInt((s && s.cols) || 12, 1, 100, 12),
        cells: (s && s.cells && typeof s.cells === 'object') ? s.cells : {},
      }));
    } else if (o.kind === 'slides') {
      if (!Array.isArray(o.slides) || !o.slides.length) {
        o.slides = [{ id: uid('d'), name: 'Folie 1', items: [{ text: '', x: 8, y: 12, w: 84, h: 16 }] }];
      }
      o.slides = o.slides.map((sl) => ({
        id: (sl && sl.id) || uid('d'),
        name: String((sl && sl.name) || 'Folie'),
        items: (Array.isArray(sl && sl.items) ? sl.items : []).map((it) => ({
          text: String((it && it.text) || ''),
          x: clampNum(it && it.x, 0, 100, 8),
          y: clampNum(it && it.y, 0, 100, 12),
          w: clampNum(it && it.w, 4, 100, 84),
          h: clampNum(it && it.h, 3, 100, 16),
        })),
      }));
    }
    if (o.kind === 'web') {
      if (typeof o.source !== 'string') o.source = '';
      if (!Number.isSafeInteger(o.revision) || o.revision < 1) o.revision = 1;
      if (typeof o.previous !== 'string') o.previous = null;
    }
    if (!Array.isArray(book.pages)) book.pages = [];
    return book;
  }

  function clampNum(v, min, max, fallback) {
    const n = Number(v);
    if (!isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }

  function clampInt(v, min, max, fallback) {
    return Math.round(clampNum(v, min, max, fallback));
  }

  /* Klartext fuer Vorschau und Suche; Blood bekommt nur die Texte, nicht das Buch. */
  function plainText(book) {
    if (!isOfficeBook(book)) return '';
    const o = book.office, parts = [], counts = [];
    const str = (v) => String(v == null ? '' : v);
    if (o.kind === 'web') return stripHtml(o.source);
    if (o.kind === 'doc') for (const b of o.blocks || []) parts.push(str(b.html));
    if (o.kind === 'sheet') for (const s of o.sheets || []) {
      parts.push('', '[' + s.name + ']');
      for (const key of Object.keys(s.cells || {})) {
        const raw = s.cells[key];
        parts.push(key, str(raw && typeof raw === 'object' ? (raw.f != null ? raw.f : raw.v) : raw));
      }
    }
    if (o.kind === 'slides') for (const sl of o.slides || []) {
      const items = sl.items || [];
      counts.push(items.length);
      parts.push(String(sl.name));
      for (const it of items) parts.push(str(it.text));
    }
    return P.query(381, { kind: { doc: 'html', sheet: 'cells', slides: 'slides' }[o.kind], parts, counts });
  }

  const wordCount = (text) => Number(P.text(382, String(text == null ? '' : text)));

  /* Kurzanzeige fuer die Bibliothekskarte. */
  function stats(book) {
    const text = plainText(book);
    const o = (book && book.office) || {};
    let unit = '';
    if (o.kind === 'doc') unit = (o.blocks || []).length + ' Absatz/Absätze';
    else if (o.kind === 'sheet') {
      const s = (o.sheets || [])[0] || {};
      unit = (o.sheets || []).length + ' Blatt/Blätter · ' + (s.rows || 0) + '×' + (s.cols || 0);
    } else if (o.kind === 'web') unit = 'Webseite · Revision ' + (o.revision || 1);
    else if (o.kind === 'slides') unit = (o.slides || []).length + ' Folie(n)';
    return { words: wordCount(text), chars: text.length, unit };
  }

  function kindLabel(kind) {
    return KINDS[kind] || 'Office';
  }

  /* Der Sync hat das geöffnete Dokument ersetzt: Die neuere Fassung bleibt im
   * Original, der Stand des Editors (`changes`) kommt als Konflikt-Kopie dazu. */
  function keepConflictCopy(book, changes) {
    const sync = window.FederwerkSync;
    const now = Date.now();
    const copy = Object.assign(JSON.parse(JSON.stringify(book)), changes, { id: uid('k'), updatedAt: now });
    copy.title = sync.makeConflictTitle(copy.title, now);
    delete copy.cloudRowId;
    state.books.unshift(copy);
    sync.recordConflictCopies([{ id: copy.id, title: copy.title, at: now, sourceId: book.id }]);
    return copy;
  }

  const OfficeDoc = {
    KINDS, BLOCK_TYPES,
    isOfficeBook, create, normalize, plainText, stripHtml,
    wordCount, stats, kindLabel, block, keepConflictCopy,
  };

  if (typeof window !== 'undefined') window.FederwerkOfficeDoc = OfficeDoc;
  if (typeof module !== 'undefined' && module.exports) module.exports = OfficeDoc;
})();