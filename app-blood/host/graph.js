/* Huelle um Blood (src/graph.blood). Schnittstelle wie js/graph.js. */
var GrimoireGraph = (function () {
  'use strict';
  const B = typeof module !== 'undefined' && module.exports ? require('./bridge.js') : globalThis.FederBlood;
  const text = (v) => (v == null ? '' : String(v));
  const extractWikilinks = (input) => {
    const s = text(input);
    return s.includes('[[') ? JSON.parse(B.callText(140, s)) : [];
  };
  // Nur Boxen mit Links ueber die Grenze reichen.
  function linkTexts(book) {
    const out = [];
    for (const p of (book && Array.isArray(book.pages) ? book.pages : [])) {
      for (const t of (p && Array.isArray(p.texts) ? p.texts : [])) {
        if (t && t.html != null) { const h = String(t.html); if (h.includes('[[')) out.push(h); }
      }
    }
    return out;
  }
  function buildGraph(books) {
    const list = Array.isArray(books) ? books : [];
    const nodes = list.map((b) => ({
      id: b ? b.id : undefined,
      title: b && b.title != null ? String(b.title) : 'Unbenannt',
      bookId: b ? b.id : undefined,
      pages: b && Array.isArray(b.pages) ? b.pages.length : 0,
    }));
    const pairs = B.callJson(141, nodes.map((n, i) => ({ id: String(n.id), known: n.id !== undefined, title: n.title, htmls: linkTexts(list[i]) })));
    return { nodes, edges: pairs.map(([from, to]) => ({ from: nodes[from].id, to: nodes[to].id })) };
  }
  function localGraph(graph, title, depth) {
    const nodes = graph && Array.isArray(graph.nodes) ? graph.nodes : [];
    const edges = graph && Array.isArray(graph.edges) ? graph.edges : [];
    const near = B.callJson(142, {
      ids: nodes.map((n) => String(n.id)), titles: nodes.map((n) => text(n.title)),
      from: edges.map((e) => String(e.from)), to: edges.map((e) => String(e.to)),
      want: text(title), depth: depth == null ? 1 : Math.max(0, depth | 0),
    });
    if (!near) return { nodes: [], edges: [] };
    const depths = {};
    for (const s of near.steps) depths[s.id] = s.depth;
    return {
      nodes: nodes.filter((n) => n.id in depths),
      edges: edges.filter((e) => e.from in depths && e.to in depths),
      center: nodes[near.start].id,
      depths,
    };
  }
  return { extractWikilinks, buildGraph, localGraph };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = GrimoireGraph;
