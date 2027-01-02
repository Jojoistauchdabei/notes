/* Modell, Papier, Seitenoperationen und Verlauf.
 * Gehoert zu app.js (siehe PARTS.json). Entscheidungen: src/app_model.blood, src/app_history.blood. */
/* ---------- Modell ---------- */
function newPage() { return { id: uid(), ...FederwerkAppCore.shape().page }; }
// Neue Dokumente und Importe landen im gerade geöffneten Ordner.
function currentFolderId() {
  return (state.folders || []).some(f => f.id === activeFolderId) ? activeFolderId : null;
}
function newBook(title, kind) {
  const shape = FederwerkAppCore.shape(kind);
  const b = { id: uid(), title: title || shape.title, kind: shape.kind, paper: shape.paper, updatedAt: Date.now(), folderId: currentFolderId(), pages: [newPage()] };
  // SPEC-31 light: Suchsprache pro Buch (book.lang, Default Gerätesprache/'de').
  b.lang = GrimoireInkIndex.defaultLang();
  // Karteikarten-Deck (js/flashcards.js): cards[] + deckOptions, 1 Notizseite bleibt.
  if (b.kind === 'flashcards') FederwerkFlashcards.ensureDeck(b);
  return b;
}
/* ---------- Papier-Vorlagen (js/paper-templates.js, Buch-weit) ----------
 * book.paper = Template-ID (kanonisch, z. B. 'grid-a4'). Legacy-IDs
 * ('' | 'lined' | 'grid') werden beim Setzen/Laden normalisiert, rendern
 * aber auch unnormalisiert korrekt (FederwerkPaper.resolve als Fallback).
 * Maße: Template-Wechsel schreibt page.size auf template-folgende Seiten
 * (Seiten mit eigenem Bild-/PDF-Format bleiben unangetastet); Strokes
 * werden proportional umgerechnet. KEIN pro-Seite-Template-Override
 * (bewusst: ein Design pro Buch, ein Format pro Seite via page.size). */
function stampPageSizeForBook(p, bookPaper) {
  const s = FederwerkPaper.sizeForTemplateId(bookPaper);
  if (s) p.size = s;
  else delete p.size;
}
function setPaper(v) {
  const b = openBook(); if (!b) return;
  const id = FederwerkPaper.normalizeId(v);
  const oldDims = FederwerkPaper.dimsFor(b.paper), newDims = FederwerkPaper.dimsFor(id);
  b.paper = id;
  // Maße auf template-folgende Seiten übertragen (PDF-/Bildseiten behalten
  // ihr Format); Strokes proportional mitnehmen wie bei setPageSize.
  if (oldDims.w !== newDims.w || oldDims.h !== newDims.h) {
    const track = trackPages();
    const plan = FederwerkAppCore.paperPlan(oldDims, newDims, b.pages);
    b.pages.forEach((p, i) => {
      if (!plan.follows[i]) return;
      p.strokes = PagesImport.retargetStrokes(p.strokes, oldDims, newDims);
      if (plan.size) p.size = { ...plan.size }; // sonst A4 hoch -> nicht persistieren
      else delete p.size;
    });
    track();
  }
  touchBook(); persistSoon(); renderAll();
}
/* ---------- Seitenformat (unterschiedlich große Seiten in einem Dokument) ----------
 * v: '__auto' (Buchvorlage folgen, size löschen), Preset-Key
 * ('a4p'|'a4l'|'square'), {w,h} oder '__custom' (No-op, nur Anzeige).
 * Persistiert wird size nur bei Abweichung von der Buchvorlage (sonst
 * folgen = löschen) – Altbestand bleibt schlank. Beschriebene Seiten werden
 * proportional umgerechnet (Strokes; Texte/Bilder sind normiert und folgen
 * automatisch). GoodNotes-Seiten bleiben A4 (Import-Mapping ist fix A4). */
