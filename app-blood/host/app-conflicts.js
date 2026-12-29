/* Huelle um Blood (src/app_conflicts.blood): Konfliktleiste und Vergleichsdialog.
 * Buecher bleiben hier; Blood bekommt Beschreibungen und entscheidet Ablauf und Texte. */
(function (root) {
  'use strict';
  let bar = null;
  const text = (v) => (v == null || v === false ? '' : String(v));
  const book = (b) => ({ title: text(b.title), office: text(b.office?.kind), drawing: !!b.drawing, cards: b.cards?.length || 0, pages: b.pages?.length || 0 });
  const page = (p) => (p ? { title: text(p.title), texts: (p.texts || []).map((t) => text(t.text || t.content)), strokes: (p.strokes || []).length, images: (p.images || []).length } : null);

  root.FederwerkAppConflicts = {
    banner(count, only, act) {
      if (!document.getElementById('conflictBanner')) return;
      bar ||= root.FederDom.attach(document, 'conflict-banner', null, { 'conflict-filter': () => act.filter(), 'conflict-review': () => act.review() });
      void bar.send('show', { count, only });
    },
    /* act: { running, stale(), apply(mode, title, pages), switchTo(i), paint(canvas, page, book) } */
    review({ copies, copy, source, rows, sync, uid }, act) {
      const dialog = document.createElement('dialog');
      const json = (v) => (v ? JSON.stringify(v, null, 2) : 'Fehlt');
      const view = root.FederDom.mount(dialog, 'conflict-review', {
        copies: copies.map((b) => text(b.title)), at: copies.indexOf(copy), copy: book(copy), source: source ? book(source) : null,
        rows: rows.map((r) => ({ changed: !!r.changed, local: page(r.local), cloud: page(r.cloud) })),
      }, {
        'conflict-close': () => dialog.close(),
        'conflict-switch'(_, { event }) { const i = event.target.selectedIndex; dialog.close(); act.switchTo(i); },
        'conflict-details': ({ row }) => (rows[row] ? { row, local: json(rows[row].local), cloud: json(rows[row].cloud) } : { row, local: json(sync.hashableBook(copy)), cloud: json(sync.hashableBook(source)) }),
        'conflict-check': ({ mode }) => ({ mode, running: act.running(), stale: act.stale() }),
        'conflict-apply'({ mode, title, choices }) {
          let pages = null;
          if (mode === 'merge') try { pages = sync.mergePages(rows, choices, uid); } catch (e) { return { error: e.message }; }
          act.apply(mode, title, pages);
          return {};
        },
      });
      // Tinte malt die App; ein Feld gibt es nur, wo Striche sind.
      const inked = rows.filter((r) => r.changed).flatMap((r) => [[r.local, copy], [r.cloud, source]]).filter(([p]) => p?.strokes?.length);
      dialog.querySelectorAll('canvas').forEach((c, i) => act.paint(c, ...inked[i]));
      dialog.addEventListener('close', () => { dialog.remove(); view.close(); }, { once: true });
      document.body.append(dialog);
      dialog.showModal();
    },
  };
})(typeof window !== 'undefined' ? window : globalThis);
