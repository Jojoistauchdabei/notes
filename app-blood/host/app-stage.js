/* Buehne: Zeichnen, Zeigereingabe, Auswahl, Laser, Tippgesten.
 * Gehoert zu app.js (siehe PARTS.json). Entscheidungen: src/app_input.blood, src/app_pointer.blood. */
/* ---------- Canvas (pane-bewusst, Suffix '' / 'B') ---------- */
function overlayEl(idx) { return $(eid('overlayCanvas', idx)); }
function fitCanvasIn(st, d) {
  const c = stagePartOf(st, 'drawCanvas'), o = stagePartOf(st, 'overlayCanvas');
  if (!c || !o) return;
  // Backing folgt dem Seitenformat (gedeckelt, damit große Formate
  // nicht den Speicher sprengen); Koordinaten bleiben Seiten-Einheiten.
  const bk = PagesImport.backingForPage(d.w, d.h, window.devicePixelRatio);
  [c, o].forEach(x => {
    x.width = bk.w; x.height = bk.h;
    x.getContext('2d').setTransform(bk.dpr, 0, 0, bk.dpr, 0, 0);
  });
}
/* Client -> Seiten-Koordinaten. `st` ist optional: im Continuous-Scroll-Modus
 * kann der Zeiger auf einer Nachbarseite stehen, die nicht die aktive ist –
 * dann zaehlt deren Rechteck, nicht das der aktiven Seite. */
function stagePosFor(ev, idx, st) {
  const stage = st || $(eid('stage', idx));
  if (!stage) return { x: 0, y: 0, nx: 0, ny: 0, p: 0.5 };
  const r = stage.getBoundingClientRect(), pos = FederwerkAppCore.stagePoint(r, paneDims(idx), ev);
  // Apple Pencil Pressure miterfassen (Fallback 0.5 bei 0/unbekannt: Hover, Maus, fehlende Sensorik)
  pos.p = r.width && r.height ? GrimoirePencil.normalizePressure(ev.pressure) : 0.5;
  return pos;
}
function renderPageCanvas(st, page, d) {
  if (!st || !page) return;
  fitCanvasIn(st, d);
  const c = stagePartOf(st, 'drawCanvas');
  if (!c) return;
  const g = c.getContext('2d');
  g.clearRect(0, 0, d.w, d.h);
  page.strokes.forEach(s => drawStroke(g, s));
}
function renderCanvasFor(idx) { renderPageCanvas($(eid('stage', idx)), panePage(idx), paneDims(idx)); }
function renderCanvas() {
  renderCanvasFor(activePaneIdx());
  // SPEC-38: einziger Sammelpunkt fuer inhaltliche Aenderungen der aktiven
  // Seite (Strich, Radierer, Undo, Import, Live-Uebernahme). Wer waehrend einer
  // Praesentation im Hauptfenster etwas ergaenzt, traegt es damit sofort auf den
  // zweiten Schirm. `renderPageCanvas` (Resize/Nachbarseiten) ruft das bewusst
  // NICHT auf – sonst wuerde ein Fenstergroessenwechsel die Show neu senden.
  try { if (typeof window !== 'undefined' && window.FederwerkPresent) window.FederwerkPresent.onCanvas(); } catch { /* Praesentation optional */ }
}
/* Live-Vorschau eines laufenden Strichs. Die geglätteten Punkte werden
 * inkrementell gepflegt (js/inkdraw.js -> liveStroke) statt pro pointermove neu
 * berechnet: chaikinSmooth legt pro Aufruf ~3N Objekte an, was über einen
 * Strich mit N Bildern auf O(N^2) hinausläuft. Der Cache bindet an die
 * Punkt-Liste des aktuellen Strichs; ein neuer Strich hat eine neue Liste und
 * setzt ihn damit automatisch zurück. */
let previewLive = null, previewSrc = null;
function previewStroke(points, color, size, toolName, st, idx) {
  const oc = stagePartOf(st, 'overlayCanvas'); if (!oc) return;
  const o = oc.getContext('2d');
  const d = paneDims(idx);
  o.clearRect(0, 0, d.w, d.h);
  if (!points || !points.length) return;
  // Neue Liste oder kuerzer geworden (neuer Strich, undo) -> Cache neu aufbauen.
  if (!previewLive || previewSrc !== points || points.length < previewLive.sourceCount()) {
    previewLive = FederwerkInk.liveStroke();
    previewSrc = points;
  }
  drawStroke(o, { tool: toolName, color, size, points: previewLive.update(points), presmoothed: true });
}
function selectedStrokeBounds(page) {
  if (!page || selectedStrokePageId !== page.id || !selectedStrokeIds.length) return null;
  const ids = new Set(selectedStrokeIds);
  return FederwerkAppCore.strokesOutline((page.strokes || []).filter(stroke => ids.has(stroke.id)));
}
/* `bounds`: bekannter Umriss der Auswahl, sonst wird er aus den Punkten bestimmt. */
function drawSelectionOverlay(idx, page, lasso, bounds) {
  const oc = overlayEl(idx);
  if (!oc || !page) return;
  const ctx = oc.getContext('2d'), d = paneDims(idx);
  ctx.clearRect(0, 0, d.w, d.h);
  const ids = new Set(selectedStrokeIds);
  if (selectedStrokePageId === page.id) {
    for (const stroke of page.strokes || []) if (ids.has(stroke.id))
      drawStroke(ctx, { ...stroke, color: '#4278d4', alpha: 0.42 });
    const box = bounds || selectedStrokeBounds(page);
    if (box) {
      ctx.save(); ctx.strokeStyle = '#4278d4'; ctx.lineWidth = 1.5; ctx.setLineDash([5, 4]);
      ctx.strokeRect(box.left - 6, box.top - 6, Math.max(12, box.right - box.left + 12), Math.max(12, box.bottom - box.top + 12));
      ctx.restore();
    }
  }
  if (lasso && lasso.length > 1) {
    ctx.save(); ctx.strokeStyle = '#4278d4'; ctx.lineWidth = 1.5; ctx.setLineDash([5, 4]);
    ctx.beginPath(); ctx.moveTo(lasso[0].x, lasso[0].y);
    for (const point of lasso.slice(1)) ctx.lineTo(point.x, point.y);
    ctx.closePath(); ctx.stroke(); ctx.restore();
  }
}
function finishStrokeLasso(page, polygon) {
  if (!page || polygon.length < 3) { selectedStrokeIds = []; selectedStrokePageId = null; return; }
  selectedStrokeIds = FederwerkAppCore.lassoStrokes(page.strokes || [], polygon)
    .map(stroke => stroke.id).filter(Boolean);
  selectedStrokePageId = selectedStrokeIds.length ? page.id : null;
}
function deleteSelectedStrokes() {
  const page = currentPage();
  if (!page || !selectedStrokeIds.length || selectedStrokePageId !== page.id || liveReadonly()) return false;
  const ids = new Set(selectedStrokeIds), removed = page.strokes.filter(stroke => ids.has(stroke.id));
  if (!removed.length) return false;
  snapshot(); page.strokes = page.strokes.filter(stroke => !ids.has(stroke.id));
  selectedStrokeIds = []; selectedStrokePageId = null;
  touchBook(); persistSoon(); renderCanvas(); redrawPageThumb(page.id);
  try { clearOverlayFor(activePaneIdx()); } catch { /* optional */ }
  try { window.FederwerkLive?.emitLocalStrokeDeletes?.(removed.map(stroke => stroke.id).filter(Boolean)); } catch { /* Live sync optional */ }
  return true;
}
document.addEventListener('keydown', event => {
  if (!selectedStrokeIds.length || (event.key !== 'Delete' && event.key !== 'Backspace')) return;
  if (event.target && event.target.closest && event.target.closest('input,textarea,[contenteditable="true"]')) return;
  if (deleteSelectedStrokes()) event.preventDefault();
});
// Apple Pencil Hover-Preview: Ghost-Kreis am Cursor, kein Zeichnen (nur pen-Hover, Stift/Marker).
function drawHoverPreview(pos, st, idx) {
  const oc = stagePartOf(st, 'overlayCanvas'); if (!oc) return;
  const g = oc.getContext('2d');
  const d = paneDims(idx);
  g.clearRect(0, 0, d.w, d.h);
  const base = tool === 'marker' ? penSize * 3 : penSize;
  g.save();
  g.strokeStyle = penColor; g.globalAlpha = 0.75; g.lineWidth = 1.5;
  g.beginPath(); g.arc(pos.x, pos.y, Math.max(3, base / 2), 0, 7); g.stroke();
  g.globalAlpha = 0.3; g.fillStyle = penColor;
  g.beginPath(); g.arc(pos.x, pos.y, 2, 0, 7); g.fill();
  g.restore();
}
/* ---------- Laserpointer (nur Overlay, nie persistent) ----------
 * Trail aus {x,y,t} in Seiten-Koordinaten, pro aktivem Pane (laserIdx).
 * Rendert Glow-Dot + kurze Spur, verblasst via rAF – kein Snapshot,
 * kein Undo, kein Persist, kein Export (Export nutzt nur drawCanvas). */
