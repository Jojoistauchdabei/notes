// Federwerk Graph View light (SPEC-09 light, V1) – lokaler + globaler Graph, kein Cloud.
//
// Faithful TypeScript-ESM-Port von js/graph.js (GrimoireGraph, SPEC-09 light).
//
// - Reine Funktionen, bewusst ohne Browser-APIs: KEIN DOM, KEIN Rendering,
//   keine Browser-Globals. Rendering (Kreis-Layout, Kanten, Labels) ist separat.
// - Knoten = Bücher (Titel-Match, case-insensitiv; Aliase aus [[Ziel|Alias]]
//   werden auf das Ziel reduziert – nur Titel, keine Alias-Auflösung).
// - Kanten = [[Wikilink]]-Treffer in allen Textboxen (texts[].html aller
//   Seiten). Unbekannte Ziele (kein Buch mit diesem Titel) erzeugen V1
//   keine Kante und keinen Dangling-Knoten. Selbstlinks [[Eigenes Buch]]
//   sind als Loop-Kante enthalten (genau einmal pro Paar, dedupliziert).
// - localGraph(graph, title, depth): BFS-Nachbarschaft, Kanten werden dabei
//   UNGERICHTET traversiert (Rücklinks zählen zur Nachbarschaft, wie in
//   Obsidians Local Graph); zurückgegebene Kanten bleiben gerichtet
//   ({from, to}), gefiltert auf die sichtbare Teilmenge.
// - Knotenradius-Modell (SPEC-09 light, aus js/app.js herausgelöst, rein):
//   In-Degree im sichtbaren (Teil-)Graphen -> Radius
//   min(NODE_RADIUS_MAX, NODE_RADIUS_BASE + NODE_RADIUS_PER_SQRT_INDEGREE * sqrt(inDegree)).
//   Selbstlinks zählen zur eigenen In-Degree. `radOf`/`nodeRadiusFor` entspricht
//   der Original-Funktion `radOf`; hier OHNE Rendering/DOM.
// - V1-Limit (dokumentiert): statisches Radial-/Kreis-Layout in der UI,
//   keine Force-Simulation, kein Pan/Zoom, keine Filter-/Gruppen-Regeln.

const WIKILINK_RE = /\[\[([^\[\]\n]+?)\]\]/g

/* ---------- Knotenradius-Modell (SPEC-09 light, js/app.js `radOf`) ---------- */

/** Basis-Radius (Knoten ohne In-Degree). */
export const NODE_RADIUS_BASE = 12
/** Zuwachs pro sqrt(In-Degree). */
export const NODE_RADIUS_PER_SQRT_INDEGREE = 5
/** Obergrenze des Knotenradius. */
export const NODE_RADIUS_MAX = 30

/* ---------- Typen ---------- */

/** Knoten-ID: unverändert durchgereicht; fehlende/null-IDs bleiben erhalten. */
export type GraphNodeId = string | null | undefined

/** Graph-Knoten = Buch. {id, title, bookId, pages}; pages = Seitenanzahl. */
export interface GraphNode {
  id: GraphNodeId
  title: string
  bookId: GraphNodeId
  pages: number
}

/** Gerichtete Kante zwischen Buch-IDs. */
export interface GraphEdge {
  from: GraphNodeId
  to: GraphNodeId
}

/** Graph: Knoten + gerichtete, deduplizierte Kanten. */
export interface Graph {
  nodes: GraphNode[]
  edges: GraphEdge[]
}

/** Minimal-Sicht für localGraph/Radius (Defensiv: fehlende Arrays -> leer). */
export interface GraphLike {
  nodes?: GraphNode[] | null
  edges?: GraphEdge[] | null
}

/** Textbox, so weit der Graph sie liest (html). Rest bleibt unberührt. */
export interface GraphTextBox {
  html?: unknown
  [key: string]: unknown
}

/** Seite, so weit der Graph sie liest (texts[]). Rest bleibt unberührt. */
export interface GraphPage {
  texts?: GraphTextBox[] | null
  [key: string]: unknown
}

/** Buch, so weit der Graph es liest. Null/undefined-Einträge sind erlaubt. */
export interface GraphBook {
  id?: string | null
  title?: string | null
  pages?: GraphPage[] | null
  [key: string]: unknown
}

export type GraphBookInput = GraphBook | null | undefined

/* ---------- interne Helfer ---------- */

/** JS-Objekt-Key-Stringifizierung für Map/Set/Record (id -> String(id)). */
function keyOf(id: unknown): string {
  return String(id)
}

/** JS `x | 0` (ToInt32): trunciert, NaN/±Infinity -> 0, modulo 2^32. */
function toInt32(x: number): number {
  return x | 0
}

/** `adj[key].indexOf(v)`-Semantik (strikte Gleichheit, rohe Werte). */
function containsId(list: GraphNodeId[], v: GraphNodeId): boolean {
  return list.indexOf(v) !== -1
}

function graphNodes(graph: GraphLike): GraphNode[] {
  return (graph && Array.isArray(graph.nodes)) ? graph.nodes : []
}

