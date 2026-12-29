/* Huelle um Blood (src/office.blood). Schnittstelle wie js/office-bridge.js; dort steht auch,
 * was die Vertraege von WordCraft, GridCraft und DeckCraft bewusst nicht abbilden. */
(function () {
  'use strict';
  const P = typeof module !== 'undefined' && module.exports ? require('./import-pack.js') : globalThis.FederImport;
  const HR_MARK = '---';
  const str = (v) => String(v == null ? '' : v);
  const titleOf = (book) => String((book && book.title) || '');
  const officeOf = (book) => (book && book.office) || {};

  let zaehler = 0;
  const uid = (prefix) => prefix + '_b' + (++zaehler);

  const toDocJson = (book) => P.query(383, { title: titleOf(book), blocks: (officeOf(book).blocks || []).map((b) => ({ kind: str(b && b.type), html: str(b.html) })) });

  /* ---------- Einlesen bleibt in JS: ueber die Grenze doppelt so langsam (JSON zweimal). ---------- */
  const STYLE_TYPE = { Heading1: 'h1', Heading2: 'h2', Heading3: 'h3', ListParagraph: 'ul' };
  const utf8 = new TextEncoder();
  const utf8Text = new TextDecoder('utf-8', { ignoreBOM: true });
  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function runsToHtml(text, runs) {
    if (!Array.isArray(runs) || !runs.length) return escapeHtml(text);
    const bytes = utf8.encode(text);
    let out = '';
    let pos = 0;
    for (const r of runs) {
      const len = Math.max(0, Number(r && r.len) || 0);
      if (!len) continue;
      const stueck = utf8Text.decode(bytes.subarray(pos, pos + len));
      pos += len;
      if (stueck) out += verpacken(stueck, r.props);
    }
    if (pos < bytes.length) out += escapeHtml(utf8Text.decode(bytes.subarray(pos)));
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
    for (const k of Object.keys(node)) {
      if (k === 'text' || k === 'props') continue;
      const v = node[k];
      if (v && typeof v === 'object') textAusNode(v, acc);
    }
    return acc;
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

  const fileName = (book, ext) => P.text(385, String((book && book.title) || 'dokument')) + '.' + ext;
  const spalteZuBuchstaben = (spalte) => P.text(386, new Uint8Array(new Float64Array([Number(spalte)]).buffer));
  const spalteAusBuchstaben = (text) => Number(P.text(387, str(text).toUpperCase()));
  function cellRefAus(text) {
    const r = JSON.parse(P.text(388, str(text)));
    return r && { row: r[0], col: r[1] };
  }

  /* { v, f } oder blanker Wert -> flache Zeile; gedeutet wird in Blood. */
  function flat(cells) {
    return Object.keys(cells || {}).map((at) => {
      const raw = cells[at], z = raw && typeof raw === 'object' ? raw : { v: raw }, v = z.v;
      return { at, f: str(z.f), kind: v == null ? 0 : typeof v === 'boolean' ? 3 : typeof v === 'number' ? 1 : 2, text: str(v) };
    });
  }
  const toCellStore = (cells) => JSON.parse(P.query(389, flat(cells)));
  const toSheetJson = (book) => P.query(390, {
    title: titleOf(book),
    sheets: (officeOf(book).sheets || []).map((s) => ({ name: String((s && s.name) || 'Tabelle1'), cells: flat(s && s.cells) }))
  });

  function toDeckJson(book) {
    const nums = [];
    const slides = (officeOf(book).slides || []).map((sl, i) => ({
      name: String(sl && sl.name ? sl.name : 'Folie ' + (i + 1)),
      items: ((sl && sl.items) || []).map((it) => {
        nums.push(Number(it && it.x) || 0, Number(it && it.y) || 0, Number(it && it.w) || 20, Number(it && it.h) || 10);
        return str(it && it.text);
      })
    }));
    return P.text(391, P.pack({ title: titleOf(book), slides }, nums));
  }

  const Bridge = {
    toDocJson, fromDocJson, toSheetJson, toDeckJson, fileName,
    spalteZuBuchstaben, spalteAusBuchstaben, cellRefAus, toCellStore, HR_MARK,
  };
  if (typeof window !== 'undefined') window.FederwerkOfficeBridge = Bridge;
  if (typeof module !== 'undefined' && module.exports) module.exports = Bridge;
})();
