/* Lokale, deterministische Strichbibliothek fuer persoenliche Handschrift. */
(function (root) {
  'use strict';

  const CHARS = Array.from('abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZäöüÄÖÜß0123456789.,!?;:\'"()[]{}+-=*/%<>≤≥≠≈×÷±√π∑∞_#@&€$');
  const MAX_TEXT = 5000;
  const MAX_POINTS = 50000;
  const MAX_SAMPLES = 8;
  const MAX_PROFILE_BYTES = 4 * 1024 * 1024;

  function fail(message) { throw new Error(message); }
  function finite(value, min, max, label) {
    const n = Number(value);
    if (!Number.isFinite(n) || n < min || n > max) fail('Ungültiger Wert: ' + label);
    return n;
  }
  function samplePointCount(sample) {
    return (sample.strokes || []).reduce((n, stroke) => n + stroke.points.length, 0);
  }
  function validateSample(sample) {
    if (!sample || typeof sample !== 'object' || !Array.isArray(sample.strokes) || !sample.strokes.length)
      fail('Eine Schreibprobe enthält keine Striche.');
    if (sample.strokes.length > 64) fail('Zu viele Striche in einer Schreibprobe.');
    let count = 0;
    for (const stroke of sample.strokes) {
      if (!stroke || !Array.isArray(stroke.points) || !stroke.points.length) fail('Ungültiger Strich in der Schreibprobe.');
      for (const p of stroke.points) {
        if (!p || typeof p !== 'object') fail('Ungültiger Punkt in der Schreibprobe.');
        finite(p.x, -4, 16, 'x');
        finite(p.y, -6, 6, 'y');
        finite(p.p, 0, 1, 'Druck');
        count++;
      }
    }
    if (count > 5000) fail('Die Schreibprobe ist zu lang.');
    finite(sample.advance, 0.12, 16, 'Breite');
    finite(sample.entry.x, -4, 16, 'Einstieg x');
    finite(sample.entry.y, -6, 6, 'Einstieg y');
    finite(sample.exit.x, -4, 16, 'Ausstieg x');
    finite(sample.exit.y, -6, 6, 'Ausstieg y');
    return sample;
  }
  function validateProfile(profile) {
    if (!profile || profile.version !== 1 || typeof profile.id !== 'string' || !profile.id || profile.id.length > 100)
      fail('Das Handschriftprofil hat ein ungültiges Format.');
    if (typeof profile.name !== 'string' || !profile.name.trim() || profile.name.length > 60)
      fail('Der Profilname ist ungültig.');
    if (!profile.glyphs || typeof profile.glyphs !== 'object' || Array.isArray(profile.glyphs)
      || !profile.words || typeof profile.words !== 'object' || Array.isArray(profile.words))
      fail('Die Zeichenbibliothek des Profils ist ungültig.');
    let total = 0, variants = 0;
    for (const [char, samples] of Object.entries(profile.glyphs)) {
      if (Array.from(char).length !== 1 || !CHARS.includes(char) || !Array.isArray(samples) || samples.length > MAX_SAMPLES)
        fail('Ungültiger Buchstabeneintrag im Profil.');
      samples.forEach(validateSample);
      total += samples.reduce((n, sample) => n + samplePointCount(sample), 0);
      variants += samples.length;
    }
    for (const [word, samples] of Object.entries(profile.words)) {
      if (!word || word.length > 40 || !Array.isArray(samples) || samples.length > MAX_SAMPLES)
        fail('Ungültiger Worteintrag im Profil.');
      samples.forEach(validateSample);
      total += samples.reduce((n, sample) => n + samplePointCount(sample), 0);
      variants += samples.length;
    }
    if (total > MAX_POINTS || variants > 800) fail('Das Handschriftprofil überschreitet die Speichergrenzen.');
    return profile;
  }
  function normalizeCapture(strokes, baseline, xHeight) {
    if (!Array.isArray(strokes) || !strokes.length) fail('Zeichne zuerst eine Schreibprobe.');
    if (strokes.length > 64) fail('Zu viele Striche. Lösche die Probe und zeichne sie kompakter.');
    const all = strokes.flatMap(s => s.points || []);
    if (!all.length || all.length > 5000) fail('Die Schreibprobe ist leer oder zu lang.');
    const xs = all.map(p => finite(p.x, 0, 600, 'x'));
    const minX = Math.min(...xs), maxX = Math.max(...xs);
    if (maxX - minX < 3) fail('Die Probe ist zu klein. Zeichne das Zeichen bitte etwas größer.');
    const em = finite(xHeight, 20, 100, 'x-Höhe');
    const by = finite(baseline, 40, 175, 'Grundlinie');
    const normalized = strokes.map(stroke => ({
      points: stroke.points.map(p => ({
        x: +((p.x - minX) / em).toFixed(4),
        y: +((p.y - by) / em).toFixed(4),
        p: +Math.max(0, Math.min(1, Number(p.p) || 0.5)).toFixed(3)
      }))
    }));
    const first = normalized[0].points[0];
    const lastStroke = normalized[normalized.length - 1].points;
    const last = lastStroke[lastStroke.length - 1];
    return {
      strokes: normalized,
      advance: Math.min(16, Math.max(0.35, (maxX - minX) / em + 0.16)),
      entry: { x: first.x, y: first.y },
      exit: { x: last.x, y: last.y }
    };
  }
  function coverage(profile) {
    const learned = CHARS.filter(char => profile.glyphs[char]?.length);
    const variants = Object.values(profile.glyphs).reduce((n, entries) => n + entries.length, 0);
    return { learned: learned.length, total: CHARS.length, percent: Math.round(learned.length / CHARS.length * 100), variants };
  }
  function hashSeed(seed) {
    let h = 2166136261;
    for (const c of String(seed || 'federwerk')) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
    return h >>> 0 || 1;
  }
  function randomFor(seed) {
    let value = hashSeed(seed);
    return () => {
      value += 0x6D2B79F5;
      let t = value;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function generate(profile, text, options) {
    validateProfile(profile);
    const input = String(text == null ? '' : text);
    if (!input.trim()) fail('Bitte gib Text für die Vorschau ein.');
    if (input.length > MAX_TEXT) fail('Der Text darf höchstens ' + MAX_TEXT + ' Zeichen umfassen.');
    const opts = options || {};
    const em = finite(opts.em == null ? 36 : opts.em, 12, 96, 'Schriftgröße');
    const maxWidth = finite(opts.maxWidth == null ? 620 : opts.maxWidth, em, 1600, 'Zeilenbreite');
    const lineGap = finite(opts.lineGap == null ? 1.55 : opts.lineGap, 1.1, 3, 'Zeilenabstand') * em;
    const color = String(opts.color || '#172033');
    if (!/^#[0-9a-f]{6}$/i.test(color)) fail('Ungültige Tintenfarbe.');
    const seed = String(opts.seed || 'federwerk-preview');
    const rand = randomFor(seed);
    const words = profile.words;
    const glyphs = profile.glyphs;
    const strokes = [];
    const missing = new Set();
    let x = 0, baseline = 0, points = 0;
    function advanceLine() { x = 0; baseline += lineGap; }
    function place(sample, wordMode) {
      const advance = sample.advance * em;
      if (x > 0 && x + advance > maxWidth) advanceLine();
      const scale = em * (0.97 + rand() * 0.06);
      const shift = (rand() - 0.5) * em * 0.035;
      for (const source of sample.strokes) {
        if (strokes.length >= 4000 || points + source.points.length > MAX_POINTS)
          fail('Der Text erzeugt zu viele Striche. Kürze den Text.');
        const pts = source.points.map(p => ({
          x: +(x + p.x * scale + shift).toFixed(2),
          y: +(baseline + p.y * scale).toFixed(2),
          p: +Math.max(0.1, Math.min(1, p.p)).toFixed(3)
        }));
        points += pts.length;
        strokes.push({ color, size: em * 0.075, tool: 'pen', points: pts });
      }
      x += advance;
      if (wordMode) x += em * 0.16;
    }
    const tokens = input.match(/\s+|[^\s]+/gu) || [];
    for (const token of tokens) {
      if (/^\s+$/.test(token)) {
        for (const char of token) {
          if (char === '\n' || char === '\r') { if (char === '\n') advanceLine(); }
          else if (char === '\t') x += em * 2.4;
          else x += em * 0.58;
        }
        continue;
      }
      const wordSamples = words[token];
      if (wordSamples?.length && wordSamples[0].advance * em <= maxWidth) {
        place(wordSamples[Math.floor(rand() * wordSamples.length)], true);
        continue;
      }
      for (const char of Array.from(token)) {
        const choices = glyphs[char];
        if (!choices?.length) { missing.add(char); continue; }
        const sample = choices[Math.floor(rand() * choices.length)];
        if (sample.advance * em > maxWidth) fail('Zeichen „' + char + '“ ist breiter als die verfügbare Zeile.');
        place(sample, false);
      }
    }
    if (missing.size) fail('Nicht gelernt: ' + [...missing].join(' ') + '. Ergänze diese Zeichen in Einstellungen → Smart Ink.');
    if (points > MAX_POINTS || strokes.length > 4000) fail('Der Text erzeugt zu viele Striche. Kürze den Text.');
    const allPoints = strokes.flatMap(stroke => stroke.points);
    const minY = allPoints.length ? Math.min(...allPoints.map(point => point.y)) : 0;
    const maxY = allPoints.length ? Math.max(...allPoints.map(point => point.y)) : em;
    const maxX = allPoints.length ? Math.max(...allPoints.map(point => point.x)) : em;
    return { strokes, width: Math.max(em, x, maxX), height: Math.max(em, maxY - minY), minY, maxY, maxX, points, seed };
  }
  function profileBytes(profile) { return new TextEncoder().encode(JSON.stringify(profile)).byteLength; }

  const api = {
    CHARS: Object.freeze(CHARS.slice()),
    MAX_TEXT, MAX_POINTS, MAX_SAMPLES, MAX_PROFILE_BYTES,
    validateProfile, validateSample, normalizeCapture, coverage, generate,
    profileBytes
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.FederwerkSmartInkCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
