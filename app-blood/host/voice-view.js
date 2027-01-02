/* Huelle um Blood (src/voice_view.blood). Schnittstelle wie js/voice-view.js.
 *
 * Eigenes Overlay mit eigener Zeichenflaeche: waehrend des Replays wird an der Seite nichts
 * geaendert. Hier bleiben Canvas, <audio>, Bilder, Bildfolge und Seitenobjekte; Uhr, Transport,
 * Leiste, Transkript und Tastatur gehoeren dem Bauteil "voice-view". Was zu einer Zeit
 * sichtbar ist, entscheidet V.renderPlan. */
(function () {
  'use strict';
  const node = typeof module !== 'undefined' && module.exports;
  const B = node ? require('./bridge.js') : globalThis.FederBlood;
  const Dom = node ? require('./dom.js') : globalThis.FederDom;
  const w = typeof window !== 'undefined' ? window : {};
  const V = w.FederwerkVoice || null;

  const view = { page: null, tl: null, dims: { w: 1000, h: 1414 }, k: 1, bgColor: '#fffdf6', bgImg: null, bgRef: null, imgs: new Map(), audioRef: null, raf: 0, hb: 0, dur: 0, playing: false, silent: false, t: 0, rate: 1 };
  let ui = null, bound = false;

  /* ---------- Hilfen ---------- */
  const quiet = (fn, fallback) => { try { return fn(); } catch { return fallback; } };
  const $ = (id) => document.getElementById(id);
  const on = (el, ev, fn) => { if (el) el.addEventListener(ev, fn); };
  const now = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());
  const num = (v) => (typeof v === 'number' && isFinite(v) ? v : 0);
  const f64 = (op, a) => new Float64Array(B.callBytes(op, new Uint8Array(Float64Array.from(a).buffer)).buffer);
  const dpr = () => Math.min(2, (typeof devicePixelRatio === 'number' && devicePixelRatio) || 1);
  const activePage = () => quiet(() => (typeof w.currentPage === 'function' ? w.currentPage() : null), null);
  const take = () => V && V.takeOf(view.page);
  function audioNow() { const a = $('voiceAudio'); return a && isFinite(a.currentTime) ? num(a.currentTime) : null; }
  function drive(msg, data, event) {
    if (!ui) ui = Dom.attach(document, 'voice-view', null, handlers);
    return ui.send(msg, Object.assign({ now: now(), audio: audioNow() }, data), event);
  }
  const isOpen = () => !!$('voiceOverlay')?.classList.contains('active');
  const bookOf = (page) => ((w.state && Array.isArray(w.state.books) && w.state.books) || []).find((b) => b && Array.isArray(b.pages) && b.pages.includes(page)) || null;
  function pageDimsOf(page, paper) {
    const d = quiet(() => (typeof w.pageDimsOf === 'function' ? w.pageDimsOf(page, paper) : null), null);
    return d && d.w > 0 && d.h > 0 ? d : { w: 1000, h: 1414 };
  }
  function paperColor(book) {
    const P = w.FederwerkPaper;
    return quiet(() => (P && typeof P.bgFor === 'function' && book ? P.bgFor(book.paper) : '#fffdf6'), '#fffdf6');
  }
  function stripTags(html) {
    const plain = String(html).replace(/<[^>]*>/g, '');
    return quiet(() => {
      if (typeof w.stripHtml === 'function') return w.stripHtml(html);
      // Ein totes Dokument: nichts darin wird geladen oder ausgefuehrt.
      return (new DOMParser().parseFromString(String(html), 'text/html').body.textContent || '').trim();
    }, plain);
  }

  /* ---------- Auf / Zu ---------- */
  // Was das Bauteil von Seite und Aufnahme wissen muss.
  function facts() {
    const t = take(), caps = w.FederwerkVoice && w.FederwerkVoice.capabilities ? w.FederwerkVoice.capabilities() : null;
    return {
      marks: view.tl ? view.tl.marks.length : 0, loose: view.tl ? view.tl.base.length : 0,
      takeDur: t ? num(t.dur) : 0, mime: (t && t.mime) || '', stt: (t && t.stt) || '', noSpeech: !!caps && caps.stt === 'none',
      segments: (t && Array.isArray(t.segments) ? t.segments : []).map((s) => ({ from: num(s.from), text: s.text == null ? '' : String(s.text) })),
    };
  }
  const duration = () => Math.max(1, num(V.durationOf(view.page)));
  function open(page) {
    if (!V || !V.takeOf(page) || !$('voiceOverlay')) return false;
    const book = bookOf(page);
    Object.assign(view, { page, imgs: new Map(), bgImg: null, bgRef: null, dims: pageDimsOf(page, (book && book.paper) || null), tl: V.timeline(page), bgColor: paperColor(book) });
    bindOnce();
    loadAudio(take().src);
    void drive('open', Object.assign({ dur: duration() }, facts()));
    loadBg(page);
    loadPageImages(page);
    $('voicePlayBtn')?.focus();
    return true;
  }
  // Der erste Zugriff auf den Blob-Speicher ist oft leer; er meldet sich, wenn die Adresse da ist.
  // Die objectURL gehoert dem Speicher, hier wird nichts freigegeben.
  function loadAudio(ref) {
    const store = w.GrimoireStore, a = $('voiceAudio');
    const put = () => {
      const u = quiet(() => store.url(view.audioRef));
      if (u && a && a.src !== u) { a.src = u; a.load(); }
    };
    if (store && store.url && ref) {
      if (!view.audioRef) quiet(() => store.subscribe(() => { if (isOpen()) put(); }));
      view.audioRef = ref;
      put();
    }
    if (a) quiet(() => a.load());
  }
  const close = () => { void drive('close'); };

  /* ---------- Bilder / Hintergrund ---------- */
  function loadImage(src, cb) { const img = new Image(); img.onload = () => cb(img); img.src = src; }
  function fetchImage(ref, wanted, cb) {
    const store = w.GrimoireStore;
    if (!store || !store.dataUrl) return;
    // Ein fehlendes Bild haelt das Replay nicht auf.
    store.dataUrl(ref).then((src) => { if (src && isOpen() && wanted()) loadImage(src, (img) => { cb(img); repaint(); }); }).catch(() => {});
  }
  function loadBg(page) {
    if (!page.bg) return;
    view.bgRef = page.bg;
    fetchImage(page.bg, () => view.bgRef === page.bg, (img) => { view.bgImg = img; });
  }
  function loadPageImages(page) {
    const { imgs } = view;
    for (const im of Array.isArray(page.images) ? page.images : []) if (im && im.src && !imgs.has(im.src)) fetchImage(im.src, () => view.imgs === imgs, (img) => { imgs.set(im.src, img); });
  }

  /* ---------- Malen ---------- */
  function sizeCanvas() {
    const box = $('voiceStageBox'), c = $('voiceCanvas');
    if (!box || !c) return;
    const [cw, ch, pw, ph, k] = f64(725, [box.clientWidth || 600, box.clientHeight || 600, view.dims.w, view.dims.h, dpr()]);
    c.style.width = cw + 'px'; c.style.height = ch + 'px';
    c.width = pw; c.height = ph;
    view.k = k;
  }
  function fit() { sizeCanvas(); repaint(); }
  const repaint = () => { void drive('paint'); };
  const paint = (t) => { void drive('paint', { t: Number(t) }); };
  function drawStroke(g, s) {
    const fn = w.FederwerkInk && w.FederwerkInk.drawStroke;
    if (fn) { try { fn(g, s); return; } catch { /* Fallback unten */ } }
    if (!s || !Array.isArray(s.points) || !s.points.length) return;
    quiet(() => {
      const [a, ...rest] = s.points;
      g.save();
      g.strokeStyle = s.color; g.lineWidth = s.size || 2;
      g.lineCap = 'round'; g.lineJoin = 'round';
      if (s.tool === 'marker') g.globalAlpha = 0.24;
      g.beginPath();
      g.moveTo(a.x, a.y);
      for (const p of rest) g.lineTo(p.x, p.y);
      if (!rest.length) { g.fillStyle = s.color; g.arc(a.x, a.y, (s.size || 2) / 2, 0, 7); g.fill(); } else g.stroke();
      g.restore();
    });
  }
  function paintCanvas(t) {
    const c = $('voiceCanvas'), g = c && c.getContext('2d');
    if (!g) return;
    const d = view.dims, page = view.page;
    g.setTransform(view.k, 0, 0, view.k, 0, 0);
    g.clearRect(0, 0, d.w, d.h);
    g.fillStyle = view.bgColor;
    g.fillRect(0, 0, d.w, d.h);
    if (view.bgImg) quiet(() => g.drawImage(view.bgImg, 0, 0, d.w, d.h));
    for (const im of (page && Array.isArray(page.images) && page.images) || []) {
      const img = im && view.imgs.get(im.src);
      if (!img) continue;
      const iw = num(im.w) * d.w;
      quiet(() => g.drawImage(img, num(im.x) * d.w, num(im.y) * d.h, iw, img.height ? iw * (img.height / img.width) : iw));
    }
    const plan = V.renderPlan(view.tl, t);
    for (const s of plan.base) drawStroke(g, s);
    for (const s of plan.done) drawStroke(g, s);
    if (plan.partial) drawStroke(g, plan.partial);
    // Textboxen haben keinen Zeitstempel und stehen von Anfang an da.
    if (!page || !Array.isArray(page.texts) || !page.texts.length) return;
    quiet(() => {
      g.fillStyle = '#2a1a0e';
      g.font = Math.max(10, Math.round(d.w / 55)) + 'px serif';
      g.textBaseline = 'top';
      for (const x of page.texts) stripTags(x.html).split('\n').slice(0, 14).forEach((ln, i) => g.fillText(ln.slice(0, 60), num(x.x) * d.w + 5, num(x.y) * d.h + 10 + i * 16));
    });
  }
  function paintPeaks({ t, dur }) {
    const c = $('voicePeaks'), g = c && c.getContext('2d');
    if (!g) return;
    const width = c.clientWidth || c.width, height = c.clientHeight || c.height, scale = dpr();
    c.width = Math.max(1, Math.round(width * scale));
    c.height = Math.max(1, Math.round(height * scale));
    g.setTransform(scale, 0, 0, scale, 0, 0);
    g.clearRect(0, 0, width, height);
    // Grundlinie: ohne Pegeldaten saehe die Leiste sonst kaputt aus.
    g.fillStyle = 'rgba(200,140,60,.18)';
    g.fillRect(0, Math.floor(height / 2), width, 1);
    const tk = take(), peak = tk && Array.isArray(tk.peak) ? tk.peak : [], marks = (view.tl && view.tl.marks) || [];
    const a = new Float64Array(5 + peak.length + marks.length);
    a.set([num(t), dur || 1, width, height, peak.length]);
    peak.forEach((p, i) => { a[5 + i] = num(p); });
    marks.forEach((m, i) => { a[5 + peak.length + i] = num(m.recT); });
    const r = f64(726, a), n = r[1];
    for (let i = 0; i < n; i++) {
      if (i === 0 || i === r[2]) g.fillStyle = i < r[2] ? 'rgba(200,140,60,.75)' : 'rgba(200,140,60,.28)';
      g.fillRect(i * 3 + 0.5, (height - r[3 + i]) / 2, 2, r[3 + i]);
    }
    g.fillStyle = 'rgba(60,120,200,.85)';
    for (let i = 3 + n; i < r.length; i++) g.fillRect(r[i], 0, 1, 4);
    g.fillStyle = '#c03030';
    g.fillRect(r[0], 0, 2, height);
  }

  /* ---------- Auftraege ---------- */
  function halt() {
    if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(view.raf); else clearTimeout(view.raf);
    clearInterval(view.hb);
    view.raf = view.hb = 0;
  }
  const audio = (fn) => () => { const a = $('voiceAudio'); if (a) quiet(() => fn(a)); };
  const handlers = {
    fit: sizeCanvas,
    paint: paintCanvas,
    bar(b) {
      const range = $('voiceRange');
      if (range) {
        if (range.max !== String(b.max)) range.max = b.max;
        if (b.knob !== null) range.value = b.knob;
      }
      paintPeaks(b);
    },
    halt,
    // Verborgene Tabs bekommen keine Bilder: im Stummbetrieb haelt ein Zeitgeber den Takt.
    run(silent) {
      halt();
      const loop = () => { view.raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(loop) : setTimeout(loop, 16); void drive('frame'); };
      view.raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(loop) : setTimeout(loop, 16);
      if (silent) view.hb = setInterval(() => { void drive('beat'); }, 500);
    },
    'audio-play': (rate) => audio((a) => { a.playbackRate = rate; a.play().catch(() => { /* Autoplay blockiert */ }); })(),
    'audio-pause': audio((a) => a.pause()),
    'audio-seek': (t) => audio((a) => { a.currentTime = t; })(),
    'audio-rate': (rate) => audio((a) => { a.playbackRate = rate; })(),
    closed() { audio((a) => { a.pause(); a.removeAttribute('src'); })(); view.page = null; },
    reveal: (i) => { $('voiceSegs')?.querySelectorAll('.voice-seg')[i]?.scrollIntoView?.({ block: 'nearest' }); },
    refine(ms) { quiet(() => w.FederwerkVoice.refineDuration(view.page, ms)); const t = take(); return { dur: t ? num(t.dur) : 0 }; },
    transcribe(model) {
      const F = w.FederwerkVoice;
      F.transcribe(view.page, { modelId: model, onProgress: (m) => { void drive('whisper-step', { text: String(m) }); } })
        .then(() => drive('refresh', Object.assign({ relight: true }, facts())))
        .catch((e) => drive('whisper-failed', { text: String((e && e.message) || e) }));
    },
    state: (s) => { Object.assign(view, s); },
  };

  /* ---------- Aktionen ---------- */
  function reRecord() { const page = view.page; close(); quiet(() => w.FederwerkVoice.startRecording({ page })); }
  function discard() {
    const page = view.page, D = w.FederwerkDialog;
    if (!page) return;
    const go = () => { close(); quiet(() => w.FederwerkVoice.discardAudio(page)); };
    if (!D || !D.confirm) { go(); return; }
    D.confirm('Aufnahme löschen? Die Striche bleiben, verlieren aber ihre Zeit.', { title: 'Aufnahme löschen', okLabel: 'Löschen', danger: true }).then((ok) => { if (ok) go(); }).catch(() => {});
  }
  function runWhisper(ev) {
    if (ev && ev.stopPropagation) ev.stopPropagation();
    const F = w.FederwerkVoice;
    if (!F || !F.transcribe) return;
    const model = $('voiceWhisperModel')?.value || '', known = (F.rec ? F.rec.whisperModels() : []).find((m) => m.id === model);
    void drive('whisper', { model, label: (known && known.label) || 'whisper' });
  }
  function refresh(more) {
    if (!isOpen() || !view.page) return;
    void drive('refresh', Object.assign(facts(), more));
  }
  function refreshChrome() {
    if (!isOpen() || !view.page) return;
    view.tl = V.timeline(view.page);
    refresh({ dur: duration() });
  }
  function fillModels() {
    const rec = w.FederwerkVoiceRec;
    if ($('voiceWhisperModel')) void drive('models', { models: rec && rec.whisperModels ? rec.whisperModels() : [] });
  }

  /* ---------- Ereignisse ---------- */
  function onCanvasClick(ev) {
    if (!V || !view.page) return;
    const b = $('voiceCanvas').getBoundingClientRect(), d = view.dims, order = V.paintOrder(view.tl);
    const i = V.hitStroke(order, ((ev.clientX - b.left) / Math.max(1, b.width)) * d.w, ((ev.clientY - b.top) / Math.max(1, b.height)) * d.h, 6);
    if (i >= 0) void drive('seek', { ms: V.recTOf(order[i], take().id) || 0 });
  }
  function onPeaksClick(ev) {
    const b = $('voicePeaks').getBoundingClientRect();
    void drive('seek-share', { share: (ev.clientX - b.left) / Math.max(1, b.width) });
  }
  function bindOnce() {
    if (bound) return;
    bound = true;
    const send = (id, msg) => on($(id), 'click', () => { void drive(msg); });
    send('voicePlayBtn', 'toggle'); send('voiceStartBtn', 'start'); send('voiceBackBtn', 'back'); send('voiceFwdBtn', 'forward'); send('voiceCloseBtn', 'close');
    on($('voiceRecAgainBtn'), 'click', reRecord);
    on($('voiceTrashBtn'), 'click', discard);
    on($('voiceSaveBtn'), 'click', () => quiet(() => w.FederwerkVoice.exportAudio(view.page)));
    on($('voiceBoxBtn'), 'click', () => quiet(() => w.FederwerkVoice.insertTranscript(view.page)));
    on($('voiceWhisperBtn'), 'click', runWhisper);
    for (const type of ['input', 'change']) on($('voiceRange'), type, (e) => seek(Number(e.target.value)));
    on($('voicePeaks'), 'click', onPeaksClick);
    on($('voiceCanvas'), 'click', onCanvasClick);
    on($('voiceSegs'), 'click', (e) => { const b = e.target.closest?.('.voice-seg'); if (b) void drive('line', { i: Number(b.dataset.i) }); });
    on($('voiceRate'), 'change', (e) => { void drive('rate', { rate: e.target.value }); });
    const a = $('voiceAudio');
    for (const type of ['loadedmetadata', 'durationchange']) on(a, type, () => { if (isFinite(a.duration) && a.duration > 0) void drive('audio-meta', { duration: a.duration }); });
    on(a, 'timeupdate', () => { void drive('audio-time'); });
    on(a, 'ended', () => { void drive('audio-end'); });
    on(a, 'error', () => { void drive('audio-error'); });
    on($('voiceOverlay'), 'click', (e) => { if (e.target === e.currentTarget) close(); });
    window.addEventListener('resize', () => { if (isOpen()) fit(); });
    document.addEventListener('keydown', (e) => {
      if (isOpen()) void drive('key', { key: e.key, shift: e.shiftKey, typing: /INPUT|TEXTAREA|SELECT/.test((document.activeElement && document.activeElement.tagName) || '') }, e);
    });
  }
  const seek = (ms) => { void drive('seek', { ms: num(ms) }); };

  /* ---------- Export ---------- */
  const API = {
    version: 1, open, close, isOpen, play: () => { void drive('play'); }, pause: () => { void drive('pause'); }, toggle: () => { void drive('toggle'); },
    seek, fit, paint, refreshChrome, runWhisper, renderSegs: () => refresh(), renderMeta: () => refresh(), fillModels,
    get state() { if (ui) void drive('peek'); return view; },
  };
  if (typeof window !== 'undefined') {
    window.FederwerkVoiceView = API;
    if (!window.FederwerkVoice) window.FederwerkVoice = {};
    // Aus der Werkzeugleiste kommt openReplay() ohne Argument: dann zaehlt die Seite des aktiven Pane.
    window.FederwerkVoice.openReplay = function (page) {
      fillModels();
      const ok = API.open(page || activePage());
      if (!ok && typeof setSaveStatus === 'function') quiet(() => setSaveStatus('🎙 Keine Aufnahme auf dieser Seite'));
      return ok;
    };
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})();
