/* Huelle um Blood (src/app_split.blood). Schnittstelle wie js/split.js. Das Objekt bleibt in
 * JavaScript, weil app.js seine Felder direkt liest; Aenderungen rechnet Blood. */
(function () {
  'use strict';
  const node = typeof module !== 'undefined' && module.exports;
  const B = () => (node ? require('./bridge.js') : globalThis.FederBlood);
  const str = (v) => (v ? String(v) : null);
  const keep = (v) => (v == null ? null : String(v)); // leerer Text bleibt leerer Text
  // Ein unvollstaendiger Stand darf den Seitenwechsel nicht abbrechen: fehlende Breite = Mitte.
  const state = (s, of) => ({ enabled: !!s.enabled, active: s.active === 1 ? 1 : 0, ratio: Number.isFinite(s.ratio) ? s.ratio : 0.5, panes: [0, 1].map((i) => ({ bookId: of(s.panes[i]?.bookId), pageId: of(s.panes[i]?.pageId) })) });
  function step(s, what, more) {
    const next = B().callJson(654, { what, split: state(s, keep), idx: 0, book: null, page: null, ratio: null, ...more });
    return Object.assign(s, next);
  }
  const side = (i) => (i === 1 ? 1 : 0);
  const share = (r) => { const v = Number(r); return Number.isFinite(v) ? v : null; };

  // Reine Vorgabe ohne Rechnung: app.js braucht sie schon, bevor das WASM bereit ist.
  const createSplitState = (bookId, pageId) => ({ enabled: false, active: 0, ratio: 0.5, panes: [{ bookId: bookId || null, pageId: pageId || null }, { bookId: null, pageId: null }] });
  const api = {
    createSplitState,
    isEnabled: (s) => s.enabled,
    activeIndex: (s) => s.active,
    getPane: (s, i) => s.panes[side(i)],
    setActive: (s, i) => step(s, 'active', { idx: side(i) }).active,
    setPaneDoc(s, i, bookId, pageId) { step(s, 'doc', { idx: side(i), book: str(bookId), page: str(pageId) }); return true; },
    enableSplit(s, bookId, pageId) { step(s, 'on', { book: str(bookId), page: str(pageId) }); return true; },
    disableSplit(s, stay) { step(s, 'off', { idx: side(stay == null ? s.active : stay) }); return true; },
    swapPanes(s) { step(s, 'swap'); return true; },
    setRatio: (s, r) => step(s, 'ratio', { ratio: share(r) }).ratio,
    serialize: (s) => state(s, str),
    restore(raw) {
      const s = createSplitState();
      if (!raw || typeof raw !== 'object') return s;
      const text = (v) => (typeof v === 'string' ? v : null);
      if (Array.isArray(raw.panes)) for (const i of [0, 1]) if (raw.panes[i] && typeof raw.panes[i] === 'object') s.panes[i] = { bookId: text(raw.panes[i].bookId), pageId: text(raw.panes[i].pageId) };
      return step(Object.assign(s, { enabled: !!raw.enabled, active: side(raw.active) }), 'restore', { ratio: share(raw.ratio) });
    },
    /* Nach dem Loeschen eines Buchs: betroffene Bereiche auf einen Ersatz setzen. */
    handleBookDeleted(s, id, fallback) {
      let changed = false;
      s.panes.forEach((p, i) => { if (p.bookId === id) { step(s, 'doc', { idx: i, book: str(fallback?.bookId), page: str(fallback?.pageId) }); changed = true; } });
      return changed;
    },
  };
  if (typeof window !== 'undefined') window.GrimoireSplit = api;
  if (node) module.exports = api;
})();
