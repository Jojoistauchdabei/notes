/* Federwerk SPEC-31 light/offline – Seiten-Text-Index.
 *
 * Ehrlichkeit zuerst: Handschrift wird nur über tatsächlich gespeicherte,
 * lokal erkannte OCR-Transkripte (`page.handwriting` mit gültiger
 * Stroke-Signatur) indexiert. Ohne gespeichertes Transkript fließt ein Strich
 * nur als Anzahl (strokeCount) ein, nie als erfundener Treffer.
 * Getippter Text aus Textboxen (page.texts[].html) plus Titel und #Tags ist
 * immer suchbar.
 *
 * - Rein DOM-frei (kein Zugriff auf Browser-APIs außer einem gegardeten
 *   typeof-Check für Export + navigator.language). Lädt per
 *   plain <script> vor app.js (global GrimoireInkIndex) und per require()
 *   in Node-Tests. Keine Dependencies, kein Cloud, kein Eval.
 * - Suchsprache pro Buch: book.lang (Basis-Code, z. B. „de"), Default aus
 *   navigator.language, Fallback „de".
 */
(function () {
  'use strict';

  /* ---------- HTML -> Text ohne DOM ---------- */
  function decodeEntities(s) {
    return String(s)
      .replace(/&nbsp;/gi, ' ')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#0*39;|&#x27;|&apos;/gi, "'")
      .replace(/&#(\d+);/g, function (m, n) {
        return String.fromCharCode(parseInt(n, 10));
      })
      .replace(/&#x([0-9a-fA-F]+);/g, function (m, n) {
        return String.fromCharCode(parseInt(n, 16));
      })
      // absichtlich zuletzt (kein Doppel-Dekodieren)
      .replace(/&amp;/g, '&');
  }

  // stripHtml-Kopie ohne DOM (für buildPageText aus texts[].html).
  // Bildet <li> auf „- " und Task-Checkboxen (<input data-marker>) auf
  // „[ ]"/„[x]" ab, damit sie im Suchtext erhalten bleiben.
  function stripHtml(h) {
    if (h == null) return '';
    var s = String(h);
    s = s.replace(/<input[^>]*>/gi, function (im) {
      var dm = /data-marker="([ xX\/])"/.exec(im);
      var mk = dm ? dm[1].toLowerCase() : (/checked/i.test(im) ? 'x' : ' ');
      return '[' + mk + '] ';
    });
    s = s.replace(/<li[^>]*>/gi, '- ');
    s = s.replace(/<(br|hr)[^>]*>/gi, '\n');
    s = s.replace(/<\/(p|div|li|ul|ol|h[1-6]|blockquote|section|article|header|footer|tr)[^>]*>/gi, '\n');
    s = s.replace(/<[^>]*>/g, '');
    s = decodeEntities(s);
    return s.replace(/\r\n?/g, '\n');
  }

  // Plain-Text einer Seite aus geprüftem OCR-Transkript + allen Textboxen
  // (leere Boxen werden übersprungen).
  function buildPageText(page) {
    if (!page) return '';
    var transcript = globalThis.inkTranscript?.(page);
    var parts = transcript ? [transcript] : [];
    if (!Array.isArray(page.texts)) return parts.join('');
    for (var i = 0; i < page.texts.length; i++) {
      var t = page.texts[i];
      var html = (t && typeof t.html === 'string') ? t.html
        : (typeof t === 'string' ? t : '');
      var txt = stripHtml(html).trim();
      if (txt) parts.push(txt);
    }
    return parts.join('\n');
  }

  /* ---------- Tags: #tag, nested a/b ---------- */
  // - Führendes # braucht Wortgrenze (kein a#b, keine E-Mail).
  // - Erstes Zeichen: Buchstabe/Umlaut/_ (keine reinen Zahlen wie „#1").
  // - Nested: „#quest/haupt" ist EIN Tag „quest/haupt" (Eltern nicht extra).
  // - Rückgabe: kleingeschrieben, ohne #, Duplikate raus, sortiert.
  var TAG_RE = /(^|[\s\(\[\{>"'“„‚«])#([A-Za-z_äöüÄÖÜß][A-Za-z0-9_äöüÄÖÜß\-]*(?:\/[A-Za-z0-9_äöüÄÖÜß][A-Za-z0-9_äöüÄÖÜß\-]*)*)/g;

  function extractTags(text) {
    if (text == null) return [];
    var src = String(text);
    var seen = Object.create(null);
    var m;
    TAG_RE.lastIndex = 0;
    while ((m = TAG_RE.exec(src)) !== null) {
      var raw = m[2] || '';
      // hängende Bindestriche je Segment entfernen („#tag-" -> „tag")
      var cleaned = raw.split('/').map(function (seg) {
        return seg.replace(/-+$/g, '');
      }).filter(function (seg) { return !!seg; }).join('/');
      if (!cleaned) continue;
      seen[cleaned.toLowerCase()] = true;
    }
    return Object.keys(seen).sort();
  }

  /* ---------- Suchsprache pro Buch ---------- */
  function defaultLang() {
    try {
      if (typeof navigator !== 'undefined' && navigator &&
          typeof navigator.language === 'string' && navigator.language.trim()) {
        var base = navigator.language.trim().split(/[-_]/)[0].toLowerCase();
        if (/^[a-z]{2,3}$/.test(base)) return base;
      }
    } catch (e) { /* ignore -> Fallback */ }
    return 'de';
  }

  function getBookLang(book) {
    if (book && typeof book.lang === 'string') {
      var raw = book.lang.trim();
      if (raw) {
        var base = raw.split(/[-_]/)[0].toLowerCase();
        if (/^[a-z]{2,3}$/.test(base)) return base;
      }
    }
    return defaultLang();
  }

  /* ---------- Suche über Titel + getippten Text + Tags ---------- */
  function effectiveQuery(q) {
    var norm = String(q == null ? '' : q).trim().toLowerCase();
    if (!norm) return '';
    var eff = norm.replace(/^#+/, '').trim();
    return eff;
  }

  // null = kein Treffer; sonst { kind: 'title'|'tag'|'text', snippet }.
  // Priorität: Titel > Tag > Text (getippter Text und gespeicherte Transkripte).
  function matchBook(book, query) {
    var eff = effectiveQuery(query);
    if (!eff) return { kind: 'none', snippet: '' };
    var b = book || {};
    var title = (typeof b.title === 'string') ? b.title : '';
    if (title.toLowerCase().indexOf(eff) !== -1) {
      return { kind: 'title', snippet: title.slice(0, 120) };
    }
    var pages = Array.isArray(b.pages) ? b.pages : [];
    // Karteikarten-Decks (js/flashcards.js): front/back sind suchbar wie getippter Text
    var cards = Array.isArray(b.cards) ? b.cards : [];
    var combined = pages.map(buildPageText).concat(cards.map(function (c) {
      return c ? (stripHtml(c.front) + '\n' + stripHtml(c.back)).trim() : '';
    })).filter(Boolean);
    var tagHit = null;
    for (var i = 0; i < combined.length && !tagHit; i++) {
      tagHit = extractTags(combined[i]).find(function (tag) { return tag.indexOf(eff) !== -1; });
    }
    if (tagHit) return { kind: 'tag', snippet: '#' + tagHit };
    var full = combined.join('\n');
    var at = full.toLowerCase().indexOf(eff);
    if (at !== -1) {
      var start = Math.max(0, at - 30);
      var end = Math.min(full.length, at + eff.length + 30);
      var snippet = full.slice(start, end).replace(/\s+/g, ' ').trim().slice(0, 120);
      return { kind: 'text', snippet: snippet };
    }
    return null;
  }

  function searchBooks(books, query) {
    if (!Array.isArray(books)) return [];
    var raw = String(query == null ? '' : query).trim();
    if (!raw) {
      return books.map(function (b) { return { book: b, match: 'none', snippet: '' }; });
    }
    var out = [];
    for (var i = 0; i < books.length; i++) {
      var m = matchBook(books[i], raw);
      if (m) out.push({ book: books[i], match: m.kind, snippet: m.snippet });
    }
    return out;
  }

  var api = {
    stripHtml: stripHtml,
    buildPageText: buildPageText,
    extractTags: extractTags,
    defaultLang: defaultLang,
    getBookLang: getBookLang,
    matchBook: matchBook,
    searchBooks: searchBooks,
  };

  if (typeof window !== 'undefined') window.GrimoireInkIndex = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
