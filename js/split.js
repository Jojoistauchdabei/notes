/* Federwerk – Split-Screen-Modell (2 Dokumente in einem Fenster).
 *
 * DOM-freie, testbare Zustandslogik für zwei nebeneinanderliegende
 * Dokumentbereiche (Panes). Das Rendering/DOM lebt in js/app.js + index.html,
 * hier nur: welcher Pane zeigt welches Buch/welche Seite, welcher ist aktiv,
 * Split an/aus, Tausch, Breitenverhältnis.
 *
 * - Kein Build, plain <script> (global `GrimoireSplit`) + Node-export für Tests.
 */
(function () {
  'use strict';

  const MIN_RATIO = 0.2;
  const MAX_RATIO = 0.8;

  function normIdx(i) { return i === 1 ? 1 : 0; }

  function clampRatio(r) {
    const v = Number(r);
    if (!isFinite(v)) return 0.5;
    return Math.min(MAX_RATIO, Math.max(MIN_RATIO, v));
  }

  function blankPane() { return { bookId: null, pageId: null }; }

  /* Neuer Split-State: Pane 0 = aktuelles Dokument, Pane 1 = leer. */
  function createSplitState(bookId, pageId) {
    return {
      enabled: false,
      active: 0,
      ratio: 0.5,
      panes: [
        { bookId: bookId || null, pageId: pageId || null },
        blankPane(),
      ],
    };
  }

  function isEnabled(s) { return s.enabled; }

  function activeIndex(s) { return s.active; }

  function getPane(s, idx) {
    return s.panes[normIdx(idx)];
  }

  function setActive(s, idx) {
    s.active = normIdx(idx);
    return s.active;
  }

  function setPaneDoc(s, idx, bookId, pageId) {
    const i = normIdx(idx);
    s.panes[i] = { bookId: bookId || null, pageId: pageId || null };
    return true;
  }

  /* Split einschalten: Pane 1 bekommt (bookId/pageId) oder kopiert Pane 0. */
  function enableSplit(s, bookId, pageId) {
    s.enabled = true;
    if (bookId) {
      s.panes[1] = { bookId, pageId: pageId || null };
    } else if (!s.panes[1].bookId) {
      s.panes[1] = { bookId: s.panes[0].bookId, pageId: s.panes[0].pageId };
    }
    return true;
  }

  function disableSplit(s, keepIdx) {
    const keep = normIdx(keepIdx == null ? s.active : keepIdx);
    s.panes[0] = { bookId: s.panes[keep].bookId, pageId: s.panes[keep].pageId };
    s.panes[1] = blankPane();
    s.enabled = false;
    s.active = 0;
    return true;
  }

  function swapPanes(s) {
    const t = s.panes[0];
    s.panes[0] = s.panes[1];
    s.panes[1] = t;
    s.active = s.active === 1 ? 0 : 1;
    return true;
  }

  function setRatio(s, r) {
    s.ratio = clampRatio(r);
    return s.ratio;
  }

  /* Nach Buch-Löschung: betroffene Panes auf null/anderes Buch zurücksetzen. */
  function handleBookDeleted(s, deletedBookId, fallback) {
    let changed = false;
    s.panes.forEach((p) => {
      if (p.bookId === deletedBookId) {
        p.bookId = (fallback && fallback.bookId) || null;
        p.pageId = (fallback && fallback.pageId) || null;
        changed = true;
      }
    });
    return changed;
  }

  /* Serialisierung für persistNow/state (nur IDs + Ratio, kein Ink). */
  function serialize(s) {
    return {
      enabled: !!s.enabled,
      active: activeIndex(s),
      ratio: clampRatio(s.ratio),
      panes: [getPane(s, 0), getPane(s, 1)].map((p) => ({ bookId: p.bookId || null, pageId: p.pageId || null })),
    };
  }

  function restore(raw) {
    const s = createSplitState();
    if (!raw || typeof raw !== 'object') return s;
    s.enabled = !!raw.enabled;
    s.active = normIdx(raw.active);
    s.ratio = clampRatio(raw.ratio);
    if (Array.isArray(raw.panes)) {
      for (let i = 0; i < 2; i++) {
        const p = raw.panes[i];
        if (p && typeof p === 'object') {
          s.panes[i] = {
            bookId: typeof p.bookId === 'string' ? p.bookId : null,
            pageId: typeof p.pageId === 'string' ? p.pageId : null,
          };
        }
      }
    }
    if (!s.enabled) { s.active = 0; }
    return s;
  }

  const api = {
    createSplitState,
    isEnabled,
    activeIndex,
    getPane,
    setActive,
    setPaneDoc,
    enableSplit,
    disableSplit,
    swapPanes,
    setRatio,
    handleBookDeleted,
    serialize,
    restore,
  };

  if (typeof window !== 'undefined') window.GrimoireSplit = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
