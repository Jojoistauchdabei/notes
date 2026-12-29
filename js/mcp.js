/* Federwerk MCP-Bridge: Login + Prompt über Notizen (curl-fähig).
 *
 * Idee (User-Wunsch: "mcp nur via prompt mit login und alles via curl"):
 * - Minimal-API statt vollem MCP-SDK: POST /mcp/login {user, pass} -> {token},
 *   danach Authorization: Bearer <token> für POST /mcp/prompt {prompt},
 *   POST /mcp/search {query}, POST /mcp/read {bookId}, GET /mcp/tools.
 * - Die Endpunkte liefert der lokale Node-Server (mcp-server.js); dieses Modul
 *   enthält nur die reinen, in Node testbaren Helfer.
 */
(function () {
  'use strict';

  const DEFAULT_LIMIT = 3;

  const TOOLS = [
    { name: 'mcp.login', method: 'POST', path: '/mcp/login', body: '{user, pass}', auth: false },
    { name: 'mcp.prompt', method: 'POST', path: '/mcp/prompt', body: '{prompt, limit?}', auth: true },
    { name: 'mcp.search', method: 'POST', path: '/mcp/search', body: '{query, limit?}', auth: true },
    { name: 'mcp.read', method: 'POST', path: '/mcp/read', body: '{bookId}', auth: true },
    { name: 'mcp.tools', method: 'GET', path: '/mcp/tools', auth: false },
    { name: 'mcp.health', method: 'GET', path: '/mcp/health', auth: false },
  ];

  /* ---------- rein (testbar) ---------- */

  function norm(s) {
    return String(s ?? '').toLowerCase();
  }
  function stripTags(h) {
    return String(h ?? '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  }
  function tokensOf(q) {
    return norm(q).split(/[^a-z0-9äöüß#]+/i).map((t) => t.trim()).filter((t) => t.length >= 2);
  }
  // Durchsuchbarer Text eines Buchs (Titel + Texte + Karten, ohne Bild-Bytes).
  function bookText(book) {
    const parts = [];
    try {
      if (book && book.title) parts.push(String(book.title));
      if (book && Array.isArray(book.pages)) {
        for (const p of book.pages) {
          if (!p) continue;
          if (Array.isArray(p.texts)) for (const t of p.texts) if (t && t.html) parts.push(stripTags(t.html));
        }
      }
      if (book && Array.isArray(book.cards)) {
        for (const c of book.cards) {
          if (!c) continue;
          if (c.front) parts.push(stripTags(c.front));
          if (c.back) parts.push(stripTags(c.back));
        }
      }
    } catch { /* ignore */ }
    return parts.join('\n');
  }
  function snippetFor(text, tokens, maxLen) {
    maxLen = maxLen || 160;
    const low = norm(text);
    let ix = -1;
    for (const t of tokens) {
      const i = low.indexOf(t);
      if (i >= 0 && (ix < 0 || i < ix)) ix = i;
    }
    const flat = String(text || '').replace(/\s+/g, ' ').trim();
    if (flat.length <= maxLen) return flat;
    if (ix < 0) return flat.slice(0, maxLen) + ' …';
    const from = Math.max(0, ix - 60);
    return (from > 0 ? '… ' : '') + flat.slice(from, from + maxLen) + ' …';
  }
  // Relevanzsuche über Bücher (Titel x3, Text-/Karten-Treffer, OR über Tokens).
  function searchBooks(books, query, limit) {
    const toks = tokensOf(query);
    if (!toks.length || !Array.isArray(books)) return [];
    const out = [];
    for (const b of books) {
      if (!b || !b.id) continue;
      const title = norm(b.title || '');
      const text = norm(bookText(b));
      let score = 0;
      for (const t of toks) {
        if (title.includes(t)) score += 3;
        if (text.includes(t)) score += 2;
      }
      if (score > 0) {
        out.push({
          id: b.id,
          title: b.title || 'Unbenannt',
          score,
          pages: Array.isArray(b.pages) ? b.pages.length : 0,
          snippet: snippetFor(bookText(b), toks),
        });
      }
    }
    out.sort((a, b) => b.score - a.score || String(a.title).localeCompare(String(b.title), 'de'));
    const n = Math.max(1, Math.min(20, Number(limit) || DEFAULT_LIMIT));
    return out.slice(0, n);
  }
  // Prompt -> Antwort aus lokalen Treffern (kein LLM, kein Netz: zitiert Fundstellen).
  function answerPrompt(books, prompt, limit) {
    const hits = searchBooks(books, prompt, limit);
    if (!hits.length) {
      return {
        answer: 'Keine Treffer in deinen Notizen für: „' + String(prompt ?? '').slice(0, 200) + '“.',
        hits: [],
      };
    }
    const lines = hits.map((h, i) => (i + 1) + '. „' + h.title + '“ (' + h.pages + ' S., Score ' + h.score + '): ' + h.snippet);
    return {
      answer: 'Top-' + hits.length + ' Treffer zu „' + String(prompt ?? '').slice(0, 200) + '“:\n' + lines.join('\n'),
      hits,
    };
  }
  function randomToken(bytes) {
    const n = Math.max(16, Math.min(64, Number(bytes) || 32));
    try {
      if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
        const a = new Uint8Array(n);
        crypto.getRandomValues(a);
        return Array.from(a).map((b) => b.toString(16).padStart(2, '0')).join('');
      }
      if (typeof require === 'function') return require('crypto').randomBytes(n).toString('hex');
    } catch { /* Fallback unten */ }
    let s = '';
    while (s.length < n * 2) s += Math.random().toString(16).slice(2);
    return s.slice(0, n * 2);
  }

  const Mcp = {
    TOOLS,
    norm, stripTags, tokensOf, bookText, snippetFor,
    searchBooks, answerPrompt,
    randomToken,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = Mcp;
})();
