/* Huelle um Blood (src/gnwire, gnink, shapes, goodnotes, richtext, gnexport). Schnittstelle wie
 * js/goodnotes.js; Dekodierlogik urspruenglich portiert aus dem MIT-lizenzierten Parser
 * Kaih1825/parser-for-goodnotes, Copyright (c) 2025 Document Parser for GoodNotes contributors.
 *
 * Hier bleiben: Objekte bauen, Zufall und Uhr, Base64 (nativ), Anhaenge (nie im WASM-Speicher)
 * und mapPage: gemessen gleich schnell, ueber die Grenze nur mehr Speicher. */
var GoodNotes = (function () {
  'use strict';
  const P = typeof module !== 'undefined' && module.exports ? require('./import-pack.js') : globalThis.FederImport;
  const B = P.B, enc = P.enc;
  const str = (v) => (v == null ? '' : String(v));

  function uuid4() {
    const b = new Uint8Array(16);
    try {
      if (typeof crypto !== 'undefined' && crypto.getRandomValues) crypto.getRandomValues(b);
      else throw 0;
    } catch { for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256); }
    b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
    const h = Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  }
  const looksLikeUuid = (s) => typeof s === 'string' && s.length === 36 && s[8] === '-' && s[13] === '-' && s[18] === '-' && s[23] === '-';

  /* ---------- Lesen ---------- */
  /* Antwort aus Blood in die Objekte der App; Reihenfolge der Zahlen wie in write_* dort. */
  function objects({ json, nums }) {
    let i = 0;
    const strokes = json.strokes.map((s) => {
      const alpha = nums[i++], width = nums[i++], points = new Array(s.n);
      for (let k = 0; k < s.n; k++, i += 3) points[k] = { x: nums[i], y: nums[i + 1], p: nums[i + 2] };
      return { uuid: s.uuid, points, color: s.color, alpha, width, highlighter: alpha < 0.95 };
    });
    const shapes = json.shapes.map((s) => {
      const [width, alpha, fillAlpha, cx, cy, rx, ry, rot] = nums.subarray(i, i += 8);
      const dash = s.dash ? Array.from(nums.subarray(i, i += s.dash)) : null, points = new Array(s.n);
      for (let k = 0; k < s.n; k++, i += 2) points[k] = [nums[i], nums[i + 1]];
      const o = { uuid: s.uuid, points, width, color: s.color, alpha, fill: s.fill, fillAlpha, type: s.kind, dash, closed: s.closed };
      if (s.field9) Object.assign(o, s.round ? { cx, cy, rx, ry, rot } : { cx: null, cy: null, rx: null, ry: null, rot: 0 });
      else if (s.round) o.round = { cx, cy, rx, ry, rot };
      return o;
    });
    const textBoxes = json.boxes.map((b) => {
      const [x, y, w, h] = nums.subarray(i, i += 4);
      const bg = b.bg == null ? null : { color: b.bg, alpha: nums[i++] };
      return { uuid: b.uuid, x, y, w, h, runs: b.runs.map((r) => ({ ...r, size: nums[i++] })), bg, sticky: b.sticky };
    });
    const images = json.images.map((m) => {
      const [x, y, w, h, rot] = nums.subarray(i, i += 5);
      return { uuid: m.uuid, attachment: m.attachment, x, y, w, h, rot };
    });
    return { strokes, shapes, textBoxes, images, records: json.records };
  }

  function mediaBox(pdf) {
    const r = B.callBytes(334, pdf.subarray(0, 200000));
    if (!r.length) return null;
    const [w, h] = new Float64Array(r.buffer, r.byteOffset, 2);
    return { w, h };
  }

  function parseDocument(members, fallbackName) {
    let entries = [];
    if (members['index.notes.pb']) {
      entries = JSON.parse(B.callText(332, members['index.notes.pb'])).filter((e) => members[e.path])
        .map((e) => ({ uuid: e.uuid || e.path.replace('notes/', ''), path: e.path }));
    }
    if (!entries.length)
      entries = Object.keys(members).filter(k => k.startsWith('notes/')).sort()
        .map(k => ({ uuid: k.replace('notes/', ''), path: k }));
    const events = members['index.events.pb'];
    const title = (events && JSON.parse(B.callText(333, events))) || fallbackName || 'GoodNotes-Import';
    // PDF-Anhaenge gelten dokumentweit: Masse aus der MediaBox, sonst Letter.
    const pdfs = Object.keys(members)
      .filter(k => k.startsWith('attachments/') && members[k].length > 5 && members[k][0] === 0x25 && members[k][1] === 0x50)
      .map(k => members[k]);
    let dim = null;
    for (const pdf of pdfs) if ((dim = mediaBox(pdf))) break;
    dim = dim || { w: 612, h: 792 };
    const pages = [], stats = { shapes: 0, texts: 0, pdfBg: pdfs.length > 0, imgCount: 0 };
    for (const e of entries) {
      const answer = P.unpack(B.callBytes(330, members[e.path]));
      if (answer.json.err != null) continue; // Seite unlesbar
      const { strokes, shapes, textBoxes, images: found } = objects(answer);
      const images = [];
      for (const ie of found) {
        const bytes = members['attachments/' + ie.attachment];
        if (!bytes) continue;
        const mime = bytes.length > 4 && bytes[0] === 0x89 && bytes[1] === 0x50 ? 'image/png'
          : bytes.length > 2 && bytes[0] === 0xff && bytes[1] === 0xd8 ? 'image/jpeg' : null;
        if (mime) images.push({ ie, bytes, mime });
      }
      stats.imgCount += images.length; stats.shapes += shapes.length; stats.texts += textBoxes.length;
      pages.push({ uuid: e.uuid, strokes, shapes, textBoxes, images, dim });
    }
    return { title, pages, stats };
  }

  const num = (v) => Math.min(1e9, Math.max(0, Number(v) || 0));
  function runsToHtml(box) {
    const bg = box.bg && box.bg.alpha > 0 ? box.bg : null;
    return P.query(347, {
      runs: box.runs.map((r) => ({ text: String(r.text), bold: !!r.bold, italic: !!r.italic, underline: !!r.underline, strike: !!r.strike, color: str(r.color), size: num(r.size), align: str(r.align), list: r.list ? String(r.list) : null })),
      bg: bg && String(bg.color), alpha: bg ? String(Math.round(bg.alpha * 100) / 100) : ''
    });
  }

  /* ---------- Abbildung auf die Federwerk-Seite (A4-Leinwand 1000x1414) ---------- */
  const CW = 1000, CH = 1414, DPI = 132 / 72;
  function mapPage(pg) {
    const iw = pg.dim.w * DPI, ih = pg.dim.h * DPI;
    const sc = CW / iw, offY = (CH - ih * sc) / 2, wsc = CW / pg.dim.w;
    const at = (x, y) => ({ x: Math.round((x * sc) * 10) / 10, y: Math.round((y * sc + offY) * 10) / 10 });
    const breadth = (w) => Math.max(0.5, Math.round(w * wsc * 100) / 100);
    const strokes = [];
    for (const s of pg.strokes) {
      if (!s.points.length) continue;
      strokes.push({ tool: s.highlighter ? 'marker' : 'pen', color: s.color, size: breadth(s.width), points: s.points.map((p) => at(p.x, p.y)) });
    }
    for (const sh of (pg.shapes || [])) {
      if (!sh.points.length) continue;
      const pts = sh.points.map((p) => at(p[0], p[1])), z = pts[pts.length - 1];
      strokes.push({
        tool: 'pen', color: sh.color, size: breadth(sh.width), points: pts,
        alpha: sh.alpha == null ? 1 : Math.max(0, Math.min(1, sh.alpha)),
        dash: sh.dash ? sh.dash.map(d => Math.round(d * wsc * 100) / 100) : null,
        closed: (pts.length > 2 && Math.hypot(pts[0].x - z.x, pts[0].y - z.y) < 0.6) || !!sh.fill,
        fill: sh.fill || null, fillAlpha: sh.fillAlpha || 0
      });
    }
    const texts = (pg.textBoxes || []).map(t => ({
      x: Math.round((t.x / iw) * 10000) / 10000,
      y: Math.round(((t.y * sc + offY)) / CH * 10000) / 10000,
      html: runsToHtml(t)
    }));
    return { strokes, texts, dim: pg.dim, scale: sc, offY };
  }

  /* ---------- Schreiben ---------- */
  const PAGE_W = 612, PAGE_H = 792;
  const EX_IW = PAGE_W * DPI, EX_IH = PAGE_H * DPI;
  const EX_SC = CW / EX_IW;
  const EX_OFFY = (CH - EX_IH * EX_SC) / 2;
  const EX_WSC = CW / PAGE_W;
  const canvasToPt = (x, y) => [x / EX_SC, (y - EX_OFFY) / EX_SC];
  const normToPt = (nx, ny) => canvasToPt((nx || 0) * CW, (ny || 0) * CH);
  const canvasSizeToPt = (s) => (s || 0) / EX_WSC;
  /* Eigene Seitenformate auf den A4-Exportraum bringen; ohne size aendert sich nichts. */
  function pageExportScale(page) {
    const s = page && page.size;
    const w = Math.round(Number(s && s.w)), h = Math.round(Number(s && s.h));
    if (!isFinite(w) || !isFinite(h) || w < 200 || w > 2400 || h < 200 || h > 2400) return { sx: 1, sy: 1 };
    if (w === CW && h === CH) return { sx: 1, sy: 1 };
    return { sx: CW / w, sy: CH / h };
  }

  function imageFileDims(bytes) {
    if (!bytes || bytes.length < 26) return null;
    // Meist genuegt der Anfang; nur bei langen JPEG-Kopfdaten mehr nachreichen.
    for (let n = 4096; ; n *= 16) {
      const part = bytes.subarray(0, n), m = new Uint8Array(8 + part.length);
      new DataView(m.buffer).setFloat64(0, bytes.length, true);
      m.set(part, 8);
      const r = B.callBytes(343, m), [w, h] = new Float64Array(r.buffer, r.byteOffset, 2);
      if (w >= 0) return w ? { w, h } : null;
    }
  }
  function dataUrlBytes(src) {
    if (typeof src !== 'string' || !src.startsWith('data:')) return null;
    const comma = src.indexOf(',');
    if (comma < 0) return null;
    const head = src.slice(5, comma).toLowerCase();
    const mime = head.includes('png') ? 'image/png' : head.includes('jpeg') || head.includes('jpg') ? 'image/jpeg' : null;
    if (!mime) return null;
    try {
      const payload = src.slice(comma + 1);
      const bin = head.includes(';base64')
        ? ((typeof atob !== 'undefined') ? atob(payload) : Buffer.from(payload, 'base64').toString('binary'))
        : decodeURIComponent(payload).replace(/[^\x00-\xff]/g, ch => String.fromCharCode(ch.charCodeAt(0) & 0xff));
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return bytes.length ? { bytes, mime } : null;
    } catch { return null; }
  }

  function writeZip(files) {
    const nums = [];
    for (const [, data] of files) nums.push(data.length, P.crc32(data));
    const names = files.map(([name]) => String(name));
    const heads = B.callBytes(342, P.pack({ names }, nums));
    const sizes = names.map((n) => 30 + enc.encode(n).length);
    const out = new Uint8Array(heads.length + files.reduce((n, [, d]) => n + d.length, 0));
    let o = 0, h = 0;
    files.forEach(([, data], i) => {
      out.set(heads.subarray(h, h + sizes[i]), o);
      out.set(data, o + sizes[i]);
      h += sizes[i]; o += sizes[i] + data.length;
    });
    out.set(heads.subarray(h), o);
    return out;
  }

  // Strukturell valides 1x1-JPEG.
  const THUMB_JPEG = new Uint8Array([255,216,255,224,0,16,74,70,73,70,0,1,1,0,0,1,0,1,0,0,255,219,0,67,0,8,6,6,7,6,5,8,7,7,7,9,9,8,10,12,20,13,12,11,11,12,25,18,19,15,20,29,26,31,30,29,26,28,28,32,36,46,39,32,34,44,35,28,28,40,55,41,44,48,49,52,52,52,31,39,57,61,56,50,60,46,51,52,50,255,219,0,67,1,9,9,9,12,11,12,24,13,13,24,50,33,28,33,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,255,192,0,17,8,0,1,0,1,3,1,34,0,2,17,1,3,17,1,255,196,0,31,0,0,1,5,1,1,1,1,1,1,0,0,0,0,0,0,0,0,1,2,3,4,5,6,7,8,9,10,11,255,196,0,181,16,0,2,1,3,3,2,4,3,5,5,4,4,0,0,1,125,1,2,3,0,4,17,5,18,33,49,65,6,19,81,97,7,34,113,20,50,129,145,161,8,35,66,177,193,21,82,209,240,36,51,98,114,130,9,10,22,23,24,25,26,37,38,39,40,41,42,52,53,54,55,56,57,58,67,68,69,70,71,72,73,74,83,84,85,86,87,88,89,90,99,100,101,102,103,104,105,106,115,116,117,118,119,120,121,122,131,132,133,134,135,136,137,138,146,147,148,149,150,151,152,153,154,162,163,164,165,166,167,168,169,170,178,179,180,181,182,183,184,185,186,194,195,196,197,198,199,200,201,202,210,211,212,213,214,215,216,217,218,225,226,227,228,229,230,231,232,233,234,241,242,243,244,245,246,247,248,249,250,255,196,0,31,1,0,3,1,1,1,1,1,1,1,1,1,0,0,0,0,0,0,1,2,3,4,5,6,7,8,9,10,11,255,196,0,181,17,0,2,1,2,4,4,3,4,7,5,4,4,0,1,2,119,0,1,2,3,17,4,5,33,49,6,18,65,81,7,97,113,19,34,50,129,8,20,66,145,161,177,193,9,35,51,82,240,21,98,114,209,10,22,36,52,225,37,241,23,24,25,26,38,39,40,41,42,53,54,55,56,57,58,67,68,69,70,71,72,73,74,83,84,85,86,87,88,89,90,99,100,101,102,103,104,105,106,115,116,117,118,119,120,121,122,130,131,132,133,134,135,136,137,138,146,147,148,149,150,151,152,153,154,162,163,164,165,166,167,168,169,170,178,179,180,181,182,183,184,185,186,194,195,196,197,198,199,200,201,202,210,211,212,213,214,215,216,217,218,226,227,228,229,230,231,232,233,234,242,243,244,245,246,247,248,249,250,255,218,0,12,3,1,0,2,17,3,17,0,63,0,247,122,40,162,179,52,63,255,217]);
  const makeThumbnail = () => THUMB_JPEG.slice();

  const piece = (kind, value, nums) => B.callBytes(341, P.pack({ kind, ...value }, nums));
  const indexPb = (ids, dir) => piece('index', { ids, text: dir });
  const indexSearchPb = (ids) => piece('search', { ids });
  const indexEventsPb = (title) => piece('events', { text: String(title) });
  const metaRecord = (uuid) => piece('meta', { uuid });
  const schemaPb = () => new Uint8Array([0x08, 0x18]);
  const emptySearchPb = () => new Uint8Array([0x04, 0x10, 0x01, 0x1a, 0x00]);
  const strokeRecord = (uuid, points, color, width, alpha) =>
    piece('stroke', { uuid, text: str(color) }, [width || 0, typeof alpha === 'number' ? alpha : 1, 0, 0].concat(points.flatMap((p) => [p.x != null ? p.x : 0, p.y != null ? p.y : 0])));
  const imageRecord = (uuid, att, x, y, w, h) => piece('image', { uuid, text: att }, [x, y, w, h]);
  const RUN = { bold: false, italic: false, underline: false, strike: false, color: '#000000', size: 24, align: 'left', list: null, font: 'Helvetica Neue' };
  const fullRun = (r) => { const o = { text: String(r.text) }; for (const k in RUN) o[k] = r[k] === undefined ? RUN[k] : r[k]; return o; };
  const textRecord = (uuid, x, y, w, h, html, runs) => piece('text', { uuid, runs: runs.map(fullRun) }, [x, y, w, h]);
  const parseHtmlToRuns = (html) => (html ? JSON.parse(B.callText(346, String(html))) : []);

  /* Maschinenlesbarer Hinweis fuer KI-Chats als eigene Datei im ZIP. */
  function federwerkMeta(title, pageCount) {
    return {
      format: 'federwerk-notebook', formatVersion: 'federwerk-1', schema: './federwerk.schema.json', doc: './FEDERWERK_FORMAT.md',
      title: title || 'Federwerk', pages: pageCount || 0, exportedAt: new Date().toISOString(),
    };
  }

  function pageBytes(uuid, page, attach) {
    const { sx, sy } = pageExportScale(page), nums = [sx, sy];
    const meta = { uuid, strokes: [], texts: [], images: [], bg: null };
    for (const s of page.strokes || []) {
      if (!s.points || !s.points.length) continue;
      const dash = Array.isArray(s.dash) ? s.dash : [];
      meta.strokes.push({ uuid: uuid4(), color: String(s.color || '#000000'), fill: str(s.fill || ''), shape: !!(s.closed || s.fill || dash.length), n: s.points.length, dash: dash.length });
      // Marker werden mit Alpha 0,35 geschrieben, daran erkennt der Import sie.
      nums.push(s.size || 0, s.highlighter || s.tool === 'marker' ? 0.35 : typeof s.alpha === 'number' ? s.alpha : 1, s.fillAlpha || 0);
      for (const d of dash) nums.push(d);
      for (const p of s.points) nums.push(p.x != null ? p.x : 0, p.y != null ? p.y : 0);
    }
    for (const t of page.texts || []) {
      if (!t.html) continue;
      meta.texts.push({ uuid: uuid4(), html: String(t.html) });
      nums.push(t.x || 0, t.y || 0);
    }
    for (const im of page.images || []) {
      const data = dataUrlBytes(im.src);
      if (!data) continue; // blob:-Verweise, fremde Adressen, Kaputtes
      const dims = imageFileDims(data.bytes) || { w: 0, h: 0 };
      meta.images.push({ uuid: uuid4(), att: attach(data.bytes) });
      nums.push(im.x || 0, im.y || 0, im.w || 0, dims.w, dims.h);
    }
    const bg = dataUrlBytes(page.bg);
    if (bg) meta.bg = { uuid: uuid4(), att: attach(bg.bytes) };
    return B.callBytes(340, P.pack(meta, nums));
  }

  function exportGoodNotes(book) {
    const title = book.title || 'Federwerk', pages = book.pages || [];
    const uuids = pages.map(() => uuid4()), files = [], atts = [];
    const attach = (bytes) => { const id = uuid4(); files.push(['attachments/' + id, bytes]); atts.push(id); return id; };
    files.push(['index.notes.pb', indexPb(uuids, 'notes/')]);
    pages.forEach((page, i) => {
      const bytes = pageBytes(uuids[i], page, attach);
      files.push(['notes/' + uuids[i], bytes], ['search/' + uuids[i], emptySearchPb()]);
    });
    files.push(['index.events.pb', indexEventsPb(title)], ['document.info.pb', new Uint8Array(0)], ['schema.pb', schemaPb()]);
    if (atts.length) files.push(['index.attachments.pb', indexPb(atts, 'attachments/')]);
    files.push(['index.search.pb', indexSearchPb(uuids)], ['thumbnail.jpg', makeThumbnail()],
      ['federwerk.json', enc.encode(JSON.stringify(federwerkMeta(title, pages.length)))]);
    return writeZip(files);
  }

  /* ---------- _internals: nur Tests und Werkzeuge ---------- */
  function concatU8(arr) { const out = new Uint8Array(arr.reduce((s, a) => s + a.length, 0)); let o = 0; for (const a of arr) { out.set(a, o); o += a.length; } return out; }
  function wvarint(n) {
    const out = [];
    let v = Math.floor(n);
    do { let b = v % 128; v = Math.floor(v / 128); if (v) b |= 0x80; out.push(b); } while (v);
    return new Uint8Array(out);
  }
  function wfield(n, wt, v) {
    const key = wvarint(n * 8 + wt);
    if (wt === 0) return concatU8([key, wvarint(v)]);
    if (wt === 2) return concatU8([key, wvarint(v.length), v]);
    if (wt !== 5) throw new Error('wt ' + wt);
    const b = new Uint8Array(4); new DataView(b.buffer).setFloat32(0, v, true);
    return concatU8([key, b]);
  }
  const wmsg = (fields) => concatU8(fields.map(([n, wt, v]) => wfield(n, wt, v)));
  const wdelimited = (frames) => concatU8(frames.map((f) => concatU8([wvarint(f.length), f])));

  const open = (r) => { if (r.json && r.json.err != null) throw new Error(r.json.err); return r; };
  const tagged = (tag, bytes) => { const m = new Uint8Array(1 + bytes.length); m[0] = tag; m.set(bytes, 1); return m; };
  function messages(many, d) {
    const { json, nums } = open(P.unpack(B.callBytes(335, tagged(many, d))));
    let i = 0;
    return Array.from({ length: json }, () => ({
      fields: Array.from({ length: nums[i++] }, () => {
        const [n, wt, a, b, start] = nums.subarray(i, i += 5);
        return { n, wt, v: wt === 2 ? d.subarray(a, b) : a, start };
      })
    }));
  }
  const decodeMessage = (d) => messages(0, d)[0];
  const decodeDelimited = (d) => messages(1, d);
  function decodeAppleLz4(d) {
    const r = B.callBytes(337, d), n = new DataView(r.buffer, r.byteOffset).getUint32(0, true);
    const { json } = open({ json: JSON.parse(P.dec.decode(r.subarray(4, 4 + n))) });
    return { bytes: r.subarray((4 + n + 7) >> 3 << 3), consumed: json };
  }
  function decodeTpl(d) {
    const { json, nums } = open(P.unpack(B.callBytes(336, d)));
    let i = 0;
    const list = (n, f) => Array.from({ length: n }, f);
    const val = () => {
      const tag = nums[i++];
      if (tag === 0) return nums[i++];
      if (tag === 1) { const n = nums[i++]; return Array.from(nums.subarray(i, i += n)); }
      if (tag === 2) { const w = nums[i++], n = nums[i++]; return list(n / w, () => Array.from(nums.subarray(i, i += w))); }
      if (tag === 3) return list(nums[i++], val);
      const part = d.subarray(nums[i++], nums[i++]);
      return tag === 4 ? P.dec.decode(part) : part;
    };
    return { format: json, values: list(nums[i++], val) };
  }
  function extractPoints(tpl) {
    const flat = [tpl.values.length];
    const add = (v) => { if (typeof v === 'number') flat.push(0, v); else if (Array.isArray(v)) { flat.push(3, v.length); v.forEach(add); } else flat.push(4); };
    tpl.values.forEach(add);
    const { json, nums } = P.unpack(B.callBytes(338, P.pack(tpl.format, flat)));
    let i = 1;
    return { groups: json.map((n) => Array.from({ length: n }, () => ({ x: nums[i++], y: nums[i++], p: nums[i++] }))), width: nums[0] };
  }
  /* Nachricht zurueck in ihr Drahtformat, damit Blood sie lesen kann. */
  function wire(msg) {
    return concatU8((msg ? msg.fields : []).map((f) => {
      const key = wvarint(f.n * 8 + f.wt);
      if (f.wt === 2) return concatU8([key, wvarint(f.v.length), f.v]);
      if (f.wt === 0) return concatU8([key, wvarint(f.v)]);
      const b = new DataView(new ArrayBuffer(8));
      if (f.wt === 5) b.setUint32(0, f.v, true); else b.setBigUint64(0, BigInt(f.v), true);
      return concatU8([key, new Uint8Array(b.buffer, 0, f.wt === 5 ? 4 : 8)]);
    }));
  }
  const part = (what, bytes) => objects(P.unpack(B.callBytes(331, tagged(what, bytes))));
  const parseStrokeField = (uuid, data) => part(0, data).strokes.map((s) => Object.assign(s, { uuid }));
  const parseTexts = (records) => { const r = part(1, wdelimited(records.map(wire))); return { boxes: r.textBoxes, byRecord: new Set(r.records) }; };
  const parseImageElements = (records) => part(2, wdelimited(records.map(wire))).images;
  const parseShapeRecord = (record, hasText) => part(hasText ? 4 : 3, wire(record)).shapes[0] || null;
  const parseCurves = (container) => part(5, wire(container)).shapes[0].points;
  function geometryFromField9(m) {
    const s = part(6, wire(m)).shapes[0];
    return { points: s.points, type: s.type, ...(s.round || { cx: null, cy: null, rx: null, ry: null, rot: 0 }) };
  }

  return {
    parseDocument, mapPage, runsToHtml, exportGoodNotes, federwerkMeta,
    _internals: { decodeMessage, decodeDelimited, decodeTpl, decodeAppleLz4, extractPoints, parseStrokeField, parseImageElements, parseShapeRecord, parseTexts, parseCurves, geometryFromField9, writeZip, strokeRecord, textRecord, imageRecord, metaRecord, indexEventsPb, schemaPb, indexSearchPb, emptySearchPb, parseHtmlToRuns,
      bv4n: (b) => B.callBytes(345, b), lz4Literals: (b) => B.callBytes(344, b),
      wvarint, wfield, wmsg, wdelimited, concatU8, crc32: P.crc32, makeThumbnail, uuid4, imageFileDims, dataUrlBytes, looksLikeUuid,
      exportGeom: { PAGE_W, PAGE_H, EX_IW, EX_IH, EX_SC, EX_OFFY, EX_WSC }, canvasToPt, normToPt, canvasSizeToPt, pageExportScale }
  };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = GoodNotes;
