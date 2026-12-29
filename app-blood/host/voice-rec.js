/* Huelle um Blood (src/voice_rec.blood). Schnittstelle wie js/voice-rec.js.
 *
 * Hier bleibt, was nur der Browser kann: Mikrofon, MediaRecorder, Web Speech, Pegel-Abgriff,
 * Blob-Speicher, Seitenobjekte und Whisper (fremde Bibliothek). Ablauf, Meldungen, Saetze,
 * Pegelkurve und Knoepfe entscheidet das Bauteil "voice-rec".
 *
 * Web Speech laeuft je nach Browser auf Servern des Anbieters, Whisper ganz auf dem Geraet. */
(function () {
  'use strict';
  const node = typeof module !== 'undefined' && module.exports;
  const B = node ? require('./bridge.js') : globalThis.FederBlood;
  const Dom = node ? require('./dom.js') : globalThis.FederDom;
  const w = typeof window !== 'undefined' ? window : {};
  const V = w.FederwerkVoice || null;

  const WHISPER_CDN = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.7.6/dist/transformers.min.js';
  const WHISPER_MODELS = [
    { id: 'onnx-community/whisper-tiny', label: 'tiny · ca. 40 MB · schnell' },
    { id: 'onnx-community/whisper-base', label: 'base · ca. 80 MB · genauer' },
  ];
  const LIVE_KEY = 'federwerkVoiceLiveTranscript';

  let rec = null;           // laufende Aufnahme: Objekte des Browsers, der Rest liegt in Blood
  let next = 1;             // laufende Nummer der Aufnahmen
  const packed = new Map(); // Nummer -> fertige Aufnahme, bis der Blob gespeichert ist
  let ui = null;
  const whisper = { mod: null, promise: null, model: null, modelId: '' };

  /* ---------- Hilfen ---------- */
  const quiet = (fn, fallback) => { try { return fn(); } catch { return fallback; } };
  const now = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());
  const raf = (fn) => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(fn) : setTimeout(fn, 16));
  const num = (v) => (typeof v === 'number' && isFinite(v) ? v : 0);
  const f64 = (op, ...v) => new Float64Array(B.callBytes(op, new Uint8Array(Float64Array.from(v).buffer)).buffer)[0];
  const status = (t) => quiet(() => { if (typeof setSaveStatus === 'function') setSaveStatus(t); });
  const samePage = (a, b) => !!a && !!b && (a === b || (!!a.id && a.id === b.id));
  const activePage = () => quiet(() => (typeof w.currentPage === 'function' ? w.currentPage() : null), null);
  const dialog = () => (typeof FederwerkDialog !== 'undefined' && FederwerkDialog && FederwerkDialog.confirm ? FederwerkDialog : null);
  const refreshView = () => quiet(() => w.FederwerkVoiceView?.refreshChrome());
  const rail = () => quiet(() => { if (typeof renderRail === 'function') renderRail(); });
  const book = (page) => ((w.state && w.state.books) || []).flatMap((b) => (b && b.pages) || []).find((p) => samePage(p, page));
  // Undo und Sync ersetzen Seitenobjekte: gespeichert wird auf die Seite, die jetzt im Buch steht.
  const livePage = (page) => book(page) || page;
  const pageAlive = (page) => quiet(() => (w.state && Array.isArray(w.state.books) ? !!book(page) : !!page), !!page);
  function persist() {
    quiet(() => { if (typeof touchBook === 'function') touchBook(); });
    quiet(() => { if (typeof persistSoon === 'function') persistSoon(); });
  }

  /* ---------- Faehigkeiten ---------- */
  const speechCtor = () => w.SpeechRecognition || w.webkitSpeechRecognition || null;
  function capabilities() {
    const md = w.navigator && w.navigator.mediaDevices;
    return {
      mic: !!w.MediaRecorder && !!md && typeof md.getUserMedia === 'function',
      secure: w.isSecureContext !== false,
      stt: speechCtor() ? 'webspeech' : 'none',
      whisper: typeof w.WebAssembly === 'object' && !!w.WebAssembly,
    };
  }
  function pickMime() {
    const MR = w.MediaRecorder;
    if (!MR || typeof MR.isTypeSupported !== 'function') return '';
    return quiet(() => ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'].find((c) => MR.isTypeSupported(c)) || '', '');
  }

  /* ---------- Bauteil ---------- */
  const drive = (msg, data) => {
    if (typeof document === 'undefined') return Promise.resolve();
    if (!ui) ui = Dom.attach(document, 'voice-rec', { audio: !!(V && V.hasAudio(activePage())), now: now() }, handlers);
    return ui.send(msg, Object.assign({ now: now() }, data));
  };
  const mine = (id) => (rec && rec.id === id ? rec : null);
  const stopTracks = (stream) => quiet(() => stream.getTracks().forEach((t) => t.stop()));
  let starting = null; // Seite des juengsten Startwunschs

  const handlers = {
    status,
    'refresh-replay': refreshView,
    confirm: ({ message, title, ok, cancel }) => dialog().confirm(message, { title, okLabel: ok, cancelLabel: cancel }).then((yes) => ({ yes: !!yes }), () => ({ yes: false, failed: true })),
    remember: (v) => { quiet(() => localStorage.setItem(LIVE_KEY, v)); },
    async microphone(listen) {
      const page = starting;
      let stream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      } catch (e) { return { state: 'blocked', name: (e && e.name) || 'Fehler', now: now() }; }
      // Zwei Startwuensche zugleich: nur der erste bekommt das Mikrofon.
      if (rec) { stopTracks(stream); return { state: 'busy' }; }
      const mime = pickMime();
      let mr = quiet(() => new MediaRecorder(stream, mime ? { mimeType: mime } : undefined), null);
      // Manche Browser kennen nur bestimmte Codecs: ohne Option neu versuchen.
      if (!mr) mr = quiet(() => new MediaRecorder(stream), null);
      if (!mr) { stopTracks(stream); return { state: 'unsupported', now: now() }; }
      if (V.hasAudio(page)) quiet(() => V.unstampTake(page, V.takeOf(page).id));
      rec = { id: next++, page, listen, mr, stream, chunks: [], active: true, t0: now(), sr: null, take: V.makeTake({ mime: String(mr.mimeType || mime).split(';')[0] }) };
      return { state: 'ready', take: rec.id, now: rec.t0 };
    },
    record(id) {
      const r = mine(id), tell = (msg) => () => { void drive(msg, { take: id }); };
      r.mr.ondataavailable = (ev) => { if (ev && ev.data && ev.data.size) r.chunks.push(ev.data); };
      r.mr.onerror = tell('broken');
      r.mr.onstop = tell('stopped');
      try { r.mr.start(250); } catch { return { failed: true, now: now() }; }
      if (r.listen) listenTo(r);
      attachMeter(r);
      syncChrome();
      r.chip = setInterval(() => { void drive('tick'); }, 250);
      return { now: now() };
    },
    'hear-again': (id) => { const r = mine(id); quiet(() => { r.speech.start(); r.sr = r.speech; }); },
    // `onstop` ist der regulaere Weg, der Zeitgeber der Notfallgurt fuer Browser, die es schlucken.
    'stop-recorder': (id) => {
      const r = mine(id);
      r.active = false;
      quiet(() => { if (r.mr.state !== 'inactive') r.mr.stop(); });
      setTimeout(() => { if (rec === r) void drive('stopped', { take: id }); }, 900);
    },
    release(id) {
      const r = mine(id);
      rec = null;
      packed.set(id, r);
      clearInterval(r.chip);
      quiet(() => { if (r.mr.state !== 'inactive') r.mr.stop(); });
      if (r.sr) quiet(() => { r.sr.onend = null; r.sr.onresult = null; r.sr.stop(); });
      quiet(() => (typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame(r.raf) : clearTimeout(r.raf)));
      quiet(() => r.ctx && r.ctx.close && r.ctx.close());
      stopTracks(r.stream);
      syncChrome();
    },
    unstamp: (id) => { const r = packed.get(id); packed.delete(id); V.unstampTake(r.page, r.take.id); },
    pack({ take: id, dur, segments, peak, stt }) {
      const r = packed.get(id), t = r.take;
      t.dur = dur;
      t.segments = segments.map((s) => ({ from: s.from, to: s.to, text: s.text, conf: s.conf === null ? undefined : s.conf }));
      r.done = { peak, stt };
      r.blob = new Blob(r.chunks, { type: t.mime || r.chunks[0]?.type || 'audio/webm' });
      const state = !r.blob.size ? 'empty' : !w.GrimoireStore ? 'no-store' : 'ready';
      if (state !== 'ready') packed.delete(id);
      return { state, take: id };
    },
    async store(id) {
      const r = packed.get(id), t = r.take;
      packed.delete(id);
      const ref = await w.GrimoireStore.putBlob(r.blob);
      if (!ref) return { state: 'failed' };
      if (!pageAlive(r.page)) return { state: 'gone' };
      const page = livePage(r.page);
      t.src = ref;
      Object.assign(t, r.done);
      page.audio = t;
      persist();
      rail();
      syncChrome();
      return { state: 'saved', dur: t.dur, sentences: t.segments.length };
    },
  };

  /* ---------- Pegel und Erkennung ---------- */
  function attachMeter(r) {
    const AC = w.AudioContext || w.webkitAudioContext;
    if (!AC) return;
    try {
      const ctx = new AC();
      if (ctx.resume) quiet(() => ctx.resume());
      const an = ctx.createAnalyser();
      an.fftSize = 1024;
      // Nur an den Analyser, nicht an die Ausgaenge: Aufnehmen ohne Rueckkopplung.
      ctx.createMediaStreamSource(r.stream).connect(an);
      r.ctx = ctx;
      const buf = new Uint8Array(an.fftSize);
      const loop = () => {
        if (rec !== r) return;
        r.raf = raf(loop);
        try { an.getByteTimeDomainData(buf); } catch { return; }
        void drive('level', { take: r.id, level: new Float64Array(B.callBytes(720, buf).buffer)[0] });
      };
      r.raf = raf(loop);
    } catch { r.ctx = null; }
  }
  function listenTo(r) {
    const SR = speechCtor();
    const sr = SR && quiet(() => new SR(), null);
    if (!sr) return;
    const lang = r.take.lang || (typeof navigator !== 'undefined' && navigator.language) || 'de-DE';
    quiet(() => Object.assign(sr, { lang, continuous: true, interimResults: true, maxAlternatives: 1 }));
    sr.onresult = (ev) => {
      if (rec !== r) return;
      const results = [];
      quiet(() => {
        for (let i = ev.resultIndex; i < ev.results.length; i++) {
          const x = ev.results[i], alt = x && x[0];
          if (alt && alt.transcript) results.push({ text: String(alt.transcript), final: !!x.isFinal, conf: typeof alt.confidence === 'number' ? alt.confidence : null });
        }
      });
      r.take.lang = lang;
      void drive('heard', { take: r.id, results });
    };
    sr.onerror = (ev) => { void drive('hearing-failed', { take: r.id, code: String((ev && ev.error) || 'fehler') }); };
    sr.onend = () => { r.sr = null; void drive('hearing-ended', { take: r.id }); };
    r.speech = sr;
    quiet(() => { sr.start(); r.sr = sr; });
  }

  /* ---------- Schnittstelle: Aufnahme ---------- */
  async function startRecording(opts) {
    if (isRecording()) return stopRecording();
    const caps = capabilities(), page = (opts && opts.page) || activePage(), before = rec;
    starting = page;
    await drive('start', {
      mic: caps.mic, secure: caps.secure, page: !!page, readonly: typeof liveReadonly === 'function' && !!liveReadonly(),
      replaces: !!(V && V.hasAudio(page)), dialog: !!dialog(), speech: !!speechCtor(), consent: quiet(() => localStorage.getItem(LIVE_KEY), 'no') || '',
    });
    return !!rec && rec !== before;
  }
  async function stopRecording() {
    if (!rec) return false;
    await drive('stop');
    return true;
  }
  function cancelRecording() {
    if (!rec) return false;
    void drive('cancel');
    return true;
  }
  const isRecording = () => !!(rec && rec.active);
  // Eine Aufnahme gehoert genau einer Seite.
  function onPageChange() { if (isRecording() && !samePage(activePage(), rec.page)) void drive('stop'); }
  function onPageCleared(page) {
    if (rec && samePage(rec.page, page)) cancelRecording();
    if (page) delete page.audio;
  }
  function noteStroke(page, stroke) {
    if (!isRecording() || !page || !stroke || !V || !samePage(page, rec.page)) return;
    V.stamp(stroke, rec.take.id, Math.round(Math.max(0, now() - rec.t0)));
    rec.take.marks = (rec.take.marks || 0) + 1;
  }
  function syncChrome() { void drive('page', { audio: !!(V && V.hasAudio(activePage())) }); }

  /* ---------- Schnittstelle: fertige Aufnahme ---------- */
  function refineDuration(page, ms) {
    const take = page && V && V.takeOf(page);
    if (!take) return;
    const dur = f64(721, num(take.dur), Number(ms));
    if (Number.isNaN(dur)) return;
    take.dur = dur;
    persist();
  }
  function discardAudio(page) {
    const p = page || activePage();
    if (!p || !V || !V.hasAudio(p)) return false;
    V.unstampTake(p, V.takeOf(p).id);
    delete p.audio;
    persist();
    rail();
    syncChrome();
    refreshView();
    return true;
  }
  function exportAudio(page) {
    const p = page || activePage(), store = w.GrimoireStore;
    if (!p || !V || !V.hasAudio(p) || !store) return false;
    const take = V.takeOf(p);
    store.dataUrl(take.src).then((du) => {
      if (!du) { status('🎙 Audio nicht lesbar'); return; }
      try {
        const bytes = Uint8Array.from(atob(du.slice(du.indexOf(',') + 1)), (c) => c.charCodeAt(0));
        const url = URL.createObjectURL(new Blob([bytes], { type: take.mime || 'audio/webm' }));
        const a = document.createElement('a');
        a.href = url;
        a.download = 'federwerk-stimme-' + (p.id || 'seite') + (take.mime && /mp4/.test(take.mime) ? '.m4a' : '.webm');
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 4000);
      } catch { status('🎙 Export fehlgeschlagen'); }
    }).catch(() => status('🎙 Audio nicht lesbar'));
    return true;
  }
  const uid = () => quiet(() => (typeof w.uid === 'function' ? w.uid() : ''), '') || 'v' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  function insertTranscriptAsTextBox(page) {
    const p = page || activePage(), take = p && V && V.takeOf(p);
    if (!take || !take.segments || !take.segments.length) return false;
    if (!Array.isArray(p.texts)) p.texts = [];
    const lines = take.segments.map((s) => ({ from: num(s.from), text: String(s.text == null ? '' : s.text).toWellFormed() }));
    p.texts.push({ id: uid(), x: 0.06, y: 0.06, html: B.callText(722, JSON.stringify(lines)), updatedAt: Date.now() });
    persist();
    quiet(() => { if (typeof renderTextLayer === 'function') renderTextLayer(); });
    status('📝 Transkript als Textbox');
    return true;
  }

  /* ---------- Whisper (fremde Bibliothek, erst auf Klick) ----------
   * Ohne import() im Quelltext: build-dist minifiziert mit --target=es2020 und wuerde es
   * umschreiben. Ein Modul-Script ist dafuer nur eine Zeichenkette. */
  function loadWhisper(onProgress) {
    if (whisper.mod) return Promise.resolve(whisper.mod);
    if (whisper.promise) return whisper.promise;
    whisper.promise = new Promise((resolve, reject) => {
      if (typeof document === 'undefined') { reject(new Error('kein Dokument')); return; }
      let timer = 0;
      const onReady = () => {
        clearTimeout(timer);
        if (w.__federwerkWhisper) resolve(w.__federwerkWhisper); else reject(new Error('Modul lieferte keine API'));
      };
      w.addEventListener('federwerk-whisper-ready', onReady, { once: true });
      timer = setTimeout(() => {
        w.removeEventListener('federwerk-whisper-ready', onReady);
        reject(new Error('Laden dauerte zu lange (offline?)'));
      }, 60000);
      const s = document.createElement('script');
      s.type = 'module';
      s.textContent = 'import * as T from ' + JSON.stringify(WHISPER_CDN) + ';'
        + 'T.env = T.env || {}; T.env.allowLocalModels = false;'
        + 'window.__federwerkWhisper = T;'
        + 'window.dispatchEvent(new CustomEvent("federwerk-whisper-ready"));';
      s.onerror = () => reject(new Error('Modul nicht ladbar (offline?)'));
      document.head.appendChild(s);
    }).then((m) => { whisper.mod = m; return m; }).catch((e) => { whisper.promise = null; throw e; });
    if (typeof onProgress === 'function') onProgress('lade Modul …');
    return whisper.promise;
  }
  const whisperModels = () => WHISPER_MODELS.slice();
  // Whisper erwartet Mono mit 16 kHz, keine WebM-/MP4-Datei.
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
    const p = page || activePage(), o = opts || {}, say = (t) => { if (o.onProgress) o.onProgress(t); };
    if (!p || !V) throw new Error('keine Seite');
    const take = V.takeOf(p), store = w.GrimoireStore;
    if (!take || !take.src) throw new Error('keine Aufnahme');
    if (!store) throw new Error('Speicher nicht bereit');
    status('🎙 Transkript …');
    const du = await store.dataUrl(take.src);
    const parts = du && store._internals && store._internals.dataUrlToBytes ? store._internals.dataUrlToBytes(du) : null;
    if (!parts || !parts.bytes || !parts.bytes.length) throw new Error('Audio nicht lesbar');
    say('lade Modell …');
    const T = await loadWhisper(o.onProgress), modelId = o.modelId || WHISPER_MODELS[0].id;
    if (!whisper.model || whisper.modelId !== modelId) {
      const gpu = !!(typeof navigator !== 'undefined' && navigator.gpu);
      whisper.model = await T.pipeline('automatic-speech-recognition', modelId, {
        device: gpu ? 'webgpu' : 'wasm', dtype: gpu ? 'fp32' : 'q8',
        progress_callback: (info) => { if (info && info.status) say(info.status + (info.file ? ' · ' + info.file : '')); },
      });
      whisper.modelId = modelId;
    }
    say('erkenne …');
    const how = { return_timestamps: true, chunk_length_s: 30, stride_length_s: 5 };
    if (take.lang) how.language = String(take.lang).slice(0, 2);
    const out = await whisper.model(await decodeForWhisper(parts.bytes), how);
    let list = [];
    if (out && Array.isArray(out.chunks)) {
      list = out.chunks.map((c) => {
        const ts = (c && c.timestamp) || [0, null];
        return { from: num(ts[0]) * 1000, to: num(ts[1]) * 1000, text: String((c && c.text) || '') };
      });
    } else if (out && out.text) list = [{ from: 0, to: num(take.dur), text: String(out.text) }];
    take.segments = V.normalizeSegments(list, num(take.dur));
    take.stt = 'whisper';
    persist();
    refreshView();
    status('🎙 Transkript fertig · ' + take.segments.length + ' Segmente');
    return take.segments;
  }

  /* ---------- Export ---------- */
  const API = {
    version: 1, capabilities, decodeForWhisper, pickMime, isRecording, startRecording, stopRecording, cancelRecording, noteStroke,
    onPageChange, onPageCleared, syncChrome, discardAudio, exportAudio, insertTranscriptAsTextBox, refineDuration, transcribe,
    whisperModels, whisperCdn: () => WHISPER_CDN,
  };
  if (typeof window !== 'undefined') {
    window.FederwerkVoiceRec = API;
    Object.assign(window.FederwerkVoice || (window.FederwerkVoice = {}), {
      rec: API, noteStroke, onPageChange, onPageCleared, syncChrome, startRecording, stopRecording,
      toggleRecording: (o) => startRecording(o), discardAudio, exportAudio, insertTranscript: insertTranscriptAsTextBox, transcribe, capabilities,
      openReplay: (page) => quiet(() => (w.FederwerkVoiceView ? w.FederwerkVoiceView.open(page || activePage()) : false), false),
    });
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})();