function setPageSize(v) {
  const b = openBook(); const p = currentPage(); if (!b || !p) return;
  if (v === '__custom') { syncPaneChrome(activePaneIdx()); return; }
  const tpl = FederwerkPaper.dimsFor(b.paper);
  // sanitizePageSize liefert für A4 hoch null.
  const to = (v === '__auto' || v == null) ? tpl : PagesImport.sanitizePageSize(v) || { w: CANVAS_W, h: CANVAS_H };
  const from = pageDimsOf(p, b.paper);
  const plan = FederwerkAppCore.pageSize(to, tpl, from, p.size);
  if (!plan) {
    syncPaneChrome(activePaneIdx());
    return;
  }
  const track = trackPages();
  if (plan.retarget) p.strokes = PagesImport.retargetStrokes(p.strokes, from, to);
  if (plan.store) p.size = { w: to.w, h: to.h };
  else delete p.size;
  track();
  touchBook(); persistSoon(); renderAll();
}
/* ---------- Seiten (pane-bewusst: aktiver Pane) ---------- */
function activePageId() { return panePageId(activePaneIdx()) || state.openPageId; }
function setActivePageId(pid) {
  const i = activePaneIdx();
  GrimoireSplit.setPaneDoc(split, i, paneBookId(i), pid);
  if (i === 0) state.openPageId = pid;
  syncSplitToState();
  // Praesentationsmodus (SPEC-38): die Hauptansicht steuert die Show. Wer hier
  // blättert, blättert auch auf dem zweiten Schirm – ohne dass sich die
  // Haupt-UI im geringsten veraendert.
  try { if (typeof window !== 'undefined' && window.FederwerkPresent) window.FederwerkPresent.onPage(pid); } catch { /* Praesentation optional */ }
  // Eine Aufnahme gehoert genau einer Seite (SPEC-39): Blaettern beendet sie.
  window.FederwerkVoice?.onPageChange?.(pid);
}
function historyState(allPages = false, reorder = false) {
  const b = openBook(); if (!b) return null;
  const pid = activePageId();
  // Umsortieren merkt sich nur die Reihenfolge. Ein Gesamtstand würde beim
  // Undo löschen, was inzwischen im anderen Bereich desselben Buchs entstand.
  if (reorder) return JSON.stringify({ bookId: b.id, pageId: pid, order: b.pages.map(p => p.id) });
  if (allPages) return JSON.stringify({ bookId: b.id, pageId: pid, pages: b.pages });
  const p = b.pages.find(p => p.id === pid); if (!p) return null;
  return JSON.stringify({ bookId: b.id, pageId: p.id, page: p });
}
/* Undo-Budget. Bisher nur 60 Eintraege – das begrenzt die Tiefe, aber nicht
 * den Speicher: eine vollgeschriebene Seite serialisiert in die Groessenordnung
 * Megabyte, und snapshot() feuert bei jedem pointerdown eines Strichs. 60
 * davon im Speicher zu halten ist der eigentliche Kostentreiber. Deshalb
 * zusaetzlich ein Byte-Budget, das den aeltesten Eintrag zuerst fallen laesst.
 * Mindestens ein Eintrag bleibt immer stehen, damit Undo symmetrisch bleibt. */
function trimHistory(stack) { FederwerkAppCore.trimHistory(stack); }
function snapshot(allPages = false) {
  recordHistory(historyState(allPages));
}
function recordHistory(entry) {
  if (!entry) return;
  undoStack.push(entry);
  trimHistory(undoStack);
  redoStack = [];
  window.refreshInkEditor?.();
}
function recordPanePageHistory(idx, page, before) {
  const book = paneBook(idx);
  if (!book || !page || !before) return;
  const ui = idx === activePaneIdx() ? { undo: undoStack, redo: redoStack } : paneUI[idx];
  if (!ui) return;
  ui.undo.push(JSON.stringify({ bookId: book.id, pageId: page.id, page: JSON.parse(before) }));
  trimHistory(ui.undo);
  if (idx === activePaneIdx()) redoStack = [];
  else ui.redo = [];
  window.refreshInkEditor?.();
}
/* Eine Sprachaufnahme entsteht neben den Strichen und steht nicht im Verlauf:
 * Undo eines Strichs darf sie nicht loeschen. */
