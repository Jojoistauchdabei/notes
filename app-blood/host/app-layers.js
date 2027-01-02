/* Textfelder und Bilder auf der Seite. Gehoert zu app.js (siehe PARTS.json).
 * Aufbau und Stil: src/app_layers.blood. */
/* ---------- Text- & Bild-Layer (pro Pane, Suffix '' / 'B') ---------- */
function renderTextInto(layer, p, sel, idx) {
  if (!layer) return;
  const texts = p ? p.texts : [], nodes = FederwerkAppCore.layer(layer, 'text-layer', texts, sel);
  texts.forEach((t, i) => {
    const d = nodes[i];
    // ```query-Bloecke zeigen den Bestand und werden deshalb jedes Mal neu gefuellt.
    const live = (t.html || '').indexOf('data-lang="query"') !== -1;
    if (live || d._html !== t.html) {
      d.innerHTML = sanitizeNoteHtml(t.html);
      d._html = t.html;
      if (live) try { renderQueryBlocks(d, state.books); } catch { /* kaputter Block bleibt Code, kein Crash */ }
    }
    d.onclick = e => { e.stopPropagation(); setActivePane(idx, true); selectedBox = t.id; selectedImg = null; parkActiveUI(); renderAll(); };
    d.ondblclick = e => { e.stopPropagation(); setActivePane(idx, true); openTextEditorForBox(t.id, 'Textbox'); };
    d.onpointerdown = null;
    if (tool === 'move' || tool === 'text') makeDraggable(d, t, 'text');
  });
}
function renderTextLayerFor(idx) {
  const ui = paneUI[idx] || {};
  const sel = (idx === activePaneIdx()) ? selectedBox : (ui.selBox || null);
  renderTextInto($(eid('textLayer', idx)), panePage(idx), sel, idx);
}
function renderTextLayer() { renderTextLayerFor(activePaneIdx()); }
function renderTextChange(idx, page) {
  renderTextLayerFor(idx);
  redrawPageThumb(page.id, idx);
  const other = 1 - idx;
  if (!splitEnabled() || paneBookId(other) !== paneBookId(idx)) return;
  const stage = stageForPageId(other, page.id);
  if (stage) renderTextInto(stagePartOf(stage, 'textLayer'), page, paneUI[other].selBox, other);
  redrawPageThumb(page.id, other);
}
/* SPEC-07 light: eingebetteter ```query-Block in Textboxen.
 * Rendert die Query als Live-Trefferliste (Titel + Snippet), max 5 Treffer
 * (limit unten). LIMIT (bewusst Anzeige-only):
 * Klick springt NICHT in die Treffer (kein Cursor/Scroll), keine Historie,
 * kein Kontext-Snippet mit Zeilennummer – nur Titel + Textanriss.
 * Betrifft nur die Anzeige (box.html bleibt unverändert, Editor lädt roh). */
function renderQueryBlocks(container, allBooks) {
  const blocks = container.querySelectorAll('pre > code[data-lang="query"]');
  blocks.forEach(code => {
    const pre = code.parentElement;
    if (!pre) return;
    const q = (code.textContent || '').trim();
    let ranked = [];
    try {
      const parsed = GrimoireSearch.parseQuery(q);
      if (parsed && !parsed.isEmpty) ranked = GrimoireSearch.rankBooks(allBooks || [], parsed);
    } catch { ranked = []; }
    const box = document.createElement('div');
    box.className = 'grimoire-query-results';
    box.style.cssText = 'border:1px dashed #8b5a2b;border-radius:6px;padding:6px 8px;font-size:13px;';
    box.innerHTML = FederwerkAppCore.queryResults(q, ranked.length, ranked.slice(0, 5).map(r => {
      const first = ((r.book.pages || []).flatMap(p => p.texts || []))[0];
      return { title: String(r.book.title ?? ''), text: first ? stripHtml(first.html).slice(0, 80) : '–' };
    }));
    pre.replaceWith(box);
  });
}
function renderImgInto(layer, p, sel, idx) {
  if (!layer) return;
  const images = p ? p.images : [], nodes = FederwerkAppCore.layer(layer, 'image-layer', images, sel);
  images.forEach((im, i) => {
    const d = nodes[i], [img, handle] = d.childNodes;
    // blob:-Refs lösen asynchron auf (Cache in GrimoireStore), Rest direkt. Die Ref bleibt am
    // Bild, damit patchResolvedAssetUrls() genau dieses treffen kann.
    if (im.src && String(im.src).startsWith('blob:')) {
      if (img.getAttribute('data-asset-ref') !== String(im.src)) { img.setAttribute('data-asset-ref', String(im.src)); img.setAttribute('data-asset-url', ''); }
    } else { img.removeAttribute('data-asset-ref'); img.removeAttribute('data-asset-url'); }
    const src = safeAssetUrl(GrimoireStore.url(im.src) || TRANSPARENT_PIXEL, true) || TRANSPARENT_PIXEL;
    if (img.getAttribute('src') !== src) img.src = src;
    handle.onpointerdown = e => { e.stopPropagation(); e.preventDefault(); setActivePane(idx, true); startResize(e, im); };
    d.onclick = e => { e.stopPropagation(); setActivePane(idx, true); selectedImg = im.id; selectedBox = null; parkActiveUI(); renderAll(); };
    d.ondblclick = async e => {
      e.stopPropagation(); setActivePane(idx, true);
      const ok = await FederwerkDialog.confirm('Bild entfernen?', { title: 'Bild entfernen', danger: true }).catch(() => false);
      if (ok) { snapshot(); const pg = currentPage(); pg.images = pg.images.filter(x => x.id !== im.id); selectedImg = null; touchBook(); persistSoon(); renderAll(); }
    };
    d.onpointerdown = null;
    if (tool === 'move') makeDraggable(d, im, 'img');
  });
}
function renderImgLayerFor(idx) {
  const ui = paneUI[idx] || {};
  const sel = (idx === activePaneIdx()) ? selectedImg : (ui.selImg || null);
  renderImgInto($(eid('imgLayer', idx)), panePage(idx), sel, idx);
}
function renderImgLayer() { renderImgLayerFor(activePaneIdx()); }
/* Aufgeloeste Blob-URLs in den bestehenden <img>-Knoten einsetzen, statt den
 * Bild-Layer neu zu bauen. GrimoireStore meldet jede einzelne Aufloesung; ein
 * Vollneubau je Aufloesung war beim Oeffnen einer Seite mit 20 Bildern
 * 20 x 20 Element-Konstruktionen. Gibt die Zahl der patchbaren (blob:-)
 * <img>-Knoten zurueck – bei 0 muss der Aufrufer neu rendern. */
