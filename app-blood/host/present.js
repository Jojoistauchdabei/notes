/* Huelle um Blood (src/present.blood, Control). Schnittstelle wie js/present.js.
 *
 * In Blood: laeuft eine Show, Deck, Position, Blaettern, Neuabgleich nach Aenderungen am
 * Dokument, Statustext. Hier: Presentation API, Fenster, BroadcastChannel, die Folie
 * selbst (Striche und data-URLs) und der Laser im Bildtakt. */
(function () {
  'use strict';

  const Dom = globalThis.FederDom || window.FederDom;
  let on = false;          // Spiegel des Automaten, damit der Laser nicht je Bewegung fragt
  let conn = null;         // PresentationConnection (Presentation API)
  let win = null;          // Fensterproxy (Fallback)
  let bc = null;           // BroadcastChannel (Fallback)
  let laserRaf = 0, laserLast = null, flashTimer = 0;

  function F() { return (typeof FederwerkPresentFlow !== 'undefined') ? FederwerkPresentFlow : null; }

  /* Was kann dieser Browser? */
  function env() {
    return {
      secure: window.isSecureContext,
      presentationRequest: typeof window.PresentationRequest === 'function',
      broadcastChannel: typeof window.BroadcastChannel === 'function',
      windowOpen: typeof window.open === 'function',
    };
  }

  /* Läuft bereits eine Show → beenden, sonst starten. */
  function toggle() {
    if (on) { stop(); return true; }
    start().then(function (started) { if (!started) flash('Präsentieren geht hier nicht – Seite über https:// öffnen.'); });
    return true;
  }

  function flash(msg) {
    try {
      var chip = document.getElementById('presentChip');
      if (!chip) return;
      chip.hidden = false;
      chip.textContent = msg;
      if (flashTimer) { try { clearTimeout(flashTimer); } catch { /* ignore */ } }
      flashTimer = setTimeout(function () { flashTimer = 0; showChrome(chrome); }, 6000);
    } catch { /* Chrome optional */ }
  }

  /* Relative URL der Empfängerseite – nebenbei, muss sie im selben Verzeichnis
   * wie index.html liegen, sonst findet sie der Bildschirmdialog nicht. */
  function receiverUrl() {
    try { return new URL(F().RECEIVER_PAGE, document.baseURI).href; }
    catch { return F().RECEIVER_PAGE; }
  }

  /* ---------------------------------------------------------------- Ausgabe */

  function send(msg) {
    if (!msg) return;
    if (conn) { try { conn.send(JSON.stringify(msg)); } catch { /* Verbindung zu */ } }
    if (bc) { try { bc.postMessage(msg); } catch { /* Kanal zu */ } }
  }

  /* Seitenliste des Buchs und die gelesene Seite – mehr braucht der Automat nicht. */
  function survey() {
    const b = openBook(), pages = (b && b.pages) || [];
    let pid;
    try { pid = activePageId(); } catch { /* Start vorne */ }
    return {
      ids: pages.map((p) => (p && p.id != null ? String(p.id) : '')),
      start: Math.max(0, pages.findIndex((p) => p && p.id === pid)),
      title: pages.length ? String(b.title || 'Federwerk') : '',
    };
  }

  /* Bild-/PDF-Bytes für den zweiten Schirm auflösen.
   *
   * Wichtig: `blob:`-URLs sind an das Dokument gebunden, das sie erzeugt hat –
   * im Empfängerfenster wären sie tot. Deshalb wird immer zu einer dataURL
   * aufgelöst (GrimoireStore.dataUrl), auch wenn im Hauptfenster bereits eine
   * funktionierende objectURL existiert. Kostet Base64-Ballast, ist aber der
   * einzige Weg, der über beide Transporte trägt. */
  function assetUrl(ref) {
    if (!ref) return Promise.resolve(null);
    if (typeof ref === 'string' && ref.indexOf('data:') === 0) return Promise.resolve(ref);
    try {
      if (typeof GrimoireStore !== 'undefined' && GrimoireStore.dataUrl) {
        return Promise.resolve(GrimoireStore.dataUrl(ref)).then(function (du) { return du || null; }).catch(function () { return null; });
      }
    } catch { /* Store optional */ }
    return Promise.resolve(null);
  }

  function cleanHtml(html) {
    try {
      if (typeof GrimoireSanitize !== 'undefined' && GrimoireSanitize.sanitizeHtml) return GrimoireSanitize.sanitizeHtml(html);
    } catch { /* Fallback unten */ }
    return String(html == null ? '' : html).replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  /* Eine Seite in ein Folien-Paket. Alles, was der Empfänger zum Zeichnen
   * braucht, steckt hier – er kennt das Dokument nicht und darf es nicht
   * kennen (auf dem Apple TV gibt es keine Datenbank). */
  function buildSlide(k) {
    var b = openBook();
    if (!b || !b.pages || !b.pages[k]) return Promise.resolve(null);
    var p = b.pages[k];
    var f = F();
    var dims = f.DEFAULT_DIMS;
    try { dims = pageDimsOf(p, b.paper) || dims; } catch { /* Default A4 */ }
    var paper = [];
    try {
      if (typeof FederwerkPaper !== 'undefined' && FederwerkPaper.cssClasses) paper = FederwerkPaper.cssClasses(b.paper) || [];
    } catch { /* ohne Vorlage: glatt */ }
    return Promise.all([
      assetUrl(p.bg),
      Promise.all((p.images || []).map(function (im) {
        return assetUrl(im.src).then(function (src) { return { x: im.x, y: im.y, w: im.w, src: src }; });
      })),
    ]).then(function (assets) {
      return {
        t: 'slide',
        k: k,
        title: b.title || '',
        w: dims.w,
        h: dims.h,
        paper: paper,
        bg: assets[0],
        strokes: p.strokes || [],
        texts: (p.texts || []).map(function (t) {
          return { x: t.x, y: t.y, html: cleanHtml(t.html), fontSize: t.fontSize, color: t.color, align: t.align };
        }),
        images: assets[1],
      };
    });
  }

  /* Inhaltsschlüssel: billiger Fingerabdruck, damit ein Neusenden nur bei
   * echter Änderung passiert. Zählt Striche/Textfelder/Bilder und den Zeitstempel
   * des letzten Strichs – deckt Zeichnen, Radieren, Undo und Import ab. */
  function contentKey() {
    try {
      var p = currentPage();
      if (!p) return '';
      var st = p.strokes || [];
      var tail = st.length ? (st[st.length - 1].updatedAt || 0) : 0;
      return [p.id, st.length, (p.texts || []).length, (p.images || []).length, p.bg || '', tail].join('|');
    } catch { return ''; }
  }

  /* ------------------------------------------------- Auftraege des Automaten */

  let chrome = { on: false, text: '' };
  function showChrome(c) {
    try {
      const chip = document.getElementById('presentChip');
      if (chip) { chip.hidden = !c.on; chip.textContent = c.text; }
      const btn = document.getElementById('presentBtn');
      if (btn) { btn.setAttribute('aria-pressed', String(c.on)); btn.classList.toggle('picked', c.on); }
    } catch { /* Chrome optional */ }
  }
  function forget() {
    conn = null; win = null; bc = null;
    if (laserRaf) { try { cancelAnimationFrame(laserRaf); } catch { /* ignore */ } laserRaf = 0; }
    laserLast = null;
  }
  let starting = null; // Ergebnis des gerade ausgeloesten Starts
  const drive = Dom.automat('present-control', {
    chrome(c) { on = c.on; chrome = c; showChrome(c); },
    send,
    slide(k) {
      drive('key', { key: contentKey() });
      buildSlide(k).then((slide) => { if (slide) { ready = slide; drive('built', { k }); ready = null; } });
    },
    show() { send(ready); },
    survey: () => { const p = currentPage(); return { ...survey(), id: p ? String(p.id) : '\0' }; },
    boundary() { try { if (typeof flowBoundaryFeedback === 'function') flowBoundaryFeedback(activePaneIdx()); } catch { /* optional */ } },
    follow(id) {
      try {
        const target = openBook().pages.find((p) => p && String(p.id) === id);
        if (target) activatePanePage(activePaneIdx(), target.id);
      } catch { /* Hauptfenster folgt nicht, Schirm schon */ }
    },
    'open-window'() { starting = Promise.resolve(openWindowChannel(F())); },
    'open-screen'() {
      starting = requestPresentation(F()).then(adoptConnection).then(() => true, (e) => abort(e));
    },
    hangup() {
      for (const x of [conn, win, bc]) if (x) { try { x.close(); } catch { /* ignore */ } }
      forget();
    },
    forget,
  });
  let ready = null; // fertige Folie, waehrend der Automat ueber sie entscheidet

  /* Start asynchron, weil die Verfügbarkeit abgefragt wird, bevor der
   * Bildschirmdialog aufgeht. Eine Ablehnung im Dialog bleibt eine Ablehnung:
   * dann wird NICHT automatisch das zweite Fenster geöffnet. */
  function start() {
    if (on) return Promise.resolve(true);
    const f = F();
    if (!f) return Promise.resolve(false);
    let t;
    try { t = f.detectTransport(env()); } catch { return Promise.resolve(false); }
    if (!t.canLoop) return Promise.resolve(false);
    starting = null;
    drive('start', { mode: t.mode, ...survey() });
    return starting || Promise.resolve(false);
  }

  /* Verfügbarkeit prüfen, dann den Dialog öffnen. Fehlt `getAvailability()`
   * (nicht überall vorhanden), wird einfach gefragt – dann kommt eben der
   * Browserdialog und der Nutzer entscheidet. */
  function requestPresentation(f) {
    return Promise.resolve()
      .then(function () {
        var req = new window.PresentationRequest(receiverUrl());
        if (typeof req.getAvailability !== 'function') return null;
        return req.getAvailability().then(function (a) { return a && a.value === false ? false : null; });
      })
      .then(function (noDisplay) {
        if (noDisplay === false) {
          // Kein Bildschirmdialog sinnvoll -> Fenster-Fallback. `start()` ist
          // noch in derselben Nutzer-Interaktion, das Popup wird also nicht
          // blockiert.
          openWindowChannel(f);
          return null;
        }
        return new window.PresentationRequest(receiverUrl()).start();
      });
  }

  function adoptConnection(c) {
    if (!c) return;
    if (!on) { try { c.close(); } catch { /* ignore */ } return; }
    conn = c;
    wireConnection(c);
  }

  /* Fenster-Fallback (Safari -> Apple TV über AirPlay). */
  function openWindowChannel(f) {
    drive('window');
    win = window.open(f.RECEIVER_PAGE, 'federwerk-present', 'popup,width=1280,height=720');
    if (!win) return abort(new Error('Popup blockiert'));
    try { bc = new window.BroadcastChannel(f.CHANNEL); } catch (e) { return abort(e); }
    wireChannel();
    try { win.focus(); } catch { /* Popup darf den Fokus nicht erzwingen */ }
    return true;
  }

  /* Start scheitert (Dialog abgebrochen, Popup-Blocker): vollständig zurückrollen. */
  function abort(err) {
    if (err && typeof console !== 'undefined' && console.warn) console.warn('Praesentation nicht gestartet:', err && err.message ? err.message : err);
    drive('gone');
    return false;
  }
  function stop() {
    if (!on) return false;
    drive('stop');
    return true;
  }

  /* ------------------------------------------------------------- Haken aus app.js */

  /* Bei jedem Seitenwechsel (setActivePageId): das Hauptfenster steuert die Show. */
  function onPage(pageId) {
    if (on) drive('page', { ...survey(), id: String(pageId) });
  }
  /* Nach jedem inhaltlichen Neuzeichnen der aktiven Seite. */
  function onCanvas() {
    if (on) drive('canvas', { key: contentKey() });
  }

  /* Wird vom Laserpointer gefüttert (laserPushFor), in Seitenkoordinaten.
   * Normiert auf 0..1, weil der Empfänger die Seite in unbekannter Größe
   * zeigt – Quadrat-Pixel würden auf einem 4K-Fernseher danebenliegen.
   * Pro Frame höchstens eine Nachricht. */
  function onLaser(paneIdx, pos) {
    if (!on) return;
    var d = null;
    try { d = (typeof paneDims === 'function') ? paneDims(paneIdx) : null; } catch { d = null; }
    if (!d || !d.w || !d.h) return;
    laserLast = { nx: pos.x / d.w, ny: pos.y / d.h };
    if (!laserRaf) {
      laserRaf = requestAnimationFrame(function () {
        laserRaf = 0;
        if (laserLast) send({ t: 'laser', nx: laserLast.nx, ny: laserLast.ny });
      });
    }
  }

  /* ------------------------------------------------------------- Verdrahtung */

  function handleMessage(data) {
    // Die Presentation API transportiert nur Text, der BroadcastChannel Objekte.
    if (typeof data === 'string') { try { data = JSON.parse(data); } catch { return; } }
    if (!data || typeof data !== 'object') return;
    drive('message', { t: data.t, dir: Number(data.dir), n: Number(data.n), on: !!data.on });
  }

  function wireConnection(c) {
    try {
      c.addEventListener('message', function (ev) { handleMessage(ev && ev.data); });
      c.addEventListener('close', function () { drive('gone'); });
    } catch { /* Verbindung ohne Events: trotzdem nutzbar */ }
  }

  function wireChannel() {
    try {
      bc.addEventListener('message', function (ev) { handleMessage(ev && ev.data); });
    } catch { /* ignore */ }
  }

  window.FederwerkPresent = {
    onPage: onPage,
    onCanvas: onCanvas,
    onLaser: onLaser,
  };
  // Flach exportiert für die onclick-Attribute in index.html.
  window.presentStop = stop;
  window.presentToggle = toggle;
})();