function graphEdges(graph: GraphLike): GraphEdge[] {
  return (graph && Array.isArray(graph.edges)) ? graph.edges : []
}

/* ---------- Wikilinks ---------- */

/* Extrahiert Link-Ziele aus Markdown-Quelle ODER gerendertem HTML
 * (Wikilinks bleiben in beiden als [[...]] erhalten, vgl. js/markdown.js).
 * - Alias nach | abtrennen ([[Ziel|Anzeige]] -> "Ziel"; erstes | gewinnt)
 * - #Subpath / Block-ID abtrennen ([[Seite#Kapitel]], [[Seite#^block]]);
 *   nach Pipe-Trennung, erstes # gewinnt
 * - trimmen; leere Ziele ([[#nur-hash]], [[|nur-alias]], [[]]) ignorieren
 * Gibt Treffer in Text-Reihenfolge zurück, Duplikate bleiben erhalten
 * (Deduplizierung passiert in buildGraph auf Kanten-Ebene).
 * null/undefined -> []; sonst String(input). */
export function extractWikilinks(input: unknown): string[] {
  const out: string[] = []
  if (input == null) return out
  const s = String(input)
  if (!s) return out
  WIKILINK_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = WIKILINK_RE.exec(s)) !== null) {
    let inner = m[1]
    const pipe = inner.indexOf('|')
    if (pipe !== -1) inner = inner.slice(0, pipe)
    const hash = inner.indexOf('#')
    if (hash !== -1) inner = inner.slice(0, hash)
    const target = inner.trim()
    if (target) out.push(target)
  }
  return out
}

/* ---------- Textquellen eines Buchs ---------- */

/** Alle texts[].html aller Seiten (String()); defensiv, ohne Crash. */
function bookTextSources(book: GraphBook | null | undefined): string[] {
  const out: string[] = []
  if (!book || !Array.isArray(book.pages)) return out
  for (let i = 0; i < book.pages.length; i++) {
    const p = book.pages[i]
    if (!p || !Array.isArray(p.texts)) continue
    for (let k = 0; k < p.texts.length; k++) {
      const t = p.texts[k]
      if (t && t.html != null) out.push(String(t.html))
    }
  }
  return out
}

/* ---------- Globaler Graph ---------- */

/* Baut den globalen Graphen aus state.books[].
 * nodes: [{id, title, bookId, pages}] (pages = Seitenanzahl; Titel-Fallback
 *   'Unbenannt'; fehlende id bleibt undefined; null-Buch-Einträge werden
 *   zu Knoten ohne id, erzeugen aber keine Kanten).
 * edges: [{from, to}] (Buch-IDs, gerichtet, dedupliziert pro Paar;
 *   Selbstlinks [[Eigenes Buch]] sind als Loop-Kante enthalten;
 *   Titel-Index case-insensitiv + getrimmt, erster Treffer gewinnt).
 * Nicht-Array / null / undefined -> {nodes: [], edges: []}. */
export function buildGraph(books: readonly GraphBookInput[] | null | undefined): Graph {
  const list: readonly GraphBookInput[] = Array.isArray(books) ? books : []
  const nodes: GraphNode[] = list.map((b) => {
    const title = (b && b.title != null) ? String(b.title) : 'Unbenannt'
    return {
      id: b ? b.id : undefined,
      title,
      bookId: b ? b.id : undefined,
      pages: (b && Array.isArray(b.pages)) ? b.pages.length : 0,
    }
  })
  // Titel-Index (case-insensitiv, getrimmt; erster Treffer gewinnt)
  const byTitle = new Map<string, GraphNodeId>()
  for (let i = 0; i < nodes.length; i++) {
    const key = String(nodes[i].title).trim().toLowerCase()
    if (!byTitle.has(key)) byTitle.set(key, nodes[i].id)
  }
  const edges: GraphEdge[] = []
  const seen = new Set<string>()
  for (let i = 0; i < list.length; i++) {
    const b = list[i]
    if (!b) continue
    const from: GraphNodeId = b.id
    const sources = bookTextSources(b)
    for (let s = 0; s < sources.length; s++) {
      const targets = extractWikilinks(sources[s])
      for (let t = 0; t < targets.length; t++) {
        const to = byTitle.get(String(targets[t]).trim().toLowerCase())
        if (to === undefined) continue // unbekanntes Ziel -> V1: keine Kante
        const edgeKey = keyOf(from) + '→' + keyOf(to)
        if (seen.has(edgeKey)) continue // Duplikate: nur eine Kante pro Paar
        seen.add(edgeKey)
        edges.push({ from, to })
      }
    }
  }
  return { nodes, edges }
}

/* ---------- Lokaler Graph ---------- */

/* Teilgraph um das Buch mit Titel `title` (case-insensitiv, getrimmt),
 * BFS mit Tiefe `depth` (Default 1; `depth == null` -> 1; sonst
 * Math.max(0, depth | 0)). Unbekannter Titel -> {nodes: [], edges: []}.
 * Kanten UNGERICHTET traversiert; zurückgegebene Kanten gerichtet,
 * gefiltert auf die sichtbare Teilmenge. Knoten-Reihenfolge/Kanten-
 * Reihenfolge = Originalreihenfolge. */