function patchResolvedAssetUrls() {
  let found = 0;
  for (const layer of document.querySelectorAll('.stage > [data-part="imgLayer"]')) {
    const imgs = layer.querySelectorAll('img[data-asset-ref]');
    for (let k = 0; k < imgs.length; k++) {
      const el = imgs[k];
      const ref = el.getAttribute('data-asset-ref');
      if (!ref) continue;
      found++;
      const raw = GrimoireStore.url(ref);
      if (!raw) continue;
      const u = safeAssetUrl(raw, true);
      if (!u || u === TRANSPARENT_PIXEL) continue;
      if (el.getAttribute('data-asset-url') === u) continue;
      el.setAttribute('data-asset-url', u);
      el.src = u;
    }
  }
  return found;
}
/* Bewegung am Fenster verfolgen, bis der Zeiger loslaesst oder abbricht. */
function followPointer(move, done) {
  const up = () => {
    for (const [type, fn] of [['pointermove', move], ['pointerup', up], ['pointercancel', up]]) window.removeEventListener(type, fn);
    touchBook(); persistSoon(); done?.();
  };
  snapshot();
  for (const [type, fn] of [['pointermove', move], ['pointerup', up], ['pointercancel', up]]) window.addEventListener(type, fn);
}
function makeDraggable(el, obj, kind) {
  el.onpointerdown = e => {
    if (tool !== 'move' && !(kind === 'text' && tool === 'text')) return;
    if (e.target.classList && e.target.classList.contains('img-handle')) return;
    e.preventDefault();
    const stage = $(eid('stage', activePaneIdx())).getBoundingClientRect();
    const startX = e.clientX, startY = e.clientY, ox = obj.x, oy = obj.y;
    e.stopPropagation();
    selectedBox = kind === 'text' ? obj.id : null;
    selectedImg = kind === 'img' ? obj.id : null;
    document.querySelectorAll('.text-box.selected, .img-item.selected').forEach(node => { node.classList.remove('selected'); FederwerkAppCore.staleLayer(node.parentNode); });
    el.classList.add('selected');
    // Ab hier weicht der Knoten vom Bauteil ab; das naechste Zeichnen baut die Ebene neu.
    FederwerkAppCore.staleLayer(el.parentNode);
    followPointer(me => {
      [obj.x, obj.y] = FederwerkAppCore.boxDrag(kind, ox, oy, me.clientX - startX, me.clientY - startY, stage);
      el.style.left = obj.x * 100 + '%'; el.style.top = obj.y * 100 + '%';
    });
  };
}
function startResize(e, im) {
  const stage = $(eid('stage', activePaneIdx())).getBoundingClientRect();
  const startX = e.clientX, ow = im.w;
  followPointer(me => { im.w = FederwerkAppCore.boxResize(ow, me.clientX - startX, stage); renderImgLayer(); }, renderImgLayer);
}
