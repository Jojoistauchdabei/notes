/* GoodNotes .goodnotes Import/Export (client-seitig, ohne Abhängigkeiten).
   Dekodierlogik portiert aus dem MIT-lizenzierten Parser:
   Kaih1825/parser-for-goodnotes (https://github.com/Kaih1825/parser-for-goodnotes)
   Copyright (c) 2025 Document Parser for GoodNotes contributors, MIT License.
   Abgedeckt: ZIP via GNZip, Protobuf-Wire, Apple-LZ4 (bv41), Troy-Hanson-TPL,
   Stroke-Punkte inkl. Pressure/Dots, Farben, Highlighter (Alpha < 0.95),
   Lasso-Offsets, Seiten, Shapes (Typ 31/35 + F9-Rechtecke, Export als
   Typ-35-Polygon mit Farbe/Füllung/Dash), getippte Textboxen (Runs mit Stil,
   inkl. Zeilenumbrüchen) mit Canvas-Roundtrip (normiert ↔ GoodNotes-pt),
   Sticky Notes, Bild-Elemente inkl. Crop (Rotation wird gelesen, aber nicht
   angewendet), Titel, PDF-MediaBox.
   Export: UUID-Record-IDs, Pfade notes/<uuid> + attachments/<uuid>, Marker mit Alpha 0.35, Textstile, Bildmaße (PNG/JPEG),
   Seiten-Hintergrund als seitenfüllendes Bild, Canvas→pt-Sync (Kehrwert von mapPage,
   Strokes/Texte/Bilder/Breiten maßstabsgetreu). Limits: kein Deflate
   (Stored-ZIP), kein Per-Punkt-Pressure im Export (eine Breite pro Stroke),
   keine PDF-Vektor-Hintergründe (Import rastern, Export Bild), blob:-Refs
   und Fremd-URLs werden übersprungen statt korrupt eingebettet (App lagert
   vorher via inlineBook aus).
   GoodNotes-App-Kompatibilität ist ohne echte App nicht verifizierbar. */
