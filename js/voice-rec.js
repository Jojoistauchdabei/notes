/* Federwerk Voice – Aufnahme, Pegelanzeige und client-seitige Spracherkennung.
 *
 * Steuerung der Sprachaufnahme (MediaRecorder) und des Transkripts, plus die
 * Anbindung an die App: `noteStroke()` haengt jeden neu gesetzten Strich mit
 * seinem Audio-Offset an die Seite (js/app.js, Commit-Zweig des Stifts), und
 * `syncChrome()` pflegt Knoepfe + Status-Chip.
 *
 * Zwei STT-Engines, Web Speech zuerst (SPEC-39):
 *   1. Web Speech API (window.SpeechRecognition) – laeuft live während der
 *      Aufnahme, 0 Download. Achtung: in Chrome rechnet die Erkennung auf
 *      Googles Servern, das ist trotz Browser-API nicht wirklich lokal. Die
 *      Erkennung liefert keine Zeitstempel, deshalb sind die Segmente nur
 *      Satz-Anker (von = Ende des vorigen Satzes).
 *   2. Whisper im Browser (transformers.js, WebGPU/WASM) – echtes Offline,
 *      echte Segmentzeiten. Wird nur auf ausdruecklichen Klick geladen
 *      (Modell ~40-80 MB, einmalig) und ersetzt dann das Web-Speech-Transkript.
 *
 * Der Logik-Kern (Zeitleiste, Transkript-Normalisierung, Treffer-Tests) liegt
 * in js/voice.js und ist DOM-frei. Alles Browser-spezifische hier ist
 * defensiv gekapselt: fehlt eine API, meldet `capabilities()` es und die
 * Aufnahme wird gar nicht erst gestartet.
 *
 * Kein Build, plain <script> (global `FederwerkVoiceRec` + `FederwerkVoice`).
 */
