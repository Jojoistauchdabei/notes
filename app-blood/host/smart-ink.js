/* Huelle um Blood (src/smart_ink.blood). Schnittstelle wie js/smart-ink.js.
 * Hier bleiben Schreibproben, localStorage, Zeichenflaechen, Zeiger, Zwischenablage und das
 * Notizbuch; Dialog, Ablauf, Pruefungen und Meldungen gehoeren dem Bauteil "smart-ink". */
(() => {
  'use strict';
  const Core = window.FederwerkSmartInkCore, scope = window.FederwerkScope;
  if (!scope?.prefix) return;
  const STORAGE_KEY = scope.prefix + 'federwerk.smartInk.v1', MAX_PROFILES = 12, BASELINE = 132, X_HEIGHT = 54;
  let profiles = [], loadError = '', selectedId = '';
  let captured = [], activePointer = null, preview = null, lastTrigger = null, ui = null;

  const dialog = document.createElement('dialog');
  dialog.id = 'smartInkDialog';
  dialog.className = 'smart-ink-dialog';
  dialog.setAttribute('aria-labelledby', 'smartInkTitle');
  document.body.append(dialog);
  const $ = (selector) => dialog.querySelector(selector);

  /* ---------- Profile ---------- */
  const selected = () => profiles.find((p) => p.id === selectedId) || null;
  function store() {
    const data = JSON.stringify(profiles);
    if (new TextEncoder().encode(data).byteLength > Core.MAX_PROFILE_BYTES) throw new Error('Die Profile überschreiten zusammen 4 MB. Lösche unnötige Varianten.');
    try { localStorage.setItem(STORAGE_KEY, data); }
    catch { throw new Error('Das lokale Profil konnte nicht gespeichert werden. Prüfe den freien Browser-Speicher.'); }
  }
  function load() {
    loadError = '';
    try {
      const raw = localStorage.getItem(STORAGE_KEY), parsed = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(parsed) || parsed.length > MAX_PROFILES) throw new Error('Ungültige Profil-Liste.');
      parsed.forEach(Core.validateProfile);
      profiles = parsed;
    } catch (error) {
      profiles = [];
      loadError = 'Lokale Profile konnten nicht geladen werden: ' + error.message + ' · Sie werden nicht überschrieben.';
    }
    if (!selected()) selectedId = profiles[0]?.id || '';
  }
  const profileId = () => (crypto.randomUUID ? crypto.randomUUID() : 'profile-' + Date.now() + '-' + Math.random().toString(36).slice(2));
  function variants(target) {
    const p = selected(), library = p && (target.length === 1 ? p.glyphs : p.words);
    return library && Object.hasOwn(library, target) ? library[target].length : 0;
  }
  const word = () => { const value = ($('[data-word-input]')?.value || '').trim().normalize('NFC'); return { word: value, wordCount: variants(value) }; };
  const facts = () => ({
    profiles: profiles.map(({ id, name }) => ({ id, name })), selected: selectedId, loadError, lesson: Core.LESSON,
    chars: Core.CHARS.map((name) => ({ name, n: variants(name) })), steps: Core.STEPS.map((name) => ({ name, n: variants(name) })),
    words: Object.keys(selected()?.words || {}).length, ...word(),
  });
  // Aenderung speichern; misslingt das, `undo` und die Meldung zeigen.
  const attempt = (change, undo) => { try { change(); store(); return facts(); } catch (error) { undo(); return { error: error.message }; } };

  /* ---------- Zeichenflaechen ---------- */
  function line(ctx, y) { ctx.beginPath(); ctx.moveTo(8, y); ctx.lineTo(592, y); ctx.stroke(); }
  function drawStroke(ctx, { points: [first, ...rest] }) {
    if (!first) return;
    ctx.strokeStyle = '#172033'; ctx.lineWidth = 3; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.beginPath(); ctx.moveTo(first.x, first.y);
    for (const p of rest) ctx.lineTo(p.x, p.y);
    if (rest.length) ctx.stroke();
    else { ctx.fillStyle = '#172033'; ctx.arc(first.x, first.y, 1.5, 0, Math.PI * 2); ctx.fill(); }
  }
  function paintTraining() {
    const ctx = $('[data-training-canvas]').getContext('2d');
    ctx.clearRect(0, 0, 600, 180);
    ctx.strokeStyle = 'rgba(130, 95, 68, .35)'; ctx.lineWidth = 1; ctx.setLineDash([6, 5]);
    line(ctx, BASELINE);
    ctx.setLineDash([]); ctx.strokeStyle = 'rgba(130, 95, 68, .18)';
    line(ctx, BASELINE - X_HEIGHT);
    ctx.font = '14px sans-serif'; ctx.fillStyle = 'rgba(80, 70, 60, .35)';
    ctx.fillText('x-Höhe', 12, BASELINE - X_HEIGHT - 5); ctx.fillText('Grundlinie', 12, BASELINE + 16);
    for (const stroke of captured) drawStroke(ctx, stroke);
  }
  function clearPreview() { const c = $('[data-preview-canvas]'); preview = null; c.getContext('2d').clearRect(0, 0, c.width, c.height); }
  function pointFromEvent(event) {
    const canvas = $('[data-training-canvas]'), rect = canvas.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)) * canvas.width,
      y: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)) * 180,
      p: Number.isFinite(event.pressure) && event.pressure > 0 ? Math.min(1, event.pressure) : 0.5,
    };
  }
  function bindPad(canvas) {
    const ctx = canvas.getContext('2d');
    canvas.addEventListener('pointerdown', (event) => {
      if (activePointer !== null || event.button !== 0) return;
      event.preventDefault();
      activePointer = event.pointerId;
      try { canvas.setPointerCapture(event.pointerId); } catch { /* Zeiger bereits inaktiv */ }
      captured.push({ points: [pointFromEvent(event)] });
      drawStroke(ctx, captured.at(-1));
    });
    canvas.addEventListener('pointermove', (event) => {
      if (activePointer !== event.pointerId) return;
      captured.at(-1).points.push(pointFromEvent(event));
      drawStroke(ctx, captured.at(-1));
    });
    for (const type of ['pointerup', 'pointercancel']) canvas.addEventListener(type, (event) => {
      if (activePointer !== event.pointerId) return;
      activePointer = null;
      if (type === 'pointercancel') { captured.pop(); paintTraining(); }
    });
  }

  /* ---------- Notizbuch ---------- */
  function restricted() {
    const context = window.FederwerkSmartInkHost?.context();
    return context?.guest || context?.readonly || context?.book?._guestSession;
  }
  function getHost() {
    const host = window.FederwerkSmartInkHost;
    if (!host) throw new Error('Die Notizbuch-Integration ist noch nicht bereit.');
    const context = host.context();
    if (!context || !context.book || !context.page) throw new Error('Öffne zuerst ein eigenes Notizbuch.');
    if (context.readonly || context.guest || context.book._guestSession) throw new Error('Smart Ink ist in Gast- oder Lesesitzungen nicht verfügbar.');
    if (context.book.kind === 'flashcards' || context.book.office) throw new Error('Smart Ink kann nur in Notizbuchseiten eingefügt werden.');
    return context;
  }
  const number = (selector) => Number($(selector).value);

  /* ---------- Auftraege; ein geworfener Fehler wird zur Meldung ---------- */
  const handlers = {
    show: () => { dialog.showModal(); },
    close: () => { dialog.close(); },
    focus: (at) => { $(at).focus(); },
    fill: ({ at, value }) => { $(at).value = value; },
    select: (id) => { selectedId = id; return facts(); },
    'restore-focus': () => { $('[data-consent]').checked = false; if (lastTrigger?.isConnected) lastTrigger.focus(); lastTrigger = null; },
    // `fresh`: neues Ziel, auch Strichenden und Muster der Flaeche zuruecksetzen.
    'reset-capture': (fresh) => {
      const c = $('[data-training-canvas]');
      if (fresh) c.width = c.width; // eslint-disable-line no-self-assign
      activePointer = null; captured = []; $('[data-replace-sample]').checked = false; paintTraining();
    },
    'clear-preview': clearPreview,
    'reveal-pad': () => { $('[data-training-canvas]').scrollIntoView({ block: 'center', behavior: 'smooth' }); },
    'reveal-preview': () => { $('[data-preview-canvas]').scrollIntoView({ block: 'center' }); },
    'read-word': word,
    'read-create': () => ({ name: $('[data-profile-name]').value, consent: $('[data-consent]').checked }),
    'read-rename': () => ({ name: $('[data-rename]').value }),
    // Bei vollem Speicher bleibt das angezeigte Profil auch das aktive.
    create: (name) => { const before = selectedId; return attempt(() => {
      const p = { version: 1, id: profileId(), name, createdAt: Date.now(), updatedAt: Date.now(), glyphs: {}, words: {} };
      profiles.push(p);
      selectedId = p.id;
    }, () => { profiles.pop(); selectedId = before; }); },
    created: () => { $('[data-consent]').checked = false; $('[data-profile-name]').value = ''; $('[data-training]').scrollIntoView({ block: 'start' }); },
    rename: (name) => { const p = selected(), previous = p.name; return attempt(() => { p.name = name; p.updatedAt = Date.now(); }, () => { p.name = previous; }); },
    remove: () => {
      profiles = profiles.filter((p) => p.id !== selectedId);
      try { store(); if (!selected()) selectedId = profiles[0]?.id || ''; return facts(); } catch (error) { load(); return { ...facts(), error: error.message }; }
    },
    'save-sample': ({ target, glyph }) => {
      const p = selected();
      if (captured.length && /[\p{L}\p{N}]/u.test(target) && captured.every((s) => s.points.length === 1)) throw new Error('Schreibe die Probe mit einem Strich auf die Fläche.');
      const sample = Core.normalizeCapture(captured, BASELINE, X_HEIGHT);
      if (!glyph && Object.hasOwn(Object.prototype, target)) throw new Error('Bitte wähle eine andere Wortprobe.');
      const library = glyph ? p.glyphs : p.words, previous = library[target] ? library[target].slice() : null, bucket = (library[target] ||= []);
      if ($('[data-replace-sample]').checked && bucket.length) bucket[bucket.length - 1] = sample;
      else if (bucket.length >= Core.MAX_SAMPLES) throw new Error('Für dieses Zeichen gibt es bereits 8 Varianten. Aktiviere „Letzte Variante ersetzen“ oder trainiere ein anderes Zeichen.');
      else bucket.push(sample);
      p.updatedAt = Date.now();
      const r = attempt(() => Core.validateProfile(p), () => { if (previous?.length) library[target] = previous; else delete library[target]; });
      return { ...r, variants: bucket.length };
    },
    'ask-try': async () => {
      const { value } = $('[data-insert-text]');
      return { yes: !value || value === Core.LESSON || !!await window.FederwerkDialog.confirm('Bisherigen Entwurf durch den Übungssatz ersetzen?', { okLabel: 'Ersetzen' }) };
    },
    preview() {
      const context = getHost(), profile = selected();
      if (!profile) throw new Error('Wähle zuerst ein Profil.');
      const em = number('[data-size]'), canvas = $('[data-preview-canvas]'), ctx = canvas.getContext('2d');
      const made = Core.generate(profile, $('[data-insert-text]').value, {
        em, maxWidth: Math.max(em, context.dimensions.width - number('[data-x]') - 40), lineGap: number('[data-line-gap]'), color: $('[data-color]').value,
      });
      const draw = window.FederwerkInk?.drawStroke;
      if (!draw) throw new Error('Der Tinten-Renderer ist nicht verfügbar.');
      clearPreview();
      const scale = Math.min(1, (canvas.width - 24) / Math.max(made.width, 1), (canvas.height - 20) / made.height);
      ctx.save();
      ctx.translate(12, 10 - made.minY * scale);
      ctx.scale(scale, scale);
      made.strokes.forEach((stroke) => draw(ctx, stroke));
      ctx.restore();
      preview = { ...made, target: context.book.id + '/' + context.page.id };
      return { strokes: made.strokes.length, points: made.points, bytes: Core.profileBytes(profile) };
    },
    commit() {
      const context = getHost();
      if (context.book.id + '/' + context.page.id !== preview.target) throw new Error('Die aktuelle Seite wurde geändert. Erstelle die Vorschau erneut.');
      const x = number('[data-x]'), y = number('[data-y]'), { width, minY, maxY } = preview;
      if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y + minY < 0 || x + width > context.dimensions.width || y + maxY > context.dimensions.height)
        throw new Error('Die Vorschau passt nicht an die gewählte Position. Ändere Position, Größe oder Zeilenumbruch.');
      const strokes = preview.strokes.map((stroke) => ({
        ...stroke, id: crypto.randomUUID ? crypto.randomUUID() : 'ink-' + Date.now() + '-' + Math.random().toString(36).slice(2),
        points: stroke.points.map((p) => ({ ...p, x: p.x + x, y: p.y + y })),
      }));
      window.FederwerkSmartInkHost.insert(strokes);
      preview = null;
      return { strokes: strokes.length };
    },
    chat: () => ({ text: (window.FederwerkChat?.latestAnswer?.() || '').slice(0, Core.MAX_TEXT) }),
    async paste() {
      if (!navigator.clipboard?.readText) throw new Error('Zwischenablagezugriff nicht verfügbar. Füge den Text mit Strg+V oder ⌘V ein.');
      return { text: await navigator.clipboard.readText() };
    },
  };

  /* ---------- Schnittstelle ---------- */
  function open(msg, extra) {
    if (restricted()) return;
    lastTrigger = document.activeElement;
    load();
    if (!ui) {
      ui = FederDom.mount(dialog, 'smart-ink', facts(), handlers);
      bindPad($('[data-training-canvas]'));
    }
    void ui.send(msg, { ...facts(), ...extra?.() });
  }
  window.openSmartInkSettings = () => open('open-training');
  window.openSmartInkInsert = () => open('open-insert', () => {
    try {
      const { dimensions, color } = getHost();
      $('[data-x]').value = Math.round(dimensions.width * 0.08);
      $('[data-y]').value = Math.round(dimensions.height * 0.22);
      if (color) $('[data-color]').value = color;
      return {};
    } catch (error) { return { error: error.message }; }
  });
  dialog.addEventListener('close', () => { void ui.send('closed'); });
  window.addEventListener('storage', (event) => {
    if (!dialog.open || (event.key !== null && event.key !== STORAGE_KEY)) return;
    load();
    void ui.send('reloaded', facts());
  });
})();
