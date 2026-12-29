/* Huelle um Blood (src/sanitize.blood). Schnittstelle wie js/sanitize.js.
 * Hier bleiben DOMParser, das Lesen und Aendern des Baums und das Memo; was erlaubt ist,
 * entscheidet allein Blood. Faellt Blood aus, wirft sanitizeHtml(): nie ungefiltertes HTML. */
var GrimoireSanitize = (function () {
  'use strict';
  const B = typeof module !== 'undefined' && module.exports ? require('./bridge.js') : globalThis.FederBlood;
  const text = (v) => String(v == null ? '' : v);
  const yes = (op, s) => B.callText(op, s) === '1';

  // Geprueft wird in Blood, zurueck kommt immer der Originaltext.
  const safeUrl = (value, allowDataImage) => { const raw = text(value); return raw && yes(allowDataImage ? 163 : 162, raw) ? raw : ''; };
  const cleanStyle = (value) => B.callText(164, text(value));
  const cleanClass = (value) => { const v = String(value || ''); return yes(165, v) ? v : ''; };
  const isAllowedTag = (name) => yes(166, String(name || ''));
  const isDropTag = (name) => yes(167, String(name || ''));
  const isAllowedAttr = (tag, name) => yes(168, JSON.stringify({ n: String(name || ''), v: String(tag) }));

  function unwrap(el) {
    const parent = el.parentNode;
    if (!parent) return;
    while (el.firstChild) parent.insertBefore(el.firstChild, el);
    parent.removeChild(el);
  }
  function sanitizeTree(root) {
    const list = Array.from(root.querySelectorAll('*'));
    const seen = list.map((el) => ({ tag: String(el.tagName || ''), attrs: Array.from(el.attributes || [], (a) => ({ n: a.name, v: a.value })) }));
    // Kein Element haengt von einem anderen ab: alle Urteile in einem Aufruf.
    for (const v of B.callJson(160, seen)) {
      const el = list[v.at];
      if (v.act === 'drop') { el.remove(); continue; }
      if (v.act === 'unwrap') { unwrap(el); continue; }
      for (const n of v.remove) el.removeAttribute(n);
      for (const a of v.set) el.setAttribute(a.n, a.v);
    }
  }

  function sanitizeUncached(src) {
    if (typeof DOMParser === 'undefined' || typeof document === 'undefined') return B.callText(161, src);
    let doc = null;
    try { doc = new DOMParser().parseFromString('<!DOCTYPE html><html><body>' + src + '</body></html>', 'text/html'); }
    catch { return B.callText(161, src); }
    if (!doc || !doc.body) return B.callText(161, src);
    sanitizeTree(doc.body);
    return doc.body.innerHTML;
  }

  /* Jede Textbox laeuft bei jedem Rendern hier durch, ihr Text aendert sich aber nur beim
   * Tippen. Voll wird das Memo ganz geleert, damit es nicht unbegrenzt waechst. */
  const memo = new Map(), MEMO_MAX = 400;
  function sanitizeHtml(html) {
    const src = text(html);
    if (!src || (!src.includes('<') && !src.includes('>'))) return src;
    if (memo.has(src)) return memo.get(src);
    const out = sanitizeUncached(src);
    if (memo.size >= MEMO_MAX) memo.clear();
    memo.set(src, out);
    return out;
  }

  return { sanitizeHtml, safeUrl, cleanStyle, cleanClass, isAllowedTag, isDropTag, isAllowedAttr };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = GrimoireSanitize;