function keepAudio(page, current) {
  if (current?.audio) page.audio = current.audio;
  return page;
}
function restore(json) {
  const b = openBook(); if (!b) return;
  const s = JSON.parse(json);
  if (s.bookId !== b.id) return;
  // Strokes aendern sich hier ohne den Seitenstempel -> Rail neu aufbauen.
  invalidateRail();
  if (s.order) {
    b.pages = FederwerkMove.applyOrder(b.pages, s.order);
    if (!b.pages.some(p => p.id === s.pageId)) s.pageId = null;
  } else if (s.pages) {
    const now = new Map(b.pages.map(p => [p.id, p]));
    b.pages = s.pages.map(p => keepAudio(p, now.get(p.id)));
    if (!b.pages.some(p => p.id === s.pageId)) s.pageId = (b.pages[0] && b.pages[0].id) || null;
  } else {
    const idx = b.pages.findIndex(p => p.id === s.pageId);
    if (idx === -1) return;
    b.pages[idx] = keepAudio(s.page, b.pages[idx]);
  }
  if (s.pageId) setActivePageId(s.pageId);
  selectedBox = null; selectedImg = null;
  selectedStrokeIds = []; selectedStrokePageId = null;
  try { clearOverlayFor(0); clearOverlayFor(1); } catch { /* optional */ }
  touchBook();
  if (s.order) {
    persistNow();
    if ($('viewLibrary').classList.contains('active')) renderLibrary();
  } else persistSoon();
  renderAll();
}
function moveHistory(from, to) {
  if (!from.length) return;
  const entry = from[from.length - 1], s = JSON.parse(entry);
  const b = openBook(); if (!b || b.id !== s.bookId) return;
  if (s.change) return replayPageChange(from, to, s, b);
  // Die Gegen-Aufzeichnung traegt die Seiten-ID, die VOR dem Rueckgang aktiv
  // war – historyState() liest sie selbst. Gehoert der Eintrag zu einer einzelnen
  // Seite, muss sie dafuer offen sein: Sonst hielte die Gegen-Aufzeichnung eine
  // andere Seite fest, und Redo verloere den Strich.
  if (s.page) {
    if (!b.pages.some(p => p.id === s.pageId)) { from.pop(); window.refreshInkEditor?.(); return; }
    setActivePageId(s.pageId);
  }
  // Bei Seitenaktionen ist auch der Seitenwechsel Teil des Zustands,
  // den die Historie aufzeichnet (u.a. abgesichert in tests/app-history.test.js).
  if (s.transfer) return FederwerkMove.replayTransfer(from, to, s, from === undoStack);
  if (s.order) FederwerkMove.dismissMoveToast(entry);
  const inverse = historyState(!!s.pages, !!s.order); if (!inverse) return;
  to.push(inverse);
  trimHistory(to); // auch die Gegen-Aufzeichnung budgetieren
  from.pop();
  restore(entry);
  window.refreshInkEditor?.();
}
/* Seitenaktionen (hinzufuegen, loeschen, Format …) merken sich nur die Seiten,
 * die sie selbst geaendert haben. Ein Gesamtstand loescht beim Undo alles, was
 * im anderen Bereich desselben Buchs inzwischen entstanden ist.
 * Aufruf vor der Aenderung; die Rueckgabe danach aufrufen, optional nur fuer
 * bestimmte Seiten-IDs. Bis dahin steht der Gesamtstand im Verlauf. */
