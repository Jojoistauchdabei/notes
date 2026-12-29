/* Huelle um Blood (src/search.blood). Schnittstelle wie js/search.js. */
var GrimoireSearch = (function () {
  'use strict';
  const B = typeof module !== 'undefined' && module.exports ? require('./bridge.js') : globalThis.FederBlood;
  const text = (v) => (v == null ? '' : String(v));
  const arr = (v) => (Array.isArray(v) ? v : []);

  const stripHtml = (h) => B.callText(120, text(h));
  const extractTags = (s) => JSON.parse(B.callText(121, text(s)));
  const extractTasks = (htmls, plain) => B.callJson(122, { htmls: arr(htmls).map(text), plain: text(plain) });

  function parseQuery(q) {
    const raw = text(q);
    let groups = [];
    try { groups = JSON.parse(B.callText(123, raw)); } catch { groups = []; }
    return { raw, groups, terms: groups.flat(), isEmpty: groups.length === 0 };
  }

  const titleOf = (book) => (book ? text(book.title) : '');
  function bookHtmls(book) {
    const out = [];
    try {
      for (const p of arr(book && book.pages)) {
        const transcript = globalThis.inkTranscript?.(p);
        if (transcript) out.push(transcript.replace(/</g, '&lt;'));
        for (const t of arr(p && p.texts)) out.push(text(t && t.html));
      }
      for (const c of arr(book && book.cards)) {
        if (!c) continue;
        if (c.front != null) out.push(String(c.front));
        if (c.back != null) out.push(String(c.back));
      }
    } catch { /* Bestand darf nie crashen */ }
    return out;
  }

  /* Der aufbereitete Text liegt in Blood hinter einem Handle; hier bleibt nur, zu welchem
   * Buchobjekt er gehoert. Der Stempel faengt Textaenderungen, ohne die Texte zu lesen
   * (ein Textedit setzt nur updatedAt der Box, nicht des Buchs); was gleich lang und ohne
   * updatedAt durchrutscht, meldet die App mit dropCorpusCache(). */
  const cache = new Map(), CACHE_MAX = 64;
  function stampOf(book) {
    try {
      const pages = arr(book && book.pages), cards = arr(book && book.cards);
      let texts = 0, newestBox = 0, newestCard = 0, sum = 0;
      for (const p of pages) for (const t of arr(p && p.texts)) {
        if (!t) continue;
        texts++;
        if ((t.updatedAt || 0) > newestBox) newestBox = t.updatedAt;
        if (t.html != null) sum += String(t.html).length;
      }
      for (const c of cards) {
        if (!c) continue;
        if ((c.updatedAt || 0) > newestCard) newestCard = c.updatedAt;
        if (c.front != null) sum += String(c.front).length;
        if (c.back != null) sum += String(c.back).length;
      }
      return [book && book.id ? book.id : '', book ? book.updatedAt : 0, newestBox, newestCard, titleOf(book), pages.length, texts, cards.length, sum].join('|');
    } catch { return ''; }
  }
  const free = (hit) => { if (hit) B.callText(126, hit.handle); };
  function dropCorpusCache(book) {
    if (book) { free(cache.get(book)); cache.delete(book); return; }
    cache.forEach(free);
    cache.clear();
  }
  function corpusOf(book) {
    const stamp = stampOf(book), hit = cache.get(book);
    if (hit && hit.stamp === stamp) return hit.handle;
    const handle = B.callText(124, JSON.stringify({ title: titleOf(book), pages: arr(book && book.pages).length, htmls: bookHtmls(book) }));
    free(hit);
    cache.delete(book);
    if (cache.size >= CACHE_MAX) dropCorpusCache();
    cache.set(book, { stamp, handle });
    return handle;
  }

  /* Treffer und Punkte in einem Aufruf. Ohne brauchbare Abfrage passt alles (0 Punkte). */
  const parsedOf = (q) => (typeof q === 'string' || q == null ? parseQuery(q) : q);
  function judge(book, p) {
    try {
      if (!p || p.isEmpty || !Array.isArray(p.groups) || !p.groups.length) return { hit: true, score: 0 };
      const groups = p.groups.map((g) => g.map((t) => ({ field: String(t.field), value: text(t.value), phrase: !!t.phrase, negated: !!t.negated })));
      const a = B.callJson(125, { book: corpusOf(book), groups });
      return a.known ? a : { hit: true, score: 0 };
    } catch { return { hit: true, score: 0 }; }
  }
  const matchBook = (book, parsed) => judge(book, parsedOf(parsed)).hit;
  const scoreBook = (book, parsed) => judge(book, parsedOf(parsed)).score;
  function rankBooks(books, query) {
    const p = parsedOf(query), out = [];
    arr(books).forEach((book, index) => {
      const j = judge(book, p);
      if (j.hit) out.push({ book, score: j.score, index });
    });
    return out.sort((a, b) => b.score - a.score || a.index - b.index);
  }

  return { parseQuery, matchBook, rankBooks, scoreBook, dropCorpusCache, stripHtml, extractTags, extractTasks };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = GrimoireSearch;
