/* Huelle um Blood (src/html.blood, src/index.blood). Schnittstelle wie js/ink-index.js. */
(function () {
  'use strict';
  const B = typeof module !== 'undefined' && module.exports ? require('./bridge.js') : globalThis.FederBlood;
  const str = (v) => (v == null ? '' : String(v));
  const stripHtml = (h) => (h == null ? '' : B.callText(1, String(h)));
  const extractTags = (t) => (t == null ? [] : JSON.parse(B.callText(2, String(t))));

  // Nur Suchbares ueber die Grenze reichen, keine Bilder und Striche.
  function pageOf(p) {
    if (!p) return { transcript: '', texts: [] };
    const texts = Array.isArray(p.texts) ? p.texts : [];
    return {
      transcript: str(globalThis.inkTranscript?.(p)),
      texts: texts.map((t) => (t && typeof t.html === 'string' ? t.html : typeof t === 'string' ? t : '')).filter(Boolean),
    };
  }
  function bookOf(b) {
    b = b || {};
    return {
      title: typeof b.title === 'string' ? b.title : '',
      pages: (Array.isArray(b.pages) ? b.pages : []).map(pageOf),
      cards: (Array.isArray(b.cards) ? b.cards : []).filter(Boolean).map((c) => ({ front: str(c.front), back: str(c.back) })),
    };
  }
  const buildPageText = (page) => {
    const p = pageOf(page);
    return (p.transcript ? [p.transcript] : []).concat(p.texts.map((t) => stripHtml(t).trim()).filter(Boolean)).join('\n');
  };

  const base = (v) => {
    const b = typeof v === 'string' ? v.trim().split(/[-_]/)[0].toLowerCase() : '';
    return /^[a-z]{2,3}$/.test(b) ? b : '';
  };
  const defaultLang = () => (typeof navigator !== 'undefined' && navigator && base(navigator.language)) || 'de';
  const getBookLang = (book) => (book && base(book.lang)) || defaultLang();

  const effective = (q) => str(q).trim().toLowerCase().replace(/^#+/, '').trim();
  const hits = (books, query) => B.callJson(3, { query, books: books.map(bookOf) });
  function matchBook(book, query) {
    const q = effective(query);
    if (!q) return { kind: 'none', snippet: '' };
    const h = hits([book], q)[0];
    return h ? { kind: h.kind, snippet: h.snippet } : null;
  }
  function searchBooks(books, query) {
    if (!Array.isArray(books)) return [];
    const q = effective(query);
    if (!q) return books.map((b) => ({ book: b, match: 'none', snippet: '' }));
    return hits(books, q).map((h) => ({ book: books[h.at], match: h.kind, snippet: h.snippet }));
  }

  const api = { stripHtml, buildPageText, extractTags, defaultLang, getBookLang, matchBook, searchBooks };
  if (typeof window !== 'undefined') window.GrimoireInkIndex = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