function trackPages() {
  const b = openBook(), pageId = activePageId();
  const list = () => new Map(b.pages.map(p => [p.id, JSON.stringify(p)]));
  const page = json => json && JSON.parse(json);
  const before = list();
  snapshot(true);
  const stack = undoStack, entry = stack[stack.length - 1];
  return only => {
    const at = stack.lastIndexOf(entry), after = list();
    if (at < 0) return;
    const pages = FederwerkAppCore.changedPages(before, after, only)
      .map(id => ({ id, from: page(before.get(id)), to: page(after.get(id)) }));
    stack[at] = JSON.stringify({ bookId: b.id, pageId, change: { from: [...before.keys()], to: [...after.keys()] }, pages });
  };
}
function replayPageChange(from, to, s, b) {
  // Seither geaenderte, geloeschte oder schon vorhandene Seiten bleiben, wie sie sind.
  const { change } = s, { pages, kept } = FederwerkAppCore.replayPages(b.pages, s);
  to.push(JSON.stringify({ bookId: b.id, pageId: activePageId(),
    change: { from: change.to, to: change.from }, pages: s.pages.map(c => ({ id: c.id, from: c.to, to: c.from })) }));
  trimHistory(to);
  from.pop();
  restore(JSON.stringify({ bookId: b.id, pageId: s.pageId, pages }));
  window.refreshInkEditor?.();
  if (kept) window.FederwerkUX?.toast?.('Inzwischen bearbeitete Seiten bleiben erhalten.');
}
function undo() { moveHistory(undoStack, redoStack); }
function redo() { moveHistory(redoStack, undoStack); }
/* Expliziter Seitenwechsel (Rail, Tastatur, Vorlagen-Button, Import). Die
 * Undo-Historie bleibt bewusst erhalten: sie ist dokumentweit, und restore()
 * springt ueber die gespeicherte Seiten-ID ohnehin auf die richtige Seite
 * zurueck. Sie zu leeren wuerde im Continuous-Scroll-Modus jeden Undo nach
 * dem Scrollen unmoeglich machen. */
function setPanePageAndRender(i, pid) {
  try { stopLaser(); } catch { /* ignore */ }
  activatePanePage(i, pid);
  persistSoon(); renderAll();
  // renderAll rueckt nur, wenn noetig; der weiche Lauf laesst den Weg durch
  // die Seiten beim Rail-Klick sichtbar.
  if (i === 0 || splitEnabled()) { try { scrollPaneToPage(i, pid, true); } catch { /* ignore */ } }
}
/* Seiten hinter `afterId` einfuegen, als ein Schritt im Verlauf, und die erste oeffnen.
 * `make` erst nach dem Merken des Standes aufrufen. */
function insertPages(b, afterId, make) {
  const track = trackPages(), pages = make();
  const [at] = FederwerkAppCore.place(false, b.pages.findIndex(x => x.id === afterId));
  b.pages.splice(at, 0, ...pages);
  track();
  setActivePageId(pages[0].id);
  touchBook(); persistSoon(); renderAll();
}
function addPage() {
  const b = openBook(); if (!b) return;
  insertPages(b, activePageId(), () => {
    const p = newPage();
    stampPageSizeForBook(p, b.paper); // neue Seite erbt das Buch-Format
    return [p];
  });
}
function duplicatePage() {
  const b = openBook(); const p = currentPage(); if (!b || !p) return;
  insertPages(b, p.id, () => [{ ...JSON.parse(JSON.stringify(p)), id: uid() }]);
}
/* Vorlage duplizieren: gleiche Struktur (Hintergrund), aber OHNE Handschrift
 * (strokes inkl. Marker), OHNE Textfelder (texts) und OHNE Bild-Overlays –
 * also eine saubere, leere Seite mit demselben Papier/Hintergrund.
 * Button hängt am Ende des Rails nach der letzten Seite. */
function duplicatePageAsTemplate() {
  const b = openBook(); const p = currentPage(); if (!b || !p) return;
  insertPages(b, p.id, () => [{ ...PagesImport.buildTemplatePage(p), id: uid() }]);
}
/* ---------- Dokument-in-Dokument-Import (Seiten übernehmen) ----------
 * Quell-Buch -> aktuelles Buch: Seiten (alle oder Bereich "1-3,5") werden
 * als Kopie (frische IDs) hinter der aktuellen Seite eingefügt. Danach
 * Sprung zur ersten importierten Seite. blob:-Refs werden geteilt (V1: kein GC). */
