/* Federwerk – Sammelbilder für KI-Modelle.
 *
 * Bis zu 40 Dokumentseiten werden als Raster in EIN komprimiertes Bild gelegt.
 * Ein Modell zahlt Tokens nach Bildfläche, nicht nach Seitenzahl: das Bild
 * kostet damit ungefähr so viel wie eine einzelne große Seite.
 *
 * Die Kehrseite: Je mehr Seiten, desto kleiner jede einzelne. Deshalb passt
 * sheetLayout() die Kacheln an die Seitenzahl an - wer einen kleineren
 * Bereich anfordert, bekommt bei ähnlichen Kosten größere Seiten.
 *
 * Läuft im Browser (js/chat-attachments.js) UND auf dem Server
 * (server/page-render.js). Deshalb kein DOM: Canvas und Bildlader kommen
 * vom Aufrufer.
 */
(function () {
  'use strict';

  const PAGES_PER_SHEET = 40;
  const MAX_EDGE = 2000;       // größere Bilder verkleinern die Modelle selbst
  const MAX_PAGE_W = 1000;     // native Seitenbreite, mehr bringt nichts
  const LABEL_H = 16;
  const GAP = 4;
  const JPEG_QUALITY = 0.72;

  function chunk(items, size) {
    const out = [];
    const n = size || PAGES_PER_SHEET;
    for (let i = 0; i < items.length; i += n) out.push(items.slice(i, i + n));
    return out;
  }

  /* Raster mit den größtmöglichen Kacheln für die gegebenen Seitenmaße. */
  function sheetLayout(sizes) {
    const n = sizes.length;
    if (!n || n > PAGES_PER_SHEET) throw new Error('Ein Sammelbild fasst 1 bis ' + PAGES_PER_SHEET + ' Seiten.');
    const ratios = sizes.map(s => s.w / s.h).sort((a, b) => a - b);
    const ratio = Math.min(4, Math.max(0.25, ratios[Math.floor(n / 2)]));
    let best = null;
    for (let cols = 1; cols <= n; cols++) {
      const rows = Math.ceil(n / cols);
      const w = Math.min(MAX_PAGE_W, MAX_EDGE / cols - GAP, (MAX_EDGE / rows - LABEL_H - GAP) * ratio);
      if (w > 0 && (!best || w > best.w + 0.5)) best = { cols, rows, w };
    }
    const cellW = Math.max(1, Math.floor(best.w));
    const cellH = Math.max(1, Math.floor(best.w / ratio));
    const cells = sizes.map((s, i) => {
      const scale = Math.min(cellW / s.w, cellH / s.h);
      const w = Math.max(1, Math.round(s.w * scale)), h = Math.max(1, Math.round(s.h * scale));
      const left = (i % best.cols) * (cellW + GAP), top = Math.floor(i / best.cols) * (cellH + LABEL_H + GAP);
      return { left, top, x: left + Math.floor((cellW - w) / 2), y: top + LABEL_H, w, h };
    });
    return {
      width: best.cols * (cellW + GAP) - GAP,
      height: best.rows * (cellH + LABEL_H + GAP) - GAP,
      cols: best.cols, rows: best.rows, cellW, cellH, cells,
    };
  }

  /* pages: [{ w, h, label, draw(ctx, w, h) }]. draw zeichnet in ein
   * Koordinatensystem mit Ursprung an der Seitenecke; w/h sind Zielpixel. */
  async function composeSheet(pages, createCanvas, fontFamily) {
    const layout = sheetLayout(pages);
    const canvas = createCanvas(layout.width, layout.height);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#5b6472';
    ctx.fillRect(0, 0, layout.width, layout.height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    for (let i = 0; i < pages.length; i++) {
      const cell = layout.cells[i];
      ctx.save();
      ctx.beginPath();
      ctx.rect(cell.x, cell.y, cell.w, cell.h);
      ctx.clip();
      ctx.translate(cell.x, cell.y);
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, cell.w, cell.h);
      try { await pages[i].draw(ctx, cell.w, cell.h); } finally { ctx.restore(); }
      ctx.fillStyle = '#fff';
      ctx.font = 'bold 13px ' + (fontFamily || 'sans-serif');
      ctx.textBaseline = 'alphabetic';
      ctx.fillText(String(pages[i].label), cell.left + 3, cell.top + 13, layout.cellW - 6);
    }
    return { canvas, layout };
  }

  /* ---------- Notizbuchseite zeichnen ---------- */

  function decodeEntities(s) {
    const named = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", auml: 'ä', ouml: 'ö', uuml: 'ü', Auml: 'Ä', Ouml: 'Ö', Uuml: 'Ü', szlig: 'ß' };
    return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e) => {
      if (e[0] !== '#') return named[e] === undefined ? all : named[e];
      const code = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    });
  }

  /* HTML einer Textbox -> [{ text, level }], level 1-3 = Überschrift. */
  function textBlocks(html) {
    const out = [];
    let level = 0, buf = '';
    const flush = () => {
      for (const line of decodeEntities(buf).split('\n')) {
        const text = line.replace(/[ \t]+/g, ' ').trim();
        if (text) out.push({ text, level });
      }
      buf = '';
    };
    const clean = String(html || '').replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
    for (const part of clean.split(/(<[^>]*>)/)) {
      const tag = /^<(\/?)([a-z][a-z0-9]*)/i.exec(part);
      if (!tag) { if (part[0] !== '<') buf += part; continue; }
      const name = tag[2].toLowerCase();
      if (/^h[1-6]$/.test(name)) { flush(); level = tag[1] ? 0 : Math.min(3, Number(name[1])); }
      else if (/^(p|div|br|li|ul|ol|tr|table|pre|blockquote|section|article)$/.test(name)) {
        flush();
        if (name === 'li' && !tag[1]) buf = '• ';
      } else if (/^t[dh]$/.test(name) && tag[1]) buf += '  ';
    }
    flush();
    return out;
  }

  function drawTextBox(ctx, t, dims, family) {
    const x = (Number(t.x) || 0) * dims.w + 6;
    const maxW = Math.max(40, Math.min(dims.w * 0.86, dims.w - x) - 12);
    const base = Number(t.fontSize) > 0 ? Number(t.fontSize) : 17;
    let y = (Number(t.y) || 0) * dims.h + 4;
    ctx.fillStyle = /^#[0-9a-f]{3,8}$/i.test(t.color || '') ? t.color : '#0f172a';
    ctx.textBaseline = 'alphabetic';
    for (const block of textBlocks(t.html)) {
      const size = block.level ? [24, 20, 17][block.level - 1] : base;
      ctx.font = (block.level ? 'bold ' : '') + size + 'px ' + family;
      const put = line => { y += size * 1.4; ctx.fillText(line, x, y - size * 0.4, maxW); };
      let line = '';
      for (const word of block.text.split(' ')) {
        const next = line ? line + ' ' + word : word;
        if (line && ctx.measureText(next).width > maxW) { put(line); line = word; } else line = next;
      }
      if (line) put(line);
      if (y > dims.h) return;
    }
  }

  /* env: { loadImage(ref) -> Bild|null, drawStroke, paper, fontFamily }.
   * Gibt die Zahl nicht ladbarer Bilder zurück - ein fehlender Scan soll
   * nicht wie eine leere Seite aussehen. */
  async function drawNotebookPage(ctx, page, dims, w, h, env) {
    let missing = 0;
    const load = async ref => {
      let img = null;
      try { img = await env.loadImage(ref); } catch { img = null; }
      if (!img || !(img.width > 0) || !(img.height > 0)) { missing++; return null; }
      return img;
    };
    ctx.scale(w / dims.w, h / dims.h);
    ctx.fillStyle = env.paper || '#fffdf6';
    ctx.fillRect(0, 0, dims.w, dims.h);
    if (page.bg) {
      const bg = await load(page.bg);
      if (bg) ctx.drawImage(bg, 0, 0, dims.w, dims.h);
    }
    for (const im of page.images || []) {
      const img = im && im.src ? await load(im.src) : null;
      if (!img) continue;
      const iw = im.w * dims.w;
      ctx.drawImage(img, im.x * dims.w, im.y * dims.h, iw, img.height * iw / img.width);
    }
    for (const s of page.strokes || []) if (s && Array.isArray(s.points)) env.drawStroke(ctx, s);
    for (const t of page.texts || []) if (t) drawTextBox(ctx, t, dims, env.fontFamily || 'sans-serif');
    if (missing) {
      ctx.fillStyle = '#b91c1c';
      ctx.font = 'bold 40px ' + (env.fontFamily || 'sans-serif');
      ctx.fillText('[Bild fehlt]', 30, dims.h / 2);
    }
    return missing;
  }

  const api = { PAGES_PER_SHEET, MAX_EDGE, JPEG_QUALITY, chunk, sheetLayout, composeSheet, textBlocks, drawNotebookPage };
  if (typeof window !== 'undefined') window.FederwerkSheets = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
