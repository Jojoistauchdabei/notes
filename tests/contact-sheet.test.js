'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const Sheets = require('../js/contact-sheet.js');
const Rag = require('../js/rag.js');
const A = require('../js/chat-attachments.js');
const { createMcpHandler } = require('../mcpserver');

const a4 = n => Array.from({ length: n }, () => ({ w: 1000, h: 1414 }));
let hasCanvas = true;
try { require('@napi-rs/canvas'); } catch { hasCanvas = false; }

describe('Sammelbilder', () => {
  it('40 Seiten ergeben ein Bild, 41 zwei', () => {
    assert.deepEqual(Sheets.chunk(a4(40)).map(g => g.length), [40]);
    assert.deepEqual(Sheets.chunk(a4(41)).map(g => g.length), [40, 1]);
    assert.throws(() => Sheets.sheetLayout(a4(41)));
  });

  it('bleibt in den Bildgrenzen, ohne überlappende oder abgeschnittene Kacheln', () => {
    for (const sizes of [...[1, 2, 3, 7, 12, 39, 40].map(a4), [{ w: 2400, h: 200 }, { w: 200, h: 2400 }, { w: 1000, h: 1000 }]]) {
      const l = Sheets.sheetLayout(sizes);
      assert.ok(l.width <= Sheets.MAX_EDGE && l.height <= Sheets.MAX_EDGE, `${l.width}x${l.height}`);
      l.cells.forEach((c, i) => {
        assert.ok(c.x >= 0 && c.x + c.w <= l.width && c.y + c.h <= l.height);
        for (const o of l.cells.slice(i + 1)) {
          assert.ok(c.x + c.w <= o.x || o.x + o.w <= c.x || c.y + c.h <= o.y || o.y + o.h <= c.y);
        }
      });
    }
  });

  it('kleinere Bereiche werden größer dargestellt', () => {
    const w = n => Sheets.sheetLayout(a4(n)).cellW;
    assert.ok(w(40) >= 230 && w(12) >= 440 && w(1) === 1000);
    assert.ok(w(4) > w(12) && w(12) > w(40));
  });

  it('kostet für 40 Seiten höchstens 3000 Tokens', () => {
    const l = Sheets.sheetLayout(a4(40));
    assert.ok(A.imageTokens(l.width, l.height) <= 3000);
    assert.ok(40 * A.imageTokens(1000, 1414) > 20 * 3000);
  });

  it('liest Überschriften, Listen und Entities aus Textboxen', () => {
    assert.deepEqual(Sheets.textBlocks('<h2>Titel</h2><p>a &lt; b<br>&Uuml;ben</p><ul><li>eins</li></ul><script>x</script>'), [
      { text: 'Titel', level: 2 }, { text: 'a < b', level: 0 }, { text: 'Üben', level: 0 }, { text: '• eins', level: 0 },
    ]);
  });
});

describe('Chat-Anhänge', () => {
  it('begrenzt Seitenbereiche auf das Dokument', () => {
    assert.deepEqual(A.clampRange(5, 3, 10), { from: 5, to: 5 });
    assert.deepEqual(A.clampRange('', 99, 10), { from: 1, to: 10 });
    assert.deepEqual(A.clampRange(50, 60, 10), { from: 10, to: 10 });
  });

  it('nennt bei Textauszügen die echte Seitenzahl', () => {
    const pages = [{ source: 0, name: 'Bio.pdf', number: 21, text: 'Einleitung' }, { source: 0, name: 'Bio.pdf', number: 23, text: 'Mitose < Meiose & Zellkern' }];
    assert.match(A.textContext('Was ist Mitose?', pages, Rag), /Buch: Bio\.pdf \| Seite 23\]\nMitose < Meiose & Zellkern/);
    assert.match(A.textContext('fasse zusammen', pages, Rag), /Bio\.pdf, S\. 21: Einleitung/);
  });

  it('schickt Bilder nur zur jüngsten Nachricht mit Anhang', () => {
    const msg = (role, text, files) => ({ role, text, files });
    const old = msg('user', 'alt', ['a.pdf']), now = msg('user', 'neu', ['b.pdf']), reloaded = msg('user', 'früher', ['c.pdf']);
    const payload = img => ({ images: [img], note: 'Notiz', excerpts: q => 'Auszug zu ' + q });
    A.attach(old, payload('1')); A.attach(now, payload('2'));
    const out = A.toRequest([reloaded, old, msg('assistant', 'ok'), now, msg('assistant', 'ok'), msg('user', 'Folgefrage')], m => m.text);
    assert.deepEqual(out.map(m => m.images), [undefined, undefined, undefined, ['2'], undefined, undefined]);
    assert.match(out[0].content, /nicht mehr beigefügt: c\.pdf/);
    assert.equal(out[3].content, 'neu\n\nNotiz\n\nAuszug zu Folgefrage');
  });
});

