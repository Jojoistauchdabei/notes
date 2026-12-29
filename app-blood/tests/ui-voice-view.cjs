/* Zufallsvergleich des Replays im echten Browser, samt Bildpunkten beider Zeichenflaechen. */
const F = require('./firefox.cjs'), { r, pick } = F;
const body = '<style>.voice-stage{width:300px;height:260px}canvas{display:block}.voice-peaks{width:240px;height:34px}</style>' + F.cut(F.html(), 'id="voiceOverlay"').replace(/ on\w+="[^"]*"/g, '');
const setup = (round) => {
  window.log = [];
  const line = (x, y, n) => Array.from({ length: n }, (_, i) => ({ x: x + i * 9, y: y + (i % 5) * 20 }));
  const rnd = (n) => Math.floor(Math.random() * n);
  for (let i = 0; i < round * 7; i++) Math.random();
  const page = (id, stt) => ({
    id, images: rnd(2) ? [{ src: 'bild', x: 0.1, y: 0.2, w: 0.3 }, null] : null, bg: rnd(3) ? null : 'hg', texts: rnd(2) ? [{ html: '<b>Text &amp; so</b><br>\nzwei', x: 0.5, y: 0.5 }] : [],
    strokes: Array.from({ length: rnd(9) }, (_, i) => ({ rec: rnd(4) ? id : 'x', recT: rnd(9000), color: pickColor(i), size: 1 + rnd(9), tool: rnd(3) ? 'pen' : 'marker', points: line(rnd(700), rnd(1200), 1 + rnd(20)) })),
    audio: { id, src: rnd(6) ? 'blob:' + id : null, dur: rnd(4) ? rnd(9000) : 0, mime: rnd(2) ? 'audio/webm' : '', stt, peak: rnd(3) ? Array.from({ length: 1 + rnd(96) }, Math.random) : [], segments: Array.from({ length: rnd(5) }, (_, i) => ({ from: i * 1500 + rnd(500), to: 0, text: 'Satz <i>' + i })) },
  });
  const pickColor = (i) => ['#f00', '#0a0', '#00f'][i % 3];
  window.pages = [page('a', 'webspeech'), page('b', 'whisper'), page('c', null), { id: 'd' }];
  window.state = { books: [{ paper: 'x', pages }] };
  window.at = 0; window.currentPage = () => pages[at];
  window.pageDimsOf = (p) => (p.id === 'b' ? { w: 1414, h: 1000 } : p.id === 'c' ? { w: 0, h: 5 } : { w: 1000, h: 1414 });
  window.FederwerkPaper = { bgFor: () => '#eef' };
  window.setSaveStatus = (t) => log.push(t);
  // Zaehlt laufende Bilder, damit jeder Schritt auf sie warten kann.
  window.loading = 0;
  window.Image = class extends Image { constructor() { super(); this.decoding = 'sync'; this.addEventListener('load', () => { loading--; }); } set src(v) { loading++; super.src = v; } get src() { return super.src; } };
  const c = document.createElement('canvas'); c.width = 8; c.height = 4; c.getContext('2d').fillRect(0, 0, 5, 4);
  const png = c.toDataURL(), subs = [];
  window.ready = false; window.wake = () => { ready = true; subs.forEach((f) => f()); };
  window.GrimoireStore = { url: (x) => (ready && x ? 'http://ton.invalid/' + x : null), subscribe: (f) => subs.push(f), dataUrl: async () => png };
  window.FederwerkDialog = { confirm: async (m, o) => { log.push(m + JSON.stringify(o)); return world.confirm; } };
  const a = document.getElementById('voiceAudio'), au = (window.au = { t: 0, on: false, rate: 1, dur: NaN, src: '' });
  Object.defineProperties(a, { currentTime: { get: () => au.t, set: (t) => { log.push('pos ' + t.toFixed(3)); au.t = t; } }, playbackRate: { set: (v) => { log.push('tempo ' + v); au.rate = v; } }, duration: { get: () => au.dur }, src: { get: () => au.src, set: (v) => { log.push('src ' + v); au.src = v; } } });
  a.load = () => {}; a.pause = () => { au.on = false; log.push('pause'); };
  a.play = () => { log.push('play'); au.on = true; return world.blocked ? Promise.reject(new Error('nein')) : Promise.resolve(); };
  a.removeAttribute = (k) => { if (k === 'src') { au.src = ''; au.t = 0; } };
  Element.prototype.scrollIntoView = function (o) { log.push('zeigen ' + this.dataset.i + JSON.stringify(o)); };
  window.tick = (ms) => { for (; ms > 0; ms -= 50) { advance(50); if (au.on) au.t += 0.05 * au.rate; } };
};
const steps = () => Array.from({ length: 45 }, () => ({
  op: pick(['open', 'open', 'open', 'openAt', 'toggle', 'toggle', 'play', 'time', 'time', 'time', 'time', 'seek', 'close', 'voiceStartBtn', 'voiceBackBtn', 'voiceFwdBtn', 'voicePlayBtn', 'voiceCloseBtn', 'voiceRecAgainBtn', 'voiceTrashBtn', 'voiceSaveBtn', 'voiceBoxBtn', 'voiceWhisperBtn', 'range', 'peaks', 'canvas', 'canvas', 'line', 'line', 'rate', 'meta', 'ended', 'error', 'timeupdate', 'key', 'key', 'key', 'refresh', 'resize', 'wake', 'paint', 'backdrop', 'typing']),
  n: r(4), ms: pick([50, 250, 1000, 4000]), at: pick([r(9000), -50, 30, 1e6, 0]), x: r(240), y: r(260), key: pick([' ', 'Escape', 'ArrowLeft', 'ArrowRight', 'Home', 'x']), shift: r(2) === 0, dur: pick([NaN, r(9), 0, Infinity]) || 0,
  world: { confirm: r(2) === 0, blocked: r(4) === 0, noSpeech: r(3) === 0, whisper: r(3) },
}));
const act = async (s) => {
  const V = FederwerkVoice, R = FederwerkVoiceView, $ = (id) => document.getElementById(id);
  window.world = s.world; log.length = 0;
  if (!V.capabilities) Object.assign(V, {
    capabilities: () => ({ stt: world.noSpeech ? 'none' : 'webspeech' }), refineDuration: (p, ms) => { log.push('dauer ' + (p && p.id) + ms); if (p && p.audio) p.audio.dur = ms; },
    startRecording: (o) => log.push('neu ' + o.page?.id), discardAudio: (p) => { log.push('weg ' + p.id); delete p.audio; }, exportAudio: (p) => log.push('export ' + p?.id), insertTranscript: (p) => log.push('box ' + p?.id),
    rec: { whisperModels: () => [{ id: 'm1', label: 'Eins' }, { id: 'm2', label: 'Zwei' }] },
    transcribe: async (p, o) => { log.push('whisper ' + p?.id + o.modelId); o.onProgress('lade'); await null; if (!world.whisper || !p?.audio) throw new Error('kaputt'); p.audio.segments = Array.from({ length: world.whisper }, (_, i) => ({ from: i * 900, to: 0, text: 'neu ' + i })); p.audio.stt = 'whisper'; },
  }), window.FederwerkVoiceRec = V.rec;
  const fire = (el, type, o) => el.dispatchEvent(new (type === 'click' ? MouseEvent : Event)(type, Object.assign({ bubbles: true, cancelable: true }, o)));
  let out;
  if (s.op === 'open') out = V.openReplay();
  else if (s.op === 'openAt') { window.at = s.n; out = V.openReplay(); }
  else if (s.op === 'toggle') R.toggle();
  else if (s.op === 'play') R.play();
  else if (s.op === 'time') tick(s.ms);
  else if (s.op === 'seek') R.seek(s.at);
  else if (s.op === 'close') R.close();
  else if (s.op.startsWith('voice')) { if (R.isOpen()) fire($(s.op), 'click'); }
  else if (s.op === 'range') { $('voiceRange').value = String(s.at); fire($('voiceRange'), s.shift ? 'input' : 'change'); }
  else if (s.op === 'peaks' || s.op === 'canvas') { const c = $(s.op === 'peaks' ? 'voicePeaks' : 'voiceCanvas'), b = c.getBoundingClientRect(); fire(c, 'click', { clientX: b.left + s.x, clientY: b.top + s.y }); }
  else if (s.op === 'line') { const b = document.querySelectorAll('.voice-seg'); if (R.isOpen() && b[s.n]) fire(b[s.n], 'click'); }
  else if (s.op === 'rate') { $('voiceRate').selectedIndex = s.n; fire($('voiceRate'), 'change'); }
  else if (s.op === 'meta') { au.dur = s.dur; fire($('voiceAudio'), 'loadedmetadata'); }
  else if (s.op === 'ended') { au.on = false; fire($('voiceAudio'), 'ended'); }
  else if (s.op === 'error') { if (R.isOpen()) fire($('voiceAudio'), 'error'); }
  else if (s.op === 'timeupdate') fire($('voiceAudio'), 'timeupdate');
  else if (s.op === 'key') { const e = new KeyboardEvent('keydown', { key: s.key, shiftKey: s.shift, cancelable: true }); document.dispatchEvent(e); out = e.defaultPrevented; }
  else if (s.op === 'typing') { (s.shift ? $('voiceRange') : $('voicePlayBtn')).focus(); }
  else if (s.op === 'refresh') R.refreshChrome();
  else if (s.op === 'resize') { $('voiceStageBox').style.width = 200 + s.x + 'px'; window.dispatchEvent(new Event('resize')); }
  else if (s.op === 'wake') wake();
  else if (s.op === 'paint') { if (R.isOpen()) R.paint(s.at); }
  else if (s.op === 'backdrop') fire($('voiceOverlay'), 'click');
  await settle();
  while (loading) await settle();
  await settle();
  // Beim Oeffnen malt die Vorlage zweimal und rollt dabei doppelt.
  if (s.op.startsWith('open')) log.splice(0, log.length, ...log.filter((x) => !x.startsWith('zeigen')));
  // Meldet sich der Speicher, laedt die Vorlage erst den Ton frueher geoeffneter Seiten.
  if (s.op === 'wake') log.splice(0, log.length, au.src);
  // Ohne die angeschnittene unterste Zeile: sie summiert sich mit jedem Malvorgang auf.
  const st = R.state, hash = (c) => { const d = c.getContext('2d').getImageData(0, 0, c.width, Math.max(1, c.height - (c.height > 40 ? 4 : 0))).data; let h = 5381; for (const v of d) h = (h * 33 + v) >>> 0; return c.width + 'x' + c.height + ':' + h; };
  return JSON.stringify([out, R.isOpen(), log, st.playing, st.silent, Math.round(st.t), pages.map((p) => p.audio?.dur), document.activeElement?.id]) + (R.isOpen() ? hash($('voiceCanvas')) + ' ' + hash($('voicePeaks')) + snapshot(['#voiceMeta', '#voiceSttNote', '#voiceSegs', '.voice-bar', '#voiceWhisperModel']) : '');
};
module.exports = F.compare({ expect: ['Stummbetrieb', 'zeigen', 'dauer', 'whisper', 'Whisper nicht', '⏸ Pause', 'pos ', 'weg '], name: 'voice-view', body, setup, steps, act: act.toString(), rounds: Number(process.env.ROUNDS) || 60, original: ['voice', 'voice-view'], blood: ['voice', 'voice-view'] });