function importPagesFromBook(sourceBookId, pageRangeStr, targetPaneIdx) {
  const ti = (targetPaneIdx === 1) ? 1 : activePaneIdx();
  const target = paneBook(ti);
  const src = state.books.find(x => x.id === sourceBookId);
  if (!src || !target || src.id === target.id) return [];
  const total = (src.pages || []).length;
  if (!total) return [];
  const wanted = PagesImport.parsePageRange(pageRangeStr, total);
  if (!wanted.length) return [];
  const clones = PagesImport.clonePagesForImport(src.pages, wanted);
  if (!clones.length) return [];
  setActivePane(ti, true);
  const b = openBook(); if (!b) return [];
  insertPages(b, activePageId(), () => clones);
  return clones.map(c => c.id);
}
async function openDocImportDialog(paneIdx, ev) {
  if (ev) { try { ev.stopPropagation(); } catch { /* ignore */ } }
  const ti = (paneIdx === 1 || paneIdx === 0) ? paneIdx : activePaneIdx();
  setActivePane(ti, true);
  const target = paneBook(ti);
  if (!target) { alert('Kein Ziel-Dokument geöffnet.'); return; }
  const others = (state.books || []).filter(b => b.id !== target.id);
  if (!others.length) { alert('Kein weiteres Dokument zum Importieren vorhanden. Lege zuerst ein zweites Buch an.'); return; }
  const ask = FederwerkAppCore.say('pick-source', { target: target.title || '', books: others.map(b => ({ title: b.title || '', pages: (b.pages || []).length })) });
  const choice = await FederwerkDialog.prompt(ask, '1', { title: 'Dokument-Import', maxLength: 8 });
  if (choice == null) return;
  const n = Math.floor(Number(String(choice).trim()));
  if (!isFinite(n) || n < 1 || n > others.length) return;
  const src = others[n - 1];
  const range = await FederwerkDialog.prompt(FederwerkAppCore.say('pick-pages', { title: src.title || '', pages: (src.pages || []).length }), '', { title: 'Seitenbereich' });
  if (range === null) return;
  const ids = importPagesFromBook(src.id, range, ti);
  if (!ids.length) alert('Nichts importiert (Bereich prüfen).');
  else setSaveStatus(FederwerkAppCore.say('copied', { n: ids.length, title: src.title || '' }));
}
async function deletePage() {
  const b = openBook(); if (!b || b.pages.length <= 1) { alert('Die letzte Seite kann nicht gelöscht werden.'); return; }
  const ok = await FederwerkDialog.confirm('Seite löschen?', { title: 'Seite löschen', danger: true }).catch(() => false);
  if (!ok) return;
  const track = trackPages();
  const [at, next] = FederwerkAppCore.place(true, b.pages.findIndex(x => x.id === activePageId()));
  b.pages.splice(at, 1);
  track();
  setActivePageId(b.pages[next].id);
  touchBook(); persistSoon(); renderAll();
}
async function clearPage() {
  const p = currentPage(); if (!p) return;
  const ok = await FederwerkDialog.confirm('Seite wirklich leeren?', { title: 'Seite leeren', danger: true }).catch(() => false);
  if (!ok) return;
  snapshot();
  p.strokes = []; p.texts = []; p.images = [];
  window.FederwerkVoice?.onPageCleared?.(p);
  touchBook(); persistSoon(); renderAll();
}
// Pane-Wrapper für die pro-Pane Buttons (aktivieren erst den Pane, dann Aktion)
function withPane(i, fn, ev) {
  if (ev) { try { ev.stopPropagation(); } catch { /* ignore */ } }
  if (i === 1 || i === 0) setActivePane(i, true);
  return fn();
}
function addPageInPane(i, ev) { return withPane(i, addPage, ev); }
function duplicatePageInPane(i, ev) { return withPane(i, duplicatePage, ev); }
function deletePageInPane(i, ev) { return withPane(i, deletePage, ev); }
function gotoPageInPane(id, i) { setActivePane(i === 1 ? 1 : 0, true); setPanePageAndRender(activePaneIdx(), id); }
function exportPagePNGInPane(i, ev) { return withPane(i, exportPagePNG, ev); }
function clearPageBgInPane(i, ev) { return withPane(i, clearPageBg, ev); }
function renameBookInPane(v, i) { setActivePane(i === 1 ? 1 : 0, true); renameBook(v); }
function setPaperInPane(v, i) { setActivePane(i === 1 ? 1 : 0, true); setPaper(v); }
function setPageSizeInPane(v, i) { setActivePane(i === 1 ? 1 : 0, true); setPageSize(v); }