describe('view_pages', () => {
  const rpc = (h, method, params) => h({ jsonrpc: '2.0', id: 1, method, params });
  it('wird nur mit passendem Backend angeboten', async () => {
    const names = async deps => (await rpc(createMcpHandler(deps), 'tools/list')).result.tools.map(t => t.name);
    assert.ok(!(await names({})).includes('view_pages'));
    assert.ok((await names({ viewPages() {} })).includes('view_pages'));
  });

  it('verlangt einen Bereich und liefert das Bild außerhalb von structuredContent', async () => {
    const h = createMcpHandler({ viewPages: async (id, fromPage, toPage) => ({ id, fromPage, toPage, image: { data: 'QUJD', mimeType: 'image/jpeg' } }) });
    const call = args => rpc(h, 'tools/call', { name: 'view_pages', arguments: args });
    for (const bad of [{ id: 'a' }, { id: 'a', fromPage: 2 }, { id: 'a', fromPage: 0, toPage: 3 }, { id: 'a', fromPage: 4, toPage: 2 }]) {
      assert.match((await call(bad)).error.message, /(from|to)Page/);
    }
    const { result } = await call({ id: 'a', fromPage: 1, toPage: 40 });
    assert.deepEqual(result.content[1], { type: 'image', data: 'QUJD', mimeType: 'image/jpeg' });
    assert.ok(!JSON.stringify(result.structuredContent).includes('QUJD'));
  });
});

describe('Server-Renderer', { skip: !hasCanvas && '@napi-rs/canvas fehlt' }, () => {
  const { renderSheet } = require('../server/page-render.js');
  const { createCanvas, loadImage } = hasCanvas ? require('@napi-rs/canvas') : {};

  it('zeichnet Hintergrund, Striche und Text; fehlende Bilder werden gemeldet', async () => {
    const bg = createCanvas(10, 14); const g = bg.getContext('2d'); g.fillStyle = '#00ff00'; g.fillRect(0, 0, 10, 14);
    const stroke = { tool: 'pen', color: '#ff0000', size: 200, points: [{ x: 0, y: 700 }, { x: 1000, y: 700 }] };
    const pages = [
      { bg: bg.toDataURL('image/png'), images: [], texts: [], strokes: [stroke] },
      { images: [], strokes: [], texts: [{ x: 0, y: 0, html: '<h1>' + 'MMMM '.repeat(60) + '</h1>', color: '#000000' }] },
      { bg: 'https://example.org/fremd.png', images: [], texts: [], strokes: [] },
    ];
    const sheet = await renderSheet('u', pages, 7, '');
    assert.deepEqual(sheet.missing, [9]);
    const img = await loadImage(sheet.jpeg);
    assert.deepEqual([img.width, img.height], [sheet.width, sheet.height]);
    const c = createCanvas(img.width, img.height), ctx = c.getContext('2d'); ctx.drawImage(img, 0, 0);
    const { cells } = Sheets.sheetLayout(a4(3));
    const px = (i, fx, fy) => [...ctx.getImageData(Math.round(cells[i].x + cells[i].w * fx), Math.round(cells[i].y + cells[i].h * fy), 1, 1).data];
    const [r1, g1] = px(0, 0.5, 0.2); assert.ok(g1 > 200 && r1 < 60, 'Hintergrund');
    const [r2, g2] = px(0, 0.5, 700 / 1414); assert.ok(r2 > 200 && g2 < 60, 'Strich');
    const box = ctx.getImageData(cells[1].x, cells[1].y, cells[1].w, 60).data;
    let dark = 0; for (let i = 0; i < box.length; i += 4) if (box[i] < 80) dark++;
    assert.ok(dark > 100, 'Text sichtbar: ' + dark);
  });
});
