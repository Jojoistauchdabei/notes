/* Lokale, deterministische Strichbibliothek. Huelle um Blood (src/smartink.blood),
 * Schnittstelle wie js/smart-ink-core.js. Hier bleiben Formpruefungen an Objekten, Unicode-
 * Zerlegung (Engine-Tabellen) und Fehlertexte; Grenzwerte, Normalisierung und Satz rechnet Blood. */
(function (root) {
  'use strict';
  const B = typeof module !== 'undefined' && module.exports ? require('./bridge.js') : globalThis.FederBlood;

  const CHARS = Array.from('abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZäöüÄÖÜß0123456789.,!?;:\'"()[]{}+-=*/%<>≤≥≠≈×÷±√π∑∞_#@&€$');
  const LESSON = 'Mia zählt zwölf süße Äpfel: 7 + 5 = 12.';
  const STEPS = Object.freeze(LESSON.match(/\p{L}+|[^\s]/gu));
  const MAX_TEXT = 5000, MAX_POINTS = 50000, MAX_SAMPLES = 8, MAX_PROFILE_BYTES = 4 * 1024 * 1024;

  const MALFORMED = 13, BAD_STROKE = 14, BAD_POINT = 15, BAD_GLYPH = 16, BAD_WORD = 17;
  // Reihenfolge = Fehlernummern aus src/smartink.blood, ab 14 Formfehler der Huelle.
  const ERRORS = ['', 'Eine Schreibprobe enthält keine Striche.', 'Zu viele Striche in einer Schreibprobe.',
    'Ungültiger Wert: x', 'Ungültiger Wert: y', 'Ungültiger Wert: Druck', 'Die Schreibprobe ist zu lang.',
    'Ungültiger Wert: Breite', 'Das Handschriftprofil überschreitet die Speichergrenzen.',
    'Ungültiger Wert: x-Höhe', 'Ungültiger Wert: Grundlinie', '',
    'Der Text erzeugt zu viele Striche. Kürze den Text.', 'Die Schreibprobe ist beschädigt.',
    'Ungültiger Strich in der Schreibprobe.', 'Ungültiger Punkt in der Schreibprobe.',
    'Ungültiger Buchstabeneintrag im Profil.', 'Ungültiger Worteintrag im Profil.'];
  function fail(message) { throw new Error(message); }
  function finite(value, min, max, label) {
    const n = Number(value);
    if (!Number.isFinite(n) || n < min || n > max) fail('Ungültiger Wert: ' + label);
    return n;
  }
  const has = Object.hasOwn;

  /* Wachsender Float64-Puffer. */
  function writer() {
    let b = new Float64Array(1024), n = 0;
    const room = (k) => { if (n + k > b.length) { const more = new Float64Array((n + k) * 2); more.set(b); b = more; } };
    return {
      put(...v) { room(v.length); for (const x of v) b[n++] = x; },
      // Punkte x, y, p; false = ab hier ist einer kein Objekt.
      points(pts) {
        room(pts.length * 3);
        for (const p of pts) {
          if (!p || typeof p !== 'object') return false;
          b[n++] = p.x; b[n++] = p.y; b[n++] = p.p;
        }
        return true;
      },
      set(at, v) { b[at] = v; },
      get length() { return n; },
      bytes: () => new Uint8Array(b.buffer, 0, n * 8),
    };
  }
  const call = (op, w) => new Float64Array(B.callBytes(op, w.bytes()).buffer);

  /* Datenstrom fuer Blood: Formfehler reisen als [9, Nummer] mit, damit wie bisher der
   * erste Fehler in Lesereihenfolge gemeldet wird. false = Strom endet hier. */
  function writeSample(w, sample) {
    if (!sample || typeof sample !== 'object' || !Array.isArray(sample.strokes)) { w.put(1, 0); return false; }
    w.put(1, sample.strokes.length);
    if (!sample.strokes.length || sample.strokes.length > 64) return false;
    for (const stroke of sample.strokes) {
      if (!stroke || !Array.isArray(stroke.points) || !stroke.points.length) { w.put(9, BAD_STROKE); return false; }
      w.put(2, 0);
      const from = w.length, whole = w.points(stroke.points);
      w.set(from - 1, (w.length - from) / 3);
      if (!whole) { w.put(9, BAD_POINT); return false; }
    }
    w.put(3, sample.advance);
    return true;
  }
  function check(op, w) { const code = call(op, w)[0]; if (code) fail(ERRORS[code] || ERRORS[MALFORMED]); }
  function validateSample(sample) {
    const w = writer();
    writeSample(w, sample);
    check(220, w);
    return sample;
  }
  function validateProfile(profile) {
    if (!profile || profile.version !== 1 || typeof profile.id !== 'string' || !profile.id || profile.id.length > 100)
      fail('Das Handschriftprofil hat ein ungültiges Format.');
    if (typeof profile.name !== 'string' || !profile.name.trim() || profile.name.length > 60)
      fail('Der Profilname ist ungültig.');
    const isMap = (v) => v && typeof v === 'object' && !Array.isArray(v);
    if (!isMap(profile.glyphs) || !isMap(profile.words)) fail('Die Zeichenbibliothek des Profils ist ungültig.');
    const w = writer();
    const group = (entries, valid, error) => entries.every(([key, samples]) => {
      if (valid(key) && Array.isArray(samples) && samples.length <= MAX_SAMPLES) return samples.every((s) => writeSample(w, s));
      w.put(9, error);
      return false;
    });
    group(Object.entries(profile.glyphs), (c) => CHARS.includes(c), BAD_GLYPH)
      && group(Object.entries(profile.words), (s) => s && s.length <= 40, BAD_WORD);
    check(221, w);
    return profile;
  }

  function normalizeCapture(strokes, baseline, xHeight) {
    if (!Array.isArray(strokes) || !strokes.length) fail('Zeichne zuerst eine Schreibprobe.');
    if (strokes.length > 64) fail('Zu viele Striche. Lösche die Probe und zeichne sie kompakter.');
    const count = strokes.reduce((n, s) => n + (s.points || []).length, 0);
    if (!count || count > 5000) fail('Die Schreibprobe ist leer oder zu lang.');
    const w = writer();
    w.put(xHeight, baseline);
    for (const s of strokes) for (const p of s.points || []) w.put(p.x, p.y, p.p);
    const out = call(222, w);
    if (out[0]) fail(ERRORS[out[0]]);
    let at = 2;
    const normalized = strokes.map((s) => ({ points: s.points.map(() => ({ x: out[at++], y: out[at++], p: out[at++] })) }));
    const first = normalized[0].points[0], last = normalized[normalized.length - 1].points.at(-1);
    return {
      strokes: normalized, advance: out[1],
      // Ältere App-Versionen lehnen Proben ohne entry/exit ab.
      entry: { x: first.x, y: first.y }, exit: { x: last.x, y: last.y },
    };
  }

  function coverage(profile) {
    const learned = CHARS.filter((char) => profile.glyphs[char]?.length).length;
    const variants = Object.values(profile.glyphs).reduce((n, entries) => n + entries.length, 0);
    return { learned, total: CHARS.length, percent: Math.round(learned / CHARS.length * 100), variants };
  }

  function generate(profile, text, options) {
    validateProfile(profile);
    const input = String(text == null ? '' : text).normalize('NFC').replace(/\r\n?/g, '\n');
    if (!input.trim()) fail('Bitte gib Text für die Vorschau ein.');
    if (input.length > MAX_TEXT) fail('Der Text darf höchstens ' + MAX_TEXT + ' Zeichen umfassen.');
    const opts = options || {};
    const em = finite(opts.em == null ? 36 : opts.em, 12, 96, 'Schriftgröße');
    const maxWidth = finite(opts.maxWidth == null ? 620 : opts.maxWidth, em, 1600, 'Zeilenbreite');
    const lineGap = finite(opts.lineGap == null ? 1.55 : opts.lineGap, 1.1, 3, 'Zeilenabstand');
    const color = String(opts.color || '#172033');
    if (!/^#[0-9a-f]{6}$/i.test(color)) fail('Ungültige Tintenfarbe.');
    const seed = String(opts.seed || 'federwerk-preview');

    /* Einheiten: >= 0 Probengruppe, -1 Zeile, -2 Tab, -3 Leerraum, -4 Wortende. */
    const { words, glyphs } = profile;
    const units = [], labels = [], groups = [], index = new Map(), missing = new Set();
    function use(kind, samples, label) {
      let g = index.get(kind + label);
      if (g === undefined) { index.set(kind + label, g = groups.length); groups.push(samples); labels.push(label); }
      units.push(g);
    }
    const word = (s) => has(words, s) && words[s].length;
    for (const token of input.match(/\s+|[^\s]+/gu) || []) {
      if (/^\s+$/.test(token)) {
        for (const char of token) units.push(char === '\n' ? -1 : char === '\t' ? -2 : -3);
        continue;
      }
      // Wortproben auch vor Satzzeichen erhalten, nie Buchstaben aus ihnen schneiden.
      for (const part of word(token) ? [token] : token.match(/\p{L}+|[^\p{L}]/gu)) {
        if (word(part)) use('w', words[part], part);
        else for (const char of part) {
          if (glyphs[char]?.length) use('g', glyphs[char], char); else missing.add(char);
        }
      }
      units.push(-4);
    }

    const seedBytes = new TextEncoder().encode(seed), w = writer();
    w.put(em, maxWidth, lineGap, groups.length, units.length, seedBytes.length);
    for (const samples of groups) {
      w.put(samples.length);
      for (const s of samples) {
        w.put(s.advance, s.strokes.length);
        for (const stroke of s.strokes) { w.put(stroke.points.length); w.points(stroke.points); }
      }
    }
    for (const u of units) w.put(u);
    const head = w.bytes(), all = new Uint8Array(head.length + seedBytes.length);
    all.set(head); all.set(seedBytes, head.length);
    const out = new Float64Array(B.callBytes(223, all).buffer);
    if (out[0] === 11) fail('Probe „' + labels[out[1]] + '“ ist zu breit. Verkleinere die Schrift.');
    if (out[0]) fail(ERRORS[out[0]]);
    if (missing.size) fail('Nicht gelernt: ' + [...missing].join(' ') + '. Ergänze diese Zeichen in Einstellungen → Smart Ink.');
    const [, size, width, height, minY, maxY, maxX, points] = out;
    const strokes = [];
    for (let at = 8; at < out.length;) {
      const pts = new Array(out[at++]);
      for (let i = 0; i < pts.length; i++) pts[i] = { x: out[at++], y: out[at++], p: out[at++] };
      strokes.push({ color, size, tool: 'pen', points: pts });
    }
    return { strokes, width, height, minY, maxY, maxX, points, seed };
  }
  function profileBytes(profile) { return new TextEncoder().encode(JSON.stringify(profile)).byteLength; }

  const api = {
    LESSON, STEPS, CHARS: Object.freeze(CHARS.slice()),
    MAX_TEXT, MAX_POINTS, MAX_SAMPLES, MAX_PROFILE_BYTES,
    validateProfile, validateSample, normalizeCapture, coverage, generate,
    profileBytes
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.FederwerkSmartInkCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
