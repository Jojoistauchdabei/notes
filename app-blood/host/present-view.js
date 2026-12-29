/* Huelle um Blood (src/present.blood, Screen). Empfaenger wie js/present-view.js.
 *
 * In Blood: Zaehler, Tasten und Klicks, Schwarzbild, Laser an/aus, wann der Wartetext
 * weicht. Hier: Transport, Canvas, Bilder und Textfelder (sanitize.js), Laserspur, Vollbild. */
(function () {
  'use strict';

  var Dom = globalThis.FederDom || window.FederDom;
  var F = FederwerkPresentFlow;
  var Laser = GrimoireLaser;
  var Ink = FederwerkInk;

  /* Höchstzahl Pixel im Canvas-Backing. Ohne Deckel würde eine 2400px-Seite auf
   * einem 4K-Schirm ein 2400×3400-Backing verlangen – der Browser weigert sich
   * dann, das Blatt bleibt schwarz. Dieselbe Größenordnung wie in der App. */
  var MAX_PIXELS = 9e6;
  var DPR_CAP = 2;

  /* Leiste nach 3 s ohne Eingabe aus – bei einer Show stört eine dauerhaft
   * sichtbare Bedienleiste mehr als eine verschwundene. */
  var BAR_HIDE_MS = 3000;

  var conn = null;        // PresentationConnection
  var bc = null;          // BroadcastChannel

  var slide = null;       // aktuell angezeigte Folie
  var laserEnabled = false;
  var trail = [];
  var laserRaf = 0;
  var barTimer = 0;

  var el = {};
  function $(id) { return document.getElementById(id); }

  /* ------------------------------------------------------------- Transport */

  function isReceiverContext() {
    try { return !!(navigator.presentation && navigator.presentation.receiver); }
    catch { return false; }
  }

  function send(msg) {
    if (!msg) return;
    if (conn) { try { conn.send(JSON.stringify(msg)); } catch { /* Verbindung zu */ } }
    if (bc) { try { bc.postMessage(msg); } catch { /* Kanal zu */ } }
  }

  /* Erst versuchen, über die Presentation API an einen bereits laufenden
   * Steuergerät-Anschluss zu kommen. Schlägt das fehl (kein Receiver im
   * Kontext – der Normalfall im zweiten Fenster), auf den BroadcastChannel. */
  function connect() {
    if (isReceiverContext()) {
      try {
        navigator.presentation.receiver.connectionList.then(function (list) {
          if (list && list.connections && list.connections.length) bind(list.connections[0]);
          listenForMore(list);
        }, function () { openChannel(); });
        return;
      } catch { /* weiter unten */ }
    }
    openChannel();
  }

  function listenForMore(list) {
    try {
      if (list && list.addEventListener) {
        list.addEventListener('connectionavailable', function (ev) { bind(ev && ev.connection); });
      }
    } catch { /* ignore */ }
  }

  function bind(c) {
    if (!c) return;
    conn = c;
    try {
      c.addEventListener('message', function (ev) { onMessage(ev && ev.data); });
      c.addEventListener('close', function () { setWait('Die Verbindung zum Hauptfenster wurde getrennt.'); teardown(); });
    } catch { /* ignore */ }
    send({ t: 'hello' });
  }

  function openChannel() {
    if (typeof BroadcastChannel !== 'function') {
      setWait('Dieser Browser kann den Kanal nicht öffnen (kein BroadcastChannel).');
      return;
    }
    try { bc = new BroadcastChannel(F.CHANNEL); } catch (e) { setWait('Kanal nicht verfügbar: ' + (e && e.message ? e.message : e)); return; }
    try { bc.addEventListener('message', function (ev) { onMessage(ev && ev.data); }); } catch { /* ignore */ }
    send({ t: 'hello' });
  }

  function teardown() {
    conn = null;
    if (bc) { try { bc.close(); } catch { /* ignore */ } bc = null; }
  }

  /* -------------------------------------------------------------- Nachrichten */

  function onMessage(data) {
    // Die Presentation API transportiert nur Text, der BroadcastChannel Objekte.
    if (typeof data === 'string') { try { data = JSON.parse(data); } catch { return; } }
    if (!data || typeof data !== 'object') return;
    switch (data.t) {
      case 'deck': drive('deck', { n: Array.isArray(data.ids) ? data.ids.length : 0, index: Number(data.index), title: String(data.title || '') }); break;
      case 'slide': showSlide(data); break;
      case 'laser': onLaser(data); break;
      case 'black': drive('remote-black', { on: !!data.on }); break;
      case 'bye': leave(); break;
      default: break;
    }
    wake();
  }

  function showSlide(s) {
    slide = s;
    drive('slide', { k: typeof s.k === 'number' ? s.k : null });
    render(s);
  }

  var keyEvent = null;
  var drive = Dom.automat('present-screen', {
    send: send,
    count: function (text) { if (el.count) el.count.textContent = text; },
    title: function (text) { if (el.title) el.title.textContent = text; },
    waiting: function (show) { if (el.wait) el.wait.hidden = !show; },
    black: function (v) {
      if (el.root) el.root.classList.toggle('present-black', v);
      if (el.blackBtn) el.blackBtn.classList.toggle('picked', v);
    },
    laser: function (v) {
      laserEnabled = v;
      if (!v) clearLaser();
      if (el.laserBtn) el.laserBtn.classList.toggle('picked', v);
    },
    wake: wake,
    'hide-bar': function () { if (el.bar) el.bar.hidden = true; },
    prevent: function () { if (keyEvent) keyEvent.preventDefault(); },
    fullscreen: toggleFullscreen,
    leave: leave,
  });

  function leave() {
    try { window.close(); } catch { /* Popup lässt sich nicht selbst schließen */ }
    setWait('Die Präsentation wurde beendet.');
    teardown();
  }

  /* ---------------------------------------------------------------- Rendern */

  /* Maße kommen aus der Leitung und sind damit nicht vertrauenswürdig –
   * `safeDims` lässt Müll durchfallen, statt die Seite zu sprengen. */
  function dimsOf(s) { return F.safeDims(s) || F.DEFAULT_DIMS; }

  /* Seite in den Schirm einpassen. Anders als im Hauptfenster (dort leitet
   * `measureFlow` die Breite aus der Höhe ab) wird hier gegen BEIDE Achsen
   * gerechnet – auf einem 16:9-Fernseher darf eine A4-Seite weder oben und
   * unten noch seitlich abgeschnitten werden. */
  function fit() {
    if (!slide) return;
    var d = dimsOf(slide);
    var root = el.root;
    var w = (root && root.clientWidth) || window.innerWidth || 0;
    var h = (root && root.clientHeight) || window.innerHeight || 0;
    var size = F.fitPage(d, w, h, 24);
    var page = el.page;
    if (!page) return;
    page.style.width = size.w + 'px';
    page.style.height = size.h + 'px';
    sizeCanvas(el.canvas, d);
    sizeCanvas(el.laser, d);
  }

  function sizeCanvas(cv, d) {
    if (!cv) return null;
    var dpr = Math.min(DPR_CAP, window.devicePixelRatio || 1);
    var scale = dpr;
    // Backing nie größer als sinnvoll: sonst verlangt eine 2400px-Seite auf
    // einem 4K-Schirm ein 2400×3400-Backing, und der Browser weigert sich –
    // die Seite bleibt dann schwarz.
    var over = (d.w * dpr) * (d.h * dpr);
    if (over > MAX_PIXELS) scale = dpr * Math.sqrt(MAX_PIXELS / over);
    var backW = Math.max(1, Math.round(d.w * scale));
    var backH = Math.max(1, Math.round(d.h * scale));
    if (cv.width !== backW) cv.width = backW;
    if (cv.height !== backH) cv.height = backH;
    var ctx = cv.getContext('2d');
    // Kontext in Seitenkoordinaten: drawStroke rechnet in d.w × d.h, der
    // Laser in dasselbe System. CSS zieht das Element auf die eingepasste
    // Größe – dadurch bleibt die Tinte auf jedem Schirm scharf.
    if (ctx) ctx.setTransform(backW / d.w, 0, 0, backH / d.h, 0, 0);
    return ctx;
  }

  function clearCanvas(cv) {
    var ctx = cv && cv.getContext('2d');
    if (!ctx) return;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, cv.width, cv.height);
    ctx.restore();
  }

  function render(s) {
    fit();

    // Papier-Optik: die Klasse `.stage` plus die Vorlagen-Klassen des Dokuments
    // kommen aus css/styles.css, damit Schirm und Notizbuch gleich aussehen.
    if (el.page) {
      var cls = ['stage', 'present-page'];
      if (Array.isArray(s.paper)) s.paper.forEach(function (c) { if (typeof c === 'string') cls.push(c); });
      el.page.className = cls.join(' ');
    }
    if (el.bg) el.bg.style.backgroundImage = s.bg ? ('url("' + String(s.bg).replace(/"/g, '%22') + '")') : '';

    // Tinte
    if (el.canvas) {
      var ctx = el.canvas.getContext('2d');
      clearCanvas(el.canvas);
      if (Array.isArray(s.strokes)) {
        s.strokes.forEach(function (st) { try { Ink.drawStroke(ctx, st); } catch { /* kaputter Strich */ } });
      }
    }

    // Bilder
    if (el.img) {
      el.img.innerHTML = '';
      if (Array.isArray(s.images)) {
        s.images.forEach(function (im) {
          if (!im || !im.src) return;
          var d2 = document.createElement('div');
          d2.className = 'img-item';
          d2.style.left = (Number(im.x) || 0) * 100 + '%';
          d2.style.top = (Number(im.y) || 0) * 100 + '%';
          d2.style.width = (Number(im.w) || 0.3) * 100 + '%';
          d2.style.aspectRatio = 'auto';
          var img = document.createElement('img');
          img.src = im.src;
          img.alt = '';
          img.draggable = false;
          img.style.height = 'auto';
          d2.appendChild(img);
          el.img.appendChild(d2);
        });
      }
    }

    // Textfelder: auch auf dem Empfänger erneut sanitizen.
    if (el.text) {
      el.text.innerHTML = '';
      if (Array.isArray(s.texts)) {
        s.texts.forEach(function (t) {
          if (!t) return;
          var d2 = document.createElement('div');
          d2.className = 'text-box';
          d2.style.left = (Number(t.x) || 0) * 100 + '%';
          d2.style.top = (Number(t.y) || 0) * 100 + '%';
          d2.style.maxWidth = '86%';
          if (t.fontSize) d2.style.fontSize = t.fontSize + 'px';
          if (t.color) d2.style.color = t.color;
          if (t.align) d2.style.textAlign = t.align;
          const html = typeof t.html === 'string' ? t.html : '';
          // Treat every received slide as untrusted, even if the controller
          // normally sanitizes it. Never fall back to inserting raw HTML.
          try {
            if (typeof GrimoireSanitize !== 'undefined' && GrimoireSanitize.sanitizeHtml) {
              d2.innerHTML = GrimoireSanitize.sanitizeHtml(html);
            } else d2.textContent = html;
          } catch { d2.textContent = html; }
          el.text.appendChild(d2);
        });
      }
    }

    clearLaser();
  }

  /* ----------------------------------------------------------------- Laser */

  function onLaser(d) {
    if (!laserEnabled) return;
    if (!d || !isFinite(d.nx) || !isFinite(d.ny)) return;
    var dim = dimsOf(slide);
    trail = Laser.push(trail, { x: d.nx * dim.w, y: d.ny * dim.h, t: Date.now() });
    scheduleLaser();
  }

  function scheduleLaser() {
    if (laserRaf) return;
    try { laserRaf = requestAnimationFrame(drawLaser); }
    catch { laserRaf = 0; drawLaser(); }
  }

  function drawLaser() {
    laserRaf = 0;
    var cv = el.laser;
    if (!cv) return;
    var ctx = cv.getContext('2d');
    if (!ctx) return;
    clearCanvas(cv);
    var dim = dimsOf(slide);
    var now = Date.now();
    var fade = Laser.FADE_MS;
    trail = Laser.prune(trail, now, fade);
    if (!trail.length) return;
    var col = Laser.COLOR;
    var dot = Laser.DOT_R;
    ctx.save();
    ctx.lineWidth = Math.max(3, dim.w * 0.006);
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.strokeStyle = col;
    for (var i = 1; i < trail.length; i++) {
      var a = Laser.alphaFor(now - trail[i].t, fade);
      if (a <= 0) continue;
      ctx.globalAlpha = a * 0.6;
      ctx.beginPath();
      ctx.moveTo(trail[i - 1].x, trail[i - 1].y);
      ctx.lineTo(trail[i].x, trail[i].y);
      ctx.stroke();
    }
    var head = trail[trail.length - 1];
    var ha = Laser.alphaFor(now - head.t, fade);
    if (ha > 0) {
      ctx.globalAlpha = ha;
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(head.x, head.y, dot, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
    scheduleLaser(); // bis zum Verblassen weiterzeichnen
  }

  function clearLaser() {
    trail = [];
    if (laserRaf) { try { cancelAnimationFrame(laserRaf); } catch { /* ignore */ } laserRaf = 0; }
    clearCanvas(el.laser);
  }

  function toggleFullscreen() {
    try {
      if (document.fullscreenElement) { document.exitFullscreen(); return; }
      var p = document.documentElement;
      if (p.requestFullscreen) p.requestFullscreen();
    } catch { /* Vom Browser abgelehnt: dann bleibt es beim Fenster */ }
  }

  /* ---------------------------------------------------------------- Leiste */

  function wake() {
    if (el.bar) el.bar.hidden = false;
    if (barTimer) { try { clearTimeout(barTimer); } catch { /* ignore */ } }
    barTimer = setTimeout(function () { drive('idle'); }, BAR_HIDE_MS);
  }

  function setWait(html) {
    if (!el.wait) return;
    el.wait.hidden = false;
    el.wait.innerHTML = '<div class="present-wait-card">' + html + '</div>';
  }

  /* ------------------------------------------------------------------ Start */

  function init() {
    el.root = $('presentRoot');
    el.page = $('presentPage');
    el.bg = el.page ? el.page.querySelector('[data-part="bgLayer"]') : null;
    el.canvas = el.page ? el.page.querySelector('[data-part="drawCanvas"]') : null;
    el.img = el.page ? el.page.querySelector('[data-part="imgLayer"]') : null;
    el.text = el.page ? el.page.querySelector('[data-part="textLayer"]') : null;
    el.laser = $('presentLaser');
    el.bar = $('presentBar');
    el.count = $('presentCount');
    el.title = $('presentTitle');
    el.wait = $('presentWait');
    el.prevBtn = $('presentPrevBtn');
    el.nextBtn = $('presentNextBtn');
    el.blackBtn = $('presentBlackBtn');
    el.laserBtn = $('presentLaserBtn');
    el.fullBtn = $('presentFullBtn');
    el.exitBtn = $('presentExitBtn');

    on(el.prevBtn, 'click', function () { drive('prev'); });
    on(el.nextBtn, 'click', function () { drive('next'); });
    on(el.blackBtn, 'click', function () { drive('black'); });
    on(el.laserBtn, 'click', function () { drive('laser'); });
    on(el.fullBtn, 'click', toggleFullscreen);
    on(el.exitBtn, 'click', leave);

    // Klick irgendwo blättert weiter – wie auf jeder Bühne. Nur die Leiste
    // und echte Textfelder nicht abfangen.
    document.addEventListener('click', function (ev) {
      if (ev.target && ev.target.closest && ev.target.closest('.present-bar')) return;
      if (ev.target && ev.target.closest && ev.target.closest('.text-box')) return;
      drive('click', { x: ev.clientX, width: window.innerWidth });
    });

    document.addEventListener('keydown', function (ev) {
      if (/INPUT|TEXTAREA|SELECT/.test((ev.target && ev.target.tagName) || '')) return;
      keyEvent = ev;
      try { drive('key', { key: ev.key }); } finally { keyEvent = null; }
    });

    document.addEventListener('mousemove', wake);
    document.addEventListener('touchstart', wake, { passive: true });

    window.addEventListener('resize', fit);

    connect();
    wake();
  }

  function on(node, ev, fn) { if (node) node.addEventListener(ev, fn); }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