let laserTrail = [], laserIdx = 0, laserRaf = 0;
function isLaserActive() { return tool === 'laser'; }
function drawLaserFrame() {
  laserRaf = 0;
  const { COLOR: col, DOT_R: dotR, FADE_MS: fade } = GrimoireLaser;
  const { head, lines, trail } = FederwerkAppCore.laserFrame(Date.now(), fade, dotR, laserTrail);
  laserTrail = trail;
  const oc = overlayEl(laserIdx);
  if (!oc) { if (laserTrail.length) scheduleLaserFrame(); return; }
  const g = oc.getContext('2d');
  const d = paneDims(laserIdx);
  try { g.clearRect(0, 0, d.w, d.h); } catch { /* ignore */ }
  if (!laserTrail.length) return;
  g.save();
  g.lineCap = 'round'; g.lineJoin = 'round';
  g.strokeStyle = g.fillStyle = g.shadowColor = col;
  for (const l of lines) {
    g.globalAlpha = l.alpha; g.lineWidth = l.width; g.shadowBlur = l.blur;
    g.beginPath(); g.moveTo(...l.from); g.lineTo(...l.to); g.stroke();
  }
  if (head) { // heller Kern + Glow-Ring
    const { x, y } = laserTrail[laserTrail.length - 1];
    g.globalAlpha = head; g.shadowBlur = 22;
    g.beginPath(); g.arc(x, y, dotR, 0, 7); g.fill();
    g.shadowBlur = 0; g.globalAlpha = 1;
    g.fillStyle = 'rgba(255,255,255,0.9)';
    g.beginPath(); g.arc(x - dotR * 0.18, y - dotR * 0.18, Math.max(1.5, dotR * 0.32), 0, 7); g.fill();
  }
  g.restore();
  scheduleLaserFrame();
}
function scheduleLaserFrame() { if (!laserRaf) laserRaf = requestAnimationFrame(drawLaserFrame); }
function laserPushFor(idx, pos) {
  laserIdx = idx;
  laserTrail = GrimoireLaser.push(laserTrail, { x: pos.x, y: pos.y, t: Date.now() });
  scheduleLaserFrame();
  // SPEC-38: denselben Punkt an den zweiten Schirm weiterreichen. Das
  // Hauptfenster zeigt den Laser weiterhin lokal – nur die Show sieht ihn mit.
  try { if (typeof window !== 'undefined' && window.FederwerkPresent) window.FederwerkPresent.onLaser(idx, pos); } catch { /* Praesentation optional */ }
}
function stopLaser() {
  laserTrail = [];
  if (laserRaf) { try { cancelAnimationFrame(laserRaf); } catch { /* ignore */ } laserRaf = 0; }
  try { clearOverlayFor(laserIdx); } catch { /* ignore */ }
  try { clearOverlayFor(activePaneIdx()); } catch { /* ignore */ }
}
function clearHoverPreview() {
  if (drawing) return;
  clearOverlayFor(activePaneIdx());
}

// A pen scratch must cross the same ink on at least two of four
// substantial alternating passes. Use raw samples so smoothing cannot
// swallow reversals. The trail is transient, never part of the document.
function scratchVictims(strokes, trail) {
  if (!trail) return [];
  const hits = new Map();
  const ink = strokes.filter(s => s.tool === 'pen' && !s.closed && !s.fill);
  for (const samples of FederwerkAppCore.scratchPasses(trail)) {
    for (const s of GrimoireErase.collectScribbleVictims(ink, samples, 4, { mode: 'stroke' })) hits.set(s, (hits.get(s) || 0) + 1);
  }
  return [...hits.keys()].filter(s => hits.get(s) >= 2);
}

