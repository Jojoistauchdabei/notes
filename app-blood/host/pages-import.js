/* Huelle um Blood (src/document.blood). Schnittstelle wie js/pages-import.js.
 * Hier bleiben Kopien von Seitenobjekten, IDs, localeCompare und retargetStrokes
 * (Punktobjekte umzurechnen gewinnt ueber die Grenze nichts). */
(function () {
  'use strict';
  const P = typeof module !== 'undefined' && module.exports ? require('./import-pack.js') : globalThis.FederImport;
  const MAX_IMAGE_LONG_EDGE = 1600;
  const OFFLINE_PHRASE = 'PDF-Hintergrund offline nicht ladbar';

  const DOCUMENT_LIMIT = 32 * 1024 * 1024, MAX_DOCUMENT_CHARS = 1000000;

  /* ---------- Seitenformate: unterschiedlich große Seiten in einem Dokument ----------
   * Jede Seite darf optional `size = { w, h }` tragen (Canvas-Einheiten).
   * Fehlt size (oder ungültig) -> Default A4-Hoch (1000×1414), d. h. Altbestand
   * und GoodNotes-Importe (fix auf A4 gemappt) bleiben unverändert.
   * Breite 1000 = Referenz (Stiftstärken/Fonts wie bisher); Bild-/PDF-Seiten
   * übernehmen ihr natives Seitenverhältnis bei Breite 1000. */
  const PAGE_DEFAULT_W = 1000, PAGE_DEFAULT_H = 1414;
  const PAGE_FORMATS = {
    a4p: { w: 1000, h: 1414 },
    a4l: { w: 1414, h: 1000 },
    square: { w: 1000, h: 1000 },
  };

  const sized = (r) => (r.length ? { w: r[0], h: r[1] } : null);
  /* {w,h}, Preset-Name oder nichts -> gueltige Groesse; null = A4 hoch. */
  function sanitizePageSize(v) {
    if (typeof v === 'string') v = PAGE_FORMATS[v];
    if (!v || typeof v !== 'object') return null;
    return sized(P.nums(360, [Number(v.w), Number(v.h)]));
  }
  const pageDims = (page) => sanitizePageSize(page && page.size) || { w: PAGE_DEFAULT_W, h: PAGE_DEFAULT_H };

  /* Preset-Key für ein size-Objekt ('a4p'|'a4l'|'square'|null=custom/default). */
  function matchPageFormat(size) {
    if (size == null) return 'a4p';
    const s = sanitizePageSize(size);
    // null nach sanitize == Default == a4p
    if (!s) return 'a4p';
    for (const k of Object.keys(PAGE_FORMATS)) {
      if (PAGE_FORMATS[k].w === s.w && PAGE_FORMATS[k].h === s.h) return k;
    }
    return null;
  }

  function formatLabel(size) {
    const m = matchPageFormat(size);
    if (m === 'a4p') return 'A4 Hoch';
    if (m === 'a4l') return 'A4 Quer';
    if (m === 'square') return 'Quadrat';
    const d = pageDims({ size });
    return 'Bildformat ' + d.w + '×' + d.h;
  }

  const sizeForImage = (natW, natH) => sized(P.nums(361, [Number(natW), Number(natH)]));

  /* Strokes beim Formatwechsel proportional umrechnen (Inhalt bleibt sichtbar).
   * Rein: gibt neue Array-Struktur zurück (Punkte kopiert, Rest per Referenz).
   * from/to: {w,h} (pageDims-Ergebnisse); identisch -> Original-Referenz. */
  function retargetStrokes(strokes, from, to) {
    if (!Array.isArray(strokes)) return strokes;
    const fw = Number(from && from.w), fh = Number(from && from.h);
    const tw = Number(to && to.w), th = Number(to && to.h);
    if (!isFiniteNum(fw) || !isFiniteNum(fh) || !isFiniteNum(tw) || !isFiniteNum(th) || fw <= 0 || fh <= 0) return strokes;
    const sx = tw / fw, sy = th / fh;
    if (sx === 1 && sy === 1) return strokes;
    return strokes.map(s => {
      if (!s || !Array.isArray(s.points)) return s;
      const size = (typeof s.size === 'number' && isFinite(s.size) && s.size > 0)
        ? Math.max(0.5, Math.round(s.size * (sx + sy) / 2 * 100) / 100) : s.size;
      const dash = Array.isArray(s.dash) && s.dash.length
        ? s.dash.map(d => (typeof d === 'number' && isFinite(d)) ? Math.max(0, Math.round(d * (sx + sy) / 2 * 100) / 100) : d)
        : s.dash;
      const out = Object.assign({}, s, {
        points: s.points.map(p => (p && typeof p.x === 'number' && typeof p.y === 'number')
          ? Object.assign({}, p, { x: Math.round(p.x * sx * 10) / 10, y: Math.round(p.y * sy * 10) / 10 })
          : p),
      });
      if (size !== s.size) out.size = size;
      if (dash !== s.dash) out.dash = dash;
      return out;
    });
  }

  function backingForPage(w, h, deviceDpr) {
    const r = P.nums(362, [Number(w), Number(h), Number(deviceDpr)]);
    return { w: r[0], h: r[1], dpr: r[2] };
  }

  function isFiniteNum(n) {
    return typeof n === 'number' && isFinite(n);
  }

  function genId() {
    try {
      if (typeof uid === 'function') return uid();
    } catch { /* ignore, Fallback unten */ }
    return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
  }

  /* Neues leeres Seitenmodell (Ink leer, Layer-Trennung: bg separat).
   * size = {w,h} oder Preset-Key; Default (A4-Hoch) wird nicht persistiert. */
  function buildNewPageModel({ bg, size } = {}) {
    const page = { id: genId(), strokes: [], texts: [], images: [], bg: (typeof bg === 'string' && bg) || null };
    const pageSize = sanitizePageSize(size);
    if (pageSize) page.size = pageSize;
    return page;
  }

  /* „1-3,5" -> sortierte Seitenzahlen in 1..total; leer = alle. */
  function parsePageRange(rangeStr, totalPages) {
    totalPages = Math.floor(Number(totalPages));
    if (!isFiniteNum(totalPages) || totalPages <= 0) return [];
    const s = P.enc.encode(rangeStr == null ? '' : String(rangeStr)), m = new Uint8Array(8 + s.length);
    new DataView(m.buffer).setFloat64(0, totalPages, true);
    m.set(s, 8);
    return JSON.parse(P.text(363, m));
  }
  const escapeText = (s) => P.text(372, String(s));

  /* Hinweis-HTML für Offline-Fallback (enthält OFFLINE_PHRASE). */
  function offlinePdfFallbackHtml(fileName, pageNo) {
    const bits = [];
    if (fileName) bits.push(String(fileName));
    if (pageNo != null) bits.push('Seite ' + pageNo);
    const suffix = bits.length ? ' (' + bits.join(', ') + ')' : '';
    const e = escapeText(suffix);
    return '<p><i>' + OFFLINE_PHRASE + e + ' – pdf.js konnte nicht geladen werden.</i></p>';
  }

  /* Statuszeilen-Text für sequentiellen PDF-Import. */
  function pdfImportStatus(done, total, fileName) {
    const name = fileName ? ' ' + String(fileName) : '';
    return 'Importiere PDF' + name + ' – Seite ' + done + '/' + total + ' …';
  }

  /* ---------- Dokument-in-Dokument-Import (Seiten übernehmen) ----------
   * clonePagesForImport(sourcePages, wanted): tiefe Kopie mit frischen IDs
   * (Strokes/Texte/Bilder/bg bleiben erhalten, blob:-Refs werden geteilt –
   * kein Byte-Copy nötig, Store-GC gibt es in V1 nicht).
   * wanted: null/undefined = alle; sonst Liste von 1-basierten Seiten-Nr.
   * buildTemplatePage(sourcePage): "saubere" Kopie OHNE Handschrift
   * (strokes), OHNE Textfelder (texts), OHNE Marker – Marker sind Strokes
   * mit tool==='marker', werden also mit strokes entfernt. Übrig bleibt
   * nur das Struktur-Gerüst: id neu, bg übernommen, images leer.
   * (Bilder-Overlays zählen als Inhalt, nicht als Vorlage – bewusst leer.) */
  function clonePagesForImport(sourcePages, wanted) {
    if (!Array.isArray(sourcePages)) return [];
    let idxs = null;
    if (Array.isArray(wanted) && wanted.length) {
      const set = new Set(wanted.map(n => Math.floor(Number(n))).filter(n => isFinite(n) && n >= 1 && n <= sourcePages.length));
      idxs = Array.from(set).sort((a, b) => a - b).map(n => n - 1);
    } else {
      idxs = sourcePages.map((_, i) => i);
    }
    return idxs.map(i => {
      const src = sourcePages[i] || { strokes: [], texts: [], images: [], bg: null };
      let copy;
      try { copy = JSON.parse(JSON.stringify(src)); } catch { copy = { strokes: [], texts: [], images: [], bg: null }; }
      copy.id = genId();
      if (!Array.isArray(copy.strokes)) copy.strokes = [];
      if (!Array.isArray(copy.texts)) copy.texts = [];
      if (!Array.isArray(copy.images)) copy.images = [];
      if (typeof copy.bg !== 'string') copy.bg = copy.bg || null;
      // Seitenformat übernehmen (fremde/ungültige Werte -> Default/A4)
      const cSize = sanitizePageSize(copy.size);
      if (cSize) copy.size = cSize;
      else delete copy.size;
      (copy.texts || []).forEach(t => { t.id = genId(); });
      (copy.images || []).forEach(im => { im.id = genId(); });
      // Marker-/Ink-Strokes brauchen keine neuen IDs (anonyme Punkte), Punkte bleiben.
      return copy;
    });
  }

  function buildTemplatePage(src) {
    // Vorlage übernimmt das Seitenformat (sonst wäre sie kein Abbild der Seite)
    return buildNewPageModel({ bg: src && src.bg, size: src && src.size });
  }

  /* ---------- Dokumente als Text ---------- */
  const documentKind = (name, type) => JSON.parse(P.query(364, [String(name || ''), String(type || '')])) || null;
  function archiveKind(members) {
    const all = Object.keys(members);
    return JSON.parse(P.query(365, [all.filter((k) => members[k]), all]));
  }
  /* Antwort: ein Byte 0/1 (Fehler), dann Text. */
  function answer(op, head, xml) {
    if (!xml || xml.byteLength > DOCUMENT_LIMIT) throw new Error('XML fehlt oder ist zu groß');
    const m = new Uint8Array(head.length + xml.length);
    m.set(head); m.set(xml, head.length);
    const r = P.B.callBytes(op, m);
    if (!r[0]) return r.subarray(1);
    const why = P.dec.decode(r.subarray(1));
    throw why === 'utf8' ? new TypeError('The encoded data was not valid for encoding utf-8') : new Error(why);
  }
  const plain = (bytes) => bom.decode(bytes), bom = new TextDecoder('utf-8', { ignoreBOM: true });
  const inOrder = (members, re) => Object.keys(members).filter((k) => re.test(k)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  function officeSections(kind, members) {
    if (archiveKind(members) !== kind) throw new Error('Datei ist kein gültiges ' + kind.toUpperCase() + '-Dokument');
    const W = [119], A = [97];
    if (kind === 'docx') return [{ title: 'Word', text: plain(answer(366, W, members['word/document.xml'])) }];
    if (kind === 'pptx') {
      let chars = 0;
      return inOrder(members, /^ppt\/slides\/slide\d+\.xml$/).map((k, i) => {
        const text = plain(answer(366, A, members[k]));
        chars += text.length;
        if (chars > MAX_DOCUMENT_CHARS) throw new Error('Präsentation enthält zu viel Text');
        return { title: 'Folie ' + (i + 1), text };
      });
    }
    const strings = members['xl/sharedStrings.xml'];
    const h = strings ? answer(367, [0], strings).slice() : P.B.callBytes(367, P.NONE).slice(1);
    try {
      return inOrder(members, /^xl\/worksheets\/sheet\d+\.xml$/).map((k, i) => ({ title: 'Tabelle ' + (i + 1), text: plain(answer(368, h, members[k])) }));
    } finally { P.B.callBytes(369, h); }
  }
  const htmlToText = (s) => P.text(370, String(s));
  function documentTextPages(sections, filename) {
    const r = JSON.parse(P.query(371, { name: String(filename), sections: sections.map((s) => ({ title: String(s.title), text: s.text })) }));
    if (!Array.isArray(r)) throw new Error(r.err);
    return r.map((html) => {
      const page = buildNewPageModel();
      page.texts.push({ id: genId(), x: 0.06, y: 0.04, html });
      return page;
    });
  }

  const api = {
    DOCUMENT_LIMIT, documentKind, archiveKind, officeSections, htmlToText, documentTextPages,
    MAX_IMAGE_LONG_EDGE,
    PAGE_FORMATS,
    sanitizePageSize,
    pageDims,
    matchPageFormat,
    formatLabel,
    sizeForImage,
    retargetStrokes,
    backingForPage,
    buildNewPageModel,
    parsePageRange,
    offlinePdfFallbackHtml,
    pdfImportStatus,
    clonePagesForImport,
    buildTemplatePage,
  };

  if (typeof window !== 'undefined') window.PagesImport = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