(function () {
  'use strict';

  var V = (typeof window !== 'undefined' && window.FederwerkVoice) ? window.FederwerkVoice : null;
  // Ohne Logik-Kern (alte Checkout, Tests mit Fixture) ist alles still.
  var API = { version: 1 };

  // Whisper: Modul-URL und Modelle an einer Stelle, damit sie austauschbar
  // bleiben (eigener Mirror, kein CDN, anderes Modell).
  var WHISPER_CDN = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.7.6/dist/transformers.min.js';
  var WHISPER_MODELS = [
    { id: 'onnx-community/whisper-tiny', label: 'tiny · ca. 40 MB · schnell' },
    { id: 'onnx-community/whisper-base', label: 'base · ca. 80 MB · genauer' }
  ];

  var rec = null;            // laufende Aufnahme (Take + Recorder + Uhr)
  var chipTimer = null;
  var whisper = { mod: null, promise: null, model: null, modelId: '' };

  /* ---------- Hilfen ---------- */
  function $(id) { try { return document.getElementById(id); } catch { return null; } }
  function now() {
    try { return (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now(); }
    catch { return Date.now(); }
  }
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function raf(fn) {
    try { if (typeof requestAnimationFrame === 'function') return requestAnimationFrame(fn); } catch { /* ignore */ }
    // Ohne rAF (Tests, Hintergrund-Tab): Timer statt Endlosschleife.
    return setTimeout(fn, 16);
  }
  function status(t) { try { if (typeof setSaveStatus === 'function') setSaveStatus(t); } catch { /* ignore */ } }
  function samePage(a, b) { return !!a && !!b && (a === b || (!!a.id && a.id === b.id)); }
  // Undo/Redo und Sync ersetzen Seitenobjekte. Gespeichert wird deshalb immer
  // auf die Seite, die jetzt im Buch steht - sonst ginge die Aufnahme verloren.
  function livePage(page) {
    const st = (typeof window !== 'undefined') ? window.state : null;
    for (const b of (st && st.books) || []) {
      for (const p of (b && b.pages) || []) if (samePage(p, page)) return p;
    }
    return page;
  }
  function pageAlive(page) {
    try {
      const w = (typeof window !== 'undefined') ? window : {};
      const st = w.state;
      if (!st || !Array.isArray(st.books)) return !!page;
      for (const b of st.books) {
        if (!b || !Array.isArray(b.pages)) continue;
        for (const p of b.pages) if (p === page || (p && page && p.id === page.id)) return true;
      }
      return false;
    } catch { return !!page; }
  }
  // Wichtig ueber `window.`: `currentPage` heisst in app.js eine globale Funktion –
  // ein gleichnamiger Aufruf in diesem IIFE wuerde sich sonst selbst rufen.
  function activePage() {
    try {
      const w = (typeof window !== 'undefined') ? window : {};
      if (typeof w.currentPage === 'function') return w.currentPage();
    } catch { /* ignore */ }
    return null;
  }

  /* ---------- Faehigkeiten ---------- */
  function speechCtor() {
    try {
      const w = (typeof window !== 'undefined') ? window : {};
      return w.SpeechRecognition || w.webkitSpeechRecognition || null;
    } catch { return null; }
  }
  function capabilities() {
    const w = (typeof window !== 'undefined') ? window : {};
    const md = w.navigator && w.navigator.mediaDevices;
    const secure = (function () {
      try { return w.isSecureContext !== false; } catch { return true; }
    })();
    return {
      mic: !!w.MediaRecorder && !!md && typeof md.getUserMedia === 'function',
      secure: secure,
      stt: speechCtor() ? 'webspeech' : 'none',
      whisper: typeof w.WebAssembly === 'object' && !!w.WebAssembly
    };
  }
  function pickMime() {
    try {
      const MR = window.MediaRecorder;
      if (!MR || typeof MR.isTypeSupported !== 'function') return '';
      const cands = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus', ''];
      for (const c of cands) { if (!c) return ''; if (MR.isTypeSupported(c)) return c; }
      return '';
    } catch { return ''; }
  }

  /* ---------- Status-Chip + Pegel ---------- */
  function syncChip() {
    const chip = $('voiceChip');
    if (!chip) return;
    // Nur den Text-Knoten schreiben: der Chip enthaelt den Pegelbalken, und
    // `chip.textContent = …` wuerde die Kind-Elemente mit wegraeumen.
    if (!rec) { chip.hidden = true; text2($('voiceChipText'), ''); return; }
    chip.hidden = false;
    text2($('voiceChipText'), '🔴 ' + fmt(rec.elapsed()) + (rec.pending ? ' · ' + rec.pending : ''));
  }
  function text2(el, s) { try { if (el) el.textContent = s; } catch { /* ignore */ } }
  function paintMeter(level) {
    const bar = $('voiceMeterFill');
    if (bar) {
      try { bar.style.width = Math.round(Math.max(0, Math.min(1, level)) * 100) + '%'; } catch { /* ignore */ }
    }
    syncChip();
  }
  function fmt(ms) {
    if (V && V.fmtTime) return V.fmtTime(ms);
    const s = Math.max(0, Math.round((ms || 0) / 1000));
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }

  /* ---------- Pegelschleife ---------- */
  function attachMeter() {
    const w = (typeof window !== 'undefined') ? window : {};
    const AC = w.AudioContext || w.webkitAudioContext;
    if (!AC || !rec || !rec.stream) return;
    try {
      const ctx = new AC();
      if (ctx.resume) { try { ctx.resume(); } catch { /* ignore */ } }
      const src = ctx.createMediaStreamSource(rec.stream);
      const an = ctx.createAnalyser();
      an.fftSize = 1024;
      // Nur an den Analyser, nicht an die Ausgaenge: Aufnehmen ohne Rueckkopplung.
      src.connect(an);
      rec.ctx = ctx; rec.analyser = an; rec.buf = new Uint8Array(an.fftSize);
      const loop = () => {
        if (!rec || !rec.analyser) return;
        rec.raf = raf(loop);
        let sum = 0;
        try {
          rec.analyser.getByteTimeDomainData(rec.buf);
          for (let i = 0; i < rec.buf.length; i++) { const v = (rec.buf[i] - 128) / 128; sum += v * v; }
        } catch { return; }
        const rms = Math.sqrt(sum / Math.max(1, rec.buf.length));
        const lvl = Math.max(0, Math.min(1, rms * 3.2)); // Sprache ist im Vergleich zur Skala leise
        rec.lastLevel = lvl;
        const t = now();
        if (!rec.lastSampleAt || t - rec.lastSampleAt >= 50) { rec.samples.push(lvl); rec.lastSampleAt = t; }
        paintMeter(lvl);
      };
      rec.raf = raf(loop);
    } catch { rec.ctx = null; rec.analyser = null; }
  }

  /* ---------- Web Speech (live) ---------- */
  function startSpeech() {
    const SR = speechCtor();
    if (!SR || !rec) return false;
    let sr;
    try { sr = new SR(); } catch { return false; }
    const lang = (rec.take.lang || (typeof navigator !== 'undefined' && navigator.language) || 'de-DE');
    try {
      sr.lang = lang;
      sr.continuous = true;
      sr.interimResults = true;
      sr.maxAlternatives = 1;
    } catch { /* ignore */ }
    let lastFinal = 0;
    sr.onresult = (ev) => {
      if (!rec) return;
      const t = rec.elapsed();
      let interim = '';
      try {
        for (let i = ev.resultIndex; i < ev.results.length; i++) {
          const r = ev.results[i];
          const alt = r && r[0];
          const txt = alt && alt.transcript ? String(alt.transcript).trim() : '';
          if (!txt) continue;
          if (r.isFinal) {
            rec.take.segments.push({ from: Math.round(lastFinal), to: Math.round(t), text: txt, conf: typeof alt.confidence === 'number' ? alt.confidence : undefined });
            lastFinal = t;
          } else {
            interim += txt;
          }
        }
      } catch { /* ignore */ }
      rec.pending = interim.trim();
      rec.take.lang = lang;
      syncChip();
    };
    sr.onerror = (ev) => {
      if (!rec) return;
      const code = (ev && ev.error) || 'fehler';
      if (code === 'no-speech' || code === 'aborted') return; // Alltag, kein Fehler
      rec.sttError = String(code);
      status('🎙 Erkennung: ' + code);
    };
    sr.onend = () => {
      if (!rec) return;
      rec.sr = null;
      // Chrome beendet die Erkennung nach einer Weile selbst -> neu starten,
      // solange die Aufnahme laeuft. Nicht im Sekundentakt: nach < 500 ms ist
      // es ein Fehlschlag (kein Mikrofon / Berechtigung), nicht eine Pause.
      if (rec.active) {
        const since = now() - (rec.srStartedAt || 0);
        if (since > 500) { try { rec.srStartedAt = now(); sr.start(); rec.sr = sr; } catch { /* ignore */ } }
      }
    };
    try { rec.srStartedAt = now(); sr.start(); rec.sr = sr; return true; }
    catch { rec.sr = null; return false; }
  }
  function stopSpeech() {
    if (!rec || !rec.sr) return;
    try { rec.sr.onend = null; rec.sr.onresult = null; rec.sr.stop(); } catch { /* ignore */ }
    rec.sr = null;
  }

  /* Die Live-Erkennung laeuft je nach Browser auf Servern des Anbieters. Ton
   * verlaesst das Geraet deshalb nur nach ausdruecklicher Zustimmung. */
  const LIVE_KEY = 'federwerkVoiceLiveTranscript';
  async function liveTranscriptAllowed() {
    if (!speechCtor()) return false;
    const D = (typeof FederwerkDialog !== 'undefined') ? FederwerkDialog : null;
    try {
      const saved = localStorage.getItem(LIVE_KEY);
      if (saved) return saved === 'yes';
      if (!D || !D.confirm) return false;
      const ok = await D.confirm('Soll der Browser beim Aufnehmen live mitschreiben? Je nach Browser wird deine Stimme dafür an dessen Anbieter übertragen (z. B. Google). Ohne Mitschrift bleibt die Aufnahme bei Federwerk; ein Transkript geht später auch auf dem Gerät mit Whisper.',
        { title: 'Live mitschreiben?', okLabel: 'Mitschreiben', cancelLabel: 'Nur aufnehmen' });
      localStorage.setItem(LIVE_KEY, ok ? 'yes' : 'no');
      return !!ok;
    } catch { return false; }
  }

  /* ---------- Aufnahme ---------- */
  async function startRecording(opts) {
    if (rec && rec.active) { await stopRecording(); return true; }
    const caps = capabilities();
    if (!caps.mic) {
      status(caps.secure ? '🎙 Kein Mikrofon (MediaRecorder fehlt)' : '🎙 Mikrofon braucht https oder localhost');
      return false;
    }
    const page = (opts && opts.page) || activePage();
    if (!page) return false;
    if (typeof liveReadonly === 'function' && liveReadonly()) { status('🎙 In dieser Ansicht nicht möglich'); return false; }
    if (V && V.hasAudio(page)) {
      const D = (typeof FederwerkDialog !== 'undefined') ? FederwerkDialog : null;
      if (D && D.confirm) {
        const ok = await D.confirm('Es ist schon eine Aufnahme auf dieser Seite. Neue Aufnahme ersetzt sie – die bisher zeitgestempelten Striche bleiben, gelten aber als Basis.',
          { title: 'Aufnahme ersetzen?', okLabel: 'Ersetzen', cancelLabel: 'Abbrechen' }).catch(() => false);
        if (!ok) return false;
      }
    }
    const live = await liveTranscriptAllowed();
    let stream = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch (e) {
      status('🎙 Mikrofon blockiert (' + ((e && e.name) || 'Fehler') + ')');
      return false;
    }
    const mime = pickMime();
    let mr = null;
    try {
      mr = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    } catch {
      // Manche Browser kennen nur bestimmte Codecs: ohne Option neu versuchen.
      try { mr = new MediaRecorder(stream); } catch { mr = null; }
    }
    if (!mr) {
      try { stream.getTracks().forEach(t => t.stop()); } catch { /* ignore */ }
      status('🎙 Aufnahme nicht unterstützt');
      return false;
    }
    if (V && V.hasAudio(page)) { try { V.unstampTake(page, V.takeOf(page).id); } catch { /* ignore */ } }
    const take = V ? V.makeTake({ mime: String(mr.mimeType || mime).split(';')[0] }) : { id: 't' + Date.now(), segments: [], peak: [] };
    const box = []; // Chunks im Closure, nicht in `rec`: die Callbacks koennen
    // nach dem Abschluss noch Feuer fangen, dann ist `rec` schon null.
    rec = {
      page: page, take: take, mr: mr, stream: stream,
      chunks: box, samples: [], pending: '', active: true,
      t0: now(), lastSampleAt: 0, raf: 0, ctx: null, analyser: null, buf: null,
      lastLevel: 0,
      elapsed: function () { return Math.max(0, now() - this.t0); }
    };
    mr.ondataavailable = (ev) => { try { if (ev && ev.data && ev.data.size) box.push(ev.data); } catch { /* ignore */ } };
    mr.onerror = () => { status('🎙 Aufnahme abgebrochen'); finish(false); };
    mr.onstop = () => { finish(true); };
    try { mr.start(250); } catch { finish(false); return false; }
    rec.speech = live && startSpeech();
    attachMeter();
    syncChrome();
    status('🎙 nimmt auf …');
    if (chipTimer) clearInterval(chipTimer);
    chipTimer = setInterval(syncChip, 250);
    return true;
  }

  // Aufnahme abschliessen. `keep=false` verwirft Audio und Marken.
  function finish(keep) {
    if (!rec) return;
    const r = rec;
    rec = null;
    if (chipTimer) { clearInterval(chipTimer); chipTimer = null; }
    try { if (r.mr && r.mr.state !== 'inactive') r.mr.stop(); } catch { /* ignore */ }
    stopSpeechOf(r);
    detachMeterOf(r);
    try { if (r.stream) r.stream.getTracks().forEach(t => t.stop()); } catch { /* ignore */ }
    const meter = $('voiceMeterFill');
    if (meter) { try { meter.style.width = '0%'; } catch { /* ignore */ } }
    syncChrome();
    if (!keep) {
      try { if (V) V.unstampTake(r.page, r.take.id); } catch { /* ignore */ }
      touch('● Aufnahme verworfen');
      return;
    }
    r.take.dur = Math.round(r.elapsed());
    if (V) r.take.segments = V.normalizeSegments(r.take.segments, r.take.dur);
    const blob = (typeof Blob !== 'undefined') ? new Blob(r.chunks, { type: r.take.mime || r.chunks[0]?.type || 'audio/webm' }) : null;
    if (!blob || !blob.size) { touch('🎙 keine Audiodaten'); return; }
    const store = (typeof window !== 'undefined') ? window.GrimoireStore : null;
    if (!store) { touch('🎙 Speicher nicht bereit'); return; }
    touch('💾 speichern…');
    store.putBlob(blob).then((ref) => {
      if (!ref) { touch('🎙 Aufnahme nicht speicherbar'); return; }
      if (!pageAlive(r.page)) { touch('🎙 Seite weg – Aufnahme verworfen'); return; }
      r.page = livePage(r.page);
      r.take.src = ref;
      r.take.dur = r.take.dur || 0;
      if (V) r.take.peak = V.peakFrom(r.samples);
      r.take.stt = r.take.segments.length ? (r.take.stt || 'webspeech') : null;
      r.page.audio = r.take;
      persist();
      try { if (typeof renderRail === 'function') renderRail(); } catch { /* ignore */ }
      syncChrome();
      touch('💾 gespeichert · ' + (V ? V.fmtTime(r.take.dur) : '') + (r.take.segments.length ? ' · ' + r.take.segments.length + ' Satz' + (r.take.segments.length === 1 ? '' : 'ze') : ''));
      try { if (V && V.hasAudio(r.page) && window.FederwerkVoiceView) window.FederwerkVoiceView.refreshChrome(); } catch { /* ignore */ }
    }).catch(() => { touch('🎙 Aufnahme nicht speicherbar'); });
  }
  function stopSpeechOf(r) {
    if (!r || !r.sr) return;
    try { r.sr.onend = null; r.sr.onresult = null; r.sr.stop(); } catch { /* ignore */ }
    r.sr = null;
  }
  function detachMeterOf(r) {
    if (!r) return;
    try { if (r.raf) (typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame(r.raf) : clearTimeout(r.raf)); } catch { /* ignore */ }
    try { if (r.ctx && r.ctx.close) r.ctx.close(); } catch { /* ignore */ }
  }
  // Recorder anhalten und die Abschlusskette anstossen. `onstop` ist der
  // regulaere Weg; der Timer ist der Notfallgurt fuer Browser, die das
  // Ereignis nach stop() schlucken (sonst bliebe `rec` hängen und die Seite
  // dauerhaft im Aufnahme-Zustand).
  function requestStop(r, keep) {
    if (!r) return;
    r.active = false;
    try { if (r.mr && r.mr.state !== 'inactive') r.mr.stop(); } catch { /* ignore */ }
    if (typeof r.mr.onstop !== 'function') { finish(keep); return; }
    setTimeout(() => { if (rec === r) finish(keep); }, 900);
  }

  async function stopRecording() {
    if (!rec) return false;
    requestStop(rec, true);
    return true;
  }
  function cancelRecording() {
    if (!rec) return false;
    finish(false);
    return true;
  }
  function isRecording() { return !!(rec && rec.active); }

  /* ---------- Seitenwechsel / Seiten leeren ---------- */
  // Beide Seitenwechsel-Pfade laufen in app.js durch notifyPresentPageChange();
  // der Haken hier beendet die Aufnahme, weil eine Aufnahme genau einer Seite
  // gehoert – sonst hinge ein Audio im Raum, dessen Striche woanders liegen.
  function onPageChange() {
    if (!rec || !rec.active) return;
    if (samePage(activePage(), rec.page)) return;
    requestStop(rec, true);
  }
  function onPageCleared(page) {
    if (rec && samePage(rec.page, page)) cancelRecording();
    if (page) delete page.audio;
  }

  /* ---------- Strich-Markierung ---------- */
  // Vom Stift-Commit aufgerufen (js/app.js): haengt den Offset an den Strich.
  function noteStroke(page, stroke) {
    if (!rec || !rec.active || !page || !stroke) return;
    if (!samePage(page, rec.page)) return;
    if (!V) return;
    const t = Math.round(rec.elapsed());
    V.stamp(stroke, rec.take.id, t);
    rec.take.marks = (rec.take.marks || 0) + 1;
  }
  // Aufgenommene Dauer an die echte Audiolänge anpassen (beim ersten Abspielen
  // bekannt) – sonst zeigt die Zeitleiste einen zu kurzen Rest.
  function refineDuration(page, ms) {
    if (!page || !V) return;
    const take = V.takeOf(page);
    if (!take || !ms || ms < 500) return;
    if (Math.abs(num(take.dur) - ms) < 400) return;
    take.dur = Math.round(ms);
    persist();
  }
  function num(v) { return typeof v === 'number' && isFinite(v) ? v : 0; }

  /* ---------- Audio loeschen ---------- */
  function discardAudio(page) {
    const p = page || activePage();
    if (!p || !V || !V.hasAudio(p)) return false;
    if (V.unstampTake(p, V.takeOf(p).id) < 0) { /* keine Marken – egal */ }
    delete p.audio;
    persist();
    try { if (typeof renderRail === 'function') renderRail(); } catch { /* ignore */ }
    syncChrome();
    try { if (window.FederwerkVoiceView) window.FederwerkVoiceView.refreshChrome(); } catch { /* ignore */ }
    return true;
  }
  // Als Datei sichern – sonst liegt die Aufnahme nur im Blob-Store des Geraets.
  function exportAudio(page) {
    const p = page || activePage();
    if (!p || !V || !V.hasAudio(p)) return false;
    const store = window.GrimoireStore;
    if (!store) return false;
    const take = V.takeOf(p);
    store.dataUrl(take.src).then((du) => {
      if (!du) { touch('🎙 Audio nicht lesbar'); return; }
      try {
        const comma = du.indexOf(',');
        const bin = atob(du.slice(comma + 1));
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const blob = new Blob([bytes], { type: take.mime || 'audio/webm' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'federwerk-stimme-' + (p.id || 'seite') + (take.mime && /mp4/.test(take.mime) ? '.m4a' : '.webm');
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => { try { URL.revokeObjectURL(url); } catch { /* ignore */ } }, 4000);
      } catch { touch('🎙 Export fehlgeschlagen'); }
    }).catch(() => touch('🎙 Audio nicht lesbar'));
    return true;
  }

  /* ---------- Transkript ---------- */
  // Transkript als durchsuchbare Textbox auf die Seite legen (SPEC-35/39):
  // ein Kasten pro Satz, damit lange Aufnahmen navigierbar bleiben.
  function insertTranscriptAsTextBox(page) {
    const p = page || activePage();
    if (!p || !V) return false;
    const take = V.takeOf(p);
    if (!take || !take.segments || !take.segments.length) return false;
    if (!Array.isArray(p.texts)) p.texts = [];
    const html = take.segments
      .map(s => '<p><span style="color:#7a6a55;font-size:80%">' + fmt(s.from) + '</span> ' + esc(s.text) + '</p>')
      .join('');
    p.texts.push({ id: uid(), x: 0.06, y: 0.06, html: html, updatedAt: Date.now() });
    persist();
    try { if (typeof renderTextLayer === 'function') renderTextLayer(); } catch { /* ignore */ }
    touch('📝 Transkript als Textbox');
    return true;
  }
  function uid() {
    try { if (typeof window !== 'undefined' && typeof window.uid === 'function') return window.uid(); } catch { /* ignore */ }
    return 'v' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }
  function touch(t) { status(t); }

  /* ---------- Whisper (optional, echtes Offline) ---------- */
  // Kein import() im Quelltext: build-dist.js minifiziert mit --target=es2020,
  // wo dynamischer Import fehlt – esbuild wuerde den Import nach require
  // umschreiben bzw. den ganzen Bundle verwerfen. Ein Modul-Script mit
  // statischem Import ist fuer esbuild nur eine Zeichenkette.
  function loadWhisper(onProgress) {
    if (whisper.mod) return Promise.resolve(whisper.mod);
    if (whisper.promise) return whisper.promise;
    whisper.promise = new Promise((resolve, reject) => {
      if (typeof document === 'undefined') { reject(new Error('kein Dokument')); return; }
      let timer = 0;
      const onReady = () => {
        try { clearTimeout(timer); } catch { /* ignore */ }
        if (window.__federwerkWhisper) resolve(window.__federwerkWhisper);
        else reject(new Error('Modul lieferte keine API'));
      };
      window.addEventListener('federwerk-whisper-ready', onReady, { once: true });
      timer = setTimeout(() => {
        try { window.removeEventListener('federwerk-whisper-ready', onReady); } catch { /* ignore */ }
        reject(new Error('Laden dauerte zu lange (offline?)'));
      }, 60000);
      try {
        const s = document.createElement('script');
        s.type = 'module';
        s.textContent = 'import * as T from ' + JSON.stringify(WHISPER_CDN) + ';'
          + 'T.env = T.env || {}; T.env.allowLocalModels = false;'
          + 'window.__federwerkWhisper = T;'
          + 'window.dispatchEvent(new CustomEvent("federwerk-whisper-ready"));';
        s.onerror = () => reject(new Error('Modul nicht ladbar (offline?)'));
        document.head.appendChild(s);
      } catch (e) {
        try { clearTimeout(timer); } catch { /* ignore */ }
        reject(e);
      }
    }).then((m) => { whisper.mod = m; return m; })
      .catch((e) => { whisper.promise = null; throw e; });
    if (typeof onProgress === 'function') onProgress('lade Modul …');
    return whisper.promise;
  }
  function whisperModels() { return WHISPER_MODELS.slice(); }

  // Whisper erwartet Mono-Samples mit 16 kHz, keine WebM-/MP4-Datei.
  async function decodeForWhisper(bytes) {
    const ctx = new OfflineAudioContext(1, 1, 16000);
    const audio = await ctx.decodeAudioData(bytes.slice().buffer);
    const mono = new Float32Array(audio.length);
    for (let c = 0; c < audio.numberOfChannels; c++) {
      const ch = audio.getChannelData(c);
      for (let i = 0; i < mono.length; i++) mono[i] += ch[i] / audio.numberOfChannels;
    }
    return mono;
  }

  async function transcribe(page, opts) {
    const p = page || activePage();
    if (!p || !V) throw new Error('keine Seite');
    const take = V.takeOf(p);
    if (!take || !take.src) throw new Error('keine Aufnahme');
    const o = opts || {};
    const store = window.GrimoireStore;
    if (!store) throw new Error('Speicher nicht bereit');
    touch('🎙 Transkript …');
    const du = await store.dataUrl(take.src);
    if (!du) throw new Error('Audio nicht lesbar');
    const parts = (store._internals && store._internals.dataUrlToBytes) ? store._internals.dataUrlToBytes(du) : null;
    const bytes = parts ? parts.bytes : null;
    if (!bytes || !bytes.length) throw new Error('Audio nicht lesbar');
    if (o.onProgress) o.onProgress('lade Modell …');
    const T = await loadWhisper(o.onProgress);
    const modelId = o.modelId || WHISPER_MODELS[0].id;
    if (!whisper.model || whisper.modelId !== modelId) {
      const gpu = !!(typeof navigator !== 'undefined' && navigator.gpu);
      whisper.model = await T.pipeline('automatic-speech-recognition', modelId, {
        device: gpu ? 'webgpu' : 'wasm',
        dtype: gpu ? 'fp32' : 'q8',
        progress_callback: (info) => {
          if (o.onProgress && info && info.status) o.onProgress(info.status + (info.file ? ' · ' + info.file : ''));
        }
      });
      whisper.modelId = modelId;
    }
    if (o.onProgress) o.onProgress('erkenne …');
    const opts2 = { return_timestamps: true, chunk_length_s: 30, stride_length_s: 5 };
    if (take.lang) opts2.language = String(take.lang).slice(0, 2);
    const out = await whisper.model(await decodeForWhisper(bytes), opts2);
    const segs = [];
    if (out && Array.isArray(out.chunks)) {
      for (const c of out.chunks) {
        const txt = String((c && c.text) || '').trim();
        if (!txt) continue;
        const ts = c.timestamp || [0, null];
        segs.push({
          from: Math.round(num(ts[0]) * 1000),
          to: Math.round(num(ts[1]) * 1000),
          text: txt
        });
      }
    } else if (out && out.text) {
      segs.push({ from: 0, to: Math.round(num(take.dur)), text: String(out.text).trim() });
    }
    take.segments = V.normalizeSegments(segs, num(take.dur));
    take.stt = 'whisper';
    persist();
    try { if (window.FederwerkVoiceView) window.FederwerkVoiceView.refreshChrome(); } catch { /* ignore */ }
    touch('🎙 Transkript fertig · ' + take.segments.length + ' Segmente');
    return take.segments;
  }

  /* ---------- Chrome (Knoepfe, Chip) ---------- */
  function syncChrome() {
    const btn = $('voiceRecBtn');
    if (btn) {
      const on = isRecording();
      btn.textContent = on ? '⏹ Stopp' : '🎙 Aufnehmen';
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      btn.setAttribute('aria-label', on ? 'Aufnahme beenden' : 'Sprachaufnahme starten');
      btn.classList.toggle('picked', on);
    }
    const rb = $('voiceReplayBtn');
    if (rb) {
      const p = activePage();
      const ok = !!(V && V.hasAudio(p));
      rb.disabled = !ok;
      rb.title = ok ? 'Aufnahme abspielen, Striche laufen mit' : 'Keine Aufnahme auf dieser Seite';
    }
    syncChip();
  }

  function persist() {
    try { if (typeof touchBook === 'function') touchBook(); } catch { /* ignore */ }
    try { if (typeof persistSoon === 'function') persistSoon(); } catch { /* ignore */ }
  }

  /* ---------- Export ---------- */
  API.version = 1;
  API.capabilities = capabilities;
  API.decodeForWhisper = decodeForWhisper;
  API.pickMime = pickMime;
  API.isRecording = isRecording;
  API.startRecording = startRecording;
  API.stopRecording = stopRecording;
  API.cancelRecording = cancelRecording;
  API.noteStroke = noteStroke;
  API.onPageChange = onPageChange;
  API.onPageCleared = onPageCleared;
  API.syncChrome = syncChrome;
  API.discardAudio = discardAudio;
  API.exportAudio = exportAudio;
  API.insertTranscriptAsTextBox = insertTranscriptAsTextBox;
  API.refineDuration = refineDuration;
  API.transcribe = transcribe;
  API.whisperModels = whisperModels;
  API.whisperCdn = function () { return WHISPER_CDN; };

  if (typeof window !== 'undefined') {
    window.FederwerkVoiceRec = API;
    // Das Replay haengt an derselben Namensraum-Wurzel: so hat die App nur mit
    // `FederwerkVoice.*` zu reden (Hook in app.js) und der Rest bleibt intern.
    if (!window.FederwerkVoice) window.FederwerkVoice = {};
    window.FederwerkVoice.rec = API;
    window.FederwerkVoice.noteStroke = API.noteStroke;
    window.FederwerkVoice.onPageChange = API.onPageChange;
    window.FederwerkVoice.onPageCleared = API.onPageCleared;
    window.FederwerkVoice.syncChrome = API.syncChrome;
    window.FederwerkVoice.startRecording = API.startRecording;
    window.FederwerkVoice.stopRecording = API.stopRecording;
    window.FederwerkVoice.toggleRecording = function (o) { return API.startRecording(o); };
    window.FederwerkVoice.discardAudio = API.discardAudio;
    window.FederwerkVoice.exportAudio = API.exportAudio;
    window.FederwerkVoice.insertTranscript = API.insertTranscriptAsTextBox;
    window.FederwerkVoice.transcribe = API.transcribe;
    window.FederwerkVoice.capabilities = API.capabilities;
    window.FederwerkVoice.openReplay = function (page) {
      try { if (window.FederwerkVoiceView) return window.FederwerkVoiceView.open(page || activePage()); }
      catch { /* ignore */ }
      return false;
    };
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})();