function bindStageFor(idx, el) {
  // `el` optional: im Continuous-Scroll-Modus wird JEDE gemountete Buehne
  // gebunden, nicht nur die aktive – sonst waeren Nachbarseiten stumm.
  const stage = el || $(eid('stage', idx));
  if (!stage || stage._splitBound) return;
  stage._splitBound = true;
  // Pencil-vs-Finger-Entscheidung:
  // Stift/Maus -> schreiben, Finger -> scrollen (außer fingerDraw an).
  // Text-/Auswahl-Werkzeug bleibt per Tap auch mit Finger bedienbar.
  const wantsInk = (ev) => GrimoirePencil.shouldInkForPointer(ev, inputPrefs);
  // Alle Proben des Ereignisses auf einmal: Lage, Glaettung und Zitterschutz rechnet Blood.
  const pushCoalesced = (ev, into) => {
    const got = FederwerkAppCore.strokeSamples(into.stabilizer, stage.getBoundingClientRect(), paneDims(idx), GrimoirePencil.collectCoalesced(ev), Date.now());
    into.stabilizer = got.filter;
    if (into.trail && Date.now() - into.started > 1250) into.trail = null;
    into.trail?.push(...got.raw);
    into.points.push(...got.points);
  };
  stage.addEventListener('pointerdown', ev => {
    // Was das Aufsetzen bedeutet, entscheidet src/app_input.blood.
    const visible = $('viewBook').classList.contains('active') !== false;
    const now = Date.now();
    const step = FederwerkAppCore.pointerDown(ev, { tool, drawing, visible, otherPane: activePaneIdx() !== idx,
      palm: palmGuard.isPalmTouch(now), wantsInk: wantsInk(ev) });
    if (step.activate) setActivePane(idx, true); // verwirft eine laufende Eingabe
    // SPEC-25: Zweit-/Dritt-Finger bricht laufende Ein-Finger-Zeichnung ab
    // (kein Commit), damit Zwei-/Drei-Finger-Tap kein Undo-Artefakt hinterlässt.
    if (step.action === 'cancel') {
      if (drawing && !drawing.erasing) {
        drawing = null;
        try { clearOverlayFor(idx); } catch { /* ignore */ }
        undoStack.pop(); // eben genommener Snapshot war leer -> zurückrollen
      } else if (drawing) { drawing = null; }
      eraseTrail = null;
      return;
    }
    // Palm-Rejection: Touch kurz nach Stift = Handballen -> ignorieren.
    if (step.pen) palmGuard.markPen(now);
    // Finger scrollt nativ: kein Ink-Start, kein Capture, kein preventDefault
    // (Browser übernimmt das Scrollen). Nur Ink-Tools sind betroffen;
    // Text/Auswahl bleiben per Tap bedienbar.
    // Laserpointer: immer aktiv (auch Finger), speichert nichts.
    if (step.action === 'laser') {
      const posL = stagePosFor(ev, idx, stage);
      if (!currentPage()) return;
      try { stage.setPointerCapture(ev.pointerId); } catch { /* ignore */ }
      try { ev.preventDefault(); } catch { /* ignore */ }
      laserPushFor(idx, posL);
      return;
    }
    if (!step.action) return;
    if (step.hold && ev.cancelable) ev.preventDefault();
    const pos = stagePosFor(ev, idx, stage);
    const p = currentPage(); if (!p) return;
    if (step.action === 'ink') {
      snapshot();
      try { stage.setPointerCapture(ev.pointerId); } catch { /* Touch-Scroll darf nicht capturen */ }
      drawing = { tool, color: penColor, size: tool === 'marker' ? penSize * 3 : penSize, points: [], started: Date.now(), trail: tool === 'pen' ? [] : null, stabilizer: null, pointerType: String(ev.pointerType || 'mouse') };
      pushCoalesced(ev, drawing);
      if (!drawing.points.length) drawing.points.push({ x: pos.x, y: pos.y, p: pos.p });
      previewStroke(drawing.points, drawing.color, drawing.size, drawing.tool, stage, idx);
    } else if (step.action === 'erase') {
      snapshot();
      try { stage.setPointerCapture(ev.pointerId); } catch { /* ignore */ }
      drawing = { erasing: true, pointerType: String(ev.pointerType || 'mouse') };
      eraseTrail = [{ x: pos.x, y: pos.y, t: Date.now() }];
      eraseAt(pos);
    } else if (step.action === 'move') {
      if (ev.target.closest('.text-box,.img-layer > *')) return;
      try { stage.setPointerCapture(ev.pointerId); } catch { /* ignore */ }
      if (selectedStrokePageId === p.id && selectedStrokeIds.length) {
        const bounds = selectedStrokeBounds(p);
        if (bounds && FederwerkAppCore.grabs(bounds, pos)) {
          const ids = new Set(selectedStrokeIds);
          drawing = {
            movingStrokes: true, pageId: p.id, start: { x: pos.x, y: pos.y }, bounds: { ...bounds }, moved: false,
            strokes: p.strokes.filter(stroke => ids.has(stroke.id))
              .map(stroke => ({ stroke, points: stroke.points.map(point => ({ ...point })) }))
          };
          ev.preventDefault();
          return;
        }
      }
      drawing = { lasso: true, pageId: p.id, pointerType: String(ev.pointerType || 'mouse'), points: [{ x: pos.x, y: pos.y }] };
      selectedStrokeIds = []; selectedStrokePageId = null;
      drawSelectionOverlay(idx, p, drawing.points);
      ev.preventDefault();
    } else if (step.action === 'text') {
      const el = ev.target.closest('.text-box');
      if (el) return; // Klick auf Box wird dort behandelt
      snapshot();
      if (liveReadonly()) return; // Liveshare-Gast im Lesemodus legt keine Texte an
      const box = { id: uid(), x: pos.nx, y: pos.ny, html: 'Neuer Text – doppelklicken für Editor', updatedAt: Date.now() };
      // Textfeld-Upgrade: neue Boxen übernehmen den Default-Stil (grimoireTextDefault).
      GrimoirePencil.applyDefaultToBox(box, GrimoirePencil.getTextDefault());
      p.texts.push(box);
      selectedBox = box.id;
      touchBook(); persistSoon(); renderTextLayer();
      try { if (typeof window !== 'undefined' && window.FederwerkLive) window.FederwerkLive.emitLocalText(box); } catch { /* Liveshare optional */ }
    }
  });
  stage.addEventListener('pointermove', ev => {
    // Laserpointer: folgt jeder Bewegung (auch Hover ohne Buttons), nur Overlay.
    const step = FederwerkAppCore.pointerMove(ev, { tool, drawing });
    if (!step) return;
    if (step === 'laser') {
      if (activePaneIdx() !== idx) { try { setActivePane(idx, true); } catch { /* ignore */ } }
      laserPushFor(idx, stagePosFor(ev, idx, stage));
      return;
    }
    // Apple Pencil Hover (pen, keine Buttons, Stift/Marker): nur Ghost-Vorschau, kein Zeichnen.
    if (step === 'hover') {
      drawHoverPreview(stagePosFor(ev, idx, stage), stage, idx);
      return;
    }
    const pos = stagePosFor(ev, idx, stage);
    if (drawing.lasso) {
      drawing.points = FederwerkAppCore.lassoAdd(drawing.points, pos);
      drawSelectionOverlay(idx, currentPage(), drawing.points);
      return;
    }
    if (drawing.movingStrokes) {
      const page = currentPage(), bounds = drawing.bounds;
      if (!page || page.id !== drawing.pageId || !bounds) return;
      const step = FederwerkAppCore.dragStep(bounds, paneDims(idx), drawing.start, pos, drawing.moved);
      if (!step) return;
      const { dx, dy } = step;
      if (!drawing.moved) { snapshot(); drawing.moved = true; }
      for (const item of drawing.strokes) item.stroke.points = item.points.map(point => ({ ...point, x: point.x + dx, y: point.y + dy }));
      renderPageCanvas(stage, currentPage(), paneDims(idx));
      drawSelectionOverlay(idx, currentPage(), null, step.bounds);
      return;
    }
    if (drawing.erasing) {
      if (eraseTrail) {
        eraseTrail.push({ x: pos.x, y: pos.y, t: Date.now() });
        if (eraseTrail.length > 60) eraseTrail.splice(0, eraseTrail.length - 60);
      }
      eraseAt(pos); return;
    }
    const before = drawing.points.length;
    pushCoalesced(ev, drawing);
    if (drawing.points.length !== before) {
      previewStroke(drawing.points, drawing.color, drawing.size, drawing.tool, stage, idx);
    }
  });
  stage.addEventListener('pointerleave', () => { if (isLaserActive()) return; clearHoverPreview(); });
  const finish = (ev) => {
    // Laser: Button loslassen beendet nur den Druck – der Trail verblasst von selbst.
    const step = FederwerkAppCore.pointerUp(ev, { tool, drawing });
    if (step.pen) palmGuard.markPen(Date.now());
    if (!step.action) return;
    const p = currentPage();
    if (drawing.lasso) {
      const lasso = drawing, polygon = lasso.points;
      drawing = null;
      if (ev.type !== 'pointercancel' && p && p.id === lasso.pageId) finishStrokeLasso(p, polygon);
      drawSelectionOverlay(idx, p);
      return;
    }
    if (drawing.movingStrokes) {
      const moved = drawing;
      drawing = null;
      if (moved.moved && p && p.id === moved.pageId) {
        for (const item of moved.strokes) item.stroke.updatedAt = Date.now();
        touchBook(); persistSoon(); renderCanvas(); redrawPageThumb(p.id);
        try { moved.strokes.forEach(item => window.FederwerkLive?.emitLocalStroke?.(item.stroke)); } catch { /* Live sync optional */ }
      }
      drawSelectionOverlay(idx, p);
      return;
    }
    // SPEC-25 Scribble-Erase: schnelles Hin-und-Her im Radierer löscht alle
    // berührten Strokes ganz (Stroke-Delete), auch im Precision-Modus.
    if (drawing.erasing && eraseTrail && p) {
      try {
        if (GrimoireErase.isScribbleGesture(eraseTrail)) {
          const victims = GrimoireErase.collectScribbleVictims(p.strokes, eraseTrail, undefined, { mode: 'stroke', highlighterOnly: eraserHighlighterOnly });
          if (victims.length) {
            const gone = new Set(victims);
            const goneIds = victims.map(s => s && s.id).filter(Boolean);
            p.strokes = p.strokes.filter(s => !gone.has(s));
            touchBook(); persistSoon(); renderCanvas(); redrawPageThumb(p.id);
            try { if (goneIds.length && typeof window !== 'undefined' && window.FederwerkLive) window.FederwerkLive.emitLocalStrokeDeletes(goneIds); } catch { /* Liveshare optional */ }
          }
        }
      } catch { /* ignore */ }
      eraseTrail = null;
    }
    if (!drawing.erasing && drawing.points.length && p) {
      if (ev.type === 'pointerup' && !liveReadonly()) {
        const victims = scratchVictims(p.strokes,drawing.trail);
        if (victims.length) {
          const gone = new Set(victims);
          p.strokes = p.strokes.filter(s => !gone.has(s));
          drawing = null;
          clearOverlayFor(idx);
          touchBook(); persistSoon(); renderCanvas(); redrawPageThumb(p.id);
          const ids = victims.map(s => s.id).filter(Boolean);
          if (ids.length) window.FederwerkLive?.emitLocalStrokeDeletes?.(ids);
          return;
        }
        // Keep the actual tip position at lift-off despite filter latency.
        const end = stagePosFor(ev,idx,stage);
        const last = drawing.points[drawing.points.length-1];
        if (Math.hypot(end.x-last.x,end.y-last.y)>0.5)
          drawing.points.push({x:end.x,y:end.y,p:last.p});
      }
      // Stabilizer ist Laufzeit-Only (Funktionen) -> nicht persistieren.
      // id/updatedAt: stabile IDs für Liveshare-LWW (harmlos ohne Session).
      const clean = { id: uid(), tool: drawing.tool, color: drawing.color, size: drawing.size, points: drawing.points, updatedAt: Date.now() };
      if (!liveReadonly()) {
        window.FederwerkVoice?.noteStroke?.(p, clean); // Zeitpunkt in der Aufnahme
          p.strokes.push(clean);
        touchBook(); persistSoon(); renderCanvas(); redrawPageThumb(p.id);
        try { if (typeof window !== 'undefined' && window.FederwerkLive) window.FederwerkLive.emitLocalStroke(clean); } catch { /* Liveshare optional */ }
      }
    }
    drawing = null;
    try { clearOverlayFor(activePaneIdx()); } catch { /* ignore */ }
  };
  stage.addEventListener('pointerup', finish);
  stage.addEventListener('pointercancel', finish);
}
function bindStage() { bindStageFor(0); bindStageFor(1); }
function eraseAt(pos) {
  const p = currentPage(); if (!p) return;
  if (liveReadonly()) return; // Liveshare-Gast im Lesemodus radiert nicht
  // SPEC-25: Eraser-Modi + "Nur Highlighter"
  const orig = p.strokes;
  const res = GrimoireErase.filterStrokesForErase(orig, pos, undefined, { mode: eraserMode, highlighterOnly: eraserHighlighterOnly });
  let changed = res.removed.length > 0 || res.kept.length !== orig.length;
  if (!changed) {
    // Umlsortieren erkennen. Ein Set statt orig.indexOf() pro kept-Stroke: der
    // indexOf-Scan war O(n^2) und lief bei jedem pointermove ueber freie Stellen.
    const origSet = new Set(orig);
    changed = res.kept.some(s => !origSet.has(s));
  }
  if (changed) {
    p.strokes = res.kept; touchBook(); persistSoon(); renderCanvas(); redrawPageThumb(p.id);
    try { const ids = (res.removed || []).map(s => s && s.id).filter(Boolean); if (ids.length && typeof window !== 'undefined' && window.FederwerkLive) window.FederwerkLive.emitLocalStrokeDeletes(ids); } catch { /* Liveshare optional */ }
  }
}
/* SPEC-25: Zwei-Finger-Tap = undo(), Drei-Finger-Tap = redo() (Touch-Handler
 * auf stage, Dauer <300ms, kaum Bewegung -> kein Konflikt mit Pinch-Zoom).
 * Buttons bleiben unverändert. */
