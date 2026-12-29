'use strict';
/* Federwerk: Dokumentseiten als Sammelbild rendern (MCP-Tool view_pages).
 *
 * Der Server hat keinen Browser. Seiten bestehen aber nur aus Hintergrundbild
 * (auch bei PDFs: die App rastert sie beim Import), Bildern, Strichen und
 * Textboxen - das zeichnet @napi-rs/canvas mit demselben Strich-Renderer, den
 * auch die App benutzt.
 *
 * Alles hier wird erst beim ersten Aufruf geladen: fehlt die Canvas-Bibliothek
 * oder js/ auf einer Installation, faellt nur dieses eine Tool aus und nicht
 * der ganze Dienst.
 */
const fs = require('node:fs');
const path = require('node:path');

const FONT = 'FederwerkSans';
let kit = null;

function load() {
  if (kit) return kit;
  let next;
  try {
    const canvas = require('@napi-rs/canvas');
    const Pencil = require('../js/pencil.js');
    // inkdraw.js erwartet den Bleistift-Helfer als Global, wie im Browser.
    if (typeof globalThis.GrimoirePencil === 'undefined') globalThis.GrimoirePencil = Pencil;
    next = { canvas, Ink: require('../js/inkdraw.js'), Paper: require('../js/paper-templates.js'), Sheets: require('../js/contact-sheet.js') };
  } catch (e) {
    console.error('[federwerk] Seitenansicht nicht verfuegbar:', e && e.message);
    throw Object.assign(new Error('Seitenansicht auf diesem Server nicht installiert (npm ci und js/ pruefen).'), { status: 503 });
  }
  // Ein minimaler Container hat keine Systemschriften; ohne eigene Schrift
  // blieben Textboxen unsichtbar.
  for (const base of ['../js', '../dist/js']) {
    const dir = path.join(__dirname, base, 'vendor/pdfjs-4.10.38/standard_fonts');
    if (!fs.existsSync(path.join(dir, 'LiberationSans-Regular.ttf'))) continue;
    next.canvas.GlobalFonts.registerFromPath(path.join(dir, 'LiberationSans-Regular.ttf'), FONT);
    next.canvas.GlobalFonts.registerFromPath(path.join(dir, 'LiberationSans-Bold.ttf'), FONT);
    break;
  }
  kit = next;
  return kit;
}

/* Nur eigene Dateien des Nutzers und eingebettete Bilder. Nie eine URL laden:
 * der Inhalt einer Notiz darf den Server keine fremden Adressen abrufen lassen. */
async function loadImage(userId, ref) {
  const s = String(ref || '');
  const own = /^awfile:([0-9a-f]{64})/.exec(s);
  const inline = /^data:image\/(?:png|jpe?g|webp|gif);base64,([A-Za-z0-9+/=\s]+)$/i.exec(s);
  const buf = own ? require('./files.js').get(userId, own[1]).buf : inline ? Buffer.from(inline[1], 'base64') : null;
  return buf ? load().canvas.loadImage(buf) : null;
}

/* pages: Seiten aus dem Envelope, firstPage: Nummer der ersten (1-basiert). */
async function renderSheet(userId, pages, firstPage, bookPaper) {
  const { canvas, Ink, Paper, Sheets } = load();
  const missing = [];
  const items = pages.map((raw, i) => {
    const page = raw || {};
    const dims = Paper.effectiveDims(page, bookPaper);
    const number = firstPage + i;
    return {
      w: dims.w, h: dims.h, label: 'S. ' + number,
      draw: async (ctx, w, h) => {
        const lost = await Sheets.drawNotebookPage(ctx, page, dims, w, h, {
          loadImage: (ref) => loadImage(userId, ref),
          drawStroke: Ink.drawStroke, paper: Paper.bgFor(bookPaper), fontFamily: FONT,
        });
        if (lost) missing.push(number);
      },
    };
  });
  const sheet = await Sheets.composeSheet(items, canvas.createCanvas, FONT);
  const jpeg = await sheet.canvas.encode('jpeg', Math.round(Sheets.JPEG_QUALITY * 100));
  return { jpeg, mime: 'image/jpeg', width: sheet.layout.width, height: sheet.layout.height, pageWidth: sheet.layout.cellW, missing };
}

module.exports = { renderSheet };