export function localGraph(graph: GraphLike, title: unknown, depth?: number | null): Graph {
  const d = depth == null ? 1 : Math.max(0, toInt32(depth))
  const nodes = graphNodes(graph)
  const edges = graphEdges(graph)
  const want = String(title == null ? '' : title).trim().toLowerCase()
  let start: GraphNode | null = null
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i]
    if (String(n.title == null ? '' : n.title).trim().toLowerCase() === want) {
      start = n
      break
    }
  }
  if (!start) return { nodes: [], edges: [] }
  // Ungerichtete Adjazenz für die Nachbarschafts-Suche
  const adj = new Map<string, GraphNodeId[]>()
  for (let i = 0; i < nodes.length; i++) adj.set(keyOf(nodes[i].id), [])
  for (let i = 0; i < edges.length; i++) {
    const e = edges[i]
    const a = adj.get(keyOf(e.from))
    const b = adj.get(keyOf(e.to))
    if (a && b) {
      if (!containsId(a, e.to)) a.push(e.to)
      if (!containsId(b, e.from)) b.push(e.from)
    }
  }
  const visited = new Map<string, number>()
  const startKey = keyOf(start.id)
  visited.set(startKey, 0)
  const queue: GraphNodeId[] = [start.id]
  while (queue.length) {
    const cur = queue.shift()
    const curKey = keyOf(cur)
    const curDepth = visited.get(curKey) ?? 0
    if (curDepth >= d) continue
    const neighbors = adj.get(curKey) ?? []
    for (let i = 0; i < neighbors.length; i++) {
      const nb = neighbors[i]
      const nbKey = keyOf(nb)
      if (!visited.has(nbKey)) {
        visited.set(nbKey, curDepth + 1)
        queue.push(nb)
      }
    }
  }
  return {
    nodes: nodes.filter((n) => visited.has(keyOf(n.id))),
    edges: edges.filter((e) => visited.has(keyOf(e.from)) && visited.has(keyOf(e.to))),
  }
}

/* ---------- Knotenradius-Modell (SPEC-09 light, rein) ---------- */

/* In-Degree pro Knoten innerhalb des (Teil-)Graphen. Schlüssel = String(id);
 * alle Knoten starten bei 0; Kante zählt nur, wenn e.to ein bekannter
 * Knoten ist; Selbstlinks zählen zur eigenen In-Degree. Original `indeg`. */
export function nodeInDegree(graph: GraphLike): Record<string, number> {
  const indeg: Record<string, number> = Object.create(null)
  const nodes = graphNodes(graph)
  const edges = graphEdges(graph)
  for (let i = 0; i < nodes.length; i++) indeg[keyOf(nodes[i].id)] = 0
  for (let i = 0; i < edges.length; i++) {
    const k = keyOf(edges[i].to)
    if (k in indeg) indeg[k] = (indeg[k] || 0) + 1
  }
  return indeg
}

/* Knotenradius aus In-Degree: min(NODE_RADIUS_MAX, NODE_RADIUS_BASE +
 * NODE_RADIUS_PER_SQRT_INDEGREE * sqrt(inDegree || 0)) = min(30, 12 + 5*sqrt(d)). */
export function nodeRadius(indegree: number): number {
  return Math.min(NODE_RADIUS_MAX, NODE_RADIUS_BASE + NODE_RADIUS_PER_SQRT_INDEGREE * Math.sqrt(indegree || 0))
}

/* Knotenradius eines Knotens im (Teil-)Graphen. `node` = Knoten oder ID.
 * Original `radOf` (js/app.js). */
export function nodeRadiusFor(graph: GraphLike, node: GraphNode | GraphNodeId): number {
  const indeg = nodeInDegree(graph)
  const id = (node && typeof node === 'object') ? (node as GraphNode).id : node
  return nodeRadius(indeg[keyOf(id)] || 0)
}

/** Original-Name `radOf` (js/app.js): nodeRadiusFor. */
export const radOf = nodeRadiusFor

/* Radien aller Knoten. Schlüssel = String(id). */
export function nodeRadii(graph: GraphLike): Record<string, number> {
  const indeg = nodeInDegree(graph)
  const out: Record<string, number> = Object.create(null)
  const nodes = graphNodes(graph)
  for (let i = 0; i < nodes.length; i++) {
    const k = keyOf(nodes[i].id)
    out[k] = nodeRadius(indeg[k] || 0)
  }
  return out
}

/* ---------- Original-Namespace (GrimoireGraph) ---------- */

export const GrimoireGraph = {
  extractWikilinks,
  buildGraph,
  localGraph,
  nodeRadius,
  nodeInDegree,
  nodeRadiusFor,
  nodeRadii,
  radOf,
  NODE_RADIUS_BASE,
  NODE_RADIUS_PER_SQRT_INDEGREE,
  NODE_RADIUS_MAX,
}

export default GrimoireGraph
