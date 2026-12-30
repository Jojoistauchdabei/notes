'use strict';
/* Federwerk – Verschieben von Seiten, Dokumenten und Ordnern.
 *
 * Ein Weg für alles: ziehen (Maus: sofort, Finger/Stift: kurz halten) oder
 * „Verschieben …“ im Menü. Nach jedem Umzug gibt es „Rückgängig“.
 * Die reinen Listen-Helfer oben sind in Node testbar; der Rest verdrahtet
 * die Oberfläche und nutzt die globalen Funktionen aus js/app.js. */
const FederwerkMove = (() => {
  /* ---------- Reine Helfer ---------- */
  // beforeId null = ans Ende. false, wenn sich nichts ändert.
  function reorder(pages, id, beforeId) {
    const from = pages.findIndex(p => p.id === id);
    if (from < 0 || beforeId === id) return false;
    const target = beforeId == null ? pages.length : pages.findIndex(p => p.id === beforeId);
    if (target < 0) return false;
    const to = target > from ? target - 1 : target;
    if (to === from) return false;
    pages.splice(to, 0, pages.splice(from, 1)[0]);
    return true;
  }
  // ID der Seite, vor der eingefügt werden muss, damit `id` auf Platz `pos` (ab 1) landet.
  function beforeIdFor(pages, id, pos) {
    const rest = pages.filter(p => p.id !== id);
    const at = Math.max(0, Math.min(rest.length, Math.round(pos) - 1));
    return rest[at] ? rest[at].id : null;
  }
  // Gemerkte Reihenfolge auf die heutigen Seiten anwenden. Seiten, die es damals
  // noch nicht gab, bleiben hinter ihrem jetzigen Vorgänger; keine geht verloren.
  function applyOrder(pages, order) {
    const rank = new Map(order.map((id, i) => [id, i]));
    const out = pages.filter(p => rank.has(p.id)).sort((a, b) => rank.get(a.id) - rank.get(b.id));
    pages.forEach((p, i) => {
      if (!rank.has(p.id)) out.splice(i ? out.indexOf(pages[i - 1]) + 1 : 0, 0, p);
    });
    return out;
  }
  // Seiten gehören nur in echte Notizbücher, nicht in Decks/Office/Zeichnungen/Gastsitzungen.
  function takesPages(book) {
    return !!book && Array.isArray(book.pages) && !book.office && !book.drawing
      && !book._guestSession && book.kind !== 'flashcards';
  }
  function canDropFolder(F, folders, id, parentId) {
    const node = folders.find(f => f.id === id);
    if (!node || id === parentId || (node.parentId || null) === (parentId || null)) return false;
    return !parentId || (folders.some(f => f.id === parentId) && !F.isDescendant(folders, parentId, id));
  }
  const api = { reorder, beforeIdFor, applyOrder, takesPages, canDropFolder };
  if (typeof document === 'undefined') return api;

  /* ---------- Rückmeldung mit „Rückgängig“ ---------- */
  let toastTimer = 0;
  function dismissMoveToast(entry) {
    const el = document.getElementById('moveToast');
    if (el && el.moveEntry === entry) {
      el.hidden = true;
      el.replaceChildren();
      el.moveEntry = null;
    }
  }
  function toast(text, undoFn, entry = null) {
    let el = document.getElementById('moveToast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'moveToast';
      el.className = 'no-print';
      el.setAttribute('role', 'status');
      document.body.append(el);
    }
    const label = document.createElement('span');
    label.textContent = text;
    el.moveEntry = entry;
    el.replaceChildren(label);
    if (undoFn) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = 'Rückgängig';
      b.onclick = () => { el.hidden = true; undoFn(); };
      el.append(b);
    }
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => dismissMoveToast(entry), 8000);
  }

  /* ---------- Aktionen ---------- */
  const bookById = id => state.books.find(b => b.id === id);
  const folderById = id => state.folders.find(f => f.id === id);
  const named = x => '„' + (x.title || x.name || 'Ohne Titel') + '“';

  function moveBook(id, folderId) {
    const book = bookById(id), target = folderId || null;
    if (!book || (book.folderId || null) === target) return false;
    const before = book.folderId || null;
    moveBookToFolder(id, target);
    if ((book.folderId || null) !== target) return false;
    toast(named(book) + ' → ' + (target ? folderById(target).name : 'Unsortiert'),
      () => moveBookToFolder(id, before && folderById(before) ? before : null));
    return true;
  }
  function moveFolder(id, parentId) {
    const target = parentId || null;
    if (!canDropFolder(GrimoireFolders, state.folders, id, target)) return false;
    const folder = folderById(id), before = folder.parentId || null;
    if (!moveFolderUI(id, target)) return false;
    toast(named(folder) + ' → ' + (target ? folderById(target).name : 'Oberste Ebene'),
      () => moveFolderUI(id, before && folderById(before) ? before : null));
    return true;
  }
  const locked = book => !takesPages(book) || liveReadonly();

  // Umsortieren im selben Dokument; zurück geht es auch über das normale Undo.
  function movePage(pane, id, beforeId) {
    setActivePane(pane, true);
    const book = openBook();
    if (!book || locked(book)) return false;
    const next = book.pages.slice();
    if (!reorder(next, id, beforeId)) return false;
    const mark = historyState(false, true);
    recordHistory(mark);
    book.pages = next;
    setActivePageId(id);
    touchBook(); persistNow(); renderAll();
    window.refreshInkEditor?.();
    toast('Seite ist jetzt auf Platz ' + (next.findIndex(p => p.id === id) + 1), () => {
      // Nur, solange dieser Umzug der letzte Schritt ist.
      if (openBook() === book && undoStack[undoStack.length - 1] === mark) undo();
      else toast('Inzwischen wurde weitergearbeitet – bitte normales Undo benutzen.');
    }, mark);
    return true;
  }

  // Ein alter Gesamtstand im zweiten Bereich würde eine neu eingetroffene
  // Seite entfernen oder eine zurückgeholte Seite wieder einfügen. Neuere
  // Einzelbearbeitungen anderer Seiten bleiben rückgängig zu machen.
  function protectPageList(book, pageId, owner) {
    for (const i of [0, 1]) {
      if (paneBook(i) !== book) continue;
      const stacks = i === activePaneIdx() ? [undoStack, redoStack] : [paneUI[i].undo, paneUI[i].redo];
      if (stacks.includes(owner)) continue;
      for (const stack of stacks) {
        for (let n = stack.length - 1; n >= 0; n--) {
          const s = JSON.parse(stack[n]);
          if (s.pages || s.pageId === pageId || s.transfer?.page.id === pageId) {
            stack.splice(0, n + 1);
            break;
          }
        }
      }
    }
  }

  function saveTransfer(source, target) {
    for (const book of [source, target]) {
      if (!book) continue;
      book.updatedAt = Date.now();
      window.GrimoireSearch?.dropCorpusCache(book);
    }
    renderAll();
    persistNow();
    if (document.getElementById('viewLibrary').classList.contains('active')) renderLibrary();
    window.refreshInkEditor?.();
  }

  // Beide Undo-Wege verwenden denselben Eintrag. Nur die betroffene Seite
  // anfassen, damit Änderungen an anderen Seiten des Ziels erhalten bleiben.
  function replayTransfer(from, to, entry, reverse) {
    const { targetId, page, copy, at, slot } = entry.transfer;
    const source = bookById(entry.bookId), target = bookById(targetId);
    if (locked(source)) return toast('Das ursprüngliche Dokument ist nicht verfügbar.');
    const src = source.pages.findIndex(p => p.id === page.id);
    const dst = takesPages(target) ? target.pages.findIndex(p => p.id === copy.id) : -1;
    let kept = false;
    if (reverse) {
      if (src >= 0) return toast('Die Seite ist bereits im ursprünglichen Dokument.');
      if (dst >= 0 && target.pages.length > 1 && JSON.stringify(target.pages[dst]) === JSON.stringify(copy)) {
        target.pages.splice(dst, 1);
      } else {
        // Nie eine inzwischen bearbeitete oder die letzte Seite löschen.
        kept = true;
      }
      source.pages.splice(at, 0, page);
      if (openBook() === source && entry.pageId === page.id) setActivePageId(page.id);
    } else {
      if (!takesPages(target) || dst >= 0 || src < 0 || source.pages.length < 2 ||
          JSON.stringify(source.pages[src]) !== JSON.stringify(page)) {
        return toast('Die Seite oder das Ziel hat sich geändert. Verschieben nicht möglich.');
      }
      target.pages.splice(slot, 0, copy);
      source.pages.splice(src, 1);
      if (activePageId() === page.id) setActivePageId(source.pages[Math.min(src, source.pages.length - 1)].id);
    }
    dismissMoveToast(from[from.length - 1]);
    protectPageList(source, page.id, from);
    if (!kept) protectPageList(target, copy.id, from);
    const mark = from.pop();
    if (!kept) { to.push(mark); trimHistory(to); }
    else {
      // Spätere Redo-Schritte setzen den vollständigen Umzug voraus.
      to.length = 0;
      if (dst >= 0) toast('Original wiederhergestellt. Die Seite im Ziel wurde beibehalten.');
    }
    saveTransfer(source, kept ? null : target);
  }

  function movePageToBook(pane, id, targetId, beforeId) {
    setActivePane(pane, true);
    const source = openBook(), target = bookById(targetId);
    if (!source || !target || source === target || locked(source) || !takesPages(target)) return false;
    const at = source.pages.findIndex(p => p.id === id);
    if (at < 0) return false;
    if (source.pages.length < 2) { toast('Die einzige Seite eines Dokuments kann nicht verschoben werden.'); return false; }
    const page = source.pages[at];
    const copy = PagesImport.clonePagesForImport([page])[0];
    // Ohne eigenes Format folgt die Seite der Buchvorlage: Maß festhalten,
    // sonst verrutscht die Tinte auf anderem Papier.
    const from = pageDimsOf(page, source.paper), to = pageDimsOf(copy, target.paper);
    if (from.w !== to.w || from.h !== to.h) copy.size = { w: from.w, h: from.h };
    const before = target.pages.findIndex(p => p.id === beforeId);
    const slot = before < 0 ? target.pages.length : before;
    const mark = JSON.stringify({ bookId: source.id, pageId: activePageId(),
      transfer: { targetId, page, copy, at, slot } });
    recordHistory(mark);
    const history = undoStack, redo = redoStack;
    protectPageList(source, id, history);
    protectPageList(target, copy.id, history);
    target.pages.splice(slot, 0, copy);
    source.pages.splice(at, 1);
    if (activePageId() === id) setActivePageId(source.pages[Math.min(at, source.pages.length - 1)].id);
    saveTransfer(source, target);
    toast('Seite → ' + named(target), () => {
      if (history[history.length - 1] !== mark) return toast('Inzwischen wurde weitergearbeitet – bitte normales Undo benutzen.');
      if (history === undoStack) undo();
      else replayTransfer(history, redo, JSON.parse(mark), true);
    }, mark);
    return true;
  }

  /* ---------- Dialog ---------- */
  function openDialog(title) {
    document.getElementById('moveDialog')?.remove();
    const dlg = document.createElement('dialog');
    dlg.id = 'moveDialog';
    dlg.className = 'no-print';
    dlg.setAttribute('aria-labelledby', 'moveDialogTitle');
    dlg.innerHTML = '<header><h3 id="moveDialogTitle"></h3><button type="button" class="move-close" aria-label="Schließen">×</button></header>';
    dlg.querySelector('h3').textContent = title;
    dlg.querySelector('.move-close').onclick = () => dlg.close();
    dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close(); });
    // Tastaturkürzel des Editors sollen hinter dem Dialog nicht mitlaufen.
    dlg.addEventListener('keydown', e => e.stopPropagation());
    dlg.addEventListener('close', () => dlg.remove());
    document.body.append(dlg);
    return dlg;
  }
  // items: {label, hint?, depth?, icon?, current?, run}
  function addList(dlg, items, placeholder) {
    const list = document.createElement('div');
    list.className = 'move-list';
    const rows = items.map(item => {
      const b = document.createElement('button');
      b.type = 'button';
      b.style.setProperty('--depth', item.depth || 0);
      b.innerHTML = '<svg class="ico" aria-hidden="true"><use href="#' + (item.icon || 'i-folder') + '"/></svg>';
      const label = document.createElement('span');
      label.textContent = item.label;
      b.append(label);
      if (item.current || item.hint) {
        const small = document.createElement('small');
        small.textContent = item.current ? 'aktuell' : item.hint;
        b.append(small);
      }
      b.disabled = !!item.current;
      b.onclick = () => { dlg.close(); item.run(); };
      list.append(b);
      return b;
    });
    if (items.length > 8) {
      const search = document.createElement('input');
      search.type = 'search';
      search.placeholder = placeholder;
      search.setAttribute('aria-label', placeholder);
      search.oninput = () => {
        const q = search.value.trim().toLowerCase();
        rows.forEach((row, i) => { row.hidden = !items[i].label.toLowerCase().includes(q); });
      };
      dlg.append(search);
    }
    dlg.append(list);
  }
  function folderItems(rootLabel, currentId, allowed, run, copying = false) {
    const ordered = GrimoireFolders.sortTree(state.folders.slice());
    return [{ label: rootLabel, current: !copying && !currentId, run: () => run(null) }].concat(
      ordered.filter(f => f.id === currentId || allowed(f)).map(f => ({
        label: f.name || 'Ordner', depth: folderDepth(f.id) + 1, current: f.id === currentId, run: () => run(f.id)
      })));
  }
  function pickImport(item, prepare) {
    const dlg = openDialog('„' + item.name + '“ übernehmen');
    const status = document.createElement('p');
    status.setAttribute('role', 'status');
    status.textContent = 'Kopie in Federwerk anlegen. Text und Quellcode werden als Notizseiten übernommen.';
    dlg.append(status);
    const scope = window.FederwerkScope;
    const run = async (folderId, target) => {
      if (liveReadonly() || scope !== window.FederwerkScope) return;
      try {
        const { folders, books, skipped } = await prepare(name => toast('Kopiere ' + name + ' …'));
        if (scope !== window.FederwerkScope || liveReadonly()) throw new Error('Konto gewechselt.');
        if (target) {
          if (bookById(target.id) !== target || !takesPages(target) || books.length !== 1)
            throw new Error('Zieldokument nicht verfügbar.');
          const pages = books[0].pages;
          protectPageList(target, pages[0].id, null);
          target.pages = target.pages.concat(pages);
          target.updatedAt = Date.now();
          window.GrimoireSearch?.dropCorpusCache(target);
        } else {
          if (folderId && !folderById(folderId)) throw new Error('Zielordner nicht verfügbar.');
          if (folders.length) {
            const top = folders[0];
            top.parentId = folderId;
            const occupied = name => state.folders.some(f => (f.parentId || null) === folderId && f.name.toLowerCase() === name.toLowerCase());
            const stem = top.name.slice(0, 49);
            for (let n = 2; occupied(top.name); n++) top.name = stem + ' (' + n + ')';
          } else if (books.length) books[0].folderId = folderId;
          state.folders.push(...folders);
          state.books.unshift(...books);
        }
        persistNow();
        renderLibrary();
        await lastLibraryWrite;
        if (libraryWriteFailed) throw new Error('Speichern fehlgeschlagen. Bitte vor dem Neuladen Speicher prüfen.');
        toast((target ? 'Seiten eingefügt' : books.length + ' Dokument(e) kopiert') +
          (skipped ? ' · ' + skipped + ' nicht unterstützte Dateien übersprungen' : ''));
      } catch (error) { toast(error.message); }
    };
    const heading = document.createElement('h4');
    heading.textContent = 'In Ordner kopieren';
    dlg.append(heading);
    addList(dlg, folderItems('Oberste Ebene', null, () => true, id => run(id), true), 'Ordner suchen');
    if (!item.folder) {
      const targets = state.books.filter(takesPages);
      const h = document.createElement('h4');
      h.textContent = targets.length ? 'Als Seiten am Ende einfügen' : 'Zum Einfügen zuerst ein Notizbuch anlegen.';
      dlg.append(h);
      if (targets.length) addList(dlg, targets.map(book => ({
        label: book.title, icon: 'i-pages', hint: GrimoireFolders.folderName(state.folders, book.folderId),
        run: () => run(null, book)
      })), 'Notizbuch suchen');
    }
    dlg.showModal();
  }
  function pickForBook(id, ev) {
    ev?.stopPropagation();
    const book = bookById(id); if (!book) return;
    closeNotebookMenus(true);
    const dlg = openDialog(named(book) + ' verschieben');
    addList(dlg, folderItems('Unsortiert', book.folderId || null, () => true, fid => moveBook(id, fid)), 'Ordner suchen');
    dlg.showModal();
  }
  function pickForFolder(id, ev) {
    ev?.stopPropagation();
    const folder = folderById(id); if (!folder) return;
    const dlg = openDialog(named(folder) + ' verschieben');
    addList(dlg, folderItems('Oberste Ebene', folder.parentId || null,
      f => canDropFolder(GrimoireFolders, state.folders, id, f.id), fid => moveFolder(id, fid)), 'Ordner suchen');
    dlg.showModal();
  }
  function pickForPage(pane, id, ev) {
    ev?.stopPropagation();
    const book = paneBook(pane);
    if (!book || locked(book)) { toast('Seiten können hier nicht verschoben werden.'); return; }
    const at = book.pages.findIndex(p => p.id === id), total = book.pages.length;
    if (at < 0) return;
    const dlg = openDialog('Seite ' + (at + 1) + ' verschieben');
    if (total > 1) {
      const go = pos => { dlg.close(); movePage(pane, id, beforeIdFor(book.pages, id, pos)); };
      const quick = document.createElement('div');
      quick.className = 'move-quick';
      for (const [label, pos] of [['An den Anfang', 1], ['Eins nach oben', at], ['Eins nach unten', at + 2], ['Ans Ende', total]]) {
        const b = document.createElement('button');
        b.type = 'button'; b.textContent = label;
        b.disabled = pos < 1 || pos > total || pos === at + 1;
        b.onclick = () => go(pos);
        quick.append(b);
      }
      const form = document.createElement('form');
      form.className = 'move-position';
      form.innerHTML = '<label>Auf Platz <input type="number" inputmode="numeric" required min="1" max="' + total + '" value="' + (at + 1) + '"> von ' + total + '</label><button>Verschieben</button>';
      form.onsubmit = e => { e.preventDefault(); go(Number(form.querySelector('input').value)); };
      dlg.append(quick, form);
      const others = state.books.filter(b => b !== book && takesPages(b));
      if (others.length) {
        const h = document.createElement('h4');
        h.textContent = 'In ein anderes Dokument';
        dlg.append(h);
        addList(dlg, others.map(b => ({
          label: b.title || 'Ohne Titel', icon: 'i-pages', hint: b.folderId ? GrimoireFolders.folderName(state.folders, b.folderId) : '',
          run: () => movePageToBook(pane, id, b.id, null)
        })), 'Dokument suchen');
      }
    } else {
      const p = document.createElement('p');
      p.textContent = 'Das Dokument hat nur diese eine Seite. Füge zuerst eine weitere hinzu.';
      dlg.append(p);
    }
    dlg.showModal();
  }

  /* ---------- Ziehen ---------- */
  const HOLD_MS = 350, SLOP = 8;
  let drag = null;       // {kind, id, pane, el, x, y, ...}
  let swallowClick = false;
  const paneOfRail = rail => rail.id === 'pageRailB' ? 1 : 0;

  function sourceAt(target) {
    if (!target?.closest || target.closest('.notebook-menu-anchor,.folder-badge,.thumb-move')) return null;
    const thumb = target.closest('.page-rail .page-thumb[data-pid]');
    if (thumb) {
      const pane = paneOfRail(thumb.closest('.page-rail'));
      return locked(paneBook(pane)) ? null : { kind: 'page', id: thumb.dataset.pid, pane, el: thumb };
    }
    const folder = target.closest('#viewLibrary [data-folder-id]');
    if (folder) return { kind: 'folder', id: folder.dataset.folderId, el: folder };
    const book = target.closest('#viewLibrary [data-book-id]');
    return book ? { kind: 'book', id: book.dataset.bookId, el: book } : null;
  }
  // Liefert {el, mark, run} für die Stelle unter dem Zeiger oder null.
  function dropAt(x, y) {
    const hit = document.elementFromPoint(x, y);
    if (!hit) return null;
    if (drag.kind === 'page') {
      const rail = hit.closest('.page-rail'); if (!rail) return null;
      const pane = paneOfRail(rail), book = paneBook(pane);
      if (locked(book)) return null;
      const thumbs = [...rail.querySelectorAll('.page-thumb[data-pid]')];
      if (!thumbs.length) return null;
      const row = getComputedStyle(rail).flexDirection.startsWith('row') && getComputedStyle(rail).display === 'flex';
      const next = thumbs.find(t => {
        const r = t.getBoundingClientRect();
        return row ? x < r.left + r.width / 2 : y < r.top + r.height / 2;
      });
      const beforeId = next ? next.dataset.pid : null;
      const { id, pane: from } = drag;
      const same = book === paneBook(from);
      if (same && !reorder(book.pages.slice(), id, beforeId)) return null;
      return { el: next || thumbs[thumbs.length - 1], mark: next ? 'drop-before' : 'drop-after',
        run: () => same ? movePage(from, id, beforeId) : movePageToBook(from, id, book.id, beforeId) };
    }
    const { kind, id } = drag;
    if (hit.closest('#moveTray')) {
      return { el: hit.closest('#moveTray'), mark: 'drop-into', run: () => kind === 'book' ? pickForBook(id) : pickForFolder(id) };
    }
    const el = hit.closest('#viewLibrary [data-folder-id],#folderTrail [data-drop-folder]');
    if (!el) return null;
    const target = (el.dataset.folderId ?? el.dataset.dropFolder) || null;
    const ok = kind === 'folder' ? canDropFolder(GrimoireFolders, state.folders, id, target)
      : (bookById(id)?.folderId || null) !== target;
    return ok ? { el, mark: 'drop-into', run: () => kind === 'book' ? moveBook(id, target) : moveFolder(id, target) } : null;
  }
  function mark(drop) {
    const old = drag.drop;
    if (old && (!drop || old.el !== drop.el || old.mark !== drop.mark)) old.el.classList.remove(old.mark);
    if (drop) drop.el.classList.add(drop.mark);
    drag.drop = drop;
  }
  function start() {
    clearTimeout(drag.timer);
    const src = drag.el, r = src.getBoundingClientRect();
    const ghost = src.cloneNode(true);
    ghost.removeAttribute('id');
    ghost.setAttribute('aria-hidden', 'true');
    // cloneNode kopiert den Inhalt von Canvas-Elementen nicht mit.
    const from = src.querySelectorAll('canvas');
    ghost.querySelectorAll('canvas').forEach((c, i) => { if (from[i].width && from[i].height) c.getContext('2d').drawImage(from[i], 0, 0); });
    // Hülle mit den Klassen der Umgebung, damit die Karte gleich aussieht.
    const wrap = document.createElement('div');
    wrap.className = 'move-ghost';
    wrap.style.width = r.width + 'px';
    wrap.style.height = r.height + 'px';
    wrap.append(ghost);
    (src.closest('.page-rail,.explorer-folder-grid,#libraryGrid,#dashRecent')?.parentElement || document.body).append(wrap);
    // Vorfahren mit transform verschieben position:fixed: Versatz einmal messen.
    wrap.style.transform = 'none';
    const o = wrap.getBoundingClientRect();
    drag.dx = r.left - drag.x0 - o.left;
    drag.dy = r.top - drag.y0 - o.top;
    drag.ghost = wrap;
    drag.on = true;
    src.classList.add('is-moving');
    document.documentElement.classList.add('is-dragging-item');
    if (drag.kind !== 'page') {
      const tray = document.createElement('div');
      tray.id = 'moveTray';
      tray.className = 'no-print';
      tray.textContent = 'Hier ablegen: Ordner auswählen …';
      document.body.append(tray);
    }
    if (drag.touch) navigator.vibrate?.(12);
    tick();
  }
  function update() {
    drag.ghost.style.transform = 'translate(' + (drag.x + drag.dx) + 'px,' + (drag.y + drag.dy) + 'px)';
    mark(dropAt(drag.x, drag.y));
  }
  // Am Rand der Liste weiterrollen, solange der Zeiger dort steht.
  function tick() {
    if (!drag?.on) return;
    const rail = drag.kind === 'page' && document.elementFromPoint(drag.x, drag.y)?.closest('.page-rail');
    let box = rail || (drag.kind === 'page' ? null : drag.el.isConnected ? drag.el.parentElement : document.getElementById('libraryGrid'));
    while (box && box !== document.documentElement && !(box.scrollHeight > box.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement;
    if (box) {
      const r = box === document.documentElement ? { top: 0, bottom: innerHeight } : box.getBoundingClientRect();
      const top = Math.max(0, r.top), bottom = Math.min(innerHeight, r.bottom), edge = 56;
      if (drag.y < top + edge) box.scrollTop -= Math.min(14, (top + edge - drag.y) / 4);
      else if (drag.y > bottom - edge && !drag.drop?.el.matches('#moveTray')) box.scrollTop += Math.min(14, (drag.y - bottom + edge) / 4);
    }
    update();
    drag.raf = requestAnimationFrame(tick);
  }
  function finish(commit) {
    if (!drag) return;
    const d = drag;
    clearTimeout(d.timer);
    cancelAnimationFrame(d.raf);
    if (d.on) {
      if (commit) mark(dropAt(d.x, d.y));
      const drop = d.drop;
      mark(null);
      d.el.classList.remove('is-moving');
      d.ghost.remove();
      document.getElementById('moveTray')?.remove();
      document.documentElement.classList.remove('is-dragging-item');
      // Das Loslassen erzeugt noch einen Klick, der sonst die Karte öffnet.
      swallowClick = true;
      setTimeout(() => { swallowClick = false; }, 60);
      drag = null;
      if (commit && drop) drop.run();
    }
    drag = null;
  }
  document.addEventListener('pointerdown', e => {
    // Der nächste bewusste Klick (z.B. auf „Rückgängig“) gehört nicht zum Drop.
    swallowClick = false;
    if (drag) { if (e.pointerId !== drag.pointer) finish(false); return; }
    if (e.button !== 0 || !e.isPrimary) return;
    const src = sourceAt(e.target);
    if (!src) return;
    drag = Object.assign(src, { pointer: e.pointerId, touch: e.pointerType !== 'mouse', x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY });
    if (drag.touch) drag.timer = setTimeout(start, HOLD_MS);
  });
  document.addEventListener('pointermove', e => {
    if (!drag || e.pointerId !== drag.pointer) return;
    drag.x = e.clientX; drag.y = e.clientY;
    if (drag.on) { e.preventDefault(); return; } // gezeichnet wird in tick()
    if (Math.hypot(drag.x - drag.x0, drag.y - drag.y0) < SLOP) return;
    if (drag.touch) finish(false); // Finger wischt: normales Scrollen
    else start();
  });
  document.addEventListener('pointerup', e => {
    if (!drag || e.pointerId !== drag.pointer) return;
    drag.x = e.clientX; drag.y = e.clientY;
    finish(true);
  });
  document.addEventListener('pointercancel', e => { if (drag && e.pointerId === drag.pointer) finish(false); });
  window.addEventListener('blur', () => finish(false));
  document.addEventListener('click', e => {
    if (!swallowClick || e.detail === 0) return;
    swallowClick = false;
    e.preventDefault(); e.stopPropagation();
  }, true);
  document.addEventListener('dragstart', e => { if (sourceAt(e.target)) e.preventDefault(); });
  document.addEventListener('contextmenu', e => { if (drag?.touch) e.preventDefault(); });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && drag?.on) { e.preventDefault(); e.stopPropagation(); finish(false); return; }
    // Alt+Pfeil verschiebt die fokussierte Seite.
    const dir = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
    const thumb = e.altKey && dir && e.target.closest?.('.page-rail .page-thumb[data-pid]');
    if (!thumb) return;
    e.preventDefault(); e.stopPropagation();
    const rail = thumb.closest('.page-rail'), pane = paneOfRail(rail), pid = thumb.dataset.pid;
    const pages = paneBook(pane)?.pages || [];
    const pos = pages.findIndex(p => p.id === pid) + 1 + dir;
    if (pos < 1 || pos > pages.length) return;
    if (movePage(pane, pid, beforeIdFor(pages, pid, pos))) rail._thumbByPage?.get(pid)?.focus();
  }, true);
  // Nach dem Halten darf der Browser die Geste nicht mehr als Scrollen deuten.
  // Nur auf den Listen registriert, damit das Zeichnen nicht gebremst wird.
  for (const id of ['viewLibrary', 'pageRail', 'pageRailB']) {
    document.getElementById(id)?.addEventListener('touchmove', e => { if (drag?.on && e.cancelable) e.preventDefault(); }, { passive: false });
  }

  return Object.assign(api, { pickImport, replayTransfer, dismissMoveToast, moveBook, moveFolder, movePage, movePageToBook, pickForBook, pickForFolder, pickForPage });
})();
if (typeof window !== 'undefined') window.FederwerkMove = FederwerkMove;
if (typeof module !== 'undefined' && module.exports) module.exports = FederwerkMove;
