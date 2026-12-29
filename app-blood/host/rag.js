/* Huelle um Blood (src/rag.blood). Schnittstelle wie js/rag.js. */
(function (root) {
  'use strict';
  const B = typeof module !== 'undefined' && module.exports ? require('./bridge.js') : globalThis.FederBlood;
  const text = (v) => (v == null ? '' : String(v));
  const pagesOf = (book) => (Array.isArray(book.pages) ? book.pages : []);
  function pageIn(page) {
    let ocr = '';
    try { ocr = root.inkTranscript ? String(root.inkTranscript(page) || '') : ''; } catch { ocr = ''; }
    return { ocr, htmls: (page && Array.isArray(page.texts) ? page.texts : []).map((t) => text(t && t.html)).filter(Boolean) };
  }
  const usable = (books) => (Array.isArray(books) ? books : []).filter((b) => b && b.id);
  const titleOf = (book) => String(book.title || '') || 'Ohne Titel';

  const stripHtml = (html) => B.callText(130, text(html));
  const terms = (query) => JSON.parse(B.callText(131, text(query)));
  const pageText = (page) => B.callJson(132, [pageIn(page)])[0];

  function buildChunks(books) {
    const out = [];
    for (const book of usable(books)) {
      B.callJson(132, pagesOf(book).map(pageIn)).forEach((t, index) => {
        if (t) out.push({ bookId: book.id, bookTitle: titleOf(book), pageId: pagesOf(book)[index].id || null, pageNumber: index + 1, text: t });
      });
    }
    return out;
  }

  const whole = (n) => Math.floor(Math.min(n, Number.MAX_SAFE_INTEGER));
  const excerpt = (value, termsList, maxLen) => B.callText(133, JSON.stringify({ text: String(value || ''), terms: (termsList || []).map(String), limit: whole(Math.max(80, maxLen || 900)) }));

  function retrieve(query, books, options) {
    const opts = options || {}, q = String(query || '');
    const limit = Math.max(1, Math.min(Number(opts.limit) || 5, 12));
    const maxChars = Math.max(500, Math.min(Number(opts.maxChars) || 9000, 16000));
    const perChunk = Math.max(120, Math.min(Number(opts.perChunk) || 1400, maxChars));
    const list = usable(books);
    const found = B.callJson(134, {
      query: q, limit: Math.ceil(limit), max_chars: whole(maxChars), per_chunk: whole(perChunk),
      books: list.map((b) => ({ title: titleOf(b), pages: pagesOf(b).map(pageIn) })),
    });
    const sources = found.sources.map((s, i) => {
      const book = list[s.book];
      return {
        index: i + 1, bookId: book.id, bookTitle: titleOf(book), pageId: pagesOf(book)[s.page].id || null, pageNumber: s.page + 1,
        excerpt: s.excerpt, score: Math.round(s.score * 100) / 100,
      };
    });
    return { query: q, sources, context: found.context };
  }

  const api = { buildChunks, pageText, stripHtml, terms, excerpt, retrieve };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.FederwerkRag = api;
})(typeof window !== 'undefined' ? window : globalThis);
