/* Zufallsvergleich der Aufnahme im echten Browser: gleiche Bedienung, gleiche Antworten von
 * Mikrofon, Recorder, Erkennung und Speicher -> gleiche Seiten, Meldungen, Knoepfe. */
const F = require('./firefox.cjs'), { r, pick } = F;
const html = F.html(), body = ['id="voiceRecBtn"', 'id="voiceReplayBtn"', 'id="voiceChip"'].map((s) => F.cut(html, s)).join('').replace(/ on\w+="[^"]*"/g, '');
const setup = () => {
  window.log = []; window.world = {};
  window.setSaveStatus = (t) => log.push('status ' + t);
  window.touchBook = () => log.push('touch'); window.persistSoon = () => log.push('persist'); window.renderRail = () => log.push('rail'); window.renderTextLayer = () => log.push('texts');
  window.liveReadonly = () => world.readonly;
  window.FederwerkDialog = { confirm: async (m, o) => { log.push('confirm ' + m + JSON.stringify(o)); if (world.confirm === 'throws') throw new Error('zu'); return world.confirm; } };
  const stroke = (rec, recT) => ({ id: 's', rec, recT, points: [{ x: 1, y: 2 }] });
  window.state = { books: [null, { pages: [{ id: 'a', strokes: [] }, { id: 'b', strokes: [stroke('alt', 5)], audio: { id: 'alt', src: 'blob:alt', dur: 3000, segments: [{ from: 0, to: 5, text: 'x' }] } }, { id: 'c' }] }] };
  window.at = 0; window.currentPage = () => state.books[1].pages[at] || null;
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async (o) => { log.push('mic ' + JSON.stringify(o)); if (world.mic) throw Object.assign(new Error('x'), { name: world.mic }); return { getTracks: () => [{ stop: () => log.push('track aus') }] }; } } });
  window.MediaRecorder = class {
    static isTypeSupported(t) { return t.includes(world.mime || '-'); }
    constructor(s, o) { if (world.recorder === 'nie' || (world.recorder === 'ohne' && o)) throw new Error('codec'); this.mimeType = o ? o.mimeType : 'audio/x;y=1'; this.state = 'inactive'; window.mr = this;
      window.sr = null; } // die Vorlage schriebe Saetze einer alten Erkennung der neuen Aufnahme zu
    start(ms) { log.push('start ' + ms); if (world.recorder === 'start') throw new Error('start'); this.state = 'recording'; }
    stop() { log.push('stop ' + this.state); this.state = 'inactive'; if (!world.silent) (window.after ||= []).push(() => { this.ondataavailable({ data: new Blob(world.empty ? [] : ['ton']) }); this.onstop(); }); }
  };
  const SR = class { constructor() { window.sr = this; } start() { log.push('hoeren ' + this.lang + this.continuous); if (world.deaf) throw new Error('taub'); } stop() { log.push('still'); } };
  Object.defineProperty(window, 'SpeechRecognition', { configurable: true, get: () => (world.noSpeech ? undefined : SR) });
  window.AudioContext = class { createMediaStreamSource() { return { connect() {} }; } createAnalyser() { return { getByteTimeDomainData(b) { for (let i = 0; i < b.length; i++) b[i] = 128 + Math.round(world.loud * Math.sin(i)); } }; } resume() {} close() { log.push('zu'); } };
  window.GrimoireStore = { putBlob: async (b) => { log.push('put ' + b.size + b.type); if (world.store === 'throws') throw new Error('voll'); return world.store === 'null' ? null : 'blob:neu'; }, dataUrl: async (s) => (world.store === 'null' ? null : 'data:audio/webm;base64,QUJD'), _internals: { dataUrlToBytes: () => ({ bytes: new Uint8Array([1, 2]) }) } };
  window.FederwerkVoiceView = { refreshChrome: () => log.push('view'), open: (p) => { log.push('open ' + (p && p.id)); return true; } };
  window.OfflineAudioContext = class { async decodeAudioData() { return { length: 2, numberOfChannels: 2, getChannelData: (c) => Float32Array.of(c, 1) }; } };
  const append = document.head.appendChild.bind(document.head);
  document.head.appendChild = (s) => {
    if (s.type !== 'module') return append(s);
    log.push('modul ' + s.textContent);
    window.__federwerkWhisper = { pipeline: async (...a) => { a[2].progress_callback({ status: 'lade', file: 'x' }); delete a[2].progress_callback; log.push('pipeline ' + JSON.stringify(a)); return async (m, o) => { log.push([...m] + JSON.stringify(o)); return world.whisper; }; } };
    dispatchEvent(new CustomEvent('federwerk-whisper-ready'));
  };
  const click = HTMLAnchorElement.prototype.click; void click;
  HTMLAnchorElement.prototype.click = function () { log.push('download ' + this.download); };
};
const say = () => pick(['Hallo Welt', ' Grüße 😀 ', '', '  ', 'Hallo Welt', '<b>&"\'']);
const words = () => Array.from({ length: r(3) + 1 }, () => ({ text: say(), final: r(2) === 0, conf: pick([0.5, null, 1, 'x']) }));
const steps = () => Array.from({ length: 60 }, () => ({
  world: { readonly: r(25) === 0, confirm: pick([true, true, true, false, 'throws']), mic: r(12) ? '' : pick(['NotAllowedError', 'x']), mime: pick(['webm', 'mp4', 'opus', '']), recorder: r(6) ? '' : pick(['nie', 'ohne', 'start']), silent: r(8) === 0, empty: r(12) === 0, noSpeech: r(9) === 0, deaf: r(12) === 0, loud: r(120), store: r(8) ? '' : pick(['null', 'throws']), whisper: pick([{ chunks: [{ text: ' a ', timestamp: [0, 1.5] }, { text: 'b', timestamp: [1.5, null] }, null, { text: 'c' }] }, { text: ' ganz ' }, { text: '' }, null]) },
  op: pick(['start', 'start', 'start', 'startB', 'stop', 'stop', 'cancel', 'heard', 'heard', 'heard', 'srerror', 'srend', 'time', 'time', 'time', 'page', 'page', 'stroke', 'stroke', 'cleared', 'discard', 'insert', 'transcribe', 'export', 'refine', 'chrome', 'broken', 'replaced', 'gone', 'consent', 'replay']),
  n: r(3), ms: pick([10, 60, 300, 700, 2500]), code: pick(['no-speech', 'aborted', 'network', '']), words: words(), ref: pick([100, 600, 3200, 9000.6, null]),
}));
const act = async (s) => {
  window.world = s.world; log.length = 0;
  const V = FederwerkVoice, pages = state.books[1].pages;
  let out;
  // Start waehrend des Abschliessens verliert im Original die alte Aufnahme: vorher fertig werden lassen.
  if (s.op.startsWith('start') && !V.rec.isRecording()) advance(1000);
  if (s.op === 'start') out = V.toggleRecording();
  else if (s.op === 'startB') out = V.startRecording({ page: pages[s.n] });
  else if (s.op === 'stop') out = V.stopRecording();
  else if (s.op === 'cancel') out = V.rec.cancelRecording();
  else if (s.op === 'heard') { const list = s.words.map((x) => Object.assign([{ transcript: x.text, confidence: x.conf === null ? undefined : x.conf }], { isFinal: x.final })); window.sr?.onresult?.({ resultIndex: 0, results: list }); }
  else if (s.op === 'srerror') window.sr?.onerror?.({ error: s.code });
  else if (s.op === 'srend') window.sr?.onend?.();
  else if (s.op === 'time') advance(s.ms);
  else if (s.op === 'page') { window.at = s.n; V.onPageChange(); V.syncChrome(); }
  else if (s.op === 'stroke') { const x = { id: 'n' }; V.noteStroke(pages[s.n], x); (pages[s.n]?.strokes || []).push(x); }
  else if (s.op === 'cleared') V.onPageCleared(pages[s.n]);
  else if (s.op === 'discard') out = V.discardAudio();
  else if (s.op === 'insert') out = V.insertTranscript();
  else if (s.op === 'transcribe') out = V.transcribe(null, { onProgress: (t) => log.push('… ' + t) }).catch((e) => 'Fehler ' + e.message);
  else if (s.op === 'export') out = V.exportAudio();
  else if (s.op === 'refine') V.rec.refineDuration(pages[s.n], s.ref);
  else if (s.op === 'chrome') V.syncChrome();
  else if (s.op === 'broken') { if (V.rec.isRecording()) mr.onerror(); }
  else if (s.op === 'replaced') { if (pages[s.n]) pages[s.n] = structuredClone(pages[s.n]); }
  else if (s.op === 'gone') pages[s.n] = { id: pages[s.n]?.id + 'x', strokes: [] };
  else if (s.op === 'consent') localStorage.removeItem('federwerkVoiceLiveTranscript');
  else if (s.op === 'replay') out = V.openReplay();
  out = await out;
  await settle();
  for (const f of (window.after || []).splice(0)) f();
  await settle();
  return JSON.stringify([out, V.rec.isRecording(), log, localStorage.getItem('federwerkVoiceLiveTranscript'), state.books[1].pages]) + '\n' + snapshot(['#voiceRecBtn', '#voiceReplayBtn', '#voiceChip']);
};
module.exports = F.compare({ expect: ['💾 gespeichert', 'verworfen', 'Satz', 'hoeren', 'Transkript fertig', 'blockiert', 'Erkennung', 'Seite weg', 'confirm Es ist'], name: 'voice-rec', body, setup, steps, act, rounds: Number(process.env.ROUNDS) || 60, original: ['voice', 'voice-rec'], blood: ['voice', 'voice-rec'] });
