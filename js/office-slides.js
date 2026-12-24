/* Federwerk Office Präsentation -- Folien, Textfelder, PPTX rein und raus.
 *
 * Das Modell liegt in office-doc.js: office.kind === 'slides' traegt
 * `slides: [{ id, name, items: [{ text, x, y, w, h }] }]`. x/y/w/h sind
 * Prozent der Folienflaeche (0..100), damit das Layout unabhaengig von der
 * Fenstergroesse stimmt; die Bruecke nach DeckCraft rechnet in Punkte um
 * (office-bridge.js).
 *
 * Der Editor ist eine einfache Buehne: Textfelder liegen absolut, lassen sich
 * ziehen und direkt im Text bearbeiten. Kein Import von Bildern, Diagrammen
 * oder Tabellen - das kann das Modell nicht zeigen, und ein stillschweigend
 * leeres Deck ist schlimmer als ein Hinweis.
 */
(function () {
  'use strict';

  const B = () => (typeof window !== 'undefined' ? window.FederwerkOfficeBridge : null);
  const PPTX_MIME = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
  const SAVE_DEBOUNCE = 600;
  const KEY_SLIDE = 'fw-slides-active';

  function el(id) { return document.getElementById(id); }

  function currentView() {
    if (typeof state === 'undefined') return null;
    const id = state.openOfficeId;
    if (!id) return null;
    return (state.books || []).find((b) => b && b.id === id) || null;
  }

  function requestSave(book) {
    book.updatedAt = Date.now();
    const ctx = (typeof state !== 'undefined' && state.office) ? state.office : null;
    if (ctx && typeof ctx.save === 'function') { ctx.save(book); return; }
    if (typeof persistNow === 'function') persistNow();
  }

  function sag(text) {
    const s = el('officeStatus');
    if (s) s.textContent = text;
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  let saveTimer = null;
  let host = null;
  let buehneEl = null;
  let listeEl = null;
  let aktiv = 0;

  function scheduleSave(book) {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { saveTimer = null; requestSave(book); }, SAVE_DEBOUNCE);
  }

  function flushSave(book) {
    if (!saveTimer) return;
    clearTimeout(saveTimer); saveTimer = null;
    if (book) requestSave(book);
  }

  function merkeIndex(i) {
    try { localStorage.setItem(KEY_SLIDE, String(i)); } catch (e) { /* privatmodus */ }
  }

  function folien(book) { return (book.office && book.office.slides) || []; }

  function aktiveFolie(book) {
    const s = folien(book);
    if (!s.length) return null;
    return s[Math.min(Math.max(0, aktiv), s.length - 1)];
  }

  /* -- Zeichnen ---------------------------------------------------------- */

  function zeichneListe(book) {
    if (!listeEl) return;
    listeEl.innerHTML = '';
    folien(book).forEach((sl, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'fw-slide-zeile' + (i === aktiv ? ' is-active' : '');
      b.dataset.idx = String(i);
      const nr = document.createElement('span');
      nr.className = 'fw-slide-nr';
      nr.textContent = String(i + 1);
      const vorschau = document.createElement('span');
      vorschau.className = 'fw-slide-vorschau';
      const erster = (sl.items || []).map((it) => String(it.text || '').trim()).filter(Boolean)[0] || 'Leere Folie';
      vorschau.textContent = erster.length > 40 ? erster.slice(0, 40) + '…' : erster;
      b.appendChild(nr);
      b.appendChild(vorschau);
      b.onclick = () => { aktiv = i; merkeIndex(i); zeichne(book); };
      listeEl.appendChild(b);
    });
  }

  function zeichneBuehne(book) {
    const sl = aktiveFolie(book);
    if (!buehneEl) return;
    buehneEl.innerHTML = '';
    if (!sl) return;
    (sl.items || []).forEach((it, i) => {
      const box = document.createElement('div');
      box.className = 'fw-slide-box';
      box.dataset.idx = String(i);
      box.contentEditable = 'true';
      box.spellcheck = 'false';
      box.style.left = it.x + '%';
      box.style.top = it.y + '%';
      box.style.width = it.w + '%';
      box.style.height = it.h + '%';
      box.textContent = it.text || '';
      // Doppelklick auf den Rand greift zum Verschieben; im Text bleibt die
      // Auswahl erhalten, sonst laesst sich nichts mehr markieren.
      box.addEventListener('pointerdown', (ev) => {
        if (ev.target !== box && box.querySelector('[contenteditable]')) return;
        ziehenStarten(ev, box, sl, i, book);
      });
      box.addEventListener('input', () => {
        sl.items[i].text = box.textContent;
        scheduleSave(book);
        zeichneListe(book);
      });
      box.addEventListener('keydown', (ev) => {
        if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 's') { ev.preventDefault(); flushSave(book); }
      });
      buehneEl.appendChild(box);
    });
  }

  function ziehenStarten(ev, box, sl, i, book) {
    const flaeche = buehneEl.getBoundingClientRect();
    if (!flaeche.width || !flaeche.height) return;
    const startX = ev.clientX;
    const startY = ev.clientY;
    const x0 = sl.items[i].x;
    const y0 = sl.items[i].y;
    box.setPointerCapture(ev.pointerId);
    box.classList.add('is-drag');

    function bewegung(e) {
      const dx = (e.clientX - startX) / flaeche.width * 100;
      const dy = (e.clientY - startY) / flaeche.height * 100;
      const x = Math.min(100 - sl.items[i].w, Math.max(0, x0 + dx));
      const y = Math.min(100 - sl.items[i].h, Math.max(0, y0 + dy));
      sl.items[i].x = Math.round(x * 10) / 10;
      sl.items[i].y = Math.round(y * 10) / 10;
      box.style.left = sl.items[i].x + '%';
      box.style.top = sl.items[i].y + '%';
    }

    function los() {
      box.classList.remove('is-drag');
      box.removeEventListener('pointermove', bewegung);
      box.removeEventListener('pointerup', los);
      scheduleSave(book);
    }

    box.addEventListener('pointermove', bewegung);
    box.addEventListener('pointerup', los);
    ev.preventDefault();
  }

  function zeichne(book) {
    zeichneListe(book);
    zeichneBuehne(book);
    const nr = el('slideCount');
    if (nr) nr.textContent = (Math.min(aktiv + 1, folien(book).length) || 0) + ' / ' + folien(book).length;
  }

  /* -- Befehle ----------------------------------------------------------- */

  function neueFolie(book) {
    const s = folien(book);
    const sl = { id: 'd' + Date.now().toString(36), name: 'Folie ' + (s.length + 1), items: [{ text: '', x: 8, y: 12, w: 84, h: 16 }] };
    s.push(sl);
    aktiv = s.length - 1;
    merkeIndex(aktiv);
    scheduleSave(book);
    zeichne(book);
    const box = buehneEl && buehneEl.querySelector('.fw-slide-box');
    if (box) box.focus();
  }

  function folieLoeschen(book) {
    const s = folien(book);
    if (s.length <= 1) { sag('Die letzte Folie lässt sich nicht löschen.'); return; }
    if (!window.confirm('Folie ' + (aktiv + 1) + ' löschen?')) return;
    s.splice(aktiv, 1);
    aktiv = Math.max(0, aktiv - 1);
    merkeIndex(aktiv);
    scheduleSave(book);
    zeichne(book);
  }

  function folieVerschieben(delta) {
    const book = currentView();
    const s = folien(book);
    const ziel = aktiv + delta;
    if (ziel < 0 || ziel >= s.length) return;
    const tmp = s[aktiv];
    s[aktiv] = s[ziel];
    s[ziel] = tmp;
    aktiv = ziel;
    merkeIndex(aktiv);
    scheduleSave(book);
    zeichne(book);
  }

  function feldHinzufuegen() {
    const book = currentView();
    const sl = aktiveFolie(book);
    if (!sl) return;
    sl.items.push({ text: 'Neues Textfeld', x: 10, y: 40, w: 60, h: 12 });
    scheduleSave(book);
    zeichne(book);
    const boxes = buehneEl.querySelectorAll('.fw-slide-box');
    if (boxes.length) boxes[boxes.length - 1].focus();
  }

  function feldLoeschen() {
    const book = currentView();
    const sl = aktiveFolie(book);
    if (!sl) return;
    const markiert = buehneEl.querySelector('.fw-slide-box.is-markiert');
    if (!markiert) { sag('Zuerst ein Textfeld anklicken, dann „Feld löschen“.'); return; }
    const i = Number(markiert.dataset.idx);
    if (!isFinite(i) || !sl.items[i]) return;
    sl.items.splice(i, 1);
    scheduleSave(book);
    zeichne(book);
  }

  /* -- PPTX -------------------------------------------------------------- */

  function pruefeArt(book) {
    if (!book) { sag('Keine Präsentation geöffnet.'); return false; }
    if (!book.office || book.office.kind !== 'slides') { sag('PPTX gibt es nur für Präsentationen.'); return false; }
    return true;
  }

  async function importPptx(datei) {
    const book = currentView();
    if (!pruefeArt(book)) return;
    const engine = window.FederwerkOfficeEngine;
    const bridge = window.FederwerkOfficeBridge;
    if (!engine || !bridge) { sag('Office-Engine fehlt – bitte Seite neu laden.'); return; }
    sag('PPTX wird gelesen …');
    const r = await engine.pptxToJson(new Uint8Array(await datei.arrayBuffer()));
    if (!r.ok) { sag('Import fehlgeschlagen: ' + r.error); return; }
    let uebertragen;
    try {
      uebertragen = bridge.fromDeckJson(r.value);
    } catch (e) {
      sag('Import fehlgeschlagen: ' + (e && e.message ? e.message : String(e)));
      return;
    }
    book.office.slides = uebertragen.slides;
    if (uebertragen.title) book.title = uebertragen.title;
    aktiv = 0;
    merkeIndex(0);
    requestSave(book);
    zeichne(book);
    const titelFeld = el('officeTitle');
    if (titelFeld) titelFeld.textContent = book.title;
    sag('Importiert: ' + uebertragen.slides.length + ' Folie(n) aus ' + datei.name +
        (uebertragen.warnungen.length ? ' – ' + uebertragen.warnungen[0] : ''));
  }

  async function exportPptx() {
    const book = currentView();
    if (!pruefeArt(book)) return;
    const engine = window.FederwerkOfficeEngine;
    const bridge = window.FederwerkOfficeBridge;
    if (!engine || !bridge) { sag('Office-Engine fehlt – bitte Seite neu laden.'); return; }
    flushSave(book);
    sag('PPTX wird erzeugt …');
    const r = await engine.jsonToPptx(bridge.toDeckJson(book));
    if (!r.ok) { sag('Export fehlgeschlagen: ' + r.error); return; }
    const name = bridge.fileName(book, 'pptx');
    const blob = new Blob([r.value], { type: PPTX_MIME });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
    sag('Exportiert: ' + name);
    return name;
  }

  /* -- Aufbau ------------------------------------------------------------ */

  function knopf(beschriftung, klick, extra) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'fw-slide-btn' + (extra ? ' ' + extra : '');
    b.textContent = beschriftung;
    b.onclick = klick;
    return b;
  }

  function aufbauen(book) {
    host = el('officeBlocks');
    if (!host) return;
    host.innerHTML = '';

    const raster = document.createElement('div');
    raster.className = 'fw-slide-raster';

    const leiste = document.createElement('div');
    leiste.className = 'fw-slide-leiste';
    leiste.appendChild(knopf('＋ Folie', () => neueFolie(currentView()), 'is-primary'));
    leiste.appendChild(knopf('↑', () => folieVerschieben(-1)));
    leiste.appendChild(knopf('↓', () => folieVerschieben(1)));
    leiste.appendChild(knopf('🗑', () => folieLoeschen(currentView())));
    const trenner = document.createElement('span');
    trenner.className = 'fw-slide-trenner';
    leiste.appendChild(trenner);
    leiste.appendChild(knopf('＋ Textfeld', () => feldHinzufuegen()));
    leiste.appendChild(knopf('Feld löschen', () => feldLoeschen()));
    const zaehler = document.createElement('span');
    zaehler.className = 'fw-slide-zaehler';
    zaehler.id = 'slideCount';
    leiste.appendChild(zaehler);
    raster.appendChild(leiste);

    const liste = document.createElement('div');
    liste.className = 'fw-slide-liste';
    listeEl = liste;
    raster.appendChild(liste);

    const flaeche = document.createElement('div');
    flaeche.className = 'fw-slide-flaeche';
    buehneEl = document.createElement('div');
    buehneEl.className = 'fw-slide-buehne';
    flaeche.appendChild(buehneEl);
    raster.appendChild(flaeche);

    buehneEl.addEventListener('click', (ev) => {
      for (const box of buehneEl.querySelectorAll('.fw-slide-box.is-markiert')) box.classList.remove('is-markiert');
      const box = ev.target.closest && ev.target.closest('.fw-slide-box');
      if (box) box.classList.add('is-markiert');
    });

    host.appendChild(raster);
    zeichne(book);
  }

  function open(book) {
    if (!book || !book.office || book.office.kind !== 'slides') return false;
    host = el('officeBlocks');
    if (!host) return false;
    aktiv = Number((typeof localStorage !== 'undefined' && localStorage.getItem(KEY_SLIDE)) || 0);
    if (aktiv >= folien(book).length) aktiv = 0;
    aufbauen(book);
    sag('Präsentation: Textfeld anklicken und tippen, am Rand ziehen zum Verschieben.');
    return true;
  }

  function close() {
    const book = currentView();
    if (book) flushSave(book);
  }

  if (typeof window !== 'undefined') {
    window.FederwerkOfficeSlides = {
      open, close, importPptx, exportPptx, PPTX_MIME, SAVE_DEBOUNCE,
    };
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = { PPTX_MIME, SAVE_DEBOUNCE };
})();