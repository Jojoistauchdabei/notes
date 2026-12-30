/* Huelle um Blood fuer die Teile von js/app.js: Modell, Import, Zeiger, Seitenstapel, Ebenen
 * (Operationen 680-699 und 830-899, src/app_more.blood). Erweitert FederwerkAppCore.
 *
 * Hinueber gehen Masse, Merkmale und Punkte als Float64; Seiten, HTML und Bilder nie. */
(function (root) {
  'use strict';
  const node = typeof module !== 'undefined' && module.exports;
  const P = node ? require('./pack.js') : root.FederPack;
  const Dom = () => (node ? require('./dom.js') : root.FederDom);
  const flag = (v) => (v ? 1 : 0), n = (v) => (typeof v === 'number' ? v : NaN);
  // Halbe Emoji lehnt Blood als JSON zu Recht ab.
  const query = (op, value) => P.toText(op, JSON.stringify(value, (_, v) => (typeof v === 'string' ? P.well(v) : v)));
  const pair = (r) => ({ w: r[0], h: r[1] });

  /* ---------- Modell ---------- */

  const shapes = new Map();
  /** Vorlage eines Buchs: { title, kind, paper, page }, jedes Mal neu. */
  function shape(kind) {
    const key = kind === 'flashcards' ? kind : '';
    if (!shapes.has(key)) shapes.set(key, P.toText(680, key));
    return JSON.parse(shapes.get(key));
  }
  const PAGE_LISTS = ['strokes', 'texts', 'images'];
  /** Fremdes Buch pruefen: { addPage, cards, kind, pages: [{ clear, bg, size }] }. */
  function adoptBook(book, kind, office, formats) {
    const type = kind === 'flashcards' || kind === 'deck' ? 1 : kind === 'pdf' ? 2 : 0;
    const input = [type, flag(office), Array.isArray(book.cards) ? book.cards.length : -1];
    for (const p of book.pages) {
      const own = p && typeof p.size === 'string' ? formats[p.size] : p?.size, size = own && typeof own === 'object' ? own : {};
      input.push(PAGE_LISTS.reduce((bits, k, i) => bits | flag(Array.isArray(p?.[k])) << i, flag(typeof p?.bg === 'string') << 3), Number(size.w), Number(size.h));
    }
    const out = P.nums(681, input);
    return {
      kind: ['notebook', 'flashcards', 'pdf'][type], addPage: out[0] === 1, cards: ['keep', 'renew', 'check', 'drop'][out[1]],
      pages: book.pages.map((_, i) => {
        const at = 2 + i * 3, w = out[at + 1];
        return { clear: PAGE_LISTS.filter((_k, k) => out[at] >> k & 1), bg: !(out[at] >> 3 & 1), size: w === w ? { w, h: out[at + 2] } : null };
      }),
    };
  }
  /** Papierwechsel: { size: zu speicherndes Format | null, follows: [je Seite] }. */
  function paperPlan(from, to, pages) {
    const input = [from.w, from.h, to.w, to.h];
    for (const p of pages) { const s = p?.size && typeof p.size === 'object' ? p.size : {}; input.push(Number(s.w), Number(s.h)); }
    const out = P.nums(682, input);
    return { size: out[0] === out[0] ? { w: out[0], h: out[1] } : null, follows: pages.map((p, i) => !!p && out[2 + i] === 1) };
  }

  /* ---------- Import und Export ---------- */

  const say = (what, data) => query(683, { what, ...data });
  /** { offline, pages }; wirft bei zu vielen oder unlesbaren Seiten. */
  function pdfPlan(range, total, strict) {
    const plan = JSON.parse(query(684, { range: String(range || ''), total: Number(total) || 0, strict: !!strict }));
    if (plan.error) throw new Error(plan.error);
    return plan;
  }
  /** Naechster Schritt beim Seitenimport; wirft mit dem Grund, wenn es keinen gibt. */
  function route(step, data) {
    const r = JSON.parse(query(685, { step, ...data }));
    if (r.error) throw new Error(r.error);
    return step === 'members' ? r.take : r.go;
  }
  const PICTURES = ['overlay', 'page', 'goodnotes'];
  /** Verkleinerungen fuer den Anhang: [{ w, h, quality }], w = NaN: Leinwand selbst. */
  function attachmentSteps(w, h) {
    const out = P.nums(688, [w, h]), steps = [];
    for (let i = 0; i < out.length; i += 3) steps.push({ w: out[i], h: out[i + 1], quality: out[i + 2] });
    return steps;
  }

  /* ---------- Zeiger ---------- */

  const frame = (r, d) => [r.left, r.top, r.width, r.height, d.w, d.h];
  function stagePoint(rect, dims, ev) {
    const out = P.nums(831, [...frame(rect, dims), ev.clientX, ev.clientY]);
    return { x: out[0], y: out[1], nx: out[2], ny: out[3] };
  }
  /** Alle Proben eines Ereignisses: { filter, points: [{x,y,p}], raw: [{x,y}] }. `filter` ist der
   * Stand der Glaettung und geht beim naechsten Mal unbesehen zurueck; null = neuer Strich. */
  function strokeSamples(filter, rect, dims, events, now) {
    const input = new Float64Array(26 + events.length * 4), points = [], raw = [];
    input.set(frame(rect, dims));
    if (filter) { input[6] = 1; input.set(filter, 7); }
    events.forEach((e, i) => input.set([e.clientX, e.clientY, n(e.pressure), e.timeStamp || now], 26 + i * 4));
    const out = P.nums(830, input);
    for (let i = 19; i < out.length; i += 6) {
      if (out[i] === 1) points.push({ x: out[i + 1], y: out[i + 2], p: out[i + 3] });
      raw.push({ x: out[i + 4], y: out[i + 5] });
    }
    return { filter: out.slice(0, 19), points, raw };
  }
  /** Neue Punktliste des Lassos; dieselbe, wenn der Zeiger kaum gewandert ist. */
  function lassoAdd(points, pos) {
    const last = points[points.length - 1], step = P.num(832, points.length, last.x, last.y, pos.x, pos.y);
    if (!step) return points;
    const list = step === 2 ? points.filter((_, i) => i % 2 === 0) : points;
    list.push({ x: pos.x, y: pos.y });
    return list;
  }
  const box = (o, at = 0) => ({ left: o[at], right: o[at + 1], top: o[at + 2], bottom: o[at + 3] });
  /** Umriss mehrerer Striche oder null. */
  function strokesOutline(strokes) {
    let count = 0, at = 0;
    for (const s of strokes) count += (s.points || []).length;
    const input = new Float64Array(count * 2);
    for (const s of strokes) for (const p of s.points || []) { input[at++] = p.x; input[at++] = p.y; }
    const out = P.nums(833, input);
    return out.length ? box(out) : null;
  }
  const edges = (b) => [b.left, b.right, b.top, b.bottom];
  const grabs = (b, pos) => P.num(834, ...edges(b), pos.x, pos.y) === 1;
  /** Auswahl ziehen: null = noch Zittern, sonst { dx, dy, bounds } mit dem gewanderten Umriss. */
  function dragStep(b, dims, start, pos, moved) {
    const out = P.nums(835, [...edges(b), dims.w, dims.h, pos.x - start.x, pos.y - start.y, flag(moved)]);
    return out[0] === 1 ? { dx: out[1], dy: out[2], bounds: box(out, 3) } : null;
  }
  const boxDrag = (kind, x, y, dx, dy, rect) => P.nums(836, [flag(kind === 'img'), x, y, dx, dy, rect.width, rect.height]);
  const boxResize = (w, dx, rect) => P.num(836, 2, w, 0, dx, 0, rect.width, rect.height);

  const TAP = { start: 1, move: 2, end: 3, cancel: 4, other: 5 };
  /** Tippgesten einer Buehne: melde(ereignis, Uhrzeit, finger, { visible, drawing }) -> 'undo' | 'redo' | null. */
  function tapGesture() {
    let state = new Float64Array(6);
    return (kind, now, touches, { visible, drawing } = {}) => {
      const input = [TAP[kind], ...state, now, flag(visible), flag(drawing)];
      for (const t of touches || []) input.push(t.clientX, t.clientY);
      const out = P.nums(837, input);
      state = out.slice(0, 6);
      return [null, null, 'undo', 'redo'][out[6]];
    };
  }

  /** Laserspur zum Zeitpunkt `now`: { head: Deckkraft, lines: [{ alpha, width, blur, from, to }], trail }. */
  function laserFrame(now, fade, radius, trail) {
    const input = [now, fade, radius], lines = [], left = [];
    for (const p of trail) input.push(p.x, p.y, p.t);
    const o = P.nums(841, input);
    let at = 2;
    for (let i = 0; i < o[1]; i++, at += 7) lines.push({ alpha: o[at], width: o[at + 1], blur: o[at + 2], from: [o[at + 3], o[at + 4]], to: [o[at + 5], o[at + 6]] });
    for (; at < o.length; at += 3) left.push({ x: o[at], y: o[at + 1], t: o[at + 2] });
    return { head: o[0], lines, trail: left };
  }

  /* ---------- Zoom ---------- */

  function twoFingers([a, b], rect) {
    const out = P.nums(838, [a.clientX, a.clientY, b.clientX, b.clientY, rect.left, rect.top]);
    return { x: out[0], y: out[1], distance: out[2] };
  }
  const place = (r) => [r.left, r.top, r.width, r.height];
  function zoomAnchor(point, rect, page) {
    const out = P.nums(839, [point.x, point.y, rect.left, rect.top, ...place(page)]);
    return { u: out[0], v: out[1] };
  }
  /** Wie weit scrollen, damit der Anker unter dem Zeiger bleibt? */
  const zoomFollow = ({ u, v }, rect, page, now) => P.nums(840, [u, v, rect.left, rect.top, ...place(page), now.x, now.y]);

  /* ---------- Seitenstapel ---------- */

  function stack(kind, layout, top, view, extra) {
    const out = [kind, top, view, extra, layout.height];
    for (let i = 0; i < layout.count; i++) out.push(layout.tops[i], layout.heights[i]);
    return out;
  }
  /** Was kommt, was geht? `mounted`: Stellen der eingehaengten Seiten. Ohne Layout alles. */
  function mountPlan(layout, { top, view, overscan, pages, active, mounted }) {
    const out = P.nums(850, [flag(!layout), pages, active, mounted.length, ...mounted, ...(layout ? stack(1, layout, top, view, overscan) : [])]);
    return { mount: Array.from(out.subarray(1, 1 + out[0])), drop: Array.from(out.subarray(1 + out[0])) };
  }
  /** Ziel in Pixeln, um Seite `k` zu zeigen; null = steht schon dort. */
  function scrollTarget(layout, k, top, view, lead) {
    const t = P.nums(851, [k, ...stack(0, layout, top, view, lead)])[0];
    return t === t ? t : null;
  }
  /** Stelle nach dem Blaettern, null am Rand. dir 0: Ziel nur einklemmen. */
  function goPage(at, dir, count) {
    const k = P.num(852, at, dir, count);
    return k === k ? k : null;
  }

  /* ---------- Ebenen und Leiste ---------- */

  const layers = new WeakMap(), bars = new WeakMap();
  const num = (v) => { const x = v === undefined ? NaN : Number(v); return Number.isFinite(x) ? x : null; };
  /** Textfelder ('text-layer') oder Bilder ('image-layer') zeigen. Liefert die Knoten der
   * Reihe nach; den Inhalt setzt der Aufrufer. */
  function layer(el, name, objects, picked) {
    let l = layers.get(el);
    if (l?.stale) { l.view.close(); layers.delete(el); l = null; }
    if (!l) {
      if (!objects.length) { if (el.childNodes?.length) el.replaceChildren(); return []; }
      layers.set(el, l = { view: Dom().mount(el, name, null) });
    } else if (!objects.length && !l.count) return [];
    l.count = objects.length;
    void l.view.send('show', { items: objects.map((o) => ({ id: String(o.id ?? ''), x: num(o.x), y: num(o.y), w: num(o.w), size: num(o.fontSize),
      color: String(o.color || ''), align: String(o.align || ''), picked: o.id === picked })) });
    return l.view.root.childNodes;
  }
  /** Knoten wurden von Hand verschoben: beim naechsten Zeichnen neu aufbauen. */
  const staleLayer = (el) => { const l = el && layers.get(el); if (l) l.stale = true; };
  const dropLayer = (el) => { const l = el && layers.get(el); if (l) { l.view.close(); layers.delete(el); } };
  function syncTools(doc, now) {
    let bar = bars.get(doc);
    if (!bar) bars.set(doc, bar = Dom().attach(doc, 'toolbar', now));
    void bar.send('show', now);
    bar.restore(); // Regler, die der Nutzer verstellt hat, ohne dass die App es uebernahm
  }

  const api = {
    shape, adoptBook, paperPlan,
    say, pdfPlan, route, pictureType: (name) => P.toText(686, P.well(String(name || ''))),
    pictureSize: (kind, w, h) => pair(P.nums(687, [PICTURES.indexOf(kind), w, h])), attachmentSteps, thumbSize: (d) => pair(P.nums(689, [d.w, d.h])),
    question: (raw) => JSON.parse(P.toText(690, raw)), emptyState: (...why) => P.text(691, ...why.map(flag)),
    queryResults: (q, total, rows) => query(692, { query: q, total, rows }),
    stagePoint, strokeSamples, lassoAdd, strokesOutline, grabs, dragStep, boxDrag, boxResize, tapGesture, laserFrame,
    twoFingers, zoomAnchor, zoomFollow,
    mountPlan, scrollTarget, goPage,
    railSpace: (rail, scroller, windowH) => P.num(853, rail.height, windowH, rail.bottom, scroller ? scroller.top : NaN),
    /** Fensterstand oder null = lassen. */
    alignWindow(...parts) { const y = P.num(854, ...parts); return y === y ? y : null; },
    layer, staleLayer, dropLayer, syncTools, attach: (...a) => Dom().attach(...a),
  };
  if (node) module.exports = api;
  else Object.assign(root.FederwerkAppCore, api);
})(typeof globalThis !== 'undefined' ? globalThis : this);