function bindTapGesturesFor(idx, el) {
  // Wie bindStageFor: jede gemountete Buehne mitbinden, sonst funktioniert
  // der Zwei-/Drei-Finger-Tap nur auf der aktiven Seite.
  const stage = el || $(eid('stage', idx));
  if (!stage || stage._tapGesturesBound) return;
  stage._tapGesturesBound = true;
  // Beginn, Fingerzahl und Weg merkt sich src/app_pointer.blood.
  const gesture = FederwerkAppCore.tapGesture(), tap = (kind, ...rest) => gesture(kind, Date.now(), ...rest);
  const visible = () => $('viewBook').classList.contains('active') !== false;
  stage.addEventListener('paperzoom', () => tap('other'));
  // WebKit can pan a Pencil contact even after pointer capture. Cancel
  // only stylus gestures and simultaneous palm contacts, before scrolling.
  function consumePencilTouch(ev) {
    if (drawing?.pointerType !== 'pen' &&
        !(['pen','marker','eraser'].includes(tool) &&
          Array.from(ev.touches).some(t => t.touchType === 'stylus'))) return false;
    tap('other');
    if (ev.cancelable) ev.preventDefault();
    return true;
  }
  stage.addEventListener('touchstart', ev => {
    if (visible() && !consumePencilTouch(ev)) tap('start', ev.touches, { visible: true });
  }, { passive: false });
  stage.addEventListener('touchmove', ev => { if (!consumePencilTouch(ev)) tap('move', ev.touches); }, { passive: false });
  stage.addEventListener('touchend', ev => {
    // Kurz und ruhig, sonst null (Pinch-Zoom); eine laufende Zeichnung hat Vorrang.
    const action = tap('end', ev.touches, { visible: visible(), drawing: !!drawing });
    if (!action) return;
    try { ev.preventDefault(); } catch { /* ignore */ }
    if (action === 'undo') undo(); else redo();
  });
  stage.addEventListener('touchcancel', () => tap('cancel'));
}
function bindTapGestures() { bindTapGesturesFor(0); bindTapGesturesFor(1); }
