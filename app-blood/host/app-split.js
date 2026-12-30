/* Huelle um Blood (src/app_split.blood): Rahmen und Kopfleisten der geteilten Ansicht. */
(function (root) {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const P = () => root.FederPack;
  let frame = null;
  const docs = [null, null];
  const free = (el) => el && document.activeElement !== el;

  function layout(split, on, active) {
    frame ||= root.FederDom.attach(document, 'split-frame');
    void frame.send('show', { on, active, ratio: split && typeof split.ratio === 'number' ? split.ratio : 0.5 });
    // Den Regler verstellt der Nutzer selbst; massgeblich ist der begrenzte Wert. Nur ihn: zum
    // Rahmen gehoert <body>, sonst verloeren alle offenen Dialoge gerade Getipptes.
    const ratio = $('splitRatio');
    if (ratio) frame.restore(ratio);
  }

  const ids = (i) => ['bookSelect', 'bookTitle', 'paperSelect', 'pageFormat'].map((n) => $(n + (i === 1 ? 'B' : '')));
  function doc(i) {
    if (docs[i]) return docs[i];
    const [books, , , format] = ids(i);
    if (!books || !format) return null;
    const row = (o) => ({ id: String(o.id), name: String(o.name) });
    return (docs[i] = root.FederDom.attach(document, 'split-doc', {
      suffix: i === 1 ? 'B' : '',
      papers: root.FederwerkPaper.groups().map((g) => ({ label: String(g.label), items: g.items.map(row) })),
      // Die Vorgaben stehen im HTML und bleiben dort die einzige Quelle.
      formats: [...format.options].filter((o) => !o.dataset.custom).map((o) => ({ id: o.value, name: o.textContent })),
    }));
  }
  /* Verstellte, aber nicht uebernommene Felder zurueck; nie eines, das gerade benutzt wird. */
  const settle = (c, i) => { if (!ids(i).includes(document.activeElement)) c.restore(); };

  const listed = [null, null]; // zuletzt gezeigte Buecherliste, damit sie nur bei Aenderung hinuebergeht
  function books(i, list, current) {
    const c = doc(i), select = ids(i)[0];
    if (!c || !free(select)) return;
    const rows = list.map((b) => ({ id: String(b.id), name: String(b.title || '') })), key = JSON.stringify([rows, current || '']);
    if (listed[i] !== key) { listed[i] = key; void c.send('books', { books: rows, book: current || '' }); }
    settle(c, i);
  }
  function chrome(i, book, page) {
    const c = doc(i);
    if (!c) return;
    const [, title, , format] = ids(i), own = root.PagesImport.sanitizePageSize(page && page.size);
    void c.send('show', {
      title: free(title) ? (book && book.title) || '' : title.value,
      paper: root.FederwerkPaper.normalizeId((book && book.paper) || ''),
      formatBusy: !free(format),
      size: own ? { w: own.w, h: own.h, known: root.PagesImport.matchPageFormat(own) || null } : null,
    });
    settle(c, i);
  }

  root.FederwerkAppSplit = {
    layout, books, chrome,
    /** Anteil links aus der Zeigerlage oder null. */
    divider(ev, box) {
      const v = P().num(655, ev.clientX, ev.clientY, box.left, box.top, box.width, box.height, root.innerWidth);
      return Number.isNaN(v) ? null : v;
    },
    /** Gespeicherten Stand an die vorhandenen Buecher anpassen (veraendert `split`). */
    repair(split, all, openBook, openPage) {
      const str = (v) => (v == null ? null : String(v));
      const panes = [0, 1].map((i) => {
        const p = split.panes[i] || {}, b = p.bookId ? all.find((x) => x.id === p.bookId) : null;
        return { bookId: str(p.bookId), pageId: str(p.pageId), book: !!b, page: !!b && b.pages.some((x) => x.id === p.pageId), first: str(b && b.pages[0] && b.pages[0].id) };
      });
      const r = root.FederBlood.callJson(656, { enabled: !!split.enabled, active: split.active === 1 ? 1 : 0, panes, openBook: str(openBook), openPage: str(openPage) });
      split.panes = r.panes;
      split.active = r.active;
    },
  };
})(typeof window !== 'undefined' ? window : globalThis);
