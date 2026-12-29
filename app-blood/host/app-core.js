/* Huelle um Blood fuer js/app.js (Operationen 600-699, src/app_*.blood).
 *
 * Seiten und Buecher bleiben in JavaScript. Hinueber gehen Zahlenpuffer: IDs als Nummern,
 * Punkte als Float64, vom Seiteninhalt nur "gleich/ungleich". Blood wird erst beim Aufruf
 * angefasst, damit dieses Skript vor der WASM-Instanz laden darf. */
(function (root) {
  'use strict';
  const node = typeof module !== 'undefined' && module.exports;
  const P = node ? require('./pack.js') : root.FederPack;
  const blood = () => (node ? require('./bridge.js') : root.FederBlood);
  const enc = new TextEncoder();
  /** Zahlen, dahinter Text. */
  const lead = (nums, s) => {
    const tail = enc.encode(s), all = new Uint8Array(nums.length * 8 + tail.length);
    all.set(new Uint8Array(Float64Array.from(nums).buffer)); all.set(tail, nums.length * 8);
    return all;
  };
  const flag = (v) => (v ? 1 : 0);
  const bits = (...on) => on.reduce((n, v, i) => (v ? n | (1 << i) : n), 0);
  const TOOLS = { pen: 1, marker: 2, eraser: 3, text: 4, move: 5, laser: 6 };
  const POINTERS = { pen: 1, touch: 2 };
  const tool = (t) => TOOLS[t] || 0;
  const pointer = (t) => POINTERS[t] || 0;
  const drawingKind = (d) => (!d ? 0 : d.erasing ? 2 : d.lasso ? 3 : d.movingStrokes ? 4 : 1);
  const xy = (points, out) => { for (const p of points) out.push(p.x, p.y); };
  const textOf = (op, n, s) => P.withText(op, [n], P.well(String(s)));

  /* ---------- Verlauf und Seiten ---------- */

  /** Aeltere Eintraege ueber dem Budget fallen lassen (veraendert `stack`). */
  function trimHistory(stack) {
    const drop = P.nums(600, stack.map((entry) => entry.length))[0];
    if (drop) stack.splice(0, drop);
  }

  /** `before`/`after`: Map Seiten-ID -> JSON. IDs der betroffenen Seiten. */
  function changedPages(before, after, only) {
    const id = P.intern(true), ids = [], nr = (x) => { const n = id(x); ids[n] = x; return n; };
    const input = [before.size, after.size, flag(only), only ? only.length : 0];
    for (const k of before.keys()) input.push(nr(k));
    for (const [k, json] of after) input.push(nr(k), flag(before.get(k) !== json));
    if (only) for (const k of only) input.push(nr(k));
    return Array.from(P.nums(602, input), (n) => ids[n]);
  }

  /** Seitenaktion `s` zurueck- oder nachspielen: neue Seitenliste und ob Fremdes blieb. */
  function replayPages(current, s) {
    const id = P.intern(true), pages = current.slice(), { change } = s;
    const first = new Map(); // gilt fuer den ersten Eintrag je ID, wie find()
    for (const c of s.pages) if (!first.has(c.id)) first.set(c.id, [JSON.stringify(c.from), JSON.stringify(c.to)]);
    const input = [change.from.length, change.to.length, s.pages.length, pages.length];
    for (const k of change.from) input.push(id(k));
    for (const k of change.to) input.push(id(k));
    for (const c of s.pages) input.push(id(c.id), flag(c.from), flag(c.to));
    for (const p of pages) {
      const known = first.get(p.id), json = known && JSON.stringify(p);
      input.push(id(p.id), flag(known && json === known[0]), flag(known && json === known[1]));
    }
    const plan = P.nums(601, input);
    for (let i = 1; i < plan.length; i += 3) {
      const at = plan[i + 1], from = s.pages[plan[i + 2]].from;
      if (plan[i] === 0) pages[at] = from;
      else if (plan[i] === 1) pages.splice(at, 1);
      else pages.splice(at, 0, from);
    }
    return { pages, kept: plan[0] === 1 };
  }

  /** Stelle der offenen Seite -> [wo einfuegen/loeschen, welche Stelle danach offen ist]. */
  const place = (removing, index) => P.nums(603, [flag(removing), index]);

  /** Seitenformat: was ist zu tun? null = nichts. */
  function pageSize(to, template, from, own) {
    const n = P.num(604, to.w, to.h, template.w, template.h, from.w, from.h, flag(own), own ? own.w : 0, own ? own.h : 0);
    return n ? { retarget: !!(n & 2), store: !!(n & 4) } : null;
  }

  /* ---------- Speichern ---------- */

  /* Der Speicherpfad darf nie an Blood scheitern: faellt es aus, gilt "geaendert". */
  function saver() {
    let handle = null; // 8 Rohbytes: als Zahl verloere das Handle Stellen
    const call = (op, nums, text) => {
      if (!handle) handle = blood().callBytes(610, '');
      const rest = lead(nums, text), all = new Uint8Array(8 + rest.length);
      all.set(handle); all.set(rest, 8);
      return new Float64Array(blood().callBytes(op, all).buffer);
    };
    const failed = (e) => { console.error('Speicherstand nicht vergleichbar, es wird gespeichert', e); };
    return {
      /** { differs, mark }: unterscheidet sich der Stand vom zuletzt gespeicherten? */
      compare(revision) {
        try { const r = call(611, [], revision); return { mark: r[0], differs: r[1] === 1 }; }
        catch (e) { failed(e); return { mark: -1, differs: true }; }
      },
      commit({ mark }) {
        if (mark >= 0) try { call(612, [mark], ''); } catch (e) { failed(e); }
      },
      /** Vor dem Kontowechsel noch speichern? */
      pending(waiting, revision) {
        try { return call(613, [flag(waiting)], revision)[0] === 1; } catch (e) { failed(e); return true; }
      },
    };
  }

  /** Alte Loeschvermerke, deren Ordner es nicht wieder gibt. */
  function tombstones(mirror, previous) {
    const id = P.intern(true), alive = Object.keys(mirror), rows = Object.entries(previous);
    const input = [alive.length];
    for (const k of alive) input.push(id(k));
    for (const [k, v] of rows) input.push(id(k), flag(v?.deleted));
    return Array.from(P.nums(614, input), (i) => rows[i]);
  }

  /* ---------- Dateien ---------- */

  const FILE_KINDS = ['page', 'drawing', 'json', 'goodnotes', 'pdf'];
  const fileKind = (name) => FILE_KINDS[P.ofText(621, String(name))];
  const nextNumber = (label, titles) => P.ofText(622, JSON.stringify({ label, titles: titles.map((t) => P.well(t)) }));

  /** GoodNotes-Masse in den A4-Raum: Bilder [{x,y,w}], Texte [{x,y}]. */
  function goodnotesPlace(dim, images, texts) {
    const input = [Number(dim && dim.w), Number(dim && dim.h), images.length];
    for (const r of images) input.push(r.x, r.y, r.w);
    xy(texts, input);
    const out = P.nums(623, input), at = images.length * 3;
    return {
      images: images.map((_, i) => ({ x: out[i * 3], y: out[i * 3 + 1], w: out[i * 3 + 2] })),
      texts: texts.map((_, i) => ({ x: out[at + i * 2], y: out[at + i * 2 + 1] })),
    };
  }

  const STROKE_ERRORS = [null, 'Die Strichvorschau ist ungültig.', 'Ein Strich liegt außerhalb der Seite oder enthält ungültige Punkte.', 'Die Vorschau enthält zu viele Punkte.'];
  /** Fehlertext oder null. */
  function strokeError(strokes, dims) {
    const input = [dims.w, dims.h], n = (v) => (typeof v === 'number' ? v : NaN);
    let count = 0;
    for (const s of strokes) {
      const ok = s && typeof s.id === 'string' && s.id && s.tool === 'pen' && /^#[0-9a-f]{6}$/i.test(s.color) && Array.isArray(s.points);
      const points = ok ? s.points.slice(0, 50001 - count) : [];
      count += points.length;
      input.push(flag(ok), ok ? n(s.size) : NaN, points.length);
      for (const p of points) input.push(n(p?.x), n(p?.y), n(p?.p));
      if (!ok || count > 50000) break; // danach entscheidet nichts mehr
    }
    return STROKE_ERRORS[P.nums(624, input)[0]];
  }

  /* ---------- Eingabe ---------- */

  const DOWN = [null, 'cancel', 'laser', 'ink', 'erase', 'move', 'text'];
  function pointerDown(ev, s) {
    const n = P.num(630, tool(s.tool), pointer(ev.pointerType), bits(s.drawing?.pointerType === 'pen', s.visible, s.otherPane, ev.isPrimary !== false, s.palm, s.wantsInk));
    return { action: DOWN[n & 15], activate: !!(n & 16), pen: !!(n & 32), hold: !!(n & 64) };
  }
  const MOVE = [null, 'laser', 'hover', 'lasso', 'drag', 'erase', 'ink'];
  const pointerMove = (ev, s) => MOVE[P.num(631, tool(s.tool), pointer(ev.pointerType), drawingKind(s.drawing),
    bits(ev.isPrimary !== false, ev.buttons === 0, s.drawing?.pointerType && s.drawing.pointerType !== 'touch'))];
  const UP = [null, 'lasso', 'drag', 'erase', 'ink'];
  function pointerUp(ev, s) {
    const n = P.num(632, tool(s.tool), pointer(ev.pointerType), drawingKind(s.drawing), flag(s.drawing?.pointerType === 'pen'));
    return { action: UP[n & 15], pen: !!(n & 32) };
  }
  const KEYS = [null, 'split', 'right', 'left', 'laser', 'pen', 'next', 'previous', 'first', 'last'];
  const shortcut = (e, s) => KEYS[new Float64Array(blood().callBytes(633, lead([bits(e.ctrlKey || e.metaKey, e.shiftKey, e.altKey, s.laser, s.pages)], String(e.key ?? ''))).buffer)[0]];
  const toolbar = (name, finger) => JSON.parse(textOf(634, flag(finger), name));

  /** Striche, die das Lasso trifft. */
  function lassoStrokes(strokes, polygon) {
    let n = 1 + polygon.length * 2;
    for (const s of strokes) n += 1 + (s.points || []).length * 2;
    const input = new Float64Array(n);
    let at = 0;
    input[at++] = polygon.length;
    for (const p of polygon) { input[at++] = p.x; input[at++] = p.y; }
    for (const s of strokes) {
      const points = s.points || [];
      input[at++] = points.length;
      for (let i = 0; i < points.length; i++) { input[at++] = points[i].x; input[at++] = points[i].y; }
    }
    const hit = blood().callBytes(635, new Uint8Array(input.buffer));
    return strokes.filter((_, i) => hit[i]);
  }
  /** Gegenlaeufige Zuege beim Kritzeln, je eine Liste von Proben; leer = kein Kritzeln. */
  function scratchPasses(trail) {
    const input = [], out = [];
    xy(trail, input);
    const flat = P.nums(636, input);
    for (let at = 0; at < flat.length;) {
      const n = flat[at++], pass = [];
      for (let i = 0; i < n; i++, at += 2) pass.push({ x: flat[at], y: flat[at + 1] });
      out.push(pass);
    }
    return out;
  }
  const dragBy = (b, page, dx, dy) => P.nums(637, [b.left, b.right, b.top, b.bottom, page.w, page.h, dx, dy]);

  /* ---------- Masse ---------- */

  /** Seitenbreiten zur Sichthoehe; NaN = lassen, wie es ist. */
  function fitWidths(view, avail, sizes) {
    const input = [view, avail];
    for (const d of sizes) input.push(d ? d.w : NaN, d ? d.h : NaN);
    const out = P.nums(642, input);
    return { scroller: out[0], pages: out.subarray(1) };
  }
  const EDGES = ['', 'left', 'right'];
  const edge = (name) => Math.max(0, EDGES.indexOf(name));
  const dock = {
    keep: (x, y, win, box) => P.nums(645, [win.w, win.h, box.width, box.height, x, y]),
    restore: (p, win, box) => P.nums(646, [win.w, win.h, box.width, box.height, edge(p.edge), p.x, p.y]),
    edge: (box, win) => EDGES[P.num(647, box.left, box.right, win.w)],
    drop: (name, before, win, box) => P.nums(648, [win.w, win.h, box.width, box.height, edge(name), before.left, before.top, before.bottom]),
  };

  /** Lage der Knoten: [{x, y, r}], fehlende Lage = NaN. */
  function graphLayout(g, local) {
    const id = P.intern(true), nr = g.nodes.map((n) => id(n.id));
    const input = [flag(local), local && g.center ? id(g.center) : -1, g.nodes.length];
    g.nodes.forEach((n, i) => input.push(nr[i], local && g.depths ? Number(g.depths[n.id]) : 0));
    for (const e of g.edges) input.push(id(e.from), id(e.to));
    const out = P.nums(670, input);
    return g.nodes.map((node, i) => ({ x: out[i * 3], y: out[i * 3 + 1], r: out[i * 3 + 2], node }));
  }
  function graphHit(layout, x, y) {
    const input = [x, y];
    for (const l of layout) input.push(l.x, l.y, l.r);
    return layout[P.nums(671, input)[0]]?.node || null;
  }

  /* ---------- Bibliothek ---------- */

  const SORTS = ['recent', 'name', 'kind'];
  /** Neue Reihenfolge der Stellen. `titles` vergleicht der Browser (deutsche Sortierung). */
  function sortLibrary(sort, kinds, titles, times) {
    const mode = Math.max(0, SORTS.indexOf(sort)), rank = new Array(titles.length).fill(0);
    if (mode) {
      const { compare } = new Intl.Collator('de', { numeric: true, sensitivity: 'base' });
      const order = titles.map((_, i) => i).sort((a, b) => compare(titles[a], titles[b]));
      for (let i = 1; i < order.length; i++) rank[order[i]] = rank[order[i - 1]] + flag(compare(titles[order[i - 1]], titles[order[i]]));
    }
    const input = [mode];
    titles.forEach((_, i) => input.push(kinds[i], rank[i], times[i]));
    return Array.from(P.nums(650, input));
  }

  /* Bauteile haengen sich beim ersten Zeigen ein und geben ihren Platz mit close() frei. */
  function views(act) {
    const open = new Map(), Dom = () => (node ? require('./dom.js') : root.FederDom);
    return {
      has: (name) => open.has(name),
      show(name, el, msg, data) {
        if (!open.has(name)) open.set(name, Dom().mount(el, name, null, { library: act, act }));
        void open.get(name).send(msg, data);
      },
      send: (name, msg, data) => { void open.get(name)?.send(msg, data); },
      close(name) { open.get(name)?.close(); open.delete(name); },
    };
  }

  const api = {
    /** Fertig, sobald die WASM-Instanz da ist. */
    ready: () => new Promise((ok) => { const b = blood(); if (b.ready()) ok(); else b.whenReady(ok); }),
    trimHistory, changedPages, replayPages, place, pageSize,
    saver, tombstones,
    fileName: (s) => textOf(620, 0, s), pdfName: (s) => textOf(620, 1, s), attachmentName: (s) => textOf(620, 2, s),
    fileKind, nextNumber, goodnotesPlace, strokeError,
    pointerDown, pointerMove, pointerUp, shortcut, toolbar, lassoStrokes, scratchPasses, dragBy,
    toolbarBottom: (vh, header, bar, safe) => P.num(640, vh, header, flag(bar), bar ? bar.top : 0, bar ? Math.round(bar.height) : 0, safe),
    stageHeight: (...parts) => P.num(641, ...parts),
    fitWidths, dock,
    wheelZoom: (zoom, dy, mode, height) => P.num(643, zoom, dy, mode, height),
    /** 0 = noch Zittern der Finger. */
    pinchZoom: (start, now, zoom, moved) => P.num(644, start.distance, start.x, start.y, now.distance, now.x, now.y, zoom, flag(moved)),
    graphLayout, graphHit,
    sortLibrary, views,
    /** [Seite, Ueberschrift, Navigationspunkt] */
    heading: (where) => JSON.parse(P.toText(651, P.well(JSON.stringify(where)))),
    ago: (ms) => P.text(652, ms),
    folderTint: (id) => P.toText(653, String(id || '')),
  };
  if (node) module.exports = api;
  else root.FederwerkAppCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
