/* Huelle um Blood (src/flash_ui.blood). Schnittstelle wie js/flash-ui.js.
 *
 * Decks, Karten und der Spielstand sind Objekte der App: hier werden sie gelesen, geaendert
 * und als Auszug hinuebergereicht. SM-2 rechnet FederwerkFlashcards, die Spielregeln kennt
 * FederwerkFlashGames. Dazu kommen Bilder, Dateien, Zeitgeber und Fokus. */
(function () {
  'use strict';
  const FC = window.FederwerkFlashcards, FG = () => window.FederwerkFlashGames || null;
  const $ = (id) => document.getElementById(id);
  const collator = new Intl.Collator('de');
  const LEVELS = ['mature', 'young', 'learning', 'new'];

  let session = new Map(), pending = { front: null, back: null };
  let game = null, turnAt = 0, clock = null, shownCard = null, returnFocus = null;

  function deck(id) {
    const b = id ? window.state.books.find((x) => x && x.id === id) : null;
    if (b) FC.ensureDeck(b);
    return b || null;
  }
  const find = (b, id) => (b && b.cards || []).find((c) => c && String(c.id) === String(id)) || null;
  function touch(b) {
    try {
      if (b) b.updatedAt = Date.now();
      if (typeof persistSoon === 'function') persistSoon();
      if (typeof renderLibrary === 'function') renderLibrary();
    } catch { /* Anzeige der Bibliothek ist hier Nebensache */ }
  }

  /* Bilder. Eingebettete Daten gehen als kurze Blob-Adresse hinueber, nicht als Megabytes. */
  const blobs = new Map();
  function imgUrl(ref) {
    if (!ref) return '';
    try { const u = typeof GrimoireStore !== 'undefined' && GrimoireStore.url && GrimoireStore.url(ref); if (u) return u; } catch { /* laedt noch */ }
    if (typeof ref !== 'string' || !ref.startsWith('data:image/')) return '';
    if (!blobs.has(ref)) {
      const [head, data] = ref.split(',');
      try { blobs.set(ref, URL.createObjectURL(new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type: head.slice(5).split(';')[0] }))); } catch { return ref; }
    }
    return blobs.get(ref);
  }

  /* Auszuege */
  function rowOf(c, now, leech, az) {
    const m = FC.maturity(c);
    return {
      id: String(c.id), front: FC.stripTags(c.front).slice(0, 90), back: FC.stripTags(c.back).slice(0, 90), text: FC.cardText(c).toLowerCase(),
      dueText: c.suspended ? 'pausiert' : !c.lastReview ? 'neu' : FC.formatDue(c.due, now), maturity: m, label: FC.maturityLabel(m), accuracy: FC.accuracyOf(c), mastery: FC.masteryScore(c),
      reps: c.reps || 0, ease: String(c.ease), lapses: c.lapses || 0, suspended: !!c.suspended, reviewed: !!c.lastReview, isDue: FC.isDue(c, now), leech,
      due: Number(c.due) || 0, created: Number(c.createdAt) || 0, interval: Number(c.interval) || 0, az,
    };
  }
  function rowsOf(b, now) {
    const cards = (b.cards || []).filter(Boolean), leeches = new Set(FC.leeches(b).map((c) => c.id)), names = cards.map((c) => FC.stripTags(c.front)), rank = [];
    let last = -1, place = 0;
    for (const i of names.map((_, i) => i).sort((x, y) => collator.compare(names[x], names[y]))) { if (last >= 0 && collator.compare(names[last], names[i])) place++; rank[i] = place; last = i; }
    return cards.map((c, i) => rowOf(c, now, leeches.has(c.id), rank[i]));
  }
  function gameView(b) {
    if (!game) return null;
    const api = FG(), item = game.items && game.items[game.index], rows = game.rows || [];
    const tile = (side, done) => (t) => ({ text: t.text, pair: t.pair, done: !!rows.find((r) => r.pair === t.pair)?.[done], sel: !!(game.sel && game.sel.pair === t.pair && game.sel.side === side) });
    return {
      id: game.id, name: game.name, icon: game.icon || '', index: game.index || 0, finished: !!game.finished, score: game.score, streak: game.streak,
      pct: Math.round(api.gameProgress(game, Date.now()) * 100), total: api.totalTasks(game), done: game.id === 'match' || game.id === 'memory' ? game.matched : game.index,
      left: game.id === 'speed' ? game.limitMs - (Date.now() - game.startedAt) : 0,
      item: item ? { prompt: item.prompt, hint: item.hint, options: item.options, image: imgUrl(find(b, item.cardId)?.frontImg) } : null,
      lefts: (game.lefts || []).map(tile('left', 'leftDone')), rights: (game.rights || []).map(tile('right', 'rightDone')),
      tiles: (game.tiles || []).map((t) => ({ face: t.face, pair: t.pair, side: t.side, done: !!t.done })), sel: game.sel && game.tiles ? game.tiles.indexOf(game.sel) : null,
      result: game.finished || (!item && !game.lefts && !game.tiles) ? api.gameResult(game, []) : null,
    };
  }
  function model({ deck: id, mode, card, playing }) {
    const b = deck(id), now = Date.now();
    if (!playing) game = null;
    shownCard = null;
    if (!b) return { found: false };
    const out = { found: true, title: b.title || 'Deck', stats: FC.deckStats(b, now), frontUrl: imgUrl(pending.front), backUrl: imgUrl(pending.back) };
    if (mode === 'learn') {
      const c = shownCard = session.get(card) || null;
      if (!c) return out;
      const next = FC.previewIntervals(c), text = Object.fromEntries(['again', 'hard', 'good', 'easy'].map((g) => [g, FC.formatInterval(next[g])]));
      return { ...out, card: { front: FC.stripTags(c.front), back: FC.stripTags(c.back), frontUrl: imgUrl(c.frontImg), backUrl: imgUrl(c.backImg), ...text } };
    }
    if (mode === 'games') {
      if (game) return { ...out, game: gameView(b) };
      const api = FG();
      let pool = [];
      try { pool = api.pickPool(b, { random: Math.random, limit: 999, now }); } catch { /* ohne Spielmodul keine Karten */ }
      return { ...out, catalog: api ? api.GAMES : [], pool: pool.length };
    }
    if (mode === 'stats') {
      const days = FC.activityByDay(b, 14, now).map((r) => { const d = new Date(r.day); return { total: r.total, correct: r.correct, label: d.getDate() + '.' + (d.getMonth() + 1) + '.' }; });
      return { ...out, days, leeches: FC.leeches(b).slice(0, 8).map((c) => ({ ...rowOf(c, now, true, 0), front: FC.stripTags(c.front).slice(0, 70) })),
        levels: LEVELS.map((l) => ({ id: l, label: FC.maturityLabel(l) })), matureDays: FC.MATURE_DAYS, leechLapses: FC.LEECH_LAPSES };
    }
    const opts = b.deckOptions || { newPerDay: 20, maxReviewsPerDay: 100 };
    return { ...out, newPerDay: opts.newPerDay, maxPerDay: opts.maxReviewsPerDay, rows: rowsOf(b, now) };
  }

  /* Aenderungen */
  function change({ deck: id, id: card, what }) {
    const b = deck(id), c = find(b, card);
    if (c && what === 'suspend') { c.suspended = !c.suspended; c.updatedAt = Date.now(); }
    if (c && what === 'reset') {
      const { ease, interval, reps } = FC.newCard(FC.stripTags(c.front), FC.stripTags(c.back));
      Object.assign(c, { ease, interval, reps, lapses: 0, due: Date.now(), lastReview: null, totalReviews: 0, correctReviews: 0, updatedAt: Date.now() });
    }
    if (b && (c || what === 'suspend')) touch(b);
  }
  function store({ deck: id, id: card, front, back }) {
    const b = deck(id);
    if (!b) return;
    const images = { frontImg: pending.front, backImg: pending.back }, c = card ? find(b, card) : null;
    if (c) Object.assign(c, { front, back }, images, { updatedAt: Date.now() });
    else if (!card) b.cards.unshift(Object.assign(FC.newCard(front, back), images));
    touch(b);
  }
  async function remove({ deck: id, id: card }) {
    const yes = !!deck(id) && await FederwerkDialog.confirm('Karte wirklich löschen?', { title: 'Karte löschen', danger: true }).catch(() => false);
    const b = yes ? deck(id) : null;
    if (!b) return { yes: false };
    b.cards = (b.cards || []).filter((c) => !c || c.id !== card);
    touch(b);
    return { yes, id: card };
  }

  /* Spiele: jede Antwort laeuft hier durch und landet sofort im Lernstand. */
  function answer({ deck: id, side, index, cloze, ...given }) {
    const b = deck(id), api = FG();
    if (!b || !game || !api) return { result: null };
    const a = side ? { tile: game[side][index] } : cloze ? { text: $('gameClozeInput')?.value || '' } : given;
    a.elapsedMs = Date.now() - turnAt;
    let r;
    try { r = api.applyAnswer(game, a); } catch { alert('Spielantwort konnte nicht verarbeitet werden.'); return { result: null }; }
    if (!r || r.ok === false) return { result: null, game: gameView(b) };
    // Paar-Spiele fuehren die Bewertung nur im Spielstand.
    const grade = r.grade || (game.graded && r.cardId ? game.graded[r.cardId] : null);
    if (r.cardId && grade) try { FC.gradeAndLog(b, r.cardId, grade, Date.now()); } catch { /* tolerant */ }
    if (game.id === 'speed') turnAt = Date.now();
    const { correct, expected, correctAnswer, expectedAnswer, stage, matched, done } = r;
    return { result: { correct, expected, correctAnswer, expectedAnswer, stage, matched, done }, game: gameView(b) };
  }
  function startEngine({ deck: id, id: gameId, cards }) {
    const b = deck(id), api = FG();
    if (!b || !api) return { ok: false };
    const res = api.createGame(b, gameId, { random: Math.random, now: Date.now(), cardIds: cards && cards.length ? cards : undefined, limit: 20 });
    if (!res.ok) { alert(res.reason || 'Spiel konnte nicht starten.'); return { ok: false }; }
    game = res.game;
    turnAt = Date.now();
    return { ok: true, game: gameView(b) };
  }

  const jobs = {
    'flash-model': model, 'flash-change': change, 'flash-store': store, 'flash-delete': remove,
    'flash-answer': answer, 'flash-game-start': startEngine,
    'flash-game-end'({ deck: id }) { if (game) game.finished = true; const b = deck(id); touch(b); return { game: gameView(b) }; },
    'flash-turn'() { turnAt = Date.now(); },
    'flash-clock'({ on }) { clearInterval(clock); clock = on ? setInterval(() => { if (game) send('clock', { left: game.limitMs - (Date.now() - game.startedAt) }); }, 250) : null; },
    'flash-wait': ({ ms, ...rest }) => new Promise((done) => setTimeout(done, ms, rest)),
    'flash-focus'({ id }) { $(id)?.focus(); },
    'flash-session'({ deck: id }) {
      const b = deck(id);
      if (!b) return { ok: false };
      session = new Map(FC.buildSession(b, { now: Date.now() }).map((c) => [String(c.id), c]));
      return { ok: true, ids: [...session.keys()] };
    },
    'flash-grade'({ deck: id, id: card, grade }) { const b = deck(id); if (b) { FC.gradeAndLog(b, session.get(card).id, grade, Date.now()); touch(b); } },
    'flash-edit'({ deck: id, id: card }) {
      const c = find(deck(id), card);
      if (!c) return { ok: false };
      pending = { front: c.frontImg || null, back: c.backImg || null };
      return { ok: true, id: String(c.id), front: FC.stripTags(c.front), back: FC.stripTags(c.back) };
    },
    'flash-read-form': () => ({ front: $('flashFront')?.value || '', back: $('flashBack')?.value || '', images: !!(pending.front || pending.back) }),
    'flash-read-limits': () => ({ new: $('flashNewPerDay')?.value || '', max: $('flashMaxRev')?.value || '' }),
    'flash-limits'({ deck: id, new: perDay, max }) { const b = deck(id); if (b) { Object.assign(b.deckOptions, { newPerDay: perDay, maxReviewsPerDay: max }); touch(b); } },
    'flash-images-clear'() { pending = { front: null, back: null }; },
    'flash-image'({ side, add }) {
      if (!add) { pending[side === 'back' ? 'back' : 'front'] = null; return; }
      const input = $('flashImgFile');
      if (input) { input.dataset.side = side === 'back' ? 'back' : 'front'; input.click(); }
    },
    'flash-pick-csv'() { $('flashCsvFile').click(); },
    'flash-export'({ deck: id }) {
      const b = deck(id);
      if (!b) return;
      const rows = (b.cards || []).slice().reverse().map((c) => FC.cardToCsvRow(c));
      download('deck-' + (b.title || 'karten').replace(/[^\wäöüÄÖÜß-]+/gi, '_') + '.csv', 'Vorderseite;Rückseite\n' + rows.join('\n') + '\n', 'text/csv;charset=utf-8');
    },
    'flash-closed'() {
      clearInterval(clock); clock = null; game = null; current = null;
      window.visualViewport?.removeEventListener('resize', fitDeck);
      window.visualViewport?.removeEventListener('scroll', fitDeck);
      returnFocus?.focus();
      try { if (typeof renderLibrary === 'function') renderLibrary(); } catch { /* siehe touch */ }
    },
  };

  let ui = null, current = null;
  function send(msg, data, event) { ui ||= FederDom.attach(document, 'flash', null, jobs); void ui.send(msg, data, event); }

  /* Fenster */
  function fitDeck() {
    const viewport = window.visualViewport, overlay = $('flashOverlay');
    if (!viewport || !overlay) return;
    overlay.style.height = viewport.height + 'px';
    overlay.style.top = viewport.offsetTop + 'px';
    if (overlay.contains(document.activeElement)) document.activeElement.scrollIntoView({ block: 'nearest' });
  }
  function openDeckView(id, ev) {
    ev?.stopPropagation();
    if (!window.state.books.some((x) => x && x.id === id)) return false;
    returnFocus = document.activeElement;
    current = id;
    send('open', { deck: id });
    window.visualViewport?.addEventListener('resize', fitDeck);
    window.visualViewport?.addEventListener('scroll', fitDeck);
    fitDeck();
    $('flashTabCards')?.focus();
    return true;
  }

  /* Dateien */
  async function onImagePicked(ev) {
    const input = ev?.target, file = input?.files?.[0];
    if (!file) return;
    const side = input.dataset?.side === 'back' ? 'back' : 'front';
    input.value = '';
    try {
      const ref = typeof GrimoireStore !== 'undefined' && GrimoireStore.putBlob ? await GrimoireStore.putBlob(file) : null;
      pending[side] = ref || await new Promise((done, fail) => { const r = new FileReader(); r.onload = () => done(String(r.result || '')); r.onerror = () => fail(new Error('lesen')); r.readAsDataURL(file); });
      send('refresh');
    } catch { alert('Bild konnte nicht eingefügt werden.'); }
  }
  async function importCsv(ev) {
    const input = ev?.target, file = input?.files?.[0], b = file && deck(current);
    if (!b) return;
    input.value = '';
    try {
      const rows = FC.parseCardCsv(await file.text());
      if (rows.length && /^vorderseite$/i.test(rows[0].front) && /^rückseite$/i.test(rows[0].back)) rows.shift();
      if (!rows.length) { alert('Keine Karten in der CSV gefunden (Format: Vorderseite;Rückseite).'); return; }
      for (const row of rows) b.cards.unshift(FC.newCard(row.front, row.back));
      touch(b);
      send('refresh');
    } catch { alert('CSV-Import fehlgeschlagen.'); }
  }

  /* Tastatur: Blood entscheidet, hier bleibt nur der Fokuskreis des Fensters. */
  document.addEventListener('keydown', (e) => {
    const ov = $('flashOverlay');
    if (!ov || !ov.classList.contains('active') || e.isComposing || e.defaultPrevented || !ov.contains(e.target)) return;
    if (e.key === 'Tab') {
      const items = [...ov.querySelectorAll('button,input,textarea,select,a[href]')].filter((x) => !x.disabled && x.getClientRects().length), first = items[0], last = items[items.length - 1];
      if (e.target === (e.shiftKey ? first : last)) { e.preventDefault(); (e.shiftKey ? last : first).focus(); }
      return;
    }
    send('key', { key: e.key, code: e.code, ctrl: e.ctrlKey || e.metaKey, tag: e.target.tagName || '', card: e.target.matches('#flashFront,#flashBack') }, e);
  });
  // Bilder erscheinen, sobald der Speicher sie geladen hat.
  if (typeof GrimoireStore !== 'undefined' && GrimoireStore.subscribe) {
    GrimoireStore.subscribe(() => {
      if ($('flashOverlay').classList.contains('active') && (pending.front || pending.back || shownCard?.frontImg || shownCard?.backImg)) send('refresh');
    });
  }

  Object.assign(window, {
    openDeckView(id, ev) { openDeckView(id, ev); },
    openDeckLearn(id, ev) { openDeckView(id, ev); send('learn'); },
    openDeckStats(id, ev) { openDeckView(id, ev); send('mode', { mode: 'stats' }); },
    closeDeckView: () => send('close'),
    flashSwitchMode: (mode) => send('mode', { mode: String(mode) }),
    flashListSearch: (v) => send('search', { value: String(v ?? '') }),
    flashListFilter: (v) => send('filter', { value: String(v) }),
    flashListSort: (v) => send('sort', { value: String(v) }),
    startLearn: () => send('learn'), exitLearn: () => send('exit-learn'), learnFlip: () => send('flip'), learnGrade: (grade) => send('grade', { grade: String(grade) }),
    deckEditCard: (id) => send('edit', { id: String(id) }), deckSaveCard: () => send('save'), deckCancelEdit: () => send('cancel'),
    deckDeleteCard: (id) => send('delete', { id: String(id) }), deckToggleSuspend: (id) => send('suspend', { id: String(id) }), deckResetProgress: (id) => send('reset', { id: String(id) }),
    deckAttachImage: (side) => send('image-add', { id: side === 'back' ? 'back' : 'front' }), deckImagePicked: onImagePicked, deckRemoveImage: (side) => send('image-remove', { id: side === 'back' ? 'back' : 'front' }),
    deckExportCsv: () => send('export'), deckImportCsv: importCsv, deckSaveOptions: () => send('limits'),
    startGame: (id, cards) => send('play', { id: String(id), cards: cards || null }), exitGame: () => send('exit-game'), gameNext: () => send('next'),
    gamePick: (index) => send('pick', { index }), gameCloze: () => send('cloze'), gameTF: (value) => send('true-false', { value: !!value }),
    gameTapMatch: (side, index) => send('match', { side, index }), gameTapMemory: (index) => send('tile', { index }),
  });
})();
