/* Huelle um Blood (src/notes_search.blood). Schnittstelle wie js/mcp.js.
 * Minimale Bruecke fuer curl: POST /mcp/login -> Token, dann /mcp/prompt, /mcp/search, /mcp/read.
 * Die Endpunkte liefert mcp-server.js. Die alphabetische Reihenfolge bei Gleichstand kommt aus
 * den Sprachtabellen der Engine. */
(function () {
  'use strict';
  const B = typeof module !== 'undefined' && module.exports ? require('./bridge.js') : globalThis.FederBlood;
  const DEFAULT_LIMIT = 3;
  const TOOLS = [
    { name: 'mcp.login', method: 'POST', path: '/mcp/login', body: '{user, pass}', auth: false },
    { name: 'mcp.prompt', method: 'POST', path: '/mcp/prompt', body: '{prompt, limit?}', auth: true },
    { name: 'mcp.search', method: 'POST', path: '/mcp/search', body: '{query, limit?}', auth: true },
    { name: 'mcp.read', method: 'POST', path: '/mcp/read', body: '{bookId}', auth: true },
    { name: 'mcp.tools', method: 'GET', path: '/mcp/tools', auth: false },
    { name: 'mcp.health', method: 'GET', path: '/mcp/health', auth: false },
  ];
  const wire = (v) => String(v ?? '').toWellFormed();
  const norm = (s) => String(s ?? '').toLowerCase();
  const stripTags = (h) => B.callText(756, wire(h));
  const tokensOf = (q) => JSON.parse(B.callText(757, wire(q)));
  // Nur Text ueber die Grenze: keine Striche, keine Bilder.
  const list = (v) => (Array.isArray(v) ? v.filter(Boolean) : []);
  const titleOf = (b) => (b && b.title ? wire(b.title) : '');
  const partsOf = (b) => (b ? list(b.pages).flatMap((p) => list(p.texts).map((t) => t.html)).concat(list(b.cards).flatMap((c) => [c.front, c.back])).filter(Boolean).map(wire) : []);
  const bookText = (b) => (b && b.title ? [titleOf(b)] : []).concat(partsOf(b).map(stripTags)).join('\n');
  const snippetFor = (text, tokens, maxLen) => B.callText(759, JSON.stringify([wire(text || ''), String(maxLen || 160), ...tokens.map(wire)]));

  // Relevanz: Titel x3, Text und Karten x2, je Suchwort.
  function searchBooks(books, query, limit) {
    if (!Array.isArray(books)) return [];
    const all = books.filter((b) => b && b.id);
    const hits = JSON.parse(B.callText(758, JSON.stringify({ books: all.map(partsOf), titles: all.map(titleOf), query: wire(query) })));
    return hits.map(({ at, score, snippet }) => {
      const b = all[at];
      return { id: b.id, title: b.title || 'Unbenannt', score, pages: Array.isArray(b.pages) ? b.pages.length : 0, snippet };
    }).sort((a, b) => b.score - a.score || String(a.title).localeCompare(String(b.title), 'de')).slice(0, Math.max(1, Math.min(20, Number(limit) || DEFAULT_LIMIT)));
  }
  // Antwort aus lokalen Treffern, ohne LLM und Netz.
  function answerPrompt(books, prompt, limit) {
    const hits = searchBooks(books, prompt, limit), asked = String(prompt ?? '').slice(0, 200);
    if (!hits.length) return { answer: 'Keine Treffer in deinen Notizen für: „' + asked + '“.', hits: [] };
    const lines = hits.map((h, i) => (i + 1) + '. „' + h.title + '“ (' + h.pages + ' S., Score ' + h.score + '): ' + h.snippet);
    return { answer: 'Top-' + hits.length + ' Treffer zu „' + asked + '“:\n' + lines.join('\n'), hits };
  }
  // Zugangstoken: nur aus der Zufallsquelle des Systems, sonst lieber keiner.
  function randomToken(bytes) {
    const a = new Uint8Array(Math.max(16, Math.min(64, Number(bytes) || 32)));
    globalThis.crypto.getRandomValues(a);
    return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
  }

  const Mcp = { TOOLS, norm, stripTags, tokensOf, bookText, snippetFor, searchBooks, answerPrompt, randomToken };
  if (typeof module !== 'undefined' && module.exports) module.exports = Mcp;
})();