var GoodNotes = (function () {
  'use strict';

  /* ---------- Helpers ---------- */
  const td = new TextDecoder('utf-8');
  function bytesToStr(b) { try { return td.decode(b); } catch { return ''; } }
  function looksLikeUuid(s) {
    return typeof s === 'string' && s.length === 36 &&
      s[8] === '-' && s[13] === '-' && s[18] === '-' && s[23] === '-';
  }
  // UUIDv4 für Export-Records/Attachments: Import-Seite (erased-Map,
  // Bild-Referenzen, Shape-Unterdrückung) erkennt nur UUID-förmige IDs.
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
  function u32ToF32(u) {
    const b = new ArrayBuffer(4); new DataView(b).setUint32(0, u >>> 0, true);
    return new DataView(b).getFloat32(0, true);
  }
  function findBytes(hay, needle, from) {
    const n = needle.length; from = from || 0;
    outer: for (let i = from; i + n <= hay.length; i++) {
      for (let j = 0; j < n; j++) if (hay[i + j] !== needle[j]) continue outer;
      return i;
    }
    return -1;
  }
  const BV41 = [0x62, 0x76, 0x34, 0x31]; // 'bv41'
  /* ---------- CRC-32 (IEEE, init 0xffffffff, xor-out) ---------- */
  const CRC32_TBL = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();
  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = CRC32_TBL[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }
  /* ---------- Protobuf Wire ---------- */
  function readVarint(d, pos) {
    let v = 0, s = 0;
    for (let k = 0; k < 10; k++) {
      if (pos >= d.length) throw new Error('varint abgeschnitten');
      const b = d[pos++];
      v += (b & 0x7f) * Math.pow(2, s); s += 7;
      if (!(b & 0x80)) return [v, pos];
    }
    throw new Error('varint zu lang');
  }
  // Field: {n, wt, v} – v: number (varint/fixed als uint) oder Uint8Array
  function decodeMessage(d) {
    const fields = [];
    let pos = 0;
    while (pos < d.length) {
      const start = pos;
      let key; [key, pos] = readVarint(d, pos);
      const n = Math.floor(key / 8), wt = key % 8;
      if (n === 0) throw new Error('field 0 ungültig');
      let v;
      if (wt === 0) { [v, pos] = readVarint(d, pos); }
      else if (wt === 1) {
        if (pos + 8 > d.length) throw new Error('fixed64 abgeschnitten');
        v = 0; for (let i = 0; i < 8; i++) v += d[pos + i] * Math.pow(2, 8 * i); pos += 8;
      } else if (wt === 5) {
        if (pos + 4 > d.length) throw new Error('fixed32 abgeschnitten');
        v = (d[pos] + d[pos + 1] * 256 + d[pos + 2] * 65536 + d[pos + 3] * 16777216) >>> 0; pos += 4;
      } else if (wt === 2) {
        let len; [len, pos] = readVarint(d, pos);
        if (pos + len > d.length) throw new Error('len-delim abgeschnitten');
        v = d.subarray(pos, pos + len); pos += len;
      } else throw new Error('wire-type ' + wt);
      fields.push({ n, wt, v, start });
    }
    return { fields };
  }
  function tryDecode(d) {
    if (!d || !d.length) return null;
    try { return decodeMessage(d); } catch { return null; }
  }
  function decodeDelimited(d) {
    const out = []; let pos = 0;
    while (pos < d.length) {
      let len; [len, pos] = readVarint(d, pos);
      if (pos + len > d.length) throw new Error('delimited record abgeschnitten');
      out.push(decodeMessage(d.subarray(pos, pos + len))); pos += len;
    }
    return out;
  }
  function byNumber(msg, n) { return msg ? msg.fields.filter(f => f.n === n) : []; }
  function fixedFloat(f) { return f && f.wt === 5 ? u32ToF32(f.v) : null; }
  // Zugriffe auf das jeweils erste Feld n; null, wenn msg oder Feld fehlt
  // oder der Typ nicht passt.
  function firstField(msg, n) { return msg ? msg.fields.find(f => f.n === n) : undefined; }
  function bytesOf(msg, n) { const f = firstField(msg, n); return f && f.v instanceof Uint8Array ? f.v : null; }
  function intOf(msg, n) { const f = firstField(msg, n); return f && !(f.v instanceof Uint8Array) ? f.v : null; }
  function floatOf(msg, n) { return fixedFloat(firstField(msg, n)); }
  function subMsg(msg, ...path) {
    for (const n of path) msg = tryDecode(bytesOf(msg, n));
    return msg;
  }
  // {f1: x, f2: y} -> [x, y]; null, wenn eines der Felder fehlt
  function pairOf(msg) {
    return firstField(msg, 1) && firstField(msg, 2) ? [floatOf(msg, 1) || 0, floatOf(msg, 2) || 0] : null;
  }
  function uuidOf(msg, n) {
    const b = bytesOf(msg, n), s = b && bytesToStr(b);
    return looksLikeUuid(s) ? s : null;
  }

  /* ---------- Apple LZ4 (bv41 / bv4- / bv4$) ---------- */
  function lz4Block(src, expected, dict) {
    const out = [];
    let pos = 0;
    const get = (i) => i < 0 ? dict[dict.length + i] : out[i];
    const histLen = () => dict.length + out.length;
    while (pos < src.length) {
      const token = src[pos++];
      let lit = token >> 4;
      if (lit === 15) { for (;;) { if (pos >= src.length) throw new Error('lz4 lit'); const e = src[pos++]; lit += e; if (e !== 255) break; } }
      if (pos + lit > src.length) throw new Error('lz4 lit bytes');
      for (let i = 0; i < lit; i++) out.push(src[pos++]);
      if (pos === src.length) break;
      if (pos + 2 > src.length) throw new Error('lz4 offset');
      const off = src[pos] + src[pos + 1] * 256; pos += 2;
      if (off === 0 || off > histLen()) throw new Error('lz4 offset range');
      let ml = token & 15;
      if (ml === 15) { for (;;) { if (pos >= src.length) throw new Error('lz4 ml'); const e = src[pos++]; ml += e; if (e !== 255) break; } }
      ml += 4;
      for (let i = 0; i < ml; i++) out.push(get(out.length - off));
    }
    if (out.length !== expected) throw new Error('lz4 size');
    return Uint8Array.from(out);
  }
  function decodeAppleLz4(data) {
    let out = [], pos = 0;
    const dv = new DataView(data.buffer, data.byteOffset, data.length);
    for (;;) {
      if (pos + 4 > data.length) throw new Error('lz4 endmarker');
      const magic = String.fromCharCode(data[pos], data[pos + 1], data[pos + 2], data[pos + 3]);
      pos += 4;
      if (magic === 'bv4$') return { bytes: Uint8Array.from(out), consumed: pos };
      if (magic !== 'bv41' && magic !== 'bv4-') throw new Error('lz4 magic ' + magic);
      if (pos + 8 > data.length) throw new Error('lz4 header');
      const usize = dv.getUint32(pos, true), ssize = dv.getUint32(pos + 4, true);
      pos += 8;
      if (pos + ssize > data.length) throw new Error('lz4 block');
      const block = data.subarray(pos, pos + ssize); pos += ssize;
      if (magic === 'bv4-') {
        if (block.length !== usize) throw new Error('lz4 stored size');
        for (const b of block) out.push(b);
      } else {
        const dec = lz4Block(block, usize, Uint8Array.from(out));
        for (const b of dec) out.push(b);
      }
    }
  }

  /* ---------- TPL ---------- */
  function parseTplFormat(fmt) {
    let pos = 0;
    function group(term) {
      const nodes = [];
      while (pos < fmt.length) {
        const t = fmt[pos++];
        if (t === ')') {
          if (!term) throw new Error('tpl ) unerwartet');
          return nodes;
        }
        if (t === 'A' || t === 'S') {
          if (fmt[pos] !== '(') throw new Error('tpl gruppe');
          pos++;
          nodes.push([t, group(')')]);
        } else if ('jviuIUcsfB'.includes(t)) nodes.push(t);
        else throw new Error('tpl token ' + t);
      }
      if (term) throw new Error('tpl gruppe offen');
      return nodes;
    }
    return group(null);
  }
  function decodeTpl(data) {
    if (data.length < 9 || data[0] !== 0x74 || data[1] !== 0x70 || data[2] !== 0x6c) throw new Error('kein tpl');
    const dv = new DataView(data.buffer, data.byteOffset, data.length);
    const flags = data[3];
    if (flags & 1) throw new Error('tpl big-endian');
    const size = dv.getUint32(4, true);
    if (size !== data.length) throw new Error('tpl size');
    let end = 8;
    while (end < data.length && data[end] !== 0) end++;
    if (end >= data.length) throw new Error('tpl format offen');
    const fmt = String.fromCharCode.apply(null, Array.from(data.subarray(8, end)));
    const nodes = parseTplFormat(fmt);
    let pos = end + 1;
    const take = (n) => { if (pos + n > data.length) throw new Error('tpl kurz'); const s = pos; pos += n; return s; };
    const U32 = () => dv.getUint32(take(4), true);
    function val(node) {
      if (Array.isArray(node)) {
        const [kind, kids] = node;
        if (kind === 'S') return kids.map(val);
        const count = U32();
        if (kids.length === 1) { const a = []; for (let i = 0; i < count; i++) a.push(val(kids[0])); return a; }
        const a = []; for (let i = 0; i < count; i++) a.push(kids.map(val)); return a;
      }
      if (node === 's') { const n = U32(); const b = data.subarray(take(Math.max(n - 1, 0)), pos); return bytesToStr(b); }
      if (node === 'B') { const n = U32(); const b = data.subarray(take(n), pos); return b; }
      const sizes = { c: 1, j: 2, v: 2, i: 4, u: 4, I: 8, U: 8, f: 8 };
      const o = take(sizes[node]);
      if (node === 'c') return dv.getInt8(o);
      if (node === 'j') return dv.getInt16(o, true);
      if (node === 'v') return dv.getUint16(o, true);
      if (node === 'i') return dv.getInt32(o, true);
      if (node === 'u') return dv.getUint32(o, true);
      if (node === 'I') return Number(dv.getBigInt64(o, true));
      if (node === 'U') return Number(dv.getBigUint64(o, true));
      return dv.getFloat64(o, true); // f
    }
    const values = nodes.map(val);
    if (pos !== data.length) throw new Error('tpl restbytes');
    return { format: fmt, values };
  }

  /* ---------- Stroke-Punkte (Port von extract_points_from_tpl) ---------- */
  function validCoord(v) { return v >= -5000 && v <= 5000 && !(Math.abs(v) > 0 && Math.abs(v) < 1e-6); }
  function validPress(p) { return p >= 0.001 && p <= 100; }
  function jitterRatio(pts) {
    if (pts.length < 3) return 0;
    let rev = 0, seg = 0, pdx = pts[1].x - pts[0].x, pdy = pts[1].y - pts[0].y;
    for (let i = 1; i < pts.length - 1; i++) {
      const dx = pts[i + 1].x - pts[i].x, dy = pts[i + 1].y - pts[i].y;
      const pl = Math.hypot(pdx, pdy), cl = Math.hypot(dx, dy);
      if (pl > 1e-6 && cl > 1e-6) { seg++; if ((pdx * dx + pdy * dy) / (pl * cl) < -0.3) rev++; }
      pdx = dx; pdy = dy;
    }
    return seg ? rev / seg : 0;
  }
  function F(u) { return typeof u === 'number' ? u32ToF32(u) : u; }

  // Punkt anhängen, wenn gültig und nicht deckungsgleich mit dem letzten
  function pushPoint(g, x, y, p) {
    if (!validCoord(x) || !validCoord(y)) return;
    const last = g[g.length - 1];
    if (!last || Math.hypot(x - last.x, y - last.y) >= 1e-3) g.push({ x, y, p });
  }

  function extractPoints(tpl) {
    const fmt = tpl.format, V = tpl.values;
    const groups = [];
    let defaultWidth = 1.0;
    const widthFromList = fmt.includes('A(S(');
    for (const v of V) {
      if (typeof v === 'number') { const w = u32ToF32(v); if (w >= 0.05 && w <= 100) { defaultWidth = w; break; } }
      else if (widthFromList && Array.isArray(v) && v.length > 1 && typeof v[1] === 'number') {
        const w = u32ToF32(v[1]); if (w >= 0.05 && w <= 100) { defaultWidth = w; break; }
      }
    }
    const R = defaultWidth / 2;

    // 0. radierte/segmentierte Strokes: values[4] flache 6-Tupel
    const isErased = V.length > 9 && Array.isArray(V[9]) && V[9].length > 0;
    if (isErased && V.length > 4 && Array.isArray(V[4]) && V[4].length >= 6) {
      const v4 = V[4];
      if (typeof v4[0] === 'number' && v4.length % 6 === 0 && !fmt.includes('A(S(')) {
        const fl = v4.map(F);
        if (fl.length >= 4 && fl.slice(0, 4).every(x => validCoord(x) && Math.abs(x) >= 10)) {
          const segs = [];
          for (let i = 0; i + 6 <= fl.length; i += 6) segs.push(fl.slice(i, i + 6));
          const rs = segs.map(s => s[4]).filter(r => r > 1).sort((a, b) => a - b);
          const nom = rs.length ? rs[Math.floor(rs.length / 2)] : 8.87;
          const mx = nom * 1.1;
          const cs = segs.map(s => [s[0], s[1], s[2], s[3], Math.min(mx, s[4]), Math.min(mx, s[5])]);
          const subs = []; let cur = [cs[0]];
          for (let i = 0; i < cs.length - 1; i++) {
            const a = cs[i], b = cs[i + 1];
            const sl = Math.hypot(a[2] - a[0], a[3] - a[1]);
            const gap = Math.hypot(b[0] - a[2], b[1] - a[3]);
            const ratio = gap / Math.max(1e-3, sl);
            if (gap > 30 || (gap > 18 && ratio > 2.2) || (gap > 12 && ratio > 3.5)) { subs.push(cur); cur = [b]; }
            else cur.push(b);
          }
          subs.push(cur);
          const out = [];
          for (const s of subs) {
            const raw = [[s[0][0], s[0][1], s[0][4]]];
            for (const q of s) raw.push([q[2], q[3], q[5]]);
            const clean = [raw[0]];
            for (let i = 1; i < raw.length; i++)
              if (Math.hypot(raw[i][0] - clean[clean.length - 1][0], raw[i][1] - clean[clean.length - 1][1]) >= 1.2) clean.push(raw[i]);
            if (clean.length >= 2) out.push(clean.map(p => ({ x: p[0], y: p[1], p: p[2] })));
          }
          if (out.length) return { groups: out, width: defaultWidth };
        }
      }
    }

    // 1. Schema 1: ...A(S(uuuu))... (4-Tupel)
    if (fmt.includes('A(S(uuuu))') && !fmt.includes('A(S(uuuuuuuuuuu')) {
      if (V.length > 4 && Array.isArray(V[4]) && V[4].length > 0) {
        const vis = (V.length > 2 && Array.isArray(V[2])) ? V[2] : [];
        const visOk = Array.isArray(vis) && vis.every(x => x === 0 || x === 1);
        let g = []; let seg = 0;
        if (V.length > 3 && Array.isArray(V[3])) {
          for (const pr of V[3]) {
            if (Array.isArray(pr) && pr.length >= 2) pushPoint(g, F(pr[0]), F(pr[1]), R);
          }
        }
        for (const q of V[4]) {
          seg++;
          if (!(Array.isArray(q) && q.length >= 4)) continue;
          if (visOk && seg < vis.length && vis[seg] === 0 && g.length) { groups.push(g); g = []; }
          pushPoint(g, F(q[0]), F(q[1]), R);
          pushPoint(g, F(q[2]), F(q[3]), R);
        }
        if (g.length) groups.push(g);
        const vg = groups.filter(x => x.length >= 2);
        if (vg.length) return { groups: vg, width: defaultWidth };
      }
      if (V.length > 3 && Array.isArray(V[3]) && V[3].length > 0) {
        const g = [];
        for (const pr of V[3]) {
          if (Array.isArray(pr) && pr.length >= 2) pushPoint(g, F(pr[0]), F(pr[1]), R);
        }
        // >=1: Einzelpunkt-Strokes (Dots) überleben (vom Renderer als Punkt gezeichnet)
        if (g.length >= 1) return { groups: [g], width: defaultWidth };
      }
    }

    const press = (v) => { const p = F(v); return validPress(p) ? p : R; };
    // 2. Schema 2: ...A(S(uuuuuuuuuuu... (11-Tupel)
    if (fmt.includes('A(S(uuuuuuuuuuu')) {
      if (V.length > 4 && Array.isArray(V[4]) && V[4].length > 0) {
        const g = [];
        if (V.length > 3 && Array.isArray(V[3]) && V[3].length > 0) {
          for (const p5 of V[3]) {
            if (Array.isArray(p5) && p5.length >= 5) pushPoint(g, F(p5[0]), F(p5[1]), press(p5[4]));
          }
        }
        for (const p11 of V[4]) {
          if (Array.isArray(p11) && p11.length >= 11) {
            pushPoint(g, F(p11[1]), F(p11[2]), press(p11[5]));
            pushPoint(g, F(p11[6]), F(p11[7]), press(p11[10]));
          }
        }
        if (g.length >= 2) return { groups: [g], width: defaultWidth };
      }
    }

    // 3. Kandidaten: flache Arrays (3er / 5er / 2er)
    const cands = [];
    const flat = (v) => Array.isArray(v) && v.length && typeof v[0] === 'number';
    V.forEach((v, idx) => {
      if (idx > 5 || !flat(v)) return;
      for (const [stride, hp] of [[3, 1], [5, 1], [2, 0]]) {
        if (v.length % stride) continue;
        const ps = []; let ok = true;
        for (let k = 0; k < v.length; k += stride) {
          const x = F(v[k]), y = F(v[k + 1]), p = hp ? F(v[k + 2]) : R;
          if (!(validCoord(x) && validCoord(y) && (!hp || validPress(p)))) { ok = false; break; }
          pushPoint(ps, x, y, p);
        }
        if (ok && ps.length) cands.push({ hp, n: ps.length, idx, ps });
      }
    });
    if (cands.length) {
      const multi = cands.filter(c => c.n >= 2);
      const pool = multi.length ? multi : cands;
      const plaus = pool.filter(c => jitterRatio(c.ps) <= 0.35);
      const tgt = plaus.length ? plaus : pool;
      tgt.sort((a, b) => (b.hp - a.hp) || (b.n - a.n) || (jitterRatio(a.ps) - jitterRatio(b.ps)) || (a.idx - b.idx));
      let best = tgt[0].ps;
      const normal = best.filter(p => !(p.x < 10 && p.y < 10));
      if (normal.length >= 1) best = normal;
      groups.push(best);
    }
    return { groups, width: defaultWidth };
  }

  function splitChains(pts, th) {
    const out = []; let cur = [pts[0]];
    for (let i = 1; i < pts.length; i++) {
      if (Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y) > th) { out.push(cur); cur = [pts[i]]; }
      else cur.push(pts[i]);
    }
    out.push(cur);
    return out;
  }

  /* ---------- Trailer: Farbe + Lasso-Offset ---------- */
  function trailerColor(t) {
    const cm = subMsg(tryDecode(t), 4);
    if (!cm) return ['#000000', 1];
    const { color, alpha } = shapeRgb(cm);
    return [color, alpha];
  }
  function trailerOffset(t) {
    const om = subMsg(tryDecode(t), 6);
    return [floatOf(om, 1) || 0, floatOf(om, 2) || 0];
  }

  function parseStrokeField(uuid, fieldData) {
    const pos = findBytes(fieldData, BV41, 0);
    if (pos < 0) return [];
    let lz;
    try { lz = decodeAppleLz4(fieldData.subarray(pos)); } catch { return []; }
    if (lz.bytes[0] !== 0x74 || lz.bytes[1] !== 0x70 || lz.bytes[2] !== 0x6c) return [];
    let tpl;
    try { tpl = decodeTpl(lz.bytes); } catch { return []; }
    const { groups, width } = extractPoints(tpl);
    if (!groups.length) return [];
    const trailer = fieldData.subarray(pos + lz.consumed);
    const [color, alpha] = trailerColor(trailer);
    const [dx, dy] = trailerOffset(trailer);
    if (dx || dy) groups.forEach(g => g.forEach(p => { p.x += dx; p.y += dy; }));
    const hl = alpha < 0.95;
    const out = [];
    for (const g of groups)
      for (const ch of splitChains(g, 300))
        out.push({ uuid, points: ch, color, alpha, width, highlighter: hl });
    return out;
  }

  /* ---------- Bild-Elemente (Port von parse_image_elements) ---------- */
  function parseImageElements(records) {
    const imgs = [];
    records.forEach((rec, i) => {
      const att = uuidOf(rec, 7) || uuidOf(rec, 4);
      if (!att) return;
      if (intOf(rec, 3) === 1) return; // Tombstone
      let ox = 0, oy = 0, ow = 0, oh = 0, rot = 0, cx = 0, cy = 0, cw = 0, ch = 0, crop = false, found = false;
      const candRecs = [rec].concat(i + 1 < records.length ? [records[i + 1]] : []);
      outer: for (const cand of candRecs) {
        for (const f of cand.fields) {
          if (!(f.v instanceof Uint8Array)) continue;
          const msg = tryDecode(f.v);
          // orig box: m2.f1 = xy-Msg, m2.f2 = wh-Msg
          const xy = pairOf(subMsg(msg, 2, 1)), wh = pairOf(subMsg(msg, 2, 2));
          if (xy) [ox, oy] = xy;
          if (wh) { [ow, oh] = wh; found = true; }
          const m3 = subMsg(msg, 3);
          const center = pairOf(subMsg(m3, 1)), size = pairOf(subMsg(m3, 2)), r = floatOf(m3, 3);
          if (center) [cx, cy] = center;
          if (size) { [cw, ch] = size; crop = true; }
          if (r != null) rot = r;
          if (found) break outer;
        }
      }
      let fx, fy, fw, fh;
      if (crop && cw > 0 && ch > 0) {
        fw = cw; fh = ch;
        fx = cx > 0 ? cx - cw / 2 : ox;
        fy = cy > 0 ? cy - ch / 2 : oy;
      } else { fx = ox; fy = oy; fw = ow; fh = oh; }
      if (fw > 0 && fh > 0) imgs.push({ uuid: uuidOf(rec, 1) || att, attachment: att, x: fx, y: fy, w: fw, h: fh, rot });
    });
    return imgs;
  }

  /* ---------- Shapes (Port von shape.py) ---------- */
  function shapeExtractPoint(msg) {
    const fs = msg.fields.slice().sort((a, b) => a.n - b.n);
    const vals = [];
    for (const f of fs) { const v = fixedFloat(f); if (v != null) vals.push(v); }
    return vals.length >= 2 ? [vals[0], vals[1]] : null;
  }
  function shapeGetPoint(msg) {
    let pt = shapeExtractPoint(msg);
    if (pt) return pt;
    const fs = msg.fields.slice().sort((a, b) => a.n - b.n);
    for (const f of fs) {
      if (!(f.v instanceof Uint8Array)) continue;
      const sub = tryDecode(f.v);
      if (sub) { pt = shapeExtractPoint(sub); if (pt) return pt; }
    }
    return null;
  }
  function parseCurves(container) {
    const dict = {};
    for (const f of container.fields) {
      if (!(f.v instanceof Uint8Array)) continue;
      const sub = tryDecode(f.v);
      if (sub) { const pt = shapeGetPoint(sub); if (pt) dict[f.n] = pt; }
    }
    const bez = (p0, c1, c2, pe, cubic) => {
      const r = [];
      for (let j = 1; j < 30; j++) {
        const t = j / 30, u = 1 - t;
        if (!cubic) r.push([u * u * p0[0] + 2 * u * t * c1[0] + t * t * pe[0], u * u * p0[1] + 2 * u * t * c1[1] + t * t * pe[1]]);
        else r.push([u * u * u * p0[0] + 3 * u * u * t * c1[0] + 3 * u * t * t * c2[0] + t * t * t * pe[0], u * u * u * p0[1] + 3 * u * u * t * c1[1] + 3 * u * t * t * c2[1] + t * t * t * pe[1]]);
      }
      return r;
    };
    if (dict[1] && dict[2] && (dict[3] || dict[4])) {
      const pts = [dict[1]], p0 = dict[1];
      if (dict[3] && !dict[4]) bez(p0, dict[2], null, dict[3], false).forEach(p => pts.push(p));
      else if (dict[3] && dict[4]) bez(p0, dict[2], dict[3], dict[4], true).forEach(p => pts.push(p));
      else pts.push(dict[2]);
      return pts;
    }
    const cmds = [];
    for (const f of container.fields) {
      if (!(f.v instanceof Uint8Array)) continue;
      const item = tryDecode(f.v);
      if (!item) continue;
      let cmd = f.n;
      if (item.fields.length && [1, 2, 3, 4, 5].includes(item.fields[0].n)) cmd = item.fields[0].n;
      const pt = shapeGetPoint(item);
      if (pt) cmds.push([cmd, pt]);
    }
    const pts = [];
    let i = 0;
    while (i < cmds.length) {
      const cmd = cmds[i][0], pt = cmds[i][1];
      if (cmd === 3 && i + 1 < cmds.length) {
        const p0 = pts.length ? pts[pts.length - 1] : pt;
        bez(p0, pt, null, cmds[i + 1][1], false).forEach(p => pts.push(p));
        i += 2; continue;
      }
      if (cmd === 4 && i + 2 < cmds.length) {
        const p0 = pts.length ? pts[pts.length - 1] : pt;
        bez(p0, pt, cmds[i + 1][1], cmds[i + 2][1], true).forEach(p => pts.push(p));
        i += 3; continue;
      }
      pts.push(pt); i++;
    }
    return pts;
  }
  function shapeRgb(m) {
    const hx = (v) => Math.min(255, Math.max(0, Math.round((v || 0) * 255))).toString(16).padStart(2, '0');
    const r = floatOf(m, 1), gg = floatOf(m, 2), b = floatOf(m, 3), a = floatOf(m, 4);
    return { color: '#' + hx(r) + hx(gg) + hx(b), alpha: a == null ? 1 : a };
  }
  function shapeMoveOffset(msg) {
    for (const fn of [14, 6]) {
      const om = subMsg(msg, fn);
      const dx = floatOf(om, 1), dy = floatOf(om, 2);
      if (dx != null || dy != null) return [dx || 0, dy || 0];
    }
    return [0, 0];
  }
  function movePoints(pts, dx, dy) { return dx || dy ? pts.map(p => [p[0] + dx, p[1] + dy]) : pts; }
  // Linienstil: f1 = Breite, f2/f2 = Dash-Längen, f3/f1 = Farb-Message
  function shapeLine(m) {
    const md = subMsg(m, 2, 2);
    const dash = md ? md.fields.map(fixedFloat).filter(v => v != null) : [];
    return { width: floatOf(m, 1) || 1, dash: dash.length ? dash : null, paint: subMsg(m, 3, 1) };
  }
  function ellipsePoints(cx, cy, rx, ry, rot) {
    const pts = [], N = 144, cr = Math.cos(rot), sr = Math.sin(rot);
    for (let i = 0; i < N; i++) {
      const t = 2 * Math.PI * i / N, ct = Math.cos(t), st = Math.sin(t);
      pts.push([cx + rx * ct * cr - ry * st * sr, cy + rx * ct * sr + ry * st * cr]);
    }
    pts.push(pts[0].slice());
    return pts;
  }
  function type31Shape(msg) {
    const curves = subMsg(msg, 21);
    let pts = curves ? parseCurves(curves) : [];
    if (!pts.length) {
      for (const sf of byNumber(subMsg(msg, 20), 2)) {
        const mp = tryDecode(sf.v), x = floatOf(mp, 1), y = floatOf(mp, 2);
        if (x != null && y != null) pts.push([x, y]);
      }
    }
    if (!pts.length) return null;
    const { width, dash, paint } = shapeLine(subMsg(msg, 32));
    const color = paint ? shapeRgb(paint).color : '#1e1b1b';
    pts = movePoints(pts, ...shapeMoveOffset(msg));
    return { uuid: uuidOf(msg, 1), points: pts, width, color, alpha: 1, fill: null, fillAlpha: 0, type: 'polyline', dash, closed: false };
  }
  function type35Shape(msg) {
    const pos = subMsg(msg, 20, 1), size = subMsg(msg, 21, 2);
    const px = floatOf(pos, 1) || 0, py = floatOf(pos, 2) || 0;
    const w = floatOf(size, 1) || 0, h = floatOf(size, 2) || 0;
    if (!(w > 0 && h > 0)) return null;
    let color = '#1e1b1b', fillAlpha = 0;
    const fill = subMsg(msg, 30, 1, 1);
    if (fill) {
      const c = shapeRgb(fill);
      color = c.color;
      fillAlpha = Math.max(0, Math.min(1, c.alpha));
    }
    const { width, dash, paint } = shapeLine(subMsg(msg, 31));
    const lineAlpha = floatOf(paint, 4);
    const alpha = lineAlpha == null ? 1 : Math.max(0, Math.min(1, lineAlpha));
    let type = 'rectangle';
    const norm = [];
    const geo = subMsg(msg, 22);
    if (bytesOf(geo, 3)) {
      for (const item of byNumber(subMsg(geo, 3, 1), 1)) {
        const p = pairOf(subMsg(tryDecode(item.v), 1));
        if (p) norm.push(p);
      }
      if (norm.length) type = 'polygon';
    } else if (firstField(geo, 2)) type = 'ellipse';
    else if (floatOf(subMsg(geo, 1), 1) >= 50) type = 'capsule';
    let pts;
    if (type === 'ellipse') pts = ellipsePoints(px + w / 2, py + h / 2, w / 2, h / 2, 0);
    else if (type === 'polygon') {
      pts = norm.map(n => [px + n[0] * w, py + n[1] * h]);
      pts.push(pts[0].slice());
    } else pts = [[px, py], [px + w, py], [px + w, py + h], [px, py + h], [px, py]];
    pts = movePoints(pts, ...shapeMoveOffset(msg));
    return { uuid: uuidOf(msg, 1), points: pts, width, color, alpha, fill: fillAlpha > 0 ? color : null, fillAlpha, type, dash, closed: true };
  }
  function geometryFromField9(m) {
    const geom = { points: [], type: 'polygon', cx: null, cy: null, rx: null, ry: null, rot: 0 };
    const pointAt = (...path) => { const p = subMsg(m, ...path); return p && shapeExtractPoint(p); };
    const cont = subMsg(m, firstField(m, 1) ? 1 : 2);
    if (cont) {
      const pts = parseCurves(cont);
      if (pts.length >= 2) { geom.points = pts; return geom; }
    }
    const center = pointAt(4, 1), radii = pointAt(4, 2);
    if (center && radii) {
      const [cx, cy] = center, [rx, ry] = radii, rot = floatOf(subMsg(m, 4), 3) || 0;
      return { points: ellipsePoints(cx, cy, rx, ry, rot), type: 'ellipse', cx, cy, rx, ry, rot };
    }
    const mid = pointAt(3, 1), size = pointAt(3, 2);
    if (mid && size) {
      const [cx, cy] = mid, rx = size[0] / 2, ry = size[1] / 2;
      geom.type = 'rectangle';
      geom.cx = cx; geom.cy = cy; geom.rx = rx; geom.ry = ry;
      geom.points = [[cx - rx, cy - ry], [cx + rx, cy - ry], [cx + rx, cy + ry], [cx - rx, cy + ry], [cx - rx, cy - ry]];
    }
    return geom;
  }
  // Typ 31 (f22) bzw. Typ 35 (f21) direkt in msg
  function typedShape(msg, hasText) {
    const m22 = subMsg(msg, 22);
    const line = intOf(m22, 2) === 31 ? type31Shape(m22) : null;
    if (line) return line;
    const m21 = hasText ? null : subMsg(msg, 21);
    return m21 && type35Shape(m21);
  }
  function parseShapeRecord(record, hasText) {
    const direct = typedShape(record, hasText);
    if (direct) return direct;
    const outer = subMsg(record, 7);
    const nested = typedShape(outer, hasText);
    if (nested) return nested;
    const sm = subMsg(outer, 9);
    if (!sm) return null;
    const geom = geometryFromField9(sm);
    if (geom.points.length < 2) return null;
    let off = shapeMoveOffset(outer);
    if (!off[0] && !off[1]) off = shapeMoveOffset(record);
    const pts = movePoints(geom.points, ...off);
    let color = '#1e1b1b', alpha = 1;
    const paint = bytesOf(outer, 4);
    if (paint) {
      // Eine leere Farb-Message ist gültig (alle Werte 0 = Schwarz).
      try { ({ color, alpha } = shapeRgb(decodeMessage(paint))); } catch { /* Standardfarbe */ }
    }
    let dash = null;
    const bv = bytesOf(subMsg(sm, 5), 1);
    if (bv && bv.length >= 8) {
      const dv = new DataView(bv.buffer, bv.byteOffset, bv.length);
      const vals = [];
      for (let o = 0; o + 4 <= bv.length; o += 4) vals.push(dv.getFloat32(o, true));
      if (vals.some(v => v > 0)) dash = vals;
    }
    const closed = geom.type !== 'polygon' || Math.hypot(pts[0][0] - pts[pts.length - 1][0], pts[0][1] - pts[pts.length - 1][1]) < 1e-6;
    return { uuid: uuidOf(outer, 1), points: pts, width: floatOf(sm, 15) || 1, color, alpha, fill: null, fillAlpha: 0, type: geom.type, dash, closed, cx: geom.cx, cy: geom.cy, rx: geom.rx, ry: geom.ry, rot: geom.rot };
  }

  /* ---------- Typed Text (Port von text.py) ---------- */
  function textFont(m, dflt) {
    const name = bytesOf(m, 30), size = floatOf(m, 40);
    return { font: (name && bytesToStr(name)) || dflt.font, size: size > 0 ? size : dflt.size };
  }
  function parseTextRuns(decMsg, dflt) {
    const runs = [];
    for (const field of decMsg.fields) {
      const item = tryDecode(field.v);
      const raw = bytesOf(item, 1), text = raw && bytesToStr(raw);
      if (!text) continue;
      const style = subMsg(item, 2), para = subMsg(item, 3), paint = subMsg(style, 3);
      const { font, size } = textFont(style, dflt);
      const list = bytesOf(para, 3), align = intOf(para, 4);
      runs.push({
        text,
        bold: !!style && (intOf(style, 60) >= 18446744073709551000 || /bold/i.test(font)),
        italic: intOf(style, 50) === 1,
        underline: intOf(style, 2) === 1,
        strike: intOf(style, 1) === 1,
        list: !list ? null : !list.length ? 'bullet' : intOf(tryDecode(list), 1) === 1 ? 'numbered' : null,
        align: align === 2 ? 'center' : align === 3 ? 'right' : 'left',
        font, size,
        color: paint ? shapeRgb(paint).color : dflt.color
      });
    }
    return runs;
  }
  // Runs aus einem Feld mit Apple-LZ4-Block; leer, wenn keiner lesbar ist
  function decodeTextRuns(bytes, dflt) {
    const pos = bytes instanceof Uint8Array ? findBytes(bytes, BV41, 0) : -1;
    if (pos < 0) return [];
    let dec;
    try { dec = tryDecode(decodeAppleLz4(bytes.subarray(pos)).bytes); } catch { return []; }
    return dec ? parseTextRuns(dec, dflt) : [];
  }
  function textBoxPos(msg) {
    // msg = f21-Payload (Typ 35): f20 -> f1 -> {f1 x, f2 y}
    return pairOf(subMsg(msg, 20, 1)) || [0, 0];
  }
  function textBoxBg(msg) {
    const bg = subMsg(msg, 30, 1, 1);
    const c = bg && shapeRgb(bg);
    return c && c.alpha > 0 ? c : null;
  }
  function parseTexts(records) {
    const boxes = [], byRecord = new Set();
    const dflt = { font: 'Helvetica Neue', size: 24, color: '#000000' };
    records.forEach((record, ri) => {
      const msg = subMsg(record, 21), msg32 = subMsg(msg, 32);
      if (!msg32) return;
      const [x, y] = textBoxPos(msg);
      const dims = subMsg(msg32, 2), inset = pairOf(subMsg(msg32, 10)) || [0, 0];
      const w = (floatOf(dims, 1) || 0) + 2 * inset[0], h = (floatOf(dims, 2) || 0) + 2 * inset[1];
      const font = { ...dflt, ...textFont(subMsg(msg32, 5, 1), dflt) };
      const runs = decodeTextRuns(bytesOf(subMsg(msg32, 1), 2), font);
      if (!runs.length) return;
      boxes.push({ uuid: uuidOf(record, 1) || '', x, y, w, h, runs, bg: textBoxBg(msg), sticky: false });
      byRecord.add(ri);
    });
    // Sticky Notes (Typ 35 in record.f20)
    records.forEach((record, ri) => {
      for (const f of byNumber(record, 20)) {
        const msg = tryDecode(f.v);
        if (!byNumber(msg, 2).some(x => x.v === 35)) continue;
        const id = bytesOf(msg, 1), uuid = id ? bytesToStr(id) : '';
        const [x, y] = textBoxPos(msg);
        for (const f31 of byNumber(msg, 31)) {
          for (const it1 of byNumber(tryDecode(f31.v), 1)) {
            for (const it2 of byNumber(tryDecode(it1.v), 2)) {
              const runs = decodeTextRuns(it2.v, { font: 'Helvetica Neue', size: 14, color: '#000000' });
              if (!runs.length) continue;
              boxes.push({ uuid, x, y, w: 256, h: 256, runs, bg: { color: '#FAE778', alpha: 1 }, sticky: true });
              byRecord.add(ri);
            }
          }
        }
      }
    });
    return { boxes, byRecord };
  }
  function runsToHtml(box) {
    const escH = (s) => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    let html = '', open = null;
    const close = () => { if (open) { html += open === 'bullet' ? '</ul>' : '</ol>'; open = null; } };
    for (const r of box.runs) {
      if (r.list !== open) { close(); if (r.list) { html += r.list === 'bullet' ? '<ul>' : '<ol>'; open = r.list; } }
      let t = escH(r.text);
      if (r.bold) t = '<b>' + t + '</b>';
      if (r.italic) t = '<i>' + t + '</i>';
      if (r.underline) t = '<u>' + t + '</u>';
      if (r.strike) t = '<s>' + t + '</s>';
      if (r.size >= 40) t = '<h1>' + t + '</h1>';
      else if (r.size >= 32) t = '<h2>' + t + '</h2>';
      else if (r.size >= 28) t = '<h3>' + t + '</h3>';
      if (r.color && r.color.toLowerCase() !== '#000000') t = '<span style="color:' + r.color + '">' + t + '</span>';
      if (r.list) t = '<li>' + t + '</li>';
      else if (r.align && r.align !== 'left') t = '<p style="text-align:' + r.align + '">' + t + '</p>';
      html += t;
    }
    close();
    html = html.replace(/\n/g, '<br>');
    if (box.bg && box.bg.alpha > 0) {
      const m = /^#([0-9a-f]{6})$/i.exec(box.bg.color || '');
      const bg = m ? 'rgba(' + parseInt(m[1].slice(0, 2), 16) + ',' + parseInt(m[1].slice(2, 4), 16) + ',' + parseInt(m[1].slice(4, 6), 16) + ',' + (Math.round(box.bg.alpha * 100) / 100) + ')' : box.bg.color;
      html = '<div style="background:' + bg + ';padding:6px;border-radius:4px">' + html + '</div>';
    }
    return html || '(leerer Text)';
  }

  /* ---------- Dokument: Seiten, Titel, Maße ---------- */
  function pdfMediaBox(pdfBytes) {
    const s = Array.from(pdfBytes.subarray(0, Math.min(pdfBytes.length, 200000)))
      .map(c => String.fromCharCode(c)).join('');
    const m = /\/MediaBox\s*\[\s*([+-]?\d+(?:\.\d+)?)\s+([+-]?\d+(?:\.\d+)?)\s+([+-]?\d+(?:\.\d+)?)\s+([+-]?\d+(?:\.\d+)?)\s*\]/.exec(s);
    if (m) {
      const w = Math.abs(+m[3] - +m[1]), h = Math.abs(+m[4] - +m[2]);
      if (w > 0 && h > 0) return { w, h };
    }
    return null;
  }
  function guessTitle(members) {
    try {
      if (!members['index.events.pb']) return null;
      const recs = decodeDelimited(members['index.events.pb']);
      const seenSingle = [];
      const visit = (msg, depth) => {
        const ones = byNumber(msg, 1).filter(x => x.v instanceof Uint8Array).map(x => bytesToStr(x.v));
        if (ones.length >= 2 && ones.some(looksLikeUuid)) {
          const t = ones.find(s => !looksLikeUuid(s) && s.length >= 1 && s.length <= 120);
          if (t) return t;
        }
        if (ones.length === 1 && !looksLikeUuid(ones[0]) && ones[0].length >= 2 && ones[0].length <= 120 &&
            /^[\x20-\x7e]+$/.test(ones[0]) && /[A-Za-z0-9]/.test(ones[0])) seenSingle.push(ones[0]);
        if (depth >= 3) return null;
        for (const f of msg.fields) {
          if (!(f.v instanceof Uint8Array)) continue;
          const m = tryDecode(f.v);
          if (!m) continue;
          const t = visit(m, depth + 1);
          if (t) return t;
        }
        return null;
      };
      for (const rec of recs.slice(0, 3)) {
        const t = visit(rec, 0);
        if (t) return t;
      }
      const best = seenSingle.find(s => s.length >= 4) || seenSingle[0];
      if (best) return best;
    } catch { /* ignore */ }
    return null;
  }

  function r3(v) { return Math.round(v * 1000) / 1000; }

  function parseDocument(members, fallbackName) {
    // Seiten-Einträge
    let entries = [];
    try {
      if (members['index.notes.pb']) {
        for (const rec of decodeDelimited(members['index.notes.pb'])) {
          let pu = '', pp = '';
          for (const f of rec.fields) {
            if (!(f.v instanceof Uint8Array)) continue;
            const s = bytesToStr(f.v);
            if (s.startsWith('notes/')) pp = s;
            else if (looksLikeUuid(s)) pu = s;
          }
          if (pp && members[pp]) entries.push({ uuid: pu || pp.replace('notes/', ''), path: pp });
        }
      }
    } catch { /* ignore */ }
    if (!entries.length)
      entries = Object.keys(members).filter(k => k.startsWith('notes/')).sort()
        .map(k => ({ uuid: k.replace('notes/', ''), path: k }));

    const title = guessTitle(members) || fallbackName || 'GoodNotes-Import';
    const pages = [];
    let imgCount = 0;
    // PDF-Anhänge gelten dokumentweit: Maße aus der MediaBox, sonst Letter (pt @72dpi)
    const pdfs = Object.keys(members)
      .filter(k => k.startsWith('attachments/') && members[k].length > 5 && members[k][0] === 0x25 && members[k][1] === 0x50)
      .map(k => members[k]);
    let dim = null;
    for (const pdf of pdfs) if ((dim = pdfMediaBox(pdf))) break;
    dim = dim || { w: 612, h: 792 };

    for (const e of entries) {
      let records;
      try { records = decodeDelimited(members[e.path]); }
      catch { continue; }

      // Metadaten: UUID -> radiert? + alle Record-UUIDs
      const erased = {}, allUuids = new Set();
      for (const rec of records) {
        const s = uuidOf(rec, 1);
        if (!s) continue;
        allUuids.add(s);
        // Nur Metadata-Records mit f3 ändern das Flag (Stroke-Records
        // ohne f3 dürfen ein früheres „radiert“ nicht zurücksetzen)
        const f3 = intOf(rec, 3);
        if (f3 != null) erased[s] = f3 === 1;
      }

      // Typed Text + Stickies (vor Shapes: Textbox-Hintergründe unterdrücken)
      const { boxes: textBoxes, byRecord: textRecords } = parseTexts(records);
      const textRects = new Set();
      for (const t of textBoxes)
        if (t.w > 0 && t.h > 0)
          textRects.add([r3(t.x), r3(t.y), r3(t.w), r3(t.h)].join(','));
      const textShapeUuids = new Set();
      // Linearer Regex-Scan nur über f21-Records (statt Records × UUIDs)
      const uuidRe = /[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}/g;
      records.forEach(rec => {
        if (!byNumber(rec, 21).length) return; // nur f21-Records scannen (linear statt quadratisch)
        const recUuid = uuidOf(rec, 1);
        for (const f of byNumber(rec, 21)) {
          if (!(f.v instanceof Uint8Array)) continue;
          const innerUuid = uuidOf(tryDecode(f.v), 1);
          uuidRe.lastIndex = 0;
          const s = bytesToStr(f.v);
          let m;
          while ((m = uuidRe.exec(s))) {
            const cand = m[0];
            if (!allUuids.has(cand)) continue;
            if (cand === recUuid || cand === innerUuid) continue;
            textShapeUuids.add(cand);
          }
        }
      });

      // Strokes
      const strokes = [];
      const seen = new Set();
      records.forEach((rec, ri) => {
        const recUuid = uuidOf(rec, 1) || 'r' + ri;
        const handle = (val, sub) => {
          let su = recUuid + sub;
          if (val.length >= 38 && val[0] === 10 && val[1] === 36) {
            const s = bytesToStr(val.subarray(2, 38));
            if (looksLikeUuid(s)) su = s;
          }
          if (seen.has(su)) return;
          seen.add(su);
          if (erased[su]) return;
          try {
            const ss = parseStrokeField(su, val);
            for (const s of ss) strokes.push(s);
          } catch { /* ignore */ }
        };
        rec.fields.forEach((f, fi) => {
          if (f.v instanceof Uint8Array && findBytes(f.v, BV41, 0) >= 0) handle(f.v, '_' + fi);
        });
        const f7 = byNumber(rec, 7);
        if (f7.length && f7[0].v instanceof Uint8Array && findBytes(f7[0].v, BV41, 0) < 0) {
          const sub = tryDecode(f7[0].v);
          if (sub) sub.fields.forEach((sf, sfi) => {
            if (sf.v instanceof Uint8Array && findBytes(sf.v, BV41, 0) >= 0) handle(sf.v, '_7_' + sfi);
          });
        }
      });

      // Shapes (mit Textbox-Unterdrückung + radiert-Skip wie im Referenzparser)
      const shapes = [];
      records.forEach((rec, ri) => {
        let sh = null;
        try { sh = parseShapeRecord(rec, textRecords.has(ri)); } catch { return; }
        if (!sh || !sh.points.length) return;
        if (sh.uuid && erased[sh.uuid]) return;
        if (sh.type === 'rectangle' && sh.points.length >= 4) {
          const xs = sh.points.map(p => p[0]), ys = sh.points.map(p => p[1]);
          const key = [r3(Math.min(...xs)), r3(Math.min(...ys)), r3(Math.max(...xs) - Math.min(...xs)), r3(Math.max(...ys) - Math.min(...ys))].join(',');
          if (!sh.fill && (textShapeUuids.has(sh.uuid) || textRects.has(key))) return;
        }
        shapes.push(sh);
      });

      // Bilder
      const imgEls = parseImageElements(records);
      const images = [];
      for (const ie of imgEls) {
        const attPath = 'attachments/' + ie.attachment;
        const bytes = members[attPath];
        if (!bytes) continue;
        let mime = null;
        if (bytes.length > 4 && bytes[0] === 0x89 && bytes[1] === 0x50) mime = 'image/png';
        else if (bytes.length > 2 && bytes[0] === 0xff && bytes[1] === 0xd8) mime = 'image/jpeg';
        if (!mime) continue;
        imgCount++;
        images.push({ ie, bytes, mime });
      }
      pages.push({ uuid: e.uuid, strokes, shapes, textBoxes, images, dim });
    }
    const nShapes = pages.reduce((n, p) => n + p.shapes.length, 0);
    const nTexts = pages.reduce((n, p) => n + p.textBoxes.length, 0);
    return { title, pages, stats: { shapes: nShapes, texts: nTexts, pdfBg: pdfs.length > 0, imgCount } };
  }

  /* ---------- Mapping auf Federwerk-Modell (A4-Canvas 1000×1414) ---------- */
  const CW = 1000, CH = 1414, DPI = 132 / 72;
  function mapPage(pg) {
    const iw = pg.dim.w * DPI, ih = pg.dim.h * DPI;
    const sc = CW / iw;
    const offY = (CH - ih * sc) / 2;
    const wsc = CW / pg.dim.w;
    const strokes = [];
    for (const s of pg.strokes) {
      if (!s.points.length) continue;
      const pts = s.points.map(p => ({
        x: Math.round((p.x * sc) * 10) / 10,
        y: Math.round((p.y * sc + offY) * 10) / 10
      }));
      strokes.push({
        tool: s.highlighter ? 'marker' : 'pen',
        color: s.color,
        size: Math.max(0.5, Math.round(s.width * wsc * 100) / 100),
        points: pts
      });
    }
    for (const sh of (pg.shapes || [])) {
      if (!sh.points.length) continue;
      const pts = sh.points.map(p => ([
        Math.round((p[0] * sc) * 10) / 10,
        Math.round((p[1] * sc + offY) * 10) / 10
      ])).map(p => ({ x: p[0], y: p[1] }));
      const closed = pts.length > 2 && Math.hypot(pts[0].x - pts[pts.length - 1].x, pts[0].y - pts[pts.length - 1].y) < 0.6;
      strokes.push({
        tool: 'pen',
        color: sh.color,
        size: Math.max(0.5, Math.round(sh.width * wsc * 100) / 100),
        points: pts,
        alpha: sh.alpha == null ? 1 : Math.max(0, Math.min(1, sh.alpha)),
        dash: sh.dash ? sh.dash.map(d => Math.round(d * wsc * 100) / 100) : null,
        closed: closed || !!sh.fill,
        fill: sh.fill || null,
        fillAlpha: sh.fillAlpha || 0
      });
    }
    const texts = (pg.textBoxes || []).map(t => ({
      x: Math.round((t.x / iw) * 10000) / 10000,
      y: Math.round(((t.y * sc + offY)) / CH * 10000) / 10000,
      html: runsToHtml(t)
    }));
    return { strokes, texts, dim: pg.dim, scale: sc, offY };
  }


  /* ==================== EXPORT ==================== */

  /* ---------- Protobuf Encoder ---------- */
  function wvarint(n) {
    const out = [];
    let v = Math.floor(n);
    do { let b = v % 128; v = Math.floor(v / 128); if (v) b |= 0x80; out.push(b); } while (v);
    return new Uint8Array(out);
  }
  function wfield(n, wt, v) {
    const key = wvarint(n * 8 + wt);
    let body;
    if (wt === 0) body = wvarint(v);
    else if (wt === 5) { const b = new Uint8Array(4); new DataView(b.buffer).setFloat32(0, v, true); body = b; }
    else if (wt === 2) body = new Uint8Array([...wvarint(v.length), ...v]);
    else throw new Error('wt ' + wt);
    return new Uint8Array([...key, ...body]);
  }
  function wmsg(fields) { return concatU8(fields.map(([n, wt, v]) => wfield(n, wt, v))); }
  function wdelimited(frames) { return concatU8(frames.map(f => concatU8([wvarint(f.length), f]))); }
  function concatU8(arr) { const total = arr.reduce((s, a) => s + a.length, 0); const out = new Uint8Array(total); let o = 0; for (const a of arr) { out.set(a, o); o += a.length; } return out; }
  function strToBytes(s) { return new TextEncoder().encode(s); }
  function u32bytes(n) { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n >>> 0, true); return b; }

  /* ---------- LZ4 / Apple LZ4 (bv4) Encoder ---------- */
  function lz4Literals(raw) {
    const out = []; let rest = raw.length;
    if (rest < 15) out.push(rest << 4);
    else { out.push(0xf0); rest -= 15; while (rest >= 255) { out.push(255); rest -= 255; } out.push(rest); }
    return new Uint8Array([...out, ...raw]);
  }
  function bv4n(tplBytes) {
    const lz = lz4Literals(tplBytes);
    const h = new Uint8Array(12);
    h.set([0x62, 0x76, 0x34, 0x31], 0); // 'bv41' (LZ4-block, vom Decoder verstanden)
    h.set(u32bytes(tplBytes.length), 4);
    h.set(u32bytes(lz.length), 8);
    return concatU8([h, lz, new Uint8Array([0x62, 0x76, 0x34, 0x24])]);
  }

  // Seitenmaß für Export-Geometrie (GoodNotes-pt, vgl. Import-Default in parseDocument)
  // Export-Koordinaten sind die Umkehrung von mapPage (CW=1000, CH=1414):
  // canvas_x = pt_x * EX_SC, canvas_y = pt_y * EX_SC + EX_OFFY,
  // canvas_Breite = pt_Breite * EX_WSC. Damit überlebt ein
  // Federwerk→GoodNotes→Federwerk-Roundtrip die exakten Canvas-Maße.
  const PAGE_W = 612, PAGE_H = 792;
  const EX_IW = PAGE_W * DPI, EX_IH = PAGE_H * DPI;
  const EX_SC = CW / EX_IW;
  const EX_OFFY = (CH - EX_IH * EX_SC) / 2;
  const EX_WSC = CW / PAGE_W;
  function canvasToPt(x, y) { return [x / EX_SC, (y - EX_OFFY) / EX_SC]; }
  function normToPt(nx, ny) { return canvasToPt((nx || 0) * CW, (ny || 0) * CH); }
  function canvasSizeToPt(s) { return (s || 0) / EX_WSC; }
  // Eigene Seitenformate (page.size, z. B. Quer/Quadrat/Bildformat) auf den
  // A4-Exportraum normieren: Strokes werden pro Seite in 1000×1414 skaliert,
  // normierte Layer (Texte/Bilder/bg) brauchen keine Umrechnung (0..1).
  // Ohne size -> { sx: 1, sy: 1 } (Altbestand, kein Verhalten ändert sich).
  function pageExportScale(page) {
    const s = page && page.size;
    const w = Math.round(Number(s && s.w)), h = Math.round(Number(s && s.h));
    if (!isFinite(w) || !isFinite(h) || w < 200 || w > 2400 || h < 200 || h > 2400) return { sx: 1, sy: 1 };
    if (w === CW && h === CH) return { sx: 1, sy: 1 };
    return { sx: CW / w, sy: CH / h };
  }

  // Bildmaße aus Bytes (PNG-IHDR / JPEG-SOF), für seitenrichtige Bild-Rechtecke
  function imageFileDims(bytes) {
    if (!bytes || bytes.length < 26) return null;
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
      const w = ((bytes[16] * 256 + bytes[17]) * 256 + bytes[18]) * 256 + bytes[19];
      const h = ((bytes[20] * 256 + bytes[21]) * 256 + bytes[22]) * 256 + bytes[23];
      if (w > 0 && h > 0 && w < 20000 && h < 20000) return { w, h };
    }
    if (bytes[0] === 0xff && bytes[1] === 0xd8) {
      let p = 2;
      while (p + 4 <= bytes.length) {
        if (bytes[p] !== 0xff) { p++; continue; }
        let m = bytes[p + 1];
        while (m === 0xff && p + 2 < bytes.length) { p++; m = bytes[p + 1]; }
        if (m === 0xd9) break;
        if (m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { p += 2; continue; }
        if (p + 4 > bytes.length) break;
        const len = bytes[p + 2] * 256 + bytes[p + 3];
        if (len < 2) break;
        if ((m >= 0xc0 && m <= 0xc3) || (m >= 0xc5 && m <= 0xc7) || (m >= 0xc9 && m <= 0xcb) || (m >= 0xcd && m <= 0xcf)) {
          if (p + 9 >= bytes.length) break;
          const h = bytes[p + 5] * 256 + bytes[p + 6], w = bytes[p + 7] * 256 + bytes[p + 8];
          if (w > 0 && h > 0 && w < 20000 && h < 20000) return { w, h };
          break;
        }
        if (m === 0xda) break;
        p += 2 + len;
      }
    }
    return null;
  }

  // dataURL -> { bytes, mime } (nur PNG/JPEG; blob:-Refs und URLs → null)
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
      if (!bytes.length) return null;
      return { bytes, mime };
    } catch { return null; }
  }

  /* ---------- Stroke TPL from points ---------- */
  // Startpunkt plus ein Segment (x1,y1,x2,y2) je Folgepunkt, eine Breite pro Stroke
  function pointsToTpl(points, width) {
    const fmt = strToBytes('vuA(v)A(S(uu))A(S(uuuu))vA(f)');
    const start = 8 + fmt.length + 1;
    const segments = points.length - 1;
    const out = new Uint8Array(start + 2 + 4 + (4 + 2) + (4 + 8) + (4 + 16 * segments) + 2 + (4 + 8));
    const dv = new DataView(out.buffer);
    out.set([0x74, 0x70, 0x6c], 0); // 'tpl'
    dv.setUint32(4, out.length, true);
    out.set(fmt, 8);
    let o = start;
    const u16 = v => { dv.setUint16(o, v, true); o += 2; };
    const u32 = v => { dv.setUint32(o, v, true); o += 4; };
    const f32 = v => { dv.setFloat32(o, v, true); o += 4; };
    const point = p => { f32(p.x != null ? p.x : 0); f32(p.y != null ? p.y : 0); };
    u16(0); f32(width || 2.5);
    u32(1); u16(1);
    u32(1); point(points[0]);
    u32(segments);
    for (let i = 1; i < points.length; i++) { point(points[i - 1]); point(points[i]); }
    u16(0);
    u32(1); dv.setFloat64(o, 1, true);
    return out;
  }

  /* ---------- Color & Offset ---------- */
  function parseColor(c) {
    if (!c || c[0] !== '#' || c.length < 7) return [0, 0, 0, 1];
    const r = parseInt(c.slice(1, 3), 16) / 255, g = parseInt(c.slice(3, 5), 16) / 255, b = parseInt(c.slice(5, 7), 16) / 255;
    return [r, g, b, c.length > 7 ? parseInt(c.slice(7, 9), 16) / 255 : 1];
  }
  function colorMsg(r, g, b, a) { return wmsg([[1, 5, r], [2, 5, g], [3, 5, b], [4, 5, a]]); }
  function offsetMsg(dx, dy) { return wmsg([[1, 5, dx || 0], [2, 5, dy || 0]]); }

  /* ---------- Build records ---------- */
  // alpha < 1 (Marker: 0.35) → Import erkennt highlighter (alpha < 0.95)
  function strokeRecord(uuid, points, color, width, alpha) {
    const crgb = parseColor(color || '#000000');
    if (typeof alpha === 'number' && alpha < 1) crgb[3] = Math.max(0, Math.min(1, alpha));
    const tpl = pointsToTpl(points, width || 2.5);
    const parts = [[1, 2, strToBytes(uuid)], [2, 2, bv4n(tpl)], [4, 2, colorMsg(...crgb)]];
    const f7 = wmsg(parts);
    return wmsg([[1, 2, strToBytes(uuid)], [7, 2, f7]]);
  }
  function textItemPayload(text, { font = 'Helvetica Neue', size = 24, color = '#000000', align = 'left', bold = false, italic = false, underline = false, strike = false } = {}) {
    const crgb = parseColor(color);
    // Fett als Font-Variante (Import: /bold/ im Fontnamen), Rest als Stil-Flags
    const ff = (bold && !/bold/i.test(font)) ? font + ' Bold' : font;
    const m2 = [[30, 2, strToBytes(ff)], [40, 5, size], [3, 2, colorMsg(...crgb)]];
    if (strike) m2.push([1, 0, 1]);
    if (underline) m2.push([2, 0, 1]);
    if (italic) m2.push([50, 0, 1]);
    const al = align === 'center' ? 2 : align === 'right' ? 3 : 1;
    const m3 = [[4, 0, al]];
    const item = [[1, 2, strToBytes(text)], [2, 2, wmsg(m2)], [3, 2, wmsg(m3)]];
    return wmsg(item);
  }
  function textRecord(uuid, x, y, w, h, html, runs) {
    const items = runs.map(r => textItemPayload(r.text, r));
    const decPayload = concatU8(items.map(it => concatU8([wvarint(1 * 8 + 2), wvarint(it.length), it])));
    const inner = wmsg([[2, 2, bv4n(decPayload)]]);
    const dims = wmsg([[1, 5, w], [2, 5, h]]);
    const f32 = wmsg([[1, 2, inner], [2, 2, dims]]);
    const f20 = wmsg([[1, 2, wmsg([[1, 5, x], [2, 5, y]])]]);
    const f21 = wmsg([[20, 2, f20], [32, 2, f32]]);
    return wmsg([[1, 2, strToBytes(uuid)], [21, 2, f21]]);
  }
  // Typ-35-Polygon (rundtrip-fähig durch type35Shape): f20 = Pos (links oben),
  // f21 = Größe, f22/f3/f1/f1 = normierte Punkte, f30 = Farbe/Füllung,
  // f31 = Breite/Dash/Alpha. Unbefüllte Shapes bekommen Alpha 0, damit die
  // Strichfarbe erhalten bleibt (filled = fillAlpha > 0).
  function shapeRecord(uuid, points, color, width, opts) {
    const pts = points.map(p => [p.x, p.y]);
    const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
    const px = Math.min(...xs), py = Math.min(...ys);
    let w = Math.max(...xs) - px, h = Math.max(...ys) - py;
    if (!(w > 0)) w = 1; if (!(h > 0)) h = 1;
    const norm = pts.map(p => [(p[0] - px) / w, (p[1] - py) / h]);
    const items = norm.map(n => [1, 2, wmsg([[1, 2, wmsg([[1, 5, n[0]], [2, 5, n[1]]])]])]);
    const m22 = wmsg([[3, 2, wmsg([[1, 2, wmsg(items)]])]]);
    const fillA = opts.fill ? Math.max(0, Math.min(1, opts.fillAlpha == null ? 0.3 : opts.fillAlpha)) : 0;
    const fillC = opts.fill || color || '#1e1b1b';
    const frgb = parseColor(fillC); frgb[3] = fillA;
    const m30 = wmsg([[1, 2, wmsg([[1, 2, colorMsg(...frgb)]])]]);
    const m31parts = [[1, 5, width || 1]];
    if (opts.dash && opts.dash.length) {
      const md = wmsg(opts.dash.map((d, i) => [i + 1, 5, d]));
      m31parts.push([2, 2, wmsg([[2, 2, md]])]);
    }
    const alpha = Math.max(0, Math.min(1, typeof opts.alpha === 'number' ? opts.alpha : 1));
    m31parts.push([3, 2, wmsg([[1, 2, wmsg([[4, 5, alpha]])]])]);
    const m21 = wmsg([
      [20, 2, wmsg([[1, 2, wmsg([[1, 5, px], [2, 5, py]])]])],
      [21, 2, wmsg([[2, 2, wmsg([[1, 5, w], [2, 5, h]])]])],
      [22, 2, m22],
      [30, 2, m30],
      [31, 2, wmsg(m31parts)],
    ]);
    return wmsg([[1, 2, strToBytes(uuid)], [21, 2, m21]]);
  }
  function imageRecord(recUuid, attUuid, x, y, w, h) {
    const pt = (x, y) => wmsg([[1, 5, x], [2, 5, y]]);
    const wh = wmsg([[1, 2, pt(x, y)], [2, 2, pt(w, h)]]);
    return wmsg([[1, 2, strToBytes(recUuid)], [7, 2, strToBytes(attUuid)], [8, 2, wmsg([[2, 2, wh]])]]);
  }
  function metaRecord(uuid) { return wmsg([[1, 2, strToBytes(uuid)]]); }

  /* ---------- ZIP Writer ---------- */
  function writeZip(files) {
    const enc = new TextEncoder();
    const chunks = [], central = [];
    let offset = 0;
    for (const [name, data] of files) {
      const nb = enc.encode(name);
      const crc = crc32(data);
      const lh = new Uint8Array(30);
      const dv = new DataView(lh.buffer);
      dv.setUint32(0, 0x04034b50, true); dv.setUint16(4, 20, true);
      dv.setUint32(14, crc, true); dv.setUint32(18, data.length, true);
      dv.setUint32(22, data.length, true);
      dv.setUint16(26, nb.length, true);
      chunks.push(lh, nb, data);
      central.push({ name: nb, len: data.length, crc, offset });
      offset += 30 + nb.length + data.length;
    }
    const cdStart = offset; let cdSize = 0;
    for (const c of central) {
      const h = new Uint8Array(46);
      const dv = new DataView(h.buffer);
      dv.setUint32(0, 0x02014b50, true); dv.setUint16(4, 20, true); dv.setUint16(6, 20, true);
      dv.setUint32(16, c.crc, true); dv.setUint32(20, c.len, true); dv.setUint32(24, c.len, true);
      dv.setUint16(28, c.name.length, true);
      dv.setUint32(42, c.offset, true);
      chunks.push(h, c.name); cdSize += 46 + c.name.length;
    }
    const end = new Uint8Array(22);
    const edv = new DataView(end.buffer);
    edv.setUint32(0, 0x06054b50, true);
    edv.setUint16(8, central.length, true); edv.setUint16(10, central.length, true);
    edv.setUint32(12, cdSize, true); edv.setUint32(16, cdStart, true);
    chunks.push(end);
    return concatU8(chunks);
  }

  /* ---------- Make minimal JPEG ---------- */
  // Strukturell valides 1x1-Baseline-JPEG (SOI ... EOI, JFIF/DQT/SOF0/DHT/SOS).
  const THUMB_JPEG = new Uint8Array([255,216,255,224,0,16,74,70,73,70,0,1,1,0,0,1,0,1,0,0,255,219,0,67,0,8,6,6,7,6,5,8,7,7,7,9,9,8,10,12,20,13,12,11,11,12,25,18,19,15,20,29,26,31,30,29,26,28,28,32,36,46,39,32,34,44,35,28,28,40,55,41,44,48,49,52,52,52,31,39,57,61,56,50,60,46,51,52,50,255,219,0,67,1,9,9,9,12,11,12,24,13,13,24,50,33,28,33,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,255,192,0,17,8,0,1,0,1,3,1,34,0,2,17,1,3,17,1,255,196,0,31,0,0,1,5,1,1,1,1,1,1,0,0,0,0,0,0,0,0,1,2,3,4,5,6,7,8,9,10,11,255,196,0,181,16,0,2,1,3,3,2,4,3,5,5,4,4,0,0,1,125,1,2,3,0,4,17,5,18,33,49,65,6,19,81,97,7,34,113,20,50,129,145,161,8,35,66,177,193,21,82,209,240,36,51,98,114,130,9,10,22,23,24,25,26,37,38,39,40,41,42,52,53,54,55,56,57,58,67,68,69,70,71,72,73,74,83,84,85,86,87,88,89,90,99,100,101,102,103,104,105,106,115,116,117,118,119,120,121,122,131,132,133,134,135,136,137,138,146,147,148,149,150,151,152,153,154,162,163,164,165,166,167,168,169,170,178,179,180,181,182,183,184,185,186,194,195,196,197,198,199,200,201,202,210,211,212,213,214,215,216,217,218,225,226,227,228,229,230,231,232,233,234,241,242,243,244,245,246,247,248,249,250,255,196,0,31,1,0,3,1,1,1,1,1,1,1,1,1,0,0,0,0,0,0,1,2,3,4,5,6,7,8,9,10,11,255,196,0,181,17,0,2,1,2,4,4,3,4,7,5,4,4,0,1,2,119,0,1,2,3,17,4,5,33,49,6,18,65,81,7,97,113,19,34,50,129,8,20,66,145,161,177,193,9,35,51,82,240,21,98,114,209,10,22,36,52,225,37,241,23,24,25,26,38,39,40,41,42,53,54,55,56,57,58,67,68,69,70,71,72,73,74,83,84,85,86,87,88,89,90,99,100,101,102,103,104,105,106,115,116,117,118,119,120,121,122,130,131,132,133,134,135,136,137,138,146,147,148,149,150,151,152,153,154,162,163,164,165,166,167,168,169,170,178,179,180,181,182,183,184,185,186,194,195,196,197,198,199,200,201,202,210,211,212,213,214,215,216,217,218,226,227,228,229,230,231,232,233,234,242,243,244,245,246,247,248,249,250,255,218,0,12,3,1,0,2,17,3,17,0,63,0,247,122,40,162,179,52,63,255,217]);
  function makeThumbnail() { return THUMB_JPEG.slice(); }

  /* ---------- Document protobuf ---------- */
  function indexPb(uuids, dir) {
    return wdelimited(uuids.map(u => wmsg([[1, 2, strToBytes(u)], [2, 2, strToBytes(dir + u)]])));
  }
  // Echte GoodNotes-6-Dateien (tmp/ex1.goodnotes) nutzen flache notes/<uuid>-
  // Pfade plus schema.pb (1:24), index.attachments.pb, index.search.pb und
  // search/<seiten-uuid>. Ältere Federwerk-Exporte mit notes/<uuid>/pageN.pb
  // bleiben importierbar (parseDocument scannt jedes notes/*).
  function schemaPb() { return new Uint8Array([0x08, 0x18]); }
  function indexSearchPb(pageUuids) {
    return wdelimited(pageUuids.map((u, i) => {
      const parts = [[1, 2, strToBytes(u)], [2, 2, strToBytes('search/' + u)]];
      if (i > 0) parts.push([3, 0, 1]); // erste ohne Flag wie in ex1
      return wmsg(parts);
    }));
  }
  function emptySearchPb() { return new Uint8Array([0x04, 0x10, 0x01, 0x1a, 0x00]); }
  function indexEventsPb(title) {
    const inner = wmsg([[1, 2, strToBytes(title)], [1, 2, strToBytes('aaaaaaaa-0000-4000-8000-aaaaaaaa0001')]]);
    return wdelimited([wmsg([[30, 2, wmsg([[1, 2, inner]])]])]);
  }

  /* ---------- Federwerk-Format-Metadaten (Aufgabe 5) ---------- */
  // Maschinenlesbarer Hinweis für KI-Chats als eigene ZIP-Datei. GoodNotes
  // und der Federwerk-Import (parseDocument) ignorieren unbekannte
  // Einträge, daher bleibt der Container kompatibel.
  function federwerkMeta(title, pageCount) {
    return {
      format: 'federwerk-notebook',
      formatVersion: 'federwerk-1',
      schema: './federwerk.schema.json',
      doc: './FEDERWERK_FORMAT.md',
      title: title || 'Federwerk',
      pages: pageCount || 0,
      exportedAt: new Date().toISOString(),
    };
  }

  /* ---------- Main export function ---------- */
  function exportGoodNotes(book) {
    const title = book.title || 'Federwerk';
    const pages = book.pages || [];
    const uuids = pages.map(() => uuid4());
    const files = [];
    const attUuids = [];

    // Flaches Real-Layout: notes/<uuid> (kein /pageN.pb-Suffix, vgl. ex1.goodnotes)
    files.push(['index.notes.pb', indexPb(uuids, 'notes/')]);

    for (let pi = 0; pi < pages.length; pi++) {
      const page = pages[pi];
      const recs = [];
      recs.push(metaRecord(uuids[pi]));
      // Custom-Seitenformat -> Strokes in A4-Exportraum normieren
      const psc = pageExportScale(page);

      for (let si = 0; si < (page.strokes || []).length; si++) {
        const s = page.strokes[si];
        if (!s.points || !s.points.length) continue;
        // Marker → Alpha 0.35 (Import: highlighter bei alpha < 0.95)
        const alpha = (s.highlighter || s.tool === 'marker') ? 0.35 : (typeof s.alpha === 'number' ? s.alpha : 1);
        // Federwerk-Canvas (1000×1414, ggf. aus page.size normiert) → GoodNotes-pt
        // (Umkehrung von mapPage), Breite über EX_WSC, damit der Reimport maßstabsgetreu ist.
        const ptsPt = s.points.map(p => {
          const q = canvasToPt((p.x != null ? p.x : 0) * psc.sx, (p.y != null ? p.y : 0) * psc.sy);
          return { x: q[0], y: q[1] };
        });
        const wPt = Math.max(0.1, canvasSizeToPt((s.size || 2.5) * (psc.sx + psc.sy) / 2));
        const isShape = !!(s.closed || s.fill || (Array.isArray(s.dash) && s.dash.length));
        if (isShape && ptsPt.length >= 2) {
          const dashPt = Array.isArray(s.dash) ? s.dash.map(d => Math.max(0, canvasSizeToPt(d * (psc.sx + psc.sy) / 2))).filter(d => d > 0) : null;
          recs.push(shapeRecord(uuid4(), ptsPt, s.color || '#000000', wPt, {
            dash: dashPt && dashPt.length ? dashPt : null,
            fill: s.fill || null, fillAlpha: s.fillAlpha || 0, alpha,
          }));
          continue;
        }
        recs.push(strokeRecord(uuid4(), ptsPt, s.color || '#000000', wPt, alpha));
      }

      for (let ti = 0; ti < (page.texts || []).length; ti++) {
        const t = page.texts[ti];
        const runs = parseHtmlToRuns(t.html);
        if (!runs.length) continue;
        // normierte Federwerk-Koords (0..1) → Canvas → GoodNotes-pt
        const q = normToPt(t.x || 0, t.y || 0);
        recs.push(textRecord(uuid4(), Math.round(q[0] * 1000) / 1000, Math.round(q[1] * 1000) / 1000, 200, 100, t.html, runs));
      }

      for (let ii = 0; ii < (page.images || []).length; ii++) {
        const im = page.images[ii];
        const data = dataUrlBytes(im.src);
        // blob:-Refs / Fremd-URLs / kaputte Chunks: kein korruptes Attachment
        // schreiben, sondern Bild überspringen (wird im Report gezählt).
        if (!data) continue;
        const attUuid = uuid4();
        const iw = (im.w || 0.5) * EX_IW;
        let ih = iw * 0.75;
        const dd = imageFileDims(data.bytes);
        if (dd) ih = iw * dd.h / dd.w;
        const q = normToPt(im.x || 0, im.y || 0);
        recs.push(imageRecord(uuid4(), attUuid, q[0], q[1], iw, ih));
        files.push(['attachments/' + attUuid, data.bytes]);
        attUuids.push(attUuid);
      }

      // Seiten-Hintergrund als Bild über die ganze Canvas-Fläche: der Editor
      // streckt bg auf die Seite, nur so bleibt die Handschrift deckungsgleich.
      const bg = dataUrlBytes(page.bg);
      if (bg) {
        const attUuid = uuid4();
        const q = normToPt(0, 0);
        recs.push(imageRecord(uuid4(), attUuid, q[0], q[1], EX_IW, CH / EX_SC));
        files.push(['attachments/' + attUuid, bg.bytes]);
        attUuids.push(attUuid);
      }

      files.push(['notes/' + uuids[pi], wdelimited(recs)]);
      // Minimaler Suchindex pro Seite (GoodNotes erwartet search/<uuid>)
      files.push(['search/' + uuids[pi], emptySearchPb()]);
    }

    files.push(['index.events.pb', indexEventsPb(title)]);
    // Real-Layout: document.info.pb ist leer, schema.pb = 1:24, kein document.pb
    files.push(['document.info.pb', new Uint8Array(0)]);
    files.push(['schema.pb', schemaPb()]);
    if (attUuids.length) files.push(['index.attachments.pb', indexPb(attUuids, 'attachments/')]);
    files.push(['index.search.pb', indexSearchPb(uuids)]);

    files.push(['thumbnail.jpg', makeThumbnail()]);
    files.push(['federwerk.json', strToBytes(JSON.stringify(federwerkMeta(title, pages.length)))]);

    return writeZip(files);
  }

  /* ---------- Parse HTML to runs ---------- */
  // Extrahiert pro Block einen Run mit Stil (fett/kursiv/unterstrichen/durchgestrichen,
  // Farbe, Größe, Ausrichtung) – Gegenstück zu runsToHtml (h1→40, h2→32, h3→28).
  function parseHtmlToRuns(html) {
    if (!html) return [];
    const runs = [];
    const decodeEnt = s => String(s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
    const base = { bold: false, italic: false, underline: false, strike: false, color: '#000000', size: 24, align: 'left', list: null };
    let st = { ...base };
    const stack = [];
    let cur = { text: '' };
    const snap = () => ({ ...st });
    const flush = () => {
      const t = cur.text;
      if (t.trim()) runs.push({ text: t, bold: st.bold, italic: st.italic, underline: st.underline, strike: st.strike, color: st.color, size: st.size, align: st.align, list: st.list, font: 'Helvetica Neue' });
      cur = { text: '' };
    };
    const styleOf = tok => {
      const m = /style\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/.exec(tok);
      return ((m && (m[2] || m[3] || m[4] || '')) || '').toLowerCase();
    };
    const normColor = s => {
      let m = /color\s*:\s*#([0-9a-f]{6})/.exec(s);
      if (m) return '#' + m[1];
      m = /color\s*:\s*rgb\s*\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)/.exec(s);
      if (m) {
        const hx = v => Math.min(255, Math.max(0, +v)).toString(16).padStart(2, '0');
        return '#' + hx(m[1]) + hx(m[2]) + hx(m[3]);
      }
      return null;
    };
    for (const tok of String(html).split(/(<[^>]+>)/g)) {
      if (!tok) continue;
      if (tok[0] !== '<') { cur.text += decodeEnt(tok); continue; }
      const closing = tok[1] === '/';
      const name = (tok.replace(/[<>/]/g, '').split(/\s+/)[0] || '').toLowerCase();
      if (name === 'br') { cur.text += '\n'; continue; }
      if (name === 'ul' || name === 'ol') {
        if (cur.text && !cur.text.endsWith('\n')) cur.text += '\n';
        flush();
        if (!closing) { stack.push(snap()); st.list = name === 'ol' ? 'numbered' : 'bullet'; }
        else if (stack.length) { st = stack.pop(); cur.text += '\n'; }
        continue;
      }
      if (name === 'p' || name === 'div' || name === 'li' || name === 'tr' || /^h[1-6]$/.test(name)) {
        if (!closing && cur.text && !cur.text.endsWith('\n')) cur.text += '\n';
        flush();
        if (!closing) {
          stack.push(snap());
          const css = styleOf(tok);
          if (css) {
            const c = normColor(css);
            if (c) st.color = c;
            const ta = /text-align\s*:\s*(left|center|right)/.exec(css);
            if (ta) st.align = ta[1];
            const fs = /font-size\s*:\s*(\d+)\s*px/.exec(css);
            if (fs) st.size = Math.min(96, Math.max(8, +fs[1]));
          }
          if (name === 'h1') st.size = 40;
          else if (name === 'h2') st.size = 32;
          else if (name === 'h3') st.size = 28;
          if (name === 'li' && !st.list) st.list = 'bullet';
        } else if (stack.length) { st = stack.pop(); cur.text += '\n'; }
        continue;
      }
      if (name === 'b' || name === 'strong' || name === 'i' || name === 'em' ||
          name === 'u' || name === 's' || name === 'strike' || name === 'del' || name === 'span' || name === 'font') {
        if (!closing) {
          flush();
          stack.push(snap());
          if (name === 'b' || name === 'strong') st.bold = true;
          if (name === 'i' || name === 'em') st.italic = true;
          if (name === 'u') st.underline = true;
          if (name === 's' || name === 'strike' || name === 'del') st.strike = true;
          const css = styleOf(tok);
          if (css) {
            const c = normColor(css);
            if (c) st.color = c;
            if (/font-weight\s*:\s*bold/.test(css)) st.bold = true;
            if (/font-style\s*:\s*italic/.test(css)) st.italic = true;
            if (/text-decoration\s*:[^;]*underline/.test(css)) st.underline = true;
            if (/text-decoration\s*:[^;]*line-through/.test(css)) st.strike = true;
            const fs = /font-size\s*:\s*(\d+)\s*px/.exec(css);
            if (fs) st.size = Math.min(96, Math.max(8, +fs[1]));
          }
        } else {
          flush();
          if (stack.length) st = stack.pop();
        }
        continue;
      }
      // unbekannte Tags: Text behalten, Markup verwerfen
    }
    flush();
    return runs;
  }

  return {
    parseDocument, mapPage, runsToHtml, exportGoodNotes, federwerkMeta,
    _internals: { decodeMessage, decodeDelimited, decodeTpl, decodeAppleLz4, extractPoints, parseStrokeField, parseImageElements, parseShapeRecord, parseTexts, parseCurves, geometryFromField9, writeZip, strokeRecord, textRecord, imageRecord, metaRecord, indexEventsPb, schemaPb, indexSearchPb, emptySearchPb, parseHtmlToRuns, bv4n, lz4Literals, wvarint, wfield, wmsg, wdelimited, concatU8, crc32, makeThumbnail, uuid4, imageFileDims, dataUrlBytes, looksLikeUuid,
      exportGeom: { PAGE_W, PAGE_H, EX_IW, EX_IH, EX_SC, EX_OFFY, EX_WSC }, canvasToPt, normToPt, canvasSizeToPt, pageExportScale }
  };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = GoodNotes;
