/* Bedienung fuer tests/browser/run.cjs; laeuft unveraendert gegen beide Fassungen. */
(() => {
  const shots = [], errors = [], times = {};
  window.addEventListener('error', (e) => errors.push(String(e.message)));
  window.addEventListener('unhandledrejection', (e) => errors.push('Promise: ' + (e.reason?.message || e.reason)));
  const wait = (ms = 60) => new Promise((r) => setTimeout(r, ms));
  const $ = (q) => document.querySelector(q);
  const IGNORE = new Set(['onclick', 'checked']); // checked: verglichen wird der lebende Wert
  /* Vergleichbare Fassung: Attribute sortiert, Text zusammengezogen, Eingabewerte dabei. */
  function flat(n) {
    if (!n) return 'fehlt';
    if (n.nodeType === 3) return n.nodeValue.replace(/\s+/g, ' ');
    if (n.nodeType !== 1) return '';
    // Blood gibt der Anhangsleiste im Formular einen eigenen Platz (display:contents).
    if (n.hasAttribute('data-chat-attach')) return n.style.display === 'none' ? flat(n.firstElementChild).replace('class=fw-attach>', 'class=fw-attach|hidden=>') : flat(n.firstElementChild);
    const attrs = [...n.attributes].filter((a) => !IGNORE.has(a.name) && a.name !== 'style' && a.name !== 'value' && !(a.name === 'class' && !a.value))
      .map((a) => a.name + '=' + (a.name === 'class' ? a.value.trim().split(/\s+/).sort().join(' ') : a.value));
    const style = n.style.cssText.replace(/\s/g, ''); if (style) attrs.push('style=' + style);
    if ('value' in n && !['BUTTON', 'OPTION', 'LI'].includes(n.tagName)) attrs.push('.value=' + n.value);
    if (n.checked) attrs.push('.checked'); if (n.disabled) attrs.push('.disabled');
    const kids = [...n.childNodes].map(flat).join('').replace(/> +/g, '>').replace(/ +</g, '<').trim();
    return `<${n.tagName.toLowerCase()} ${attrs.sort().join('|')}>${kids}</>`;
  }
  const shot = (name, ...qs) => shots.push([name, qs.map((q) => flat(typeof q === 'string' ? $(q) : q)).join('\n')]);
  const note = (name, v) => shots.push([name, JSON.stringify(v) ?? 'undefined']);
  const key = (el, k, more) => { const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...more }); el.dispatchEvent(e); return e.defaultPrevented; };
  const type = (el, v) => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); };
  const change = (el, v) => { el.value = v; el.dispatchEvent(new Event('change', { bubbles: true })); };
  const active = () => document.activeElement?.id || document.activeElement?.className || document.activeElement?.tagName;

  async function run() {
    await wait(1200);
    let uuid = 0; crypto.randomUUID = () => 'uuid-' + ++uuid;
    const calls = [];
    for (const f of ['openBookView', 'createNotebook', 'createOfficeDoc', 'libraryPage', 'setActiveFolder', 'openDeckLearn']) window[f] = (...a) => { calls.push([f, ...a]); };
    const replies = {}; const bodies = [];
    const real = window.fetch;
    window.fetch = async (url, init) => {
      const u = String(url), hit = Object.keys(replies).find((k) => u.includes(k));
      if (!hit) return real(url, init);
      bodies.push([hit, JSON.parse(init.body || '{}')]);
      return replies[hit](init);
    };
    const json = (o, status = 200) => new Response(JSON.stringify(o), { status });

    /* Sync-Status */
    const sync = (detail) => window.dispatchEvent(new CustomEvent('federwerk:sync-status', { detail }));
    const STATUS = ['.dash-sidebar .dash-sync', '.office-sidebar .dash-sync', '.dash-topbar .dash-top-status'];
    for (const d of [{ state: 'pending' }, { state: 'success', at: 1.7e12 }, { state: 'realtime', enabled: true, connected: true }, { state: 'success', at: 1.7e12 }, { state: 'error', error: '<b>x</b>' }, { state: 'realtime' }, { state: 'changed' }]) {
      sync(d); await wait(5); shot('sync ' + JSON.stringify(d), ...STATUS);
    }

    /* Dialoge */
    const D = window.FederwerkDialog;
    let p = D.confirm('Wirklich <b>löschen</b>?', { danger: true }), q = D.prompt('Name?', 'Älter', { title: 'Neu', placeholder: 'x', maxLength: 9 });
    shot('dialog confirm', '#fwDlgOverlay'); note('dialog fokus', active());
    note('dialog Tab bleibt frei', key(document.activeElement, 'Tab'));
    note('dialog Enter gefangen', key(document.activeElement, 'Enter')); note('dialog ja', await p);
    shot('dialog prompt', '#fwDlgOverlay'); note('prompt fokus', [active(), getSelection().toString()]);
    $('#fwDlgInput').value = 'Neu ö'; $('#fwDlgOk').click(); note('prompt wert', await q); shot('dialog zu', '#fwDlgOverlay');
    p = D.prompt('Noch mal', 'Älter'); note('prompt vorgabe', $('#fwDlgInput').value); key(document.body, 'Escape'); note('prompt esc', await p);
    const outer = document.createElement('dialog'); document.body.append(outer); outer.showModal();
    p = D.confirm('Im Dialog'); note('im dialog', $('#fwDlgOverlay').parentNode === outer); outer.close(); note('dialog geschlossen', await p); outer.remove();

    /* Startseite */
    const now = Date.now(), card = { front: 'a', back: 'b' };
    state.books = [
      { id: 'b1', title: 'Mathe – Analysis', pages: [{ texts: [{ html: '<p>Integral &amp; Ableitung Zellkern</p>' }], strokes: [], images: [] }, { texts: [], strokes: [], images: [] }], updatedAt: now - 5, folderId: 'f1' },
      { id: 'b2', title: 'Über Straßen', pages: [{ texts: [{ html: 'Mitose im Zellkern' }], strokes: [], images: [] }], updatedAt: now - 3 },
      { id: 'b3', title: '<i>Bio</i> 😀', pages: [], updatedAt: now - 9 }, { id: 'b4', title: '', pages: [], updatedAt: now - 1 },
      { id: 'b5', title: 'Lange Notiz', pages: Array.from({ length: 50 }, () => ({ texts: [], strokes: [], images: [] })), updatedAt: now - 20 },
      { id: 'b6', title: 'Vokabeln', kind: 'flashcards', cards: [card, card], pages: [], updatedAt: now - 30 },
    ];
    state.folders = [{ id: 'f1', name: 'Schule' }, { id: 'f2', name: 'Mathematik' }];
    document.dispatchEvent(new CustomEvent('federwerk:library', { detail: { page: 'home' } })); await wait(5);
    shot('startseite', '#fxHero', '#fxQuick', '.dash-search'); note('seitenwechsel', $('#viewLibrary').classList.contains('fx-enter'));
    $('#fxHero .fx-btn--primary').click(); $('#fxQuick button').click(); $('#fxQuick button:nth-child(3)').click(); await wait(5); note('startseite aufrufe', calls.splice(0));

    /* Palette */
    note('Strg+K gefangen', key(document.body, 'k', { ctrlKey: true })); await wait(5);
    shot('palette leer', '#fxPalette'); note('palette fokus', active());
    const field = $('#fxPaletteInput');
    for (const s of ['m', 'mat', 'uber', 'STRASSE', 'neu', 'zell', 'bio', 'dunkel', 'design', 'auto', 'prs', 'ordner', 'gibtsnicht <x>', '  mathe  ', 'schule', 'a', '😀', 'en']) {
      const t = performance.now(); type(field, s); times.palette = Math.max(times.palette || 0, +(performance.now() - t).toFixed(2));
      shot('palette ' + s, '#fxPalette');
    }
    for (const k of ['ArrowDown', 'ArrowDown', 'ArrowUp', 'ArrowUp', 'ArrowUp', 'Home', 'End']) { note('palette taste ' + k, key(field, k)); shot('palette nach ' + k + shots.length, '#fxPaletteList'); }
    type(field, 'e');
    const rows = document.querySelectorAll('#fxPaletteList [data-row]');
    let t0 = performance.now(); for (let i = 0; i < 100; i++) rows[i % rows.length].dispatchEvent(new PointerEvent('pointermove', { bubbles: true })); times.hover = +((performance.now() - t0) / 100).toFixed(3);
    rows[2].dispatchEvent(new PointerEvent('pointermove', { bubbles: true })); shot('palette maus', '#fxPaletteList');
    type(field, 'mathe analysis'); key(field, 'Enter'); await wait(20); note('palette enter', [calls.splice(0), $('#fxPalette').open]);
    window.FederwerkUX.openPalette('neues text'); await wait(5); shot('palette vorbelegt', '#fxPalette'); $('#fxPaletteList [data-row]').click(); await wait(20); note('palette klick', calls.splice(0));
    window.FederwerkUX.openPalette(); await wait(5); shot('palette mit verlauf', '#fxPalette'); $('#fxPalette').dispatchEvent(new MouseEvent('click', { bubbles: true })); note('palette daneben', $('#fxPalette').open);
    type(field, ''); note('befehle gemerkt', localStorage.getItem('fw-ux-commands'));
    note('? gefangen', key(document.body, '?')); shot('tastenkuerzel', '#fxShortcuts'); $('#fxShortcuts button').click(); note('kuerzel zu', $('#fxShortcuts').open);
    note('/ gefangen', key(document.body, '/')); note('/ fokus', active()); document.activeElement.blur();
    type($('#librarySearch'), 'bio'); $('.dash-search .fx-kbd').click(); await wait(5); note('hinweis oeffnet', [$('#fxPalette').open, field.value]); $('#fxPalette').close(); type($('#librarySearch'), '');

    /* Hinweise */
    const X = window.FederwerkUX; let undone = 0;
    for (const s of ['eins', 'zwei <b>', 'drei']) X.toast(s, { kind: s === 'eins' ? 'warn' : '' });
    const shut = X.toast('vier', { action: { label: 'Zurück', run: () => undone++ } }); await wait(5); shot('hinweise', '#fxToasts');
    $('#fxToasts button').click(); shut(); await wait(5); shot('hinweis geht', '#fxToasts'); await wait(260); shot('hinweis weg', '#fxToasts'); note('rueckgaengig', undone);

    /* Ablegen */
    const files = new DataTransfer(); files.items.add(new File(['x'], 'a.txt'));
    const drag = (n) => window.dispatchEvent(new DragEvent(n, { dataTransfer: files, bubbles: true, cancelable: true }));
    drag('dragenter'); drag('dragenter'); drag('dragleave'); await wait(5); shot('ablage', '.fx-drop'); drag('dragleave'); await wait(5); shot('ablage weg', '.fx-drop');

    /* Einstellungen */
    window.openSettingsPage(); await wait(80); shot('einstellungen', '.fx-settings-nav');
    const body = $('#settingsOverlay .settings-body'); body.scrollTop = body.scrollHeight; await wait(900); note('einstellungen am ende', body.scrollTop + body.clientHeight >= body.scrollHeight - 4); shot('einstellungen unten', '.fx-settings-nav');
    $('#settingsOverlay').classList.remove('active'); await wait(20);

    /* Fokus-Timer */
    const ticks = []; document.addEventListener('federwerk:timer-update', (e) => ticks.push(e.detail));
    window.openFocusTimerSettings(); shot('timer einstellen', '.focus-timer-dialog');
    const form = $('.focus-timer-dialog form'); const el = () => $('.focus-timer-dialog form').elements;
    el().minutes.value = 0; el().seconds.value = 0; $('.focus-timer-dialog form').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true })); shot('timer fehler', '.focus-timer-dialog');
    change(el().mode, 'stopwatch'); shot('timer stoppuhr', '.focus-timer-dialog'); change(el().mode, 'countdown');
    el().minutes.value = 61; el().seconds.value = 5; $('.focus-timer-dialog form').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true })); await wait(5);
    note('timer dialog zu', $('.focus-timer-dialog').open); shot('timer bereit', '.dashboard-timer'); $('#focusToggle').click(); await wait(5); shot('timer laeuft', '.dashboard-timer');
    note('timer meldungen', ticks); const n = ticks.length; await wait(700); note('timer tickt', ticks.length - n >= 2); $('#focusToggle').click(); await wait(5); note('timer pausiert', $('.dashboard-timer').hidden); $('#focusReset').click(); shot('timer zurueck', '.dashboard-timer');
    window.openFocusTimerSettings(); shot('timer erneut', '.focus-timer-dialog'); $('.focus-timer-dialog [data-cancel]').click(); note('timer gespeichert', Object.keys(JSON.parse(sessionStorage.getItem('fw-focus-timer-v1') || '{}')).sort());

    /* Home-Chat */
    const chatKeys = () => JSON.parse(JSON.stringify(JSON.parse((globalThis.FederwerkScope?.storage || localStorage).getItem('federwerk.homeChat.v1') || '{}'), (k, v) => (k === 'at' || k === 'updated' ? 1 : v)));
    replies['chatgpt/status'] = () => json({ connected: false, canStart: true, mode: 'personal' });
    window.toggleHomeChat(); await wait(40); shot('chat lokal', '#fwHomeChat'); note('chat offen', [document.body.classList.contains('fw-home-chat-open'), active()]);
    const input = () => $('[data-chat-input]'); const submit = () => key(input(), 'Enter');
    type(input(), 'Erste Zeile\nzweite <b>'); shot('chat entwurf', '#fwHomeChat'); note('chat umbruch', key(input(), 'Enter', { shiftKey: true })); note('chat enter', submit()); await wait(20); shot('chat gesendet', '#fwHomeChat'); note('chat gespeichert', chatKeys());
    $('[data-provider-action=start]').click(); await wait(20); shot('chat port fehlt', '#fwHomeChat');
    $('[data-chat-new]').click(); await wait(5); shot('chat neu', '#fwHomeChat'); $('[data-suggestion]').click(); await wait(5); shot('chat vorschlag', '#fwHomeChat'); note('chat cursor', [active(), input().selectionStart]);
    window.toggleHomeChat(); shot('chat zu', '#fwHomeChat');
    replies['chatgpt/status'] = () => json({ connected: true, connection: 'c1', mode: 'approved', models: [{ slug: 'm1', display_name: 'Eins' }, { slug: 'm2', display_name: 'Zwei' }] });
    window.toggleHomeChat(); await wait(40); shot('chat verbunden', '#fwHomeChat'); change($('[data-provider] select'), 'm2'); shot('chat modell', '[data-provider]');
    replies['chatgpt/send'] = async () => { await wait(40); return json({ text: 'Antwort ä\n**fett**' }); };
    type(input(), 'Frage'); submit(); await wait(10); shot('chat wartet', '#fwHomeChat'); await wait(80); shot('chat antwort', '#fwHomeChat');
    replies['chatgpt/send'] = () => json({ error: 'Limit erreicht' }, 429); type(input(), 'Nochmal'); submit(); await wait(40); shot('chat fehler', '#fwHomeChat');
    await window.eval('0');
    const homeFile = $('#fwHomeChat input[type=file]'); const dt = new DataTransfer(); dt.items.add(new File(['Zeile eins\nZeile zwei'], 'notiz.txt', { type: 'text/plain' })); dt.items.add(new File(['x'], 'x.exe'));
    homeFile.files = dt.files; homeFile.dispatchEvent(new Event('change', { bubbles: true })); await wait(200); shot('chat anhang', '#fwHomeChat .fw-attach', '[data-provider]');
    replies['chatgpt/send'] = () => json({ text: 'gesehen' }); type(input(), 'Was steht da?'); submit(); await wait(700); shot('chat anhang gesendet', '#fwHomeChat');
    note('chat anfragen', bodies.splice(0).map(([u, b]) => [u, JSON.parse(JSON.stringify(b, (k, v) => (k === 'images' ? v.length : v)))])); note('chat verlauf', chatKeys());
    replies['chatgpt/status'] = () => { throw new TypeError('x'); }; window.dispatchEvent(new CustomEvent('federwerk:account-change')); await wait(60); shot('chat dienst weg', '[data-provider]');
    key(document.body, 'Escape'); note('chat esc', $('#fwHomeChat').classList.contains('is-open')); bodies.length = 0;

    /* Update-Leiste: der Autocheck laeuft 6 s nach dem Start. */
    const cmds = []; let broken = true;
    window.__TAURI_INTERNALS__ = { invoke: async (c) => { cmds.push(c); if (c === 'update_install' && broken) { broken = false; throw new Error('x'); } return c === 'update_prepare' ? '9.9.9' : null; } };

    /* KI-Chat mit Anhangsleiste */
    const C = window.FederwerkChat; C.open(); await wait(60); shot('ki offen', '#aiChatOverlay'); note('ki fokus', active());
    const pick = $('#aiChatOverlay .fw-attach select'); pick.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); await wait(5); shot('ki auswahl', pick);
    change(pick, 'b5'); await wait(5); shot('ki anhang', '#aiChatOverlay .fw-attach');
    const numbers = () => document.querySelectorAll('#aiChatOverlay .fw-attach__chip input');
    change(numbers()[1], '999'); shot('ki bereich', '#aiChatOverlay .fw-attach'); change(numbers()[0], '50'); change(numbers()[1], ''); change(numbers()[0], '50'); shot('ki bereich 2', '#aiChatOverlay .fw-attach');
    $('#aiChatOverlay .fw-attach__chip button').click(); shot('ki anhang weg', '#aiChatOverlay .fw-attach');
    const stream = (parts, pause = 15) => () => new Response(new ReadableStream({ async start(c) { for (const s of parts) { c.enqueue(new TextEncoder().encode(s)); await wait(pause); } c.close(); } }));
    const delta = (d) => 'data: ' + JSON.stringify({ choices: [{ delta: d }] }) + '\n';
    replies['/api/ai/chat'] = stream([delta({ reasoning_content: 'hm' }), delta({ content: 'Der Zell' }) + ': ping\ndata: {"choi', 'ces":[{"delta":{"content":"kern <i>"}}]}\n', 'data: [DONE]\n'], 40);
    type($('#aiChatInput'), 'Was ist der Zellkern?'); note('ki enter', key($('#aiChatInput'), 'Enter')); await wait(20); shot('ki denkt', '#aiChatOverlay'); await wait(300); shot('ki antwort', '#aiChatOverlay'); note('ki zuletzt', C.latestAnswer());
    replies['/api/ai/chat'] = stream(['data: {}\n']); type($('#aiChatInput'), 'leer'); C.send(); await wait(80); shot('ki ohne antwort', '#aiChatMessages');
    for (const s of [401, 403, 404, 500]) { replies['/api/ai/chat'] = () => json({ error: 'E' + s }, s); type($('#aiChatInput'), 'f' + s); $('#aiChatSend').click(); await wait(40); shot('ki fehler ' + s, '#aiChatOverlay'); }
    change(pick, 'b1'); await wait(5); replies['/api/ai/chat'] = stream([delta({ content: 'ok' })]); type($('#aiChatInput'), 'mit Seiten'); C.send(); await wait(900); shot('ki mit anhang', '#aiChatOverlay');
    note('ki anfragen', bodies.splice(0).map(([u, b]) => JSON.parse(JSON.stringify(b, (k, v) => (k === 'images' ? v.length : v)))));
    $('.ai-chat-source')?.click(); await wait(5); note('ki quelle', [calls.splice(0), $('#aiChatOverlay').classList.contains('active')]);
    C.open(); C.clear(); await wait(60); shot('ki geleert', '#aiChatOverlay'); key($('#aiChatInput'), 'Escape'); note('ki esc', $('#aiChatOverlay').classList.contains('active'));
    for (let i = 0; i < 80 && !$('#fw-update-banner'); i++) await wait(100);
    const banner = () => shot('update ' + shots.length, '#fw-update-banner'), button = (i) => document.querySelectorAll('#fw-update-banner button')[i];
    banner(); note('update oben', document.body.firstChild === $('#fw-update-banner'));
    window.GrimoireStore.saveVerified = async () => true; C.open(); button(0).click(); await wait(60); banner(); C.close();
    button(0).click(); await wait(80); banner(); button(0).click(); await wait(80); banner(); note('update befehle', [cmds, document.body.inert]);
  }
  window.addEventListener('load', () => run().catch((e) => errors.push('SCHRITT: ' + e.message + ' ' + String(e.stack).split('\n').slice(0, 3).join(' | '))).then(async () => {
    localStorage.clear(); sessionStorage.clear();
    const answer = await (await XHR(JSON.stringify({ shots, errors, times })));
    if (answer === 'next') location.replace('/');
  }));
  const XHR = (body) => new Promise((done) => { const x = new XMLHttpRequest(); x.open('POST', '/__result'); x.onload = () => done(x.responseText); x.send(body); });
})();
