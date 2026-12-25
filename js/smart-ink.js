/* Smart Ink: private Schreibproben auf diesem Geraet, Vorschau und Stroke-Commit. */
(() => {
  'use strict';
  const Core = window.FederwerkSmartInkCore;
  const STORAGE_KEY = 'federwerk.smartInk.v1';
  const MAX_PROFILES = 12;
  const BASELINE = 132;
  const X_HEIGHT = 54;
  let profiles = [];
  let loadError = '';
  let selectedId = '';
  let currentMode = 'glyph';
  let currentGlyph = 'a';
  let captured = [];
  let activePointer = null;
  let previewSeed = 'federwerk-preview';
  let previewStrokes = [];
  let previewTarget = '';
  let lastTrigger = null;

  const dialog = document.createElement('dialog');
  dialog.id = 'smartInkDialog';
  dialog.className = 'smart-ink-dialog';
  dialog.setAttribute('aria-labelledby', 'smartInkTitle');
  dialog.innerHTML = `
    <form method="dialog" class="smart-ink-shell">
      <header class="smart-ink-head"><div><span class="smart-ink-eyebrow">LOKAL AUF DIESEM GERÄT</span><h2 id="smartInkTitle">Smart Ink</h2></div><button type="button" class="mini-button" data-close aria-label="Smart Ink schließen">✕</button></header>
      <nav class="smart-ink-tabs" aria-label="Smart Ink Bereiche"><button type="button" data-tab="profiles">Profile &amp; Training</button><button type="button" data-tab="insert">In meiner Handschrift</button></nav>
      <section data-panel="profiles" class="smart-ink-panel">
        <p class="smart-ink-privacy">Deine Schreibproben werden nur in diesem Browser gespeichert. Es werden keine Profil- oder Strichdaten synchronisiert oder an einen Server gesendet. Lege nur ein Profil für deine eigene Handschrift an.</p>
        <div class="smart-ink-profile-row"><label>Aktives Profil<select data-profile-select aria-label="Aktives Handschriftprofil"></select></label><button type="button" class="mini-button" data-delete-profile>Profil löschen</button></div>
        <div class="smart-ink-profile-row"><label>Profil umbenennen<input data-rename maxlength="60" placeholder="Neuer Profilname"></label><button type="button" class="mini-button" data-rename-profile>Umbenennen</button></div>
        <div class="smart-ink-status" data-storage-error role="status" aria-live="polite"></div>
        <div class="smart-ink-create"><label>Profilname<input data-profile-name maxlength="60" placeholder="z. B. Meine Handschrift"></label><label class="smart-ink-consent"><input type="checkbox" data-consent> Ich bestätige, dass ich meine eigene Handschrift aufnehme.</label><button type="button" data-create-profile>Eigenes Profil anlegen</button></div>
        <div data-training hidden>
          <div class="smart-ink-coverage" role="status" aria-live="polite"></div>
          <p class="smart-ink-hint">Wähle ein Zeichen oder eine häufige Wortprobe, zeichne sie auf der Fläche und speichere sie. Mehrere Varianten pro Zeichen verbessern die Abwechslung. Eine Grundlinie hilft bei der Ausrichtung; Druck wird erfasst, sofern das Gerät ihn meldet.</p>
          <div class="smart-ink-mode"><button type="button" data-mode="glyph" aria-pressed="true">Einzelzeichen</button><button type="button" data-mode="word" aria-pressed="false">Wortprobe</button></div>
          <label data-glyph-label>Zu üben <select data-glyph-select aria-label="Zeichen zum Üben"></select></label>
          <label data-word-label hidden>Wortprobe <input data-word-input maxlength="40" placeholder="z. B. und"></label>
          <div class="smart-ink-sample-label" data-sample-label>Schreibe: <strong>a</strong></div>
          <canvas class="smart-ink-pad" data-training-canvas width="600" height="180" aria-label="Schreibprobe aufnehmen"></canvas>
          <div class="smart-ink-training-actions"><button type="button" class="mini-button" data-clear-sample>Leeren</button><label class="smart-ink-replace"><input type="checkbox" data-replace-sample> Vorhandene Variante ersetzen</label><button type="button" data-save-sample>Probe speichern</button></div>
          <div class="smart-ink-word-suggestions" data-word-suggestions hidden aria-label="Häufige Wortproben"></div>
          <div class="smart-ink-status" data-training-status role="status" aria-live="polite"></div>
          <div class="smart-ink-char-grid" data-char-grid aria-label="Gelehrte Zeichen"></div>
          <details class="smart-ink-missing"><summary>Alle Zeichen und fehlende Zeichen</summary><div data-missing-grid></div></details>
        </div>
      </section>
      <section data-panel="insert" class="smart-ink-panel" hidden>
        <p class="smart-ink-hint" data-insert-empty hidden>Lege zuerst in den Einstellungen ein eigenes Profil an. Das Demo-Profil zeichnet keine persönliche Handschrift.</p>
        <div data-insert-controls>
          <label>Profil<select data-insert-profile aria-label="Profil für Einfügen"></select></label>
          <label>Text<textarea data-insert-text maxlength="5000" rows="5" placeholder="Text eingeben oder aus dem Zwischenspeicher einfügen."></textarea></label>
          <div class="smart-ink-insert-actions"><button type="button" class="mini-button" data-paste>Aus Zwischenablage einfügen</button><button type="button" class="mini-button" data-chat>Letzte KI-Antwort übernehmen</button></div>
          <div class="smart-ink-options">
            <label>Größe <input type="range" data-size min="18" max="72" value="36"><output data-size-label>36</output></label>
            <label>Farbe <input type="color" data-color value="#172033"></label>
            <label>Zeilenabstand <input type="range" data-line-gap min="1.2" max="2.4" step="0.1" value="1.6"><output data-line-label>1.6×</output></label>
          </div>
          <div class="smart-ink-placement"><label>Position X <input type="number" data-x min="0" step="1" value="60"></label><label>Grundlinie Y <input type="number" data-y min="0" step="1" value="120"></label></div>
          <button type="button" data-preview>Vorschau erstellen</button>
          <canvas class="smart-ink-preview" data-preview-canvas width="640" height="240" aria-label="Vorschau der Handschrift"></canvas>
          <div class="smart-ink-status" data-insert-status role="status" aria-live="polite"></div>
          <div class="smart-ink-footnote">Vorschau und Einfügen sind lokal und reproduzierbar. Eingefügte Striche lassen sich einzeln mit Stiftwerkzeugen, Radierer, Auswahl sowie Rückgängig/Wiederherstellen bearbeiten. Nach der Umwandlung gibt es keine automatische semantische Textbearbeitung.</div>
          <button type="button" data-commit disabled>Striche in aktuelle Seite einfügen</button>
        </div>
        <div data-insert-no-profile hidden class="smart-ink-no-profile"><p>Für deine Handschrift gibt es noch kein lokales Profil.</p><button type="button" data-go-training>Einstellungen und Training öffnen</button></div>
      </section>
    </form>`;
  document.body.append(dialog);
  const $ = selector => dialog.querySelector(selector);
  const profileSelect = $('[data-profile-select]');
  const insertProfile = $('[data-insert-profile]');
  const glyphSelect = $('[data-glyph-select]');
  const trainingCanvas = $('[data-training-canvas]');
  const previewCanvas = $('[data-preview-canvas]');
  const trainingContext = trainingCanvas.getContext('2d');
  const previewContext = previewCanvas.getContext('2d');

  function selectedProfile() { return profiles.find(profile => profile.id === selectedId) || null; }
  function store() {
    const data = JSON.stringify(profiles);
    if (new TextEncoder().encode(data).byteLength > Core.MAX_PROFILE_BYTES) throw new Error('Die Profile überschreiten zusammen 4 MB. Lösche unnötige Varianten.');
    try { localStorage.setItem(STORAGE_KEY, data); }
    catch { throw new Error('Das lokale Profil konnte nicht gespeichert werden. Prüfe den freien Browser-Speicher.'); }
  }
  function load() {
    loadError = '';
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(parsed) || parsed.length > MAX_PROFILES) throw new Error('Ungültige Profil-Liste.');
      parsed.forEach(Core.validateProfile);
      profiles = parsed;
    } catch (error) {
      profiles = [];
      loadError = 'Lokale Profile konnten nicht geladen werden: ' + error.message + ' · Sie werden nicht überschrieben.';
    }
    if (!profiles.some(profile => profile.id === selectedId)) selectedId = profiles[0]?.id || '';
  }
  function profileId() { return crypto.randomUUID ? crypto.randomUUID() : 'profile-' + Date.now() + '-' + Math.random().toString(36).slice(2); }
  function updateProfileLists() {
    $('[data-storage-error]').textContent = loadError;
    const fill = (select, current) => {
      select.replaceChildren();
      if (!profiles.length) {
        const option = document.createElement('option'); option.value = ''; option.textContent = 'Noch kein Profil'; select.append(option);
      }
      for (const profile of profiles) {
        const option = document.createElement('option'); option.value = profile.id; option.textContent = profile.name; select.append(option);
      }
      if (current && profiles.some(profile => profile.id === current)) select.value = current;
      else if (profiles[0]) select.value = profiles[0].id;
    };
    fill(profileSelect, selectedId);
    fill(insertProfile, selectedId);
    selectedId = profileSelect.value || '';
    const available = !!profiles.length;
    $('[data-training]').hidden = !available;
    $('[data-delete-profile]').disabled = !available;
    $('[data-insert-controls]').hidden = !available;
    $('[data-insert-no-profile]').hidden = available;
    $('[data-insert-empty]').hidden = available;
    if (available) renderTraining();
  }
  function renderTraining() {
    const profile = selectedProfile();
    if (!profile) return;
    const stats = Core.coverage(profile);
    $('[data-training] .smart-ink-coverage').textContent =
      stats.learned + ' von ' + stats.total + ' Einzelzeichen · ' + stats.percent + ' % abgedeckt · ' +
      stats.variants + ' Varianten · ' + Object.keys(profile.words).length + ' Wortproben';
    const missing = Core.CHARS.filter(char => !profile.glyphs[char]?.length);
    const learned = Core.CHARS.filter(char => profile.glyphs[char]?.length);
    const grid = $('[data-char-grid]');
    grid.replaceChildren();
    for (const char of learned) {
      const button = document.createElement('button'); button.type = 'button'; button.textContent = char;
      button.title = char + ': ' + profile.glyphs[char].length + ' Variante(n) · anklicken zum Nachtrainieren';
      button.onclick = () => { currentMode = 'glyph'; currentGlyph = char; syncTrainingMode(); };
      grid.append(button);
    }
    const missingGrid = $('[data-missing-grid]');
    missingGrid.replaceChildren();
    for (const char of missing) {
      const button = document.createElement('button'); button.type = 'button'; button.textContent = char;
      button.title = char + ' lernen';
      button.onclick = () => { currentMode = 'glyph'; currentGlyph = char; syncTrainingMode(); trainingCanvas.scrollIntoView({ block: 'center', behavior: 'smooth' }); };
      missingGrid.append(button);
    }
    if (!Core.CHARS.includes(currentGlyph)) currentGlyph = missing[0] || Core.CHARS[0];
    glyphSelect.replaceChildren();
    const groups = [
      ['Kleinbuchstaben', Core.CHARS.filter(char => /^[a-zäöüß]$/.test(char))],
      ['Großbuchstaben', Core.CHARS.filter(char => /^[A-ZÄÖÜ]$/.test(char))],
      ['Ziffern', Core.CHARS.filter(char => /^\d$/.test(char))],
      ['Zeichen', Core.CHARS.filter(char => !/^[a-zäöüßA-ZÄÖÜ\d]$/.test(char))]
    ];
    for (const [label, chars] of groups) {
      const optgroup = document.createElement('optgroup'); optgroup.label = label;
      for (const char of chars) { const option = document.createElement('option'); option.value = char; option.textContent = char; optgroup.append(option); }
      glyphSelect.append(optgroup);
    }
    glyphSelect.value = currentGlyph;
    paintTraining();
  }
  function syncTrainingMode() {
    const isGlyph = currentMode === 'glyph';
    $('[data-glyph-label]').hidden = !isGlyph;
    $('[data-word-label]').hidden = isGlyph;
    $('[data-word-suggestions]').hidden = isGlyph;
    dialog.querySelectorAll('[data-mode]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.mode === currentMode)));
    $('[data-sample-label]').innerHTML = isGlyph ? 'Schreibe: <strong></strong>' : 'Schreibe die Wortprobe genau wie angegeben.';
    $('[data-sample-label] strong').textContent = currentGlyph;
    if (!isGlyph) {
      const suggestions = $('[data-word-suggestions]');
      suggestions.replaceChildren();
      for (const word of ['und', 'ich', 'der', 'die', 'das', 'ist', 'für', 'mit']) {
        const button = document.createElement('button'); button.type = 'button'; button.textContent = word;
        button.onclick = () => { $('[data-word-input]').value = word; };
        suggestions.append(button);
      }
    }
    paintTraining();
  }
  function paintTraining() {
    trainingContext.clearRect(0, 0, 600, 180);
    trainingContext.strokeStyle = 'rgba(130, 95, 68, .35)';
    trainingContext.lineWidth = 1;
    trainingContext.setLineDash([6, 5]);
    trainingContext.beginPath(); trainingContext.moveTo(8, BASELINE); trainingContext.lineTo(592, BASELINE); trainingContext.stroke();
    trainingContext.setLineDash([]);
    trainingContext.strokeStyle = 'rgba(130, 95, 68, .18)';
    trainingContext.beginPath(); trainingContext.moveTo(8, BASELINE - X_HEIGHT); trainingContext.lineTo(592, BASELINE - X_HEIGHT); trainingContext.stroke();
    trainingContext.font = '14px sans-serif'; trainingContext.fillStyle = 'rgba(80, 70, 60, .35)';
    trainingContext.fillText('x-Höhe', 12, BASELINE - X_HEIGHT - 5); trainingContext.fillText('Grundlinie', 12, BASELINE + 16);
    trainingContext.setLineDash([]);
    for (const stroke of captured) drawCaptureStroke(trainingContext, stroke);
  }
  function drawCaptureStroke(ctx, stroke) {
    if (!stroke.points.length) return;
    ctx.strokeStyle = '#172033'; ctx.lineWidth = 3; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.beginPath(); ctx.moveTo(stroke.points[0].x, stroke.points[0].y);
    for (const point of stroke.points.slice(1)) ctx.lineTo(point.x, point.y);
    if (stroke.points.length === 1) { ctx.fillStyle = '#172033'; ctx.arc(stroke.points[0].x, stroke.points[0].y, 1.5, 0, Math.PI * 2); ctx.fill(); }
    else ctx.stroke();
  }
  function pointFromEvent(event) {
    const rect = trainingCanvas.getBoundingClientRect();
    return {
      x: (event.clientX - rect.left) * 600 / rect.width,
      y: (event.clientY - rect.top) * 180 / rect.height,
      p: Number.isFinite(event.pressure) && event.pressure > 0 ? Math.min(1, event.pressure) : 0.5
    };
  }
  trainingCanvas.addEventListener('pointerdown', event => {
    if (event.button !== undefined && event.button !== 0) return;
    event.preventDefault();
    activePointer = event.pointerId;
    trainingCanvas.setPointerCapture?.(event.pointerId);
    const stroke = { points: [pointFromEvent(event)] };
    captured.push(stroke); drawCaptureStroke(trainingContext, stroke);
  });
  trainingCanvas.addEventListener('pointermove', event => {
    if (activePointer !== event.pointerId) return;
    const point = pointFromEvent(event);
    captured[captured.length - 1].points.push(point);
    drawCaptureStroke(trainingContext, captured[captured.length - 1]);
  });
  for (const type of ['pointerup', 'pointercancel']) trainingCanvas.addEventListener(type, event => {
    if (activePointer === event.pointerId) activePointer = null;
  });
  function createProfile() {
    if (loadError) { $('[data-training-status]').textContent = loadError; return; }
    const name = $('[data-profile-name]').value.trim();
    if (!name) { $('[data-training-status]').textContent = 'Gib dem Profil zuerst einen Namen.'; $('[data-profile-name]').focus(); return; }
    if (!$('[data-consent]').checked) { $('[data-training-status]').textContent = 'Bestätige bitte, dass du deine eigene Handschrift aufnimmst.'; return; }
    if (profiles.length >= MAX_PROFILES) { $('[data-training-status]').textContent = 'Maximal ' + MAX_PROFILES + ' lokale Profile möglich.'; return; }
    const profile = { version: 1, id: profileId(), name, createdAt: Date.now(), updatedAt: Date.now(), glyphs: {}, words: {} };
    profiles.push(profile); selectedId = profile.id;
    try { store(); updateProfileLists(); $('[data-training-status]').textContent = 'Profil angelegt. Wähle nun ein Zeichen und nimm deine eigene Schreibprobe auf.'; }
    catch (error) { profiles.pop(); selectedId = profiles[0]?.id || ''; $('[data-training-status]').textContent = error.message; }
  }
  function renameProfile() {
    const profile = selectedProfile(), name = $('[data-rename]').value.trim();
    if (!profile || !name) { $('[data-training-status]').textContent = 'Wähle ein Profil und gib einen neuen Namen ein.'; return; }
    if (name.length > 60) { $('[data-training-status]').textContent = 'Der Profilname darf höchstens 60 Zeichen umfassen.'; return; }
    const previous = profile.name;
    profile.name = name; profile.updatedAt = Date.now();
    try { store(); updateProfileLists(); $('[data-training-status]').textContent = 'Profil umbenannt.'; $('[data-rename]').value = ''; }
    catch (error) { profile.name = previous; $('[data-training-status]').textContent = error.message; }
  }
  function addSample() {
    const profile = selectedProfile();
    if (!profile) return;
    try {
      const target = currentMode === 'glyph' ? currentGlyph : $('[data-word-input]').value.trim();
      if (!target) throw new Error('Gib zuerst die Wortprobe ein.');
      if (currentMode === 'glyph' && Array.from(target).length !== 1) throw new Error('Wähle genau ein Zeichen.');
      if (currentMode === 'word' && (Array.from(target).length > 40 || /\s/.test(target))) throw new Error('Eine Wortprobe darf höchstens 40 Zeichen und keine Leerzeichen enthalten.');
      const sample = Core.normalizeCapture(captured, BASELINE, X_HEIGHT);
      const isGlyph = currentMode === 'glyph';
      const bucket = isGlyph ? (profile.glyphs[target] ||= []) : (profile.words[target] ||= []);
      const previous = bucket.slice();
      if ($('[data-replace-sample]').checked && bucket.length) bucket[bucket.length - 1] = sample;
      else {
        if (bucket.length >= Core.MAX_SAMPLES) throw new Error('Für dieses Zeichen gibt es bereits 8 Varianten. Aktiviere „Vorhandene Variante ersetzen“ oder trainiere ein anderes Zeichen.');
        bucket.push(sample);
      }
      profile.updatedAt = Date.now();
      try { Core.validateProfile(profile); store(); }
      catch (error) { if (previous.length) bucket.splice(0, bucket.length, ...previous); else isGlyph ? delete profile.glyphs[target] : delete profile.words[target]; throw error; }
      captured = []; paintTraining(); renderTraining();
      $('[data-replace-sample]').checked = false;
      $('[data-training-status]').textContent = 'Probe für „' + target + '“ gespeichert (' + bucket.length + ' Variante(n)).';
    } catch (error) { $('[data-training-status]').textContent = error.message; }
  }
  function deleteProfile() {
    const profile = selectedProfile();
    if (!profile) return;
    const confirm = window.FederwerkDialog?.confirm
      ? window.FederwerkDialog.confirm('„' + profile.name + '“ und alle lokalen Schreibproben endgültig löschen?', { title: 'Profil löschen', okLabel: 'Löschen', danger: true })
      : Promise.resolve(window.confirm('Profil „' + profile.name + '“ löschen?'));
    confirm.then(ok => {
      if (!ok) return;
      profiles = profiles.filter(item => item.id !== profile.id); selectedId = profiles[0]?.id || '';
      store(); updateProfileLists(); $('[data-training-status]').textContent = 'Profil und Schreibproben gelöscht.';
    }).catch(error => { $('[data-training-status]').textContent = 'Löschen fehlgeschlagen: ' + error.message; });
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
  function openTraining() {
    lastTrigger = document.activeElement;
    load(); updateProfileLists(); switchTab('profiles');
    dialog.showModal();
    if (!profiles.length) $('[data-profile-name]').focus();
  }
  function openInsert() {
    lastTrigger = document.activeElement;
    load(); updateProfileLists();
    try {
      const context = getHost();
      $('[data-x]').value = Math.round(context.dimensions.width * 0.08);
      $('[data-y]').value = Math.round(context.dimensions.height * 0.22);
      if (context.color) $('[data-color]').value = context.color;
      previewStrokes = [];
      previewTarget = '';
      $('[data-insert-status]').textContent = '';
      $('[data-commit]').disabled = true;
    } catch (error) {
      $('[data-insert-status]').textContent = error.message;
    }
    switchTab('insert'); dialog.showModal(); $('[data-insert-text]').focus();
  }
  function switchTab(tab) {
    dialog.querySelectorAll('[data-panel]').forEach(panel => panel.hidden = panel.dataset.panel !== tab);
    dialog.querySelectorAll('[data-tab]').forEach(button => button.setAttribute('aria-current', String(button.dataset.tab === tab)));
    if (tab === 'insert') updateProfileLists();
  }
  function preview() {
    try {
      const context = getHost();
      const profile = profiles.find(item => item.id === insertProfile.value);
      if (!profile) throw new Error('Wähle zuerst ein Profil.');
      const text = $('[data-insert-text]').value;
      const em = Number($('[data-size]').value);
      const width = Math.max(em, context.dimensions.width - Number($('[data-x]').value) - 40);
      const generated = Core.generate(profile, text, {
        em, maxWidth: width, lineGap: Number($('[data-line-gap]').value),
        color: $('[data-color]').value, seed: previewSeed
      });
      previewStrokes = generated.strokes;
      previewTarget = context.book.id + '/' + context.page.id;
      const ctx = previewContext;
      ctx.clearRect(0, 0, previewCanvas.width, previewCanvas.height);
      const scale = Math.min(1, (previewCanvas.width - 24) / Math.max(generated.width, 1), (previewCanvas.height - 20) / generated.height);
      ctx.save(); ctx.translate(12, 10 - generated.minY * scale); ctx.scale(scale, scale);
      const draw = window.FederwerkInk?.drawStroke;
      if (!draw) throw new Error('Der Tinten-Renderer ist nicht verfügbar.');
      generated.strokes.forEach(stroke => draw(ctx, stroke));
      ctx.restore();
      previewCanvas.dataset.scale = String(scale);
      previewCanvas.dataset.generatedWidth = String(generated.width);
      previewCanvas.dataset.generatedHeight = String(generated.height);
      $('[data-insert-status]').textContent =
        generated.strokes.length + ' editierbare Striche · ' + generated.points + ' Punkte · Vorschau-Seed ' + previewSeed.slice(-8) +
        ' · ' + Math.round(Core.profileBytes(profile) / 1024) + ' KB Profil';
      $('[data-commit]').disabled = !generated.strokes.length;
    } catch (error) {
      previewStrokes = []; previewContext.clearRect(0, 0, previewCanvas.width, previewCanvas.height);
      $('[data-insert-status]').textContent = error.message;
      $('[data-commit]').disabled = true;
    }
  }
  function commit() {
    try {
      if (!previewStrokes.length) throw new Error('Erstelle zuerst eine Vorschau.');
      const context = getHost();
      if (context.book.id + '/' + context.page.id !== previewTarget) throw new Error('Die aktuelle Seite wurde geändert. Erstelle die Vorschau erneut.');
      const x = Number($('[data-x]').value), y = Number($('[data-y]').value);
      const width = Number(previewCanvas.dataset.generatedWidth);
      const height = Number(previewCanvas.dataset.generatedHeight);
      const minY = Math.min(...previewStrokes.flatMap(stroke => stroke.points.map(point => point.y)));
      const maxY = Math.max(...previewStrokes.flatMap(stroke => stroke.points.map(point => point.y)));
      const maxX = Math.max(...previewStrokes.flatMap(stroke => stroke.points.map(point => point.x)));
      if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y + minY < 0
        || x + Math.max(width, maxX) > context.dimensions.width || y + maxY > context.dimensions.height)
        throw new Error('Die Vorschau passt nicht an die gewählte Position. Ändere Position, Größe oder Zeilenumbruch.');
      const strokes = previewStrokes.map(stroke => ({
        ...stroke, id: crypto.randomUUID ? crypto.randomUUID() : 'ink-' + Date.now() + '-' + Math.random().toString(36).slice(2),
        points: stroke.points.map(point => ({ ...point, x: point.x + x, y: point.y + y }))
      }));
      window.FederwerkSmartInkHost.insert(strokes);
      $('[data-insert-status]').textContent = strokes.length + ' Striche eingefügt. Mit Undo kannst du den gesamten Einsatz zurücknehmen.';
      $('[data-commit]').disabled = true; previewStrokes = []; previewTarget = '';
    } catch (error) { $('[data-insert-status]').textContent = error.message; }
  }
  function getChatAnswer() {
    const answer = window.FederwerkChat?.latestAnswer?.();
    if (!answer) { $('[data-insert-status]').textContent = 'Im aktuellen KI-Chat gibt es noch keine Antwort.'; return; }
    $('[data-insert-text]').value = answer.slice(0, Core.MAX_TEXT);
    $('[data-insert-status]').textContent = 'Letzte KI-Antwort übernommen. Prüfe den Text und erstelle die Vorschau.';
    $('[data-insert-text]').focus();
  }

  $('[data-close]').onclick = () => dialog.close();
  $('[data-create-profile]').onclick = createProfile;
  $('[data-delete-profile]').onclick = deleteProfile;
  $('[data-rename-profile]').onclick = renameProfile;
  $('[data-save-sample]').onclick = addSample;
  $('[data-clear-sample]').onclick = () => { captured = []; paintTraining(); $('[data-training-status]').textContent = 'Schreibfläche geleert.'; };
  $('[data-mode="glyph"]').onclick = () => { currentMode = 'glyph'; syncTrainingMode(); };
  $('[data-mode="word"]').onclick = () => { currentMode = 'word'; syncTrainingMode(); };
  glyphSelect.onchange = () => { currentGlyph = glyphSelect.value; syncTrainingMode(); };
  profileSelect.onchange = () => { selectedId = profileSelect.value; updateProfileLists(); };
  dialog.querySelectorAll('[data-tab]').forEach(button => button.onclick = () => switchTab(button.dataset.tab));
  $('[data-preview]').onclick = preview;
  $('[data-commit]').onclick = commit;
  $('[data-chat]').onclick = getChatAnswer;
  function invalidatePreview() {
    if (!previewStrokes.length) return;
    previewStrokes = []; previewTarget = '';
    previewContext.clearRect(0, 0, previewCanvas.width, previewCanvas.height);
    $('[data-commit]').disabled = true;
    $('[data-insert-status]').textContent = 'Text oder Stil geändert. Erstelle eine neue Vorschau.';
  }
  for (const selector of ['[data-insert-text]', '[data-insert-profile]', '[data-size]', '[data-line-gap]', '[data-color]'])
    $(selector).addEventListener('input', invalidatePreview);
  insertProfile.addEventListener('change', invalidatePreview);
  $('[data-size]').oninput = event => $('[data-size-label]').value = event.target.value;
  $('[data-line-gap]').oninput = event => $('[data-line-label]').value = event.target.value + '×';
  $('[data-paste]').onclick = async () => {
    try {
      if (!navigator.clipboard?.readText) throw new Error('Zwischenablagezugriff nicht verfügbar. Füge den Text mit Strg+V oder ⌘V ein.');
      $('[data-insert-text]').value = await navigator.clipboard.readText();
      $('[data-insert-status]').textContent = 'Zwischenablage übernommen. Erstelle eine Vorschau.';
    } catch (error) { $('[data-insert-status]').textContent = error.message; }
  };
  $('[data-go-training]').onclick = () => { dialog.close(); openTraining(); };
  dialog.addEventListener('close', () => { previewStrokes = []; if (lastTrigger?.isConnected) lastTrigger.focus(); lastTrigger = null; });

  window.openSmartInkSettings = openTraining;
  window.openSmartInkInsert = openInsert;
  window.addEventListener('storage', event => {
    if (event.key !== STORAGE_KEY) return;
    load(); updateProfileLists();
  });
  paintTraining(); load();
})();
