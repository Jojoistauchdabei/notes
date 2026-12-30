/* Huelle um Blood (src/office.blood, src/docx.blood). Schnittstelle wie js/office-bridge.js; dort steht auch,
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

  function fromDocJson(json) {
    const text = typeof json === 'string' ? json : P.json(json ?? null);
    let answer;
    try { answer = P.text(960, text); }
    catch { answer = P.query(960, JSON.parse(text)); } // kaputtes JSON meldet der Browser, halbe Emoji werden ersetzt
    const doc = JSON.parse(answer);
    if (!doc) throw new Error('Kein WordCraft-Dokument.');
    return { title: doc.title, blocks: doc.blocks.map(({ kind, html }) => ({ id: uid('b'), type: kind, html })), warnungen: doc.warnings };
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
