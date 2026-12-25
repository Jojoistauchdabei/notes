/* Federwerk RAG – lokale Relevanzsuche fuer den KI-Chat.
 *
 * Durchsucht ALLE Notizbuecher (getippte Textboxen + gueltige
 * OCR-Transkripte der Handschrift) und liefert die besten Seiten als
 * Quellen + kompakten Kontext fuer /api/ai/chat. Rein lexikalisch,
 * DOM-frei, offline und deterministisch testbar.
 */
(function (root) {
  'use strict';

  const STOP = new Set(('der die das und oder ein eine einen einem einer eines ist sind war waren mit ' +
    'von zu im in am an auf fuer für aus bei nach sich nicht auch noch wie was wer wo wann warum ' +
    'the and or of to in is are was were with for from at on by this that these those it its as be ' +
    'ich du er sie es wir ihr mein meine dein deine').split(/\s+/));

  function stripHtml(html) {
    return String(html == null ? '' : html)
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, '\n')
      .replace(/<[^>]*>/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"')
      .replace(/&#39;/gi, "'").replace(/&amp;/gi, '&')
      .replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  }

  function fold(s) {
    return String(s == null ? '' : s).toLocaleLowerCase('de-DE');
  }

  function words(text) {
    const out = [];
    const m = fold(text).match(/[\p{L}\p{N}]{2,}/gu);
    if (m) for (const w of m) out.push(w);
    return out;
  }

  function terms(query) {
    const seen = new Set(), out = [];
    for (const w of words(query)) {
      if (w.length < 2 || STOP.has(w) || seen.has(w)) continue;
      seen.add(w);
      out.push(w);
    }
    return out;
  }

  function pageText(page) {
    const parts = [];
    let ocr = '';
    try { ocr = root.inkTranscript ? String(root.inkTranscript(page) || '').trim() : ''; } catch { ocr = ''; }
    if (ocr) parts.push(ocr);
    for (const t of (page && Array.isArray(page.texts) ? page.texts : [])) {
      const plain = stripHtml(t && t.html);
      if (plain) parts.push(plain);
    }
    return parts.join('\n').trim();
  }

  function buildChunks(books) {
    const out = [];
    for (const book of (Array.isArray(books) ? books : [])) {
      if (!book || !book.id) continue;
      const title = String(book.title || '');
      const pages = Array.isArray(book.pages) ? book.pages : [];
      pages.forEach((page, index) => {
        const text = pageText(page);
        if (!text) return;
        out.push({
          bookId: book.id,
          bookTitle: title || 'Ohne Titel',
          pageId: page.id || null,
          pageNumber: index + 1,
          title,
          text,
        });
      });
    }
    return out;
  }

  function excerpt(text, termsList, maxLen) {
    const limit = Math.max(80, maxLen || 900);
    const flat = String(text || '').replace(/\s+/g, ' ').trim();
    if (flat.length <= limit) return flat;
    const lower = fold(flat);
    let at = -1;
    for (const term of termsList || []) {
      const ix = lower.indexOf(term);
      if (ix >= 0 && (at < 0 || ix < at)) at = ix;
    }
    if (at < 0) return flat.slice(0, limit - 1).trim() + '…';
    const start = Math.max(0, at - Math.floor(limit / 3));
    const end = Math.min(flat.length, start + limit);
    return (start > 0 ? '…' : '') + flat.slice(start, end).trim() + (end < flat.length ? '…' : '');
  }

  function scoreChunk(chunk, termsList, queryLower) {
    const text = fold(chunk.text);
    const title = fold(chunk.bookTitle);
    let score = 0, covered = 0;
    for (const term of termsList) {
      let count = 0, pos = 0;
      while (count < 8) {
        const ix = text.indexOf(term, pos);
        if (ix < 0) break;
        count++; pos = ix + term.length;
      }
      if (count) {
        score += 2 + Math.min(count, 4);
        if (title.includes(term)) score += 2;
        covered++;
      }
    }
    if (!covered) return 0;
    if (termsList.length > 1 && queryLower.length >= 4 && text.includes(queryLower)) score += 3;
    score += (covered / termsList.length) * 4;
    return score;
  }

  function retrieve(query, books, options) {
    const opts = options || {};
    const limit = Math.max(1, Math.min(Number(opts.limit) || 5, 12));
    const maxChars = Math.max(500, Math.min(Number(opts.maxChars) || 9000, 16000));
    const perChunk = Math.max(120, Math.min(Number(opts.perChunk) || 1400, maxChars));
    const queryLower = String(query || '').trim().toLocaleLowerCase('de-DE');
    const termsList = terms(query);
    if (!termsList.length) return { query: String(query || ''), sources: [], context: '' };
    const scored = [];
    for (const chunk of buildChunks(books)) {
      const score = scoreChunk(chunk, termsList, queryLower);
      if (score > 0) scored.push({ chunk, score });
    }
    scored.sort((a, b) => b.score - a.score);
    const sources = [];
    const parts = [];
    let used = 0;
    for (const row of scored) {
      if (sources.length >= limit) break;
      const ex = excerpt(row.chunk.text, termsList, perChunk);
      const block = '[Quelle ' + (sources.length + 1) + ' | Buch: ' + row.chunk.bookTitle +
        ' | Seite ' + row.chunk.pageNumber + ']\n' + ex;
      if (parts.length && used + block.length + 2 > maxChars) break;
      const finalBlock = used + block.length > maxChars ? block.slice(0, Math.max(0, maxChars - used)) : block;
      if (!finalBlock.trim()) break;
      parts.push(finalBlock);
      used += finalBlock.length + 2;
      sources.push({
        index: sources.length + 1,
        bookId: row.chunk.bookId,
        bookTitle: row.chunk.bookTitle,
        pageId: row.chunk.pageId,
        pageNumber: row.chunk.pageNumber,
        excerpt: ex,
        score: Math.round(row.score * 100) / 100,
      });
    }
    return {
      query: String(query || ''),
      sources,
      context: parts.join('\n\n'),
    };
  }

  const api = { buildChunks, pageText, stripHtml, terms, excerpt, retrieve };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.FederwerkRag = api;
})(typeof window !== 'undefined' ? window : globalThis);
