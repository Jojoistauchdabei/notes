/* Federwerk Voice – Replay: Seite mit Ton abspielen, Striche laufen mit.
 *
 * Eigenes Overlay mit eigener Zeichenfläche (SPEC-39), bewusst NICHT auf der
 * Buehne: im Continuous-Scroll-Modus (SPEC-37) tauscht der Seitenschalter
 * #drawCanvas aus, und waehrend des Replays wird an der Seite nichts
 * geaendert – alles ist Ansicht und verschwindet mit dem Overlay.
 *
 * Die Uhr ist das Audio-Element selbst (`audio.currentTime`). Damit sind
 * Scrubbing, Pause und Tempo-Raten automatisch synchron, und ein fehlendes
 * Audio-Blob (verwaist) laeuft im Stummbetrieb mit derselben Zeitleiste
 * weiter. Was zu einer Zeit t sichtbar ist, entscheidet `V.renderPlan` aus
 * js/voice.js – dieselbe Funktion wie im Test.
 *
 * Kein Build, plain <script> (global `FederwerkVoiceView`), DOM wird nur
 * ueber getElementById angesprochen (das Markup steht in index.html, damit die
 * Overlay-Liste dort zentral bleibt).
 */
(function () {
  'use strict';

  var V = (typeof window !== 'undefined' && window.FederwerkVoice) ? window.FederwerkVoice : null;
  var API = { version: 1 };

  var view = {
    page: null, book: null, tl: null, dims: { w: 1000, h: 1414 },
    dur: 0, playing: false, silent: false, t: 0, rate: 1,
    lastT: 0, raf: 0, hb: 0, silentBase: 0, silentT0: 0, k: 1, bgColor: '#fffdf6',
    bgImg: null, bgRef: null, imgs: new Map(), lastSeg: -1,
    listeners: false, plan: null
  };

  /* ---------- Helfer ---------- */
  function $(id) { try { return document.getElementById(id); } catch { return null; } }
  function on(el, ev, fn) { try { el.addEventListener(ev, fn); } catch { /* ignore */ } }
  function now() {
    try { return (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now(); }
    catch { return Date.now(); }
  }
  function raf(fn) {
    try { if (typeof requestAnimationFrame === 'function') return requestAnimationFrame(fn); } catch { /* ignore */ }
    return setTimeout(fn, 16);
  }
  function unraf(id) {
    try { if (id) (typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame(id) : clearTimeout(id)); } catch { /* ignore */ }
  }
  function num(v) { return typeof v === 'number' && isFinite(v) ? v : 0; }
  function fmt(ms) { return (V && V.fmtTime) ? V.fmtTime(ms) : Math.round(num(ms) / 1000) + 's'; }
  function text(el, s) { try { if (el) el.textContent = s; } catch { /* ignore */ } }
  function show(el, v) { try { if (el) el.hidden = !v; } catch { /* ignore */ } }
  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
  function stripTags(html) {
    try {
      const w = (typeof window !== 'undefined') ? window : {};
      if (typeof w.stripHtml === 'function') return w.stripHtml(html);
      const d = (w.document && w.document.createElement) ? w.document.createElement('div') : null;
      if (!d) return String(html).replace(/<[^>]*>/g, '');
      d.innerHTML = String(html);
      return (d.textContent || '').trim();
    } catch { return String(html).replace(/<[^>]*>/g, ''); }
  }
  function pageDimsOf(page, paperId) {
    try {
      const w = (typeof window !== 'undefined') ? window : {};
      if (typeof w.pageDimsOf === 'function') return w.pageDimsOf(page, paperId);
    } catch { /* ignore */ }
    return { w: 1000, h: 1414 };
  }
  // Eigene Seite des Pane – `currentPage` ist in app.js global, in diesem IIFE
  // aber nicht sichtbar (deshalb ueber window. und nicht direkt aufrufen).
  function activePage() {
    try {
      const w = (typeof window !== 'undefined') ? window : {};
      if (typeof w.currentPage === 'function') return w.currentPage();
    } catch { /* ignore */ }
    return null;
  }
  function ink() {
    try {
      const w = (typeof window !== 'undefined') ? window : {};
      return (w.FederwerkInk && w.FederwerkInk.drawStroke) ? w.FederwerkInk.drawStroke : null;
    } catch { return null; }
  }
  function drawStroke(g, s) {
    const fn = ink();
    if (fn) { try { fn(g, s); return; } catch { /* Fallback unten */ } }
    // Notnagel: dieselbe Minimalform wie der Fallback in app.js.
    if (!s || !Array.isArray(s.points) || !s.points.length) return;
    try {
      g.save();
      g.strokeStyle = s.color; g.lineWidth = s.size || 2;
      g.lineCap = 'round'; g.lineJoin = 'round';
      if (s.tool === 'marker') g.globalAlpha = 0.35;
      g.beginPath();
      g.moveTo(s.points[0].x, s.points[0].y);
      for (let i = 1; i < s.points.length; i++) g.lineTo(s.points[i].x, s.points[i].y);
      if (s.points.length === 1) { g.fillStyle = s.color; g.arc(s.points[0].x, s.points[0].y, (s.size || 2) / 2, 0, 7); g.fill(); }
      else g.stroke();
      g.restore();
    } catch { /* ignore */ }
  }

  /* ---------- Auf / Zu ---------- */
  function open(page) {
    if (!V || !V.takeOf(page)) return false;
    const ov = $('voiceOverlay');
    if (!ov) return false;
    view.page = page;
    view.book = bookOf(page); // sonst bliebe view.book immer null und pageDimsOf bekäme nie das Paper
    view.silent = false;
    view.t = 0;
    view.lastSeg = -1;
    view.imgs = new Map();
    view.bgImg = null;
    view.bgRef = null;
    view.dims = pageDimsOf(page, (view.book && view.book.paper) || null);
    if (!(view.dims && view.dims.w > 0 && view.dims.h > 0)) view.dims = { w: 1000, h: 1414 };
    view.tl = V.timeline(page);
    view.dur = Math.max(1, num(V.durationOf(page)));
    const take = V.takeOf(page);
    view.bgColor = paperColor(page);
    ov.classList.add('active');
    bindOnce();
    renderMeta();
    renderSegs();
    loadPageImages();
    loadBg(page);
    const a = $('voiceAudio');
    if (a) {
      // Die objectURL leiht der Blob-Store (js/store.js url()) und verwaltet sie
      // selbst – hier wird deshalb nichts revoked.
      loadAudioRef(V.takeOf(page).src);
      try { a.load(); } catch { /* ignore */ }
    }
    fit();
    paint(0);
    syncBar();
    try { if (typeof focus === 'function') { const b = $('voicePlayBtn'); if (b) b.focus(); } } catch { /* ignore */ }
    return true;
  }
  // Blob-Ref asynchron aufloesen (erster Zugriff trifft den IDB-Store immer leer).
  function loadAudioRef(ref) {
    const store = (typeof window !== 'undefined') ? window.GrimoireStore : null;
    if (!store || !ref || !store.url) return;
    try {
      store.subscribe(() => {
        if (!isOpen()) return;
        const u = store.url(ref);
        if (u) setAudioSrc(u);
      });
      const u = store.url(ref);
      if (u) setAudioSrc(u);
    } catch { /* Stummbetrieb */ }
  }
  function setAudioSrc(u) {
    const a = $('voiceAudio');
    if (!a) return;
    if (a.src === u) return;
    try { a.src = u; a.load(); } catch { /* ignore */ }
  }
  function close() {
    pause();
    stopHeartbeat();
    const ov = $('voiceOverlay');
    if (ov) ov.classList.remove('active');
    const a = $('voiceAudio');
    if (a) { try { a.pause(); a.removeAttribute('src'); } catch { /* ignore */ } }
    view.page = null;
    view.plan = null;
  }
  function isOpen() {
    const ov = $('voiceOverlay');
    return !!(ov && ov.classList.contains('active'));
  }

  function paperColor(page) {
    try {
      const w = (typeof window !== 'undefined') ? window : {};
      const P = w.FederwerkPaper;
      const b = bookOf(page);
      if (P && typeof P.bgFor === 'function' && b) return P.bgFor(b.paper);
    } catch { /* Default */ }
    return '#fffdf6';
  }
  function bookOf(page) {
    try {
      const st = (typeof window !== 'undefined') ? window.state : null;
      if (st && Array.isArray(st.books)) {
        for (const b of st.books) if (b && Array.isArray(b.pages) && b.pages.indexOf(page) >= 0) return b;
      }
    } catch { /* ignore */ }
    return null;
  }

  /* ---------- Layout ---------- */
  function fit() {
    const box = $('voiceStageBox');
    const c = $('voiceCanvas');
    if (!box || !c) return;
    const bw = box.clientWidth || 600;
    const bh = box.clientHeight || 600;
    const d = view.dims;
    const k = Math.max(0.05, Math.min(bw / d.w, bh / d.h));
    const cssW = Math.max(1, Math.floor(d.w * k));
    const cssH = Math.max(1, Math.floor(d.h * k));
    let dpr = 1;
    try { dpr = Math.min(2, (typeof devicePixelRatio === 'number' && devicePixelRatio) || 1); } catch { dpr = 1; }
    c.style.width = cssW + 'px';
    c.style.height = cssH + 'px';
    c.width = Math.max(1, Math.round(cssW * dpr));
    c.height = Math.max(1, Math.round(cssH * dpr));
    view.k = (cssW / d.w) * dpr;
    paint(clockNow());
  }

  /* ---------- Bilder / Hintergrund ---------- */
  function loadBg(page) {
    if (!page || !page.bg) return;
    const store = (typeof window !== 'undefined') ? window.GrimoireStore : null;
    if (!store || !store.dataUrl) return;
    view.bgRef = page.bg;
    store.dataUrl(page.bg).then((src) => {
      if (!src || view.bgRef !== page.bg || !isOpen()) return;
      loadImage(src, (img) => { view.bgImg = img; paint(clockNow()); });
    }).catch(() => { /* weiter ohne HG */ });
  }
  function loadPageImages() {
    const page = view.page;
    if (!page || !Array.isArray(page.images)) return;
    const store = (typeof window !== 'undefined') ? window.GrimoireStore : null;
    if (!store || !store.dataUrl) return;
    for (const im of page.images) {
      if (!im || !im.src || view.imgs.has(im.src)) continue;
      store.dataUrl(im.src).then((src) => {
        if (!src || !isOpen()) return;
        loadImage(src, (img) => { view.imgs.set(im.src, { img: img, nat: img }); paint(clockNow()); });
      }).catch(() => { /* einzelnes Bild überspringen */ });
    }
  }
  function loadImage(src, cb) {
    try {
      const img = new Image();
      img.onload = () => { try { cb(img); } catch { /* ignore */ } };
      img.onerror = () => { };
      img.src = src;
    } catch { /* kein Canvas -> ueberspringen */ }
  }

  /* ---------- Malen ---------- */
  function paint(t) {
    const c = $('voiceCanvas');
    if (!c || !V) return;
    const g = c.getContext('2d');
    if (!g) return;
    const d = view.dims;
    g.setTransform(view.k, 0, 0, view.k, 0, 0);
    g.clearRect(0, 0, d.w, d.h);
    try { g.fillStyle = view.bgColor; g.fillRect(0, 0, d.w, d.h); } catch { /* ignore */ }
    if (view.bgImg) { try { g.drawImage(view.bgImg, 0, 0, d.w, d.h); } catch { /* ignore */ } }
    const page = view.page;
    if (page && Array.isArray(page.images)) {
      for (const im of page.images) {
        const hit = im && view.imgs.get(im.src);
        if (!hit) continue;
        try {
          const w = num(im.w) * d.w;
          const nat = hit.nat;
          const h = nat && nat.height ? w * (nat.height / nat.width) : w;
          g.drawImage(hit.img, num(im.x) * d.w, num(im.y) * d.h, w, h);
        } catch { /* ignore */ }
      }
    }
    const plan = V.renderPlan(view.tl, t);
    view.plan = plan;
    for (const s of plan.base) drawStroke(g, s);
    for (const s of plan.done) drawStroke(g, s);
    if (plan.partial) drawStroke(g, plan.partial);
    drawTexts(g, page, d);
    syncSeg(t);
  }
  // Textboxen haben keinen Zeitstempel – sie stehen von Anfang an da (und werden
  // notfalls ueber die Textbox-Aktion als Transkript neu erzeugt).
  function drawTexts(g, page, d) {
    if (!page || !Array.isArray(page.texts) || !page.texts.length) return;
    try {
      g.fillStyle = '#2a1a0e';
      g.font = Math.max(10, Math.round(d.w / 55)) + 'px serif';
      g.textBaseline = 'top';
      for (const t of page.texts) {
        const lines = stripTags(t.html).split('\n').slice(0, 14);
        lines.forEach((ln, i) => {
          g.fillText(String(ln).slice(0, 60), num(t.x) * d.w + 5, num(t.y) * d.h + 10 + i * 16);
        });
      }
    } catch { /* Text ist Kuchen */ }
  }

  /* ---------- Uhr / Transport ----------
   * Mit Audio ist `audio.currentTime` die Uhr: die laeuft unabhaengig vom
   * Sichtbarkeit, und Scrubbing/Tempo sind gratis synchron. Fehlt das Blob
   * (verwaist), laeuft dieselbe Zeitleiste im Stummbetrieb – dann aber aus der
   * WANDUHR, nicht aus aufgelaufenen Frame-Deltas: rAF ist in verborgenen Tabs
   * ausgesetzt, ein Delta-Akkumulator bliebe dort stehen bzw. spruenge beim
   * Zurueckkommen. Ein Intervall (500 ms) ist nur der Taktgeber, die Zeit
   * selbst rechnet `clockNow`.
   */
  function clockNow() {
    if (view.silent) {
      const t = view.silentBase + (now() - view.silentT0) * (view.rate || 1);
      return Math.min(view.dur, Math.max(0, t));
    }
    const a = $('voiceAudio');
    if (a && isFinite(a.currentTime)) return num(a.currentTime) * 1000;
    return view.t;
  }
  function play() {
    if (view.playing || !isOpen()) return;
    view.playing = true;
    view.lastT = now();
    if (view.silent) {
      view.silentBase = view.t;
      view.silentT0 = now();
      startHeartbeat();
    } else {
      const a = $('voiceAudio');
      if (a) {
        try { a.playbackRate = view.rate || 1; } catch { /* ignore */ }
        try { a.play().catch(() => { /* Autoplay blockiert: Stummbetrieb */ }); } catch { /* ignore */ }
      }
    }
    loop();
    syncBar();
  }
  function pause() {
    if (!view.playing) { return; }
    view.playing = false;
    unraf(view.raf);
    view.raf = 0;
    stopHeartbeat();
    if (!view.silent) {
      const a = $('voiceAudio');
      if (a) { try { a.pause(); } catch { /* ignore */ } }
    } else {
      view.t = clockNow(); // Wanduhr-Stand uebernehmen, bevor sie stillsteht
    }
    syncBar();
  }
  function startHeartbeat() {
    stopHeartbeat();
    try { view.hb = setInterval(tick, 500); } catch { /* ignore */ }
  }
  function stopHeartbeat() {
    if (view.hb) { try { clearInterval(view.hb); } catch { /* ignore */ } }
    view.hb = 0;
  }
  function tick() {
    if (!view.playing || !isOpen()) return;
    const t = clockNow();
    view.t = t; // mitfuehren: view.t soll immer die sichtbare Position sein
    if (t >= view.dur) { view.t = view.dur; pause(); paint(view.t); syncBar(); return; }
    paint(t);
    syncBar();
  }
  function toggle() { if (view.playing) pause(); else play(); }
  function loop() {
    if (!view.playing) return;
    view.raf = raf(loop);
    if (view.silent) {
      const t = clockNow();
      view.t = t;
      if (t >= view.dur) { view.t = view.dur; pause(); paint(view.t); syncBar(); return; }
    }
    paint(clockNow());
  }
  function seek(ms) {
    const t = Math.max(0, Math.min(view.dur, num(ms)));
    view.t = t;
    view.silentBase = t;
    view.silentT0 = now();
    view.lastSeg = -1;
    if (!view.silent) {
      const a = $('voiceAudio');
      if (a) { try { a.currentTime = t / 1000; } catch { /* ignore */ } }
    }
    paint(t);
    syncBar();
  }
  function step(ms) { seek(clockNow() + ms); }

  /* ---------- Leiste ---------- */
  function syncBar() {
    const t = clockNow();
    text($('voiceTime'), fmt(t) + ' / ' + fmt(view.dur));
    const range = $('voiceRange');
    if (range) {
      try {
        if (range.max !== String(Math.round(view.dur))) range.max = String(Math.round(view.dur));
        if (Math.abs(num(range.value) - t) > 60) range.value = String(Math.round(t));
      } catch { /* ignore */ }
    }
    const btn = $('voicePlayBtn');
    if (btn) {
      text($('voicePlayLabel'), view.playing ? '⏸ Pause' : (t > 0 ? '▶ Weiter' : '▶ Abspielen'));
      btn.setAttribute('aria-label', view.playing ? 'Pausieren' : 'Abspielen');
    }
    drawPeaks(t);
  }
  function renderMeta() {
    const take = V && V.takeOf(view.page);
    if (!take) return;
    const marks = view.tl ? view.tl.marks.length : 0;
    const base = view.tl ? view.tl.base.length : 0;
    const stt = take.stt === 'whisper' ? 'Whisper (offline)'
      : (take.stt === 'webspeech' ? 'Web Speech (live)' : (take.stt || 'kein Transkript'));
    const bits = [
      '🎙 ' + fmt(take.dur),
      marks + ' Strich' + (marks === 1 ? '' : 'e') + ' zeitgestempelt',
      base ? base + ' ohne Zeitbezug' : null,
      take.mime || null,
      stt,
      view.silent ? 'Stummbetrieb (Audio fehlt)' : null
    ].filter(Boolean);
    text($('voiceMeta'), bits.join(' · '));
    const note = $('voiceSttNote');
    if (note && !note.textContent) {
      const cap = (window.FederwerkVoice && window.FederwerkVoice.capabilities) ? window.FederwerkVoice.capabilities() : null;
      if (cap && cap.stt === 'none' && !take.segments.length) {
        note.textContent = 'Dieser Browser kennt keine Web-Speech-API – Whisper unten ist der Offline-Weg.';
      }
    }
  }
  function drawPeaks(t) {
    const c = $('voicePeaks');
    if (!c || !V) return;
    const g = c.getContext('2d');
    if (!g) return;
    let w = 0, h = 0, dpr = 1;
    try {
      dpr = Math.min(2, (typeof devicePixelRatio === 'number' && devicePixelRatio) || 1);
      w = c.clientWidth || c.width; h = c.clientHeight || c.height;
      c.width = Math.max(1, Math.round(w * dpr));
      c.height = Math.max(1, Math.round(h * dpr));
    } catch { return; }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    const take = V.takeOf(view.page);
    const peaks = (take && Array.isArray(take.peak) && take.peak.length) ? take.peak : null;
    const n = Math.max(1, Math.floor(w / 3));
    const dur = view.dur || 1;
    // Grundlinie: sonst sieht die Leiste bei Stille (und ohne Pegeldaten, z. B.
    // nach einem Import) kaputt aus statt nach "nichts passiert".
    try { g.fillStyle = 'rgba(200,140,60,.18)'; g.fillRect(0, Math.floor(h / 2), w, 1); } catch { /* ignore */ }
    for (let i = 0; i < n; i++) {
      const x = i * 3 + 0.5;
      const frac = i / n;
      const p = peaks ? num(peaks[Math.min(peaks.length - 1, Math.floor(frac * peaks.length))]) : 0.12;
      const bh = Math.max(2, Math.round(p * (h - 4)));
      const past = (frac * dur) <= num(t);
      g.fillStyle = past ? 'rgba(200,140,60,.75)' : 'rgba(200,140,60,.28)';
      g.fillRect(x, (h - bh) / 2, 2, bh);
    }
    // Strich-Marken: wo auf der Timeline tatsaechlich geschrieben wurde.
    const marks = (view.tl && view.tl.marks) || [];
    g.fillStyle = 'rgba(60,120,200,.85)';
    for (const m of marks) {
      const x = Math.round((num(m.recT) / dur) * w);
      if (x >= 0 && x < w) g.fillRect(x, 0, 1, 4);
    }
    // Abspielkopf
    const px = Math.round((num(t) / dur) * w);
    g.fillStyle = '#c03030';
    g.fillRect(px, 0, 2, h);
  }

  /* ---------- Transkript ---------- */
  function renderSegs() {
    const box = $('voiceSegs');
    if (!box || !V) return;
    const take = V.takeOf(view.page);
    const segs = (take && Array.isArray(take.segments)) ? take.segments : [];
    if (!segs.length) {
      try { box.innerHTML = '<div class="voice-empty">Kein Transkript. ' + escapeHtml('Während der Aufnahme erkennt die Web-Speech-API mit (Chrome/Edge); Whisper unten ist der Offline-Weg.') + '</div>'; } catch { /* ignore */ }
      return;
    }
    let html = '';
    segs.forEach((s, i) => {
      html += '<button type="button" class="voice-seg" data-i="' + i + '">'
        + '<span class="voice-seg-t">' + fmt(s.from) + '</span>'
        + '<span class="voice-seg-x">' + escapeHtml(s.text) + '</span></button>';
    });
    try { box.innerHTML = html; } catch { /* ignore */ }
  }
  function syncSeg(t) {
    const take = V.takeOf(view.page);
    const segs = (take && Array.isArray(take.segments)) ? take.segments : [];
    if (!segs.length) return;
    const idx = V.segmentAt(segs, t).index;
    if (idx === view.lastSeg) return;
    view.lastSeg = idx;
    const box = $('voiceSegs');
    if (!box) return;
    try {
      const kids = box.querySelectorAll('.voice-seg');
      for (let i = 0; i < kids.length; i++) kids[i].classList.toggle('on', i === idx);
      if (idx >= 0 && kids[idx]) {
        if (kids[idx].scrollIntoView) kids[idx].scrollIntoView({ block: 'nearest' });
      }
    } catch { /* ignore */ }
  }

  /* ---------- Klicks ---------- */
  // Klick auf die Seite: zum Strich springen, dessen Zeit im Audio beginnt.
  // Umgekehrt laeuft beim Abspielen genau dieser Strich an – das ist der
  // SPEC-35-Haken "Tap auf Stroke springt im Audio".
  function onCanvasClick(ev) {
    if (!V || !view.page) return;
    const c = $('voiceCanvas');
    if (!c) return;
    const r = c.getBoundingClientRect();
    const d = view.dims;
    const x = ((ev.clientX - r.left) / Math.max(1, r.width)) * d.w;
    const y = ((ev.clientY - r.top) / Math.max(1, r.height)) * d.h;
    const order = V.paintOrder(view.tl);
    const i = V.hitStroke(order, x, y, 6);
    if (i < 0) return;
    const t = V.recTOf(order[i], V.takeOf(view.page).id);
    seek(t == null ? 0 : t);
  }
  function onPeaksClick(ev) {
    const c = $('voicePeaks');
    if (!c || !view.dur) return;
    const r = c.getBoundingClientRect();
    seek(((ev.clientX - r.left) / Math.max(1, r.width)) * view.dur);
  }
  function onSegClick(ev) {
    const b = ev.target && ev.target.closest ? ev.target.closest('.voice-seg') : null;
    if (!b) return;
    const take = V.takeOf(view.page);
    const i = Number(b.getAttribute('data-i'));
    const seg = take && take.segments ? take.segments[i] : null;
    if (seg) { seek(seg.from); if (!view.playing) play(); }
  }
  function onRange(ev) { seek(Number(ev.target.value) || 0); }

  /* ---------- Aktionen ---------- */
  function onAudioMeta() {
    const a = $('voiceAudio');
    if (!a || !isFinite(a.duration) || !(a.duration > 0)) return;
    const ms = Math.round(a.duration * 1000);
    if (Math.abs(num(V.takeOf(view.page) && V.takeOf(view.page).dur) - ms) > 400) {
      view.dur = ms;
      try { if (window.FederwerkVoice) window.FederwerkVoice.refineDuration(view.page, ms); } catch { /* ignore */ }
    }
    syncBar();
  }
  function onAudioTime() { if (isOpen() && !view.playing && !view.silent) paint(clockNow()); }
  function onAudioEnd() { view.playing = false; unraf(view.raf); view.raf = 0; syncBar(); }
  function onAudioError() {
    // Blob verwaist oder Codec fehlt: Timeline ohne Ton weiterfahren lassen.
    // Der Wanduhr-Anker wird beim Wechsel gesetzt, sonst spruengt die Stille
    // um die bis dahin von `audio.currentTime` gespielte Zeit.
    view.silent = true;
    view.t = num($('voiceAudio') && $('voiceAudio').currentTime) * 1000;
    view.silentBase = view.t;
    view.silentT0 = now();
    renderMeta();
    syncBar();
  }

  function setRate(v) {
    const t = clockNow(); // Tempowechsel darf die Position nicht verschieben
    view.rate = num(v) > 0 ? num(v) : 1;
    view.t = t;
    view.silentBase = t;
    view.silentT0 = now();
    const a = $('voiceAudio');
    if (a) { try { a.playbackRate = view.rate; } catch { /* ignore */ } }
    syncBar();
  }
  function reRecord() {
    const page = view.page;
    close();
    try { if (window.FederwerkVoice) window.FederwerkVoice.startRecording({ page: page }); } catch { /* ignore */ }
  }
  function discard() {
    const page = view.page;
    if (!page) return;
    const D = (typeof window !== 'undefined') ? window.FederwerkDialog : null;
    const go = () => { close(); try { if (window.FederwerkVoice) window.FederwerkVoice.discardAudio(page); } catch { /* ignore */ } };
    if (D && D.confirm) {
      D.confirm('Aufnahme löschen? Die Striche bleiben, verlieren aber ihre Zeit.', { title: 'Aufnahme löschen', okLabel: 'Löschen', danger: true })
        .then((ok) => { if (ok) go(); }).catch(() => { });
    } else go();
  }
  function saveAudio() {
    try { if (window.FederwerkVoice) window.FederwerkVoice.exportAudio(view.page); } catch { /* ignore */ }
  }
  function transcriptToBox() {
    try { if (window.FederwerkVoice && window.FederwerkVoice.insertTranscript) window.FederwerkVoice.insertTranscript(view.page); } catch { /* ignore */ }
  }
  function runWhisper(ev) {
    if (ev) { try { ev.stopPropagation(); } catch { /* ignore */ } }
    if (!window.FederwerkVoice || !window.FederwerkVoice.transcribe) return;
    const page = view.page;
    const sel = $('voiceWhisperModel');
    const note = $('voiceSttNote');
    const modelId = sel && sel.value ? sel.value : '';
    const models = window.FederwerkVoice.rec ? window.FederwerkVoice.rec.whisperModels() : [];
    const label = models.filter((m) => m.id === modelId).map((m) => m.label)[0] || 'whisper';
    text(note, 'Whisper startet – das Modell wird einmalig geladen (' + label + '), danach offline.');
    window.FederwerkVoice.transcribe(page, {
      modelId: modelId,
      onProgress: (m) => text(note, '🎙 ' + m)
    }).then(() => {
      renderSegs();
      renderMeta();
      view.lastSeg = -1;
      paint(clockNow());
    }).catch((e) => text(note, 'Whisper nicht möglich: ' + ((e && e.message) || e)));
  }
  // Nach einer neuen Aufnahme / Loeschung die Leiste nachziehen, ohne das
  // Overlay zu schliessen (Aufruf aus js/voice-rec.js).
  function refreshChrome() {
    if (!isOpen() || !view.page) return;
    view.tl = V.timeline(view.page);
    view.dur = Math.max(1, num(V.durationOf(view.page)));
    renderMeta();
    renderSegs();
    paint(clockNow());
    syncBar();
  }

  /* ---------- Ereignisse ---------- */
  function bindOnce() {
    if (view.listeners) return;
    view.listeners = true;
    on($('voicePlayBtn'), 'click', (e) => { e.preventDefault(); toggle(); });
    on($('voiceStartBtn'), 'click', (e) => { e.preventDefault(); seek(0); });
    on($('voiceBackBtn'), 'click', (e) => { e.preventDefault(); step(-5000); });
    on($('voiceFwdBtn'), 'click', (e) => { e.preventDefault(); step(5000); });
    on($('voiceCloseBtn'), 'click', (e) => { e.preventDefault(); close(); });
    on($('voiceRecAgainBtn'), 'click', (e) => { e.preventDefault(); reRecord(); });
    on($('voiceTrashBtn'), 'click', (e) => { e.preventDefault(); discard(); });
    on($('voiceSaveBtn'), 'click', (e) => { e.preventDefault(); saveAudio(); });
    on($('voiceBoxBtn'), 'click', (e) => { e.preventDefault(); transcriptToBox(); });
    on($('voiceWhisperBtn'), 'click', runWhisper);
    on($('voiceRange'), 'input', onRange);
    on($('voiceRange'), 'change', onRange);
    on($('voicePeaks'), 'click', onPeaksClick);
    on($('voiceSegs'), 'click', onSegClick);
    on($('voiceCanvas'), 'click', onCanvasClick);
    on($('voiceRate'), 'change', (e) => setRate(e.target.value));
    const a = $('voiceAudio');
    on(a, 'loadedmetadata', onAudioMeta);
    on(a, 'durationchange', onAudioMeta);
    on(a, 'timeupdate', onAudioTime);
    on(a, 'ended', onAudioEnd);
    on(a, 'error', onAudioError);
    on($('voiceOverlay'), 'click', (e) => { if (e.target === e.currentTarget) close(); });
    try {
      window.addEventListener('resize', () => { if (isOpen()) fit(); });
      document.addEventListener('keydown', onKey);
    } catch { /* ignore */ }
  }
  function onKey(e) {
    if (!isOpen()) return;
    const tag = (document.activeElement && document.activeElement.tagName) || '';
    if (/INPUT|TEXTAREA|SELECT/.test(tag) && e.key !== 'Escape') return;
    if (e.key === 'Escape') { close(); return; }
    if (e.key === ' ') { e.preventDefault(); toggle(); return; }
    if (e.key === 'ArrowLeft') { e.preventDefault(); step(e.shiftKey ? -15000 : -5000); return; }
    if (e.key === 'ArrowRight') { e.preventDefault(); step(e.shiftKey ? 15000 : 5000); return; }
    if (e.key === 'Home') { e.preventDefault(); seek(0); return; }
  }

  /* ---------- Modell-Auswahl fuellen ---------- */
  function fillModels() {
    const sel = $('voiceWhisperModel');
    if (!sel) return;
    const rec = (typeof window !== 'undefined') ? window.FederwerkVoiceRec : null;
    const models = (rec && rec.whisperModels) ? rec.whisperModels() : [];
    if (!models.length) { show(sel, false); return; }
    try {
      if (sel.options && sel.options.length === models.length) return;
      sel.innerHTML = '';
      for (const m of models) {
        const o = document.createElement('option');
        o.value = m.id;
        o.textContent = m.label;
        sel.appendChild(o);
      }
    } catch { /* ignore */ }
  }

  /* ---------- Export ---------- */
  API.version = 1;
  API.open = open;
  API.close = close;
  API.isOpen = isOpen;
  API.play = play;
  API.pause = pause;
  API.toggle = toggle;
  API.seek = seek;
  API.fit = fit;
  API.paint = paint;
  API.refreshChrome = refreshChrome;
  API.runWhisper = runWhisper;
  API.renderSegs = renderSegs;
  API.renderMeta = renderMeta;
  API.fillModels = fillModels;
  API.state = view;

  if (typeof window !== 'undefined') {
    window.FederwerkVoiceView = API;
    if (!window.FederwerkVoice) window.FederwerkVoice = {};
    window.FederwerkVoice.openReplay = function (page) {
      // Aus der Werkzeugleiste kommt `openReplay()` ohne Argument – dann zaehlt
      // die Seite des aktiven Pane, genau wie alle anderen Knoepfe dort.
      fillModels();
      const p = page || activePage();
      const ok = API.open(p);
      if (!ok) {
        // Nicht stillschweigend: der Knopf ist zwar deaktiviert, per Tastatur
        // oder veraltetem Zustand kommt man hier trotzdem her.
        try { if (typeof setSaveStatus === 'function') setSaveStatus('🎙 Keine Aufnahme auf dieser Seite'); } catch { /* ignore */ }
      }
      return ok;
    };
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})();