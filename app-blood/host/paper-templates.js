/* Federwerk – Papier-Vorlagen. Huelle um Blood (src/paper.blood), Schnittstelle wie js/paper-templates.js.
 *
 * Katalog und Id-Normalisierung liegen in Blood. Der Katalog wird beim ersten Zugriff geholt
 * (beim Laden des Skripts ist federapp.wasm noch nicht da) und danach als dieselben Objekte
 * weitergereicht. `page.size` bleibt autoritativ; A4-Hoch wird als null persistiert.
 * Die Groessenpruefung bleibt hier: sie laeuft bei jedem pointermove (paneDims) und ist
 * billiger als ein Aufruf. */
(function () {
  'use strict';
  const B = typeof module !== 'undefined' && module.exports ? require('./bridge.js') : globalThis.FederBlood;

  const DEFAULT_ID = 'blank-a4', DEFAULT_W = 1000, DEFAULT_H = 1414;
  const MIN_EDGE = 200, MAX_EDGE = 2400;
  let list = null;
  const canonical = new Map(); // Id wie gespeichert -> kanonische Id
  const templates = () => list || (list = B.callText(230, '').split('\n').map((row) => {
    const [id, name, group, w, h, cssClass, bg] = row.split('\t');
    return { id, name, group, w: +w, h: +h, cssClass, bg };
  }));

  function byId(id) {
    if (typeof id !== 'string' || !id) return null;
    return templates().find((t) => t.id === id) || null;
  }
  /* '' / null / undefined bedeuten historisch „Blanko". */
  function normalizeId(v) {
    if (v == null) return DEFAULT_ID;
    const s = String(v);
    let id = canonical.get(s);
    if (id === undefined) {
      id = B.callText(231, s);
      if (canonical.size > 100) canonical.clear();
      canonical.set(s, id);
    }
    return id;
  }
  const resolve = (v) => byId(normalizeId(v));
  function dimsFor(v) { const t = resolve(v); return { w: t.w, h: t.h }; }
  const cssClasses = (v) => resolve(v).cssClass.split(/\s+/).filter(Boolean);
  /* Alle Klassen, die je auf `.stage` liegen koennen (zum Abraeumen). */
  const allCssClasses = () => [...new Set(['lined', 'grid', ...templates().flatMap((t) => t.cssClass.split(' ').filter(Boolean))])];
  const bgFor = (v) => resolve(v).bg;

  /* -> {w,h} | null; korrupte Werte gelten als „kein Format". */
  function sanitizeSize(v) {
    if (!v || typeof v !== 'object') return null;
    const w = Math.round(Number(v.w)), h = Math.round(Number(v.h));
    if (!(w >= MIN_EDGE && w <= MAX_EDGE && h >= MIN_EDGE && h <= MAX_EDGE)) return null;
    return { w, h };
  }
  function sizeForTemplateId(id) {
    const d = dimsFor(id);
    return d.w === DEFAULT_W && d.h === DEFAULT_H ? null : d;
  }
  const effectiveDims = (page, bookPaper) => sanitizeSize(page && page.size) || dimsFor(bookPaper);
  /* true = kein eigenes Format, darf beim Vorlagenwechsel umformatiert werden. */
  function followsTemplate(page, oldDims) {
    const s = sanitizeSize(page && page.size);
    if (!s) return true;
    const o = sanitizeSize(oldDims) || { w: DEFAULT_W, h: DEFAULT_H };
    return s.w === o.w && s.h === o.h;
  }
  /* Optgroups für die Papier-Selects: [{ label, items: [template...] }]. */
  function groups() {
    const out = [];
    for (const t of templates()) {
      let g = out.find((x) => x.label === t.group);
      if (!g) out.push(g = { label: t.group, items: [] });
      g.items.push(t);
    }
    return out;
  }

  const api = {
    DEFAULT_ID, get TEMPLATES() { return templates(); }, byId, normalizeId, resolve, dimsFor, cssClasses,
    allCssClasses, bgFor, sanitizeSize, sizeForTemplateId, effectiveDims, followsTemplate, groups,
  };
  if (typeof window !== 'undefined') window.FederwerkPaper = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
