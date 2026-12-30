'use strict';
/* Federwerk: MCP-Fachoperationen auf SQLite.
 *
 * Der JSON-RPC-Kern (mcpserver/index.js) kennt keine Datenbank. Er ruft
 * einfach die 24 Handler auf, die ihm als `deps` here injiziert werden, und
 * packt das Ergebnis als Tool-Antwort. Alles Fachliche - Envelope, SM-2,
 * Suche, Wikilink-Graph - liegt in mcpserver/content.js und wird hier nur
 * gegen die SQLite-Schicht gestellt.
 *
 * ---- Warum userId NICHT als Argument durchgereicht wird ----
 *
 * Der Kern ruft z. B. `listDocuments(limit, folderId, opts)` und
 * `getDocument(id, opts)`. Ein userId-Parameter steht in KEINER dieser
 * Signaturen - der Kern ist absichtlich nutzerblind. Das ist auch richtig:
 * er darf keine Identitaetsentscheidung treffen, sonst muesste er Session-
 * und Rechtepruefung selbst kennen.
 *
 * Also bindet `createMcpDeps()` den Nutzer einmalig ueber die Schliessung.
 * Der Aufrufer (server/index.js) erzeugt die deps pro Anfrage neu, nachdem
 * er das Session-Cookie aufgeloest hat - damit gilt jeder Aufruf genau der
 * Identitaet, die zur HTTP-Anfrage gehoerte. Anders als die alte
 * Appwrite-Funktion gibt es damit kein `APPWRITE_USER_ID` mehr, das man
 * setzen und damit versehentlich einen fremden Datenbestand oeffnen koennte.
 *
 * ---- Was hier nicht liegt ----
 *
 * * Datei-Anhaenge. Die liegen im Dateisystem (server/files.js) und werden
 *   nur als Referenz-Hash im Dokument-JSON gefuehrt. Ein Schreibvorgang
 *   ueber den MCP aendert daran nichts - genau wie beim Editor.
 * * Freigaben/Liveshare. Die sind per Definition nutzeruebergreifend und
 *   liegen in social.db (server/shares.js). Kein der 24 Tools fasst sie an;
 *   sie bleiben bewusst ausserhalb dieses Moduls.
 */

const C = require('../mcpserver/content');
const db = require('./db.js');
const docsApi = require('./docs.js');
const { renderSheet } = require('./page-render.js');
const { createLlm, parseCards } = require('../mcpserver/llm.js');
const llmAnalytics = require('./llm-analytics.js');

// Wie viele Dokumente ein Schreibvorgang bei einem Ordnerloeschen maximal
// umhaengt. Unbounded waere hier eine Denial-of-Service-Klammer: ein Ordner
// mit 50 000 Notizen wuerde einen einzelnen MCP-Aufruf blockieren.
const MAX_FOLDER_MOVE = 100;

// Seiten pro Sammelbild. Harte Obergrenze: so bleiben Tokens und Renderzeit
// eines Aufrufs unabhaengig von der Dokumentlaenge.
const MAX_VIEW_PAGES = 40;

/* ---------- Adapter zwischen SQLite-Zeile und MCP-Form ---------- */

// docFromRow() erwartet Appwrite-Feldnamen ($id/folderId/updatedAt). SQLite
// nutzt snake_case und Zeitstempel in Millisekunden. Der Adapter haelt diese
// eine Stelle zusammen, statt in jedem Handler zwei Namen umzubenennen.
function toMcpRow(r) {
  if (!r) return null;
  return {
    id: r.id,
    title: r.title || '',
    folderId: r.folder_id || null,
    content: r.content || '',
    createdAt: r.created_at ? new Date(r.created_at).toISOString() : null,
    updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : null,
  };
}

function live(row) {
  // deleted_at ist das Tombstone der App. '(gelöscht)' ist der Titel, den
  // aeltere Clients als Loeschsignal schrieben - beides wird respektiert,
  // damit ein aus einer alten Installation gewandertes Dokument nicht
  // plötzlich wieder auftaucht.
  return !!row && !row.deleted_at && row.title !== '(gelöscht)';
}

function requireUser(state) {
  if (!state.userId) throw new Error('Nicht angemeldet: keine Session fuer diesen MCP-Aufruf.');
  return state.userId;
}

function notFound(what) {
  const e = new Error(what || 'Document not found');
  e.status = 404;
  return e;
}

/* ---------- Lesezugriffe auf die Nutzer-DB ---------- */

function liveRows(userId) {
  return db.docs(userId).prepare(
    'SELECT id, title, folder_id, content, created_at, updated_at, deleted_at FROM docs'
  ).all().filter(live);
}

function getRow(userId, id) {
  return db.docs(userId).prepare(
    'SELECT id, title, folder_id, content, created_at, updated_at, deleted_at FROM docs WHERE id = ?'
  ).get(String(id));
}

/* Dokumente mit dekodiertem Envelope. Suche und Graph brauchen den Markdown
 * bzw. die Wikilinks - die stehen nicht in der Spalte, sondern erst im
 * Seiten-Envelope. Einmal pro Aufruf geladen, nicht pro Kandidat. */
function fullDocs(userId) {
  const docs = [];
  for (const row of liveRows(userId)) {
    try {
      docs.push(C.docFromRow(toMcpRow(row)));
    } catch { /* Zeitstempel ausserhalb des Datumsbereichs: Zeile ueberspringen, nicht die Suche killen */ }
  }
  return docs;
}

/* Row -> Arbeitskopie. Wer Seiten oder Karten aendert, arbeitet auf `parts`
 * und schreibt ueber saveDocParts() zurueck. `extra` traegt dabei die Felder,
 * die der MCP nicht kennt (Office-Dokument, Zeichnung, ...). */
function loadDocParts(userId, id) {
  const row = getRow(userId, id);
  if (!row) throw notFound('Document not found');
  if (!live(row)) throw notFound('Document has been deleted');
  const dec = C.decodeContent(row.content || '');
  return {
    row,
    parts: {
      title: row.title || '',
      folderId: row.folder_id || null,
      pages: dec.pages,
      kind: dec.kind,
      cards: dec.cards.map((c) => C.normalizeCard(c)),
      deckOptions: C.normalizeDeckOptions(dec.deckOptions),
      reviewLog: C.normalizeReviewLog(dec.reviewLog),
      extra: dec.extra,
    },
  };
}

function saveDocParts(userId, rowId, parts) {
  const content = C.encodeContent(parts);
  C.checkContentBytes(content);
  return storeDoc(userId, rowId, parts, content);
}

/* Schreibt `content` unveraendert. Umbenennen, Verschieben und Kopieren gehen
 * direkt hierher: was den Inhalt nicht betrifft, soll ihn auch nicht neu
 * kodieren. */
function storeDoc(userId, rowId, { title, folderId }, content) {
  // docs.js kappt den Titel, aktualisiert den GC-Referenzindex und schuetzt
  // per Last-Write-Wins vor aelteren Geraete-Pushes. Wir geben die Zeit
  // bewusst mit: ohne sie waere der Push ein "unbekanntes Alter" und
  // koennte stillschweigend verworfen werden.
  docsApi.upsert(userId, { id: rowId, title, folderId, content, updatedAt: Date.now() });
  return C.docFromRow(toMcpRow(getRow(userId, rowId)));
}

/* Unlesbarer Inhalt dekodiert zu "keine Seiten". Anhaengen wuerde ihn dann
 * durch den neuen Text ersetzen. */
function assertReadable(row) {
  if (!row.content) return;
  let parsed = null;
  try { parsed = JSON.parse(row.content); } catch { /* unten */ }
  if (!parsed || typeof parsed !== 'object') throw new Error('Dokumentinhalt ist nicht lesbar, Anhaengen abgebrochen.');
}

function ensureFolder(userId, folderId) {
  if (!folderId) return null;
  const fid = String(folderId).trim();
  if (!fid) return null;
  const d = db.docs(userId);
  const row = d.prepare('SELECT id, deleted_at FROM folders WHERE id = ?').get(fid);
  if (!row || !live(row)) throw notFound('Folder not found');
  return row;
}

/* ---------- Tutor-/Lernkontext ueber LLM ---------- */

async function tutorContext(userId, deckId) {
  const ctx = { deckId: String(deckId || ''), deckTitle: '', cards: [], notes: [] };
  const docs = fullDocs(userId);
  const decks = docs.filter(function (d) { return d.kind === 'flashcards'; });
  const did = String(deckId || '');
  if (did) {
    const deck = decks.find(function (d) { return d.id === did; });
    if (deck) {
      ctx.deckTitle = deck.title || '';
      ctx.cards = (deck.cards || []).slice(0, 20).map(function (c) { return { front: c.front, back: c.back }; });
    }
  }
  const notes = docs.filter(function (d) { return d.kind !== 'flashcards'; }).slice(0, 3);
  for (var i = 0; i < notes.length; i++) {
    const n = notes[i];
    ctx.notes.push({ id: n.id, title: n.title || '', text: String(n.markdown || '').slice(0, 1200) });
  }
  return ctx;
}

function tutorContextText(ctx) {
  const parts = [];
  if (ctx.deckTitle) parts.push('Deck: ' + ctx.deckTitle);
  if (ctx.cards && ctx.cards && ctx.cards.length) {
    parts.push('Karteikarten:');
    ctx.cards.forEach(function (c, i) { parts.push((i + 1) + '. F: ' + c.front + ' | A: ' + c.back); });
  }
  if (ctx.notes && ctx.notes && ctx.notes.length) {
    parts.push('Eigene Notizen:');
    ctx.notes.forEach(function (n) { parts.push('Notiz "' + n.title + '": ' + n.text); });
  }
  return parts.join('\n');
}

function buildTutorSystemPrompt(mode) {
  if (mode === 'socratic') {
    return 'Du bist ein geduldiger sokratischer KI-Tutor. Stelle gezielte Rueckfragen, statt die Antwort vorwegzunehmen. Fuehr das Gespraech schrittweise, bis das Verstaendnis da ist.';
  }
  if (mode === 'solve') {
    return 'Du bist ein KI-Tutor, der eine Aufgabe Schritt fuer Schritt durchfuehrt. Erklae den Schritt und pruefe nach jedem Schritt die Vorstellung des Schuelers.';
  }
  if (mode === 'quiz') {
    return 'Du erstellst ein kleines Quiz zum Thema. Stelle zielgerichtete Fragen und gib danach die Antwort.';
  }
  return 'Du bist ein geduldiger KI-Tutor. Erklae Schritt fuer Schritt, pruefe nach jedem Schritt, ob der Schueler es verstanden hat, und biete bei Bedarf Rueckfragen an.';
}

function buildTutorUserPrompt(mode, prompt, ctx) {
  const lines = ['Schuelerfrage: ' + prompt];
  const ct = tutorContextText(ctx);
  if (ct) lines.push('Lernkontext:\n' + ct);
  if (mode === 'socratic') lines.push('Starte mit einer Rueckfrage.');
  if (mode === 'quiz') lines.push('Stelle zuerst Fragen.');
  return lines.join('\n');
}

/* ---------- Fabrik ---------- */

/**
 * Liefert die 24 Handler fuer createMcpHandler(deps).
 *
 * @param {object}  [opts]
 * @param {string}  [opts.userId]        Aus der HTTP-Session aufgeloeste Nutzer-ID.
 * @param {string}  [opts.email]         Nur Anzeigezweck.
 */
function createMcpDeps(opts = {}) {
  // Alle Datenoperationen lesen requireUser(state) - das schlägt fehl, statt
  // auf ein undefined-Handle zuzugreifen.
  const state = {
    userId: opts.userId ? String(opts.userId) : '',
    email: opts.email ? String(opts.email) : '',
  };

  const sessionInfo = (extra = {}) => ({
    authenticated: !!state.userId,
    ownedByMcp: false,
    userId: state.userId,
    email: state.email,
    expiresAt: null,
    backend: 'sqlite',
    note: 'Die Identitaet kommt aus der HTTP-Session des Servers, nicht aus einer Appwrite-Session.',
    ...extra,
  });

  const deps = {
    /* ---------- Sitzung ---------- */

    sessionInfo: async () => sessionInfo(),

    // Die Identitaet kommt aus der HTTP-Session und gehoert dem Aufrufer: der
    // MCP meldet weder an noch ab, sonst wuerfe ein KI-Agent den Browser aus.
    login: async () => sessionInfo({
      loggedIn: false,
      note: 'Keine Zugangsdaten hinterlegt. Im Serverbetrieb wird die Session vom Client mitgeschickt; createMcpDeps({userId}) genuegt.',
    }),

    logout: async () => sessionInfo({ loggedOut: false, note: 'Keine Session aktiv' }),

    /* ---------- Lesen ---------- */

    listDocuments: async (limit = 100, folderId = null, o = {}) => {
      const userId = requireUser(state);
      const max = Math.min(Math.max(Number(limit) || 100, 1), 100);
      const target = folderId || (o && o.folderId);
      const kind = o && o.kind;
      let list = liveRows(userId);
      if (target) list = list.filter((r) => r.folder_id === String(target));
      // Der Typ steckt im Envelope, nicht in einer Spalte - deshalb hier
      // dekodieren statt per SQL filtern.
      if (kind === 'notebook' || kind === 'flashcards') {
        list = list.filter((r) => C.decodeContent(r.content || '').kind === kind);
      }
      // Aufsteigend nach Aktualitaet, wie es die App auch sortiert: das
      // aelteste zuerst laesst sich vom Modell leichter "abarbeiten".
      list.sort((a, b) => (a.updated_at - b.updated_at) || String(a.id).localeCompare(String(b.id)));
      return list.slice(0, max).map((r) => C.docFromRow(toMcpRow(r), { includeContent: false }));
    },

    getDocument: async (id) => {
      const userId = requireUser(state);
      const { row } = loadDocParts(userId, id);
      // Volle Karten nur hier - Liste und Suche bleiben schlank.
      return C.docFromRow(toMcpRow(row));
    },

    viewPages: async (id, from, to) => {
      const userId = requireUser(state);
      const { row, parts } = loadDocParts(userId, id);
      const total = parts.pages.length;
      if (!total) throw new Error('Dokument hat keine Seiten');
      if (from > total) throw new Error(`fromPage ${from} liegt hinter der letzten Seite (${total})`);
      const last = Math.min(to, total, from + MAX_VIEW_PAGES - 1);
      let paper = '';
      try { paper = JSON.parse(row.content).paper || ''; } catch { /* Standardpapier */ }
      const sheet = await renderSheet(userId, parts.pages.slice(from - 1, last), from, paper);
      return {
        id: row.id, title: parts.title, fromPage: from, toPage: last, totalPages: total,
        nextFromPage: last < Math.min(to, total) ? last + 1 : null,
        pageWidthPx: sheet.pageWidth,
        ...(sheet.missing.length ? { pagesWithMissingImages: sheet.missing } : {}),
        image: { data: sheet.jpeg.toString('base64'), mimeType: sheet.mime },
      };
    },

    listFolders: async () => {
      const userId = requireUser(state);
      return db.docs(userId)
        .prepare('SELECT id, name, parent_id, created_at, updated_at, deleted_at FROM folders ORDER BY updated_at ASC, id ASC')
        .all().filter(live).map(docsApi.rowToFolder);
    },

    searchDocuments: async (text, limit = 100) => {
      const userId = requireUser(state);
      const needle = String(text || '').trim().toLowerCase();
      if (!needle) return [];
      const max = Math.min(Math.max(Number(limit) || 100, 1), 100);
      const out = [];
      // Der Content liegt als HTML in Seiten-Textboxen. Ein SQL-LIKE auf die
      // JSON-Spalte fände "Wort" nicht, wenn der Editor es als <b>Wort</b>
      // gespeichert hat - deshalb erst dekodieren, dann vergleichen.
      for (const row of liveRows(userId)) {
        const dec = C.decodeContent(row.content || '');
        const md = C.pagesToMarkdown(dec.pages);
        const hay = [
          String(row.title || ''),
          md,
          ...dec.cards.map((c) => `${C.stripTagsLite(c.front)} ${C.stripTagsLite(c.back)}`),
        ].join('\n').toLowerCase();
        if (!hay.includes(needle)) continue;
        out.push({
          id: row.id,
          title: row.title || 'Unbenannt',
          snippet: C.snippetFor(md.replace(/\s+/g, ' ') || String(row.title || ''), [needle]),
          updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : null,
        });
        if (out.length >= max) break;
      }
      return out;
    },

    advancedSearch: async (text, limit) => {
      const userId = requireUser(state);
      const q = String(text || '').trim();
      if (!q) return [];
      return C.advancedSearchDocs(fullDocs(userId), q, limit);
    },

    getGraph: async (id, depth) => {
      const userId = requireUser(state);
      const graph = C.buildGraph(fullDocs(userId));
      if (!id) return graph;
      if (!graph.nodes.some((n) => n.id === id)) throw notFound('Document not found');
      return C.localGraph(graph, id, depth == null ? 1 : depth);
    },

    /* ---------- Notizen schreiben ---------- */

    createDocument: async (input = {}) => {
      const userId = requireUser(state);
      C.checkTitle(input.title);
      ensureFolder(userId, input.folderId);
      const kind = input.kind === 'flashcards' ? 'flashcards' : 'notebook';
      return saveDocParts(userId, C.newId('n'), {
        title: C.normTitle(input.title),
        folderId: input.folderId ? String(input.folderId) : null,
        pages: C.contentToPages(input.content || '', input.contentFormat || 'markdown'),
        kind,
        cards: [],
        deckOptions: C.normalizeDeckOptions(null),
        reviewLog: [],
      });
    },

    updateDocument: async (id, input = {}) => {
      const userId = requireUser(state);
      const { row, parts } = loadDocParts(userId, id);
      if (input.title !== undefined) {
        C.checkTitle(input.title);
        parts.title = C.normTitle(input.title);
      }
      if (input.folderId !== undefined) {
        const fid = String(input.folderId || '').trim();
        ensureFolder(userId, fid || null);
        parts.folderId = fid || null;
      }
      if (input.content === undefined) return storeDoc(userId, id, parts, row.content);
      const pages = C.contentToPages(input.content || '', input.contentFormat || 'markdown');
      if (input.append) {
        assertReadable(row);
        // Anhaengen statt ersetzen: ein neues Textfeld auf der letzten
        // Seite, damit der bisherige Inhalt im Editor sichtbar bleibt.
        const html = pages.length && pages[0].texts.length ? pages[0].texts[0].html : '';
        if (!parts.pages.length) parts.pages = [C.blankPage()];
        const last = parts.pages[parts.pages.length - 1];
        last.texts = Array.isArray(last.texts) ? last.texts : [];
        last.texts.push({ id: C.newId('t'), x: 0.08, y: 0.05, html: html || '<p></p>' });
      } else {
        parts.pages = pages;
      }
      return saveDocParts(userId, id, parts);
    },

    deleteDocument: async (id, input = {}) => {
      const userId = requireUser(state);
      loadDocParts(userId, id); // Existenzpruefung: fremd/geloescht -> 404
      const d = db.docs(userId);
      const sid = String(id);
      if (input && input.permanent) {
        d.prepare('DELETE FROM file_refs WHERE doc_id = ?').run(sid);
        d.prepare('DELETE FROM docs WHERE id = ?').run(sid);
        return { id: sid, deleted: true, permanent: true };
      }
      // Tombstone statt DELETE: genau so loescht der App-Sync, damit ein
      // offline geraet die Notiz nicht beim naechsten Push wiederbringt.
      const now = Date.now();
      d.prepare("UPDATE docs SET title = '(gelöscht)', content = '', folder_id = NULL, deleted_at = ?, updated_at = ? WHERE id = ?")
        .run(now, now, sid);
      d.prepare('DELETE FROM file_refs WHERE doc_id = ?').run(sid);
      return { id: sid, deleted: true, permanent: false, deletedAt: new Date(now).toISOString() };
    },

    duplicateDocument: async (id, input = {}) => {
      const userId = requireUser(state);
      const { row, parts } = loadDocParts(userId, id);
      if (input && input.title !== undefined) C.checkTitle(input.title);
      const rowId = C.newId('n');
      const title = input && input.title ? C.normTitle(input.title) : `${parts.title} (Kopie)`;
      if (!parts.cards.length) return storeDoc(userId, rowId, { ...parts, title }, row.content);
      return saveDocParts(userId, rowId, {
        ...parts,
        title,
        // Karten-IDs neu vergeben: sonst teilen sich Original und Kopie
        // dieselben IDs und die Review-Zuordnung laeuft auf die falsche Karte.
        cards: parts.cards.map((c) => ({ ...C.normalizeCard(c), id: C.newId('c') })),
      });
    },

    moveDocument: async (id, folderId) => {
      const userId = requireUser(state);
      const { row, parts } = loadDocParts(userId, id);
      const fid = String(folderId || '').trim();
      ensureFolder(userId, fid || null);
      return storeDoc(userId, id, { ...parts, folderId: fid || null }, row.content);
    },

    /* ---------- Ordner ---------- */

    createFolder: async (input = {}) => {
      const userId = requireUser(state);
      const name = String(input.name || '').trim().slice(0, 60);
      if (!name) throw new Error('name ist erforderlich');
      const parentId = input.parentId ? String(input.parentId) : null;
      if (parentId) ensureFolder(userId, parentId);
      const id = C.newId('f');
      docsApi.upsertFolder(userId, { id, name, parentId, updatedAt: Date.now() });
      return { id, name, parentId };
    },

    renameFolder: async (id, name) => {
      const userId = requireUser(state);
      const clean = String(name || '').trim().slice(0, 60);
      if (!clean) throw new Error('name ist erforderlich');
      const row = db.docs(userId).prepare('SELECT * FROM folders WHERE id = ?').get(String(id));
      if (!row || !live(row)) throw notFound('Folder not found');
      const f = docsApi.upsertFolder(userId, {
        id: String(id), name: clean, parentId: row.parent_id, updatedAt: Date.now(),
      });
      return { id: f.id, name: f.name, parentId: f.parentId };
    },

    deleteFolder: async (id, input = {}) => {
      const userId = requireUser(state);
      const d = db.docs(userId);
      const sid = String(id);
      const row = d.prepare('SELECT * FROM folders WHERE id = ?').get(sid);
      if (!row || !live(row)) throw notFound('Folder not found');
      const target = input && input.moveDocumentsTo ? String(input.moveDocumentsTo) : '';
      if (target) ensureFolder(userId, target);
      const victims = liveRows(userId).filter((r) => r.folder_id === sid).slice(0, MAX_FOLDER_MOVE);
      const now = Date.now();
      const move = d.prepare('UPDATE docs SET folder_id = ?, updated_at = ? WHERE id = ?');
      for (const v of victims) move.run(target || null, now, v.id);
      // Hart geloescht, wie vorher in Appwrite: der Ordner ist ein reines
      // Sortiermerkmal, ein Tombstone wuerde nur den "nicht mehr da"-Zustand
      // konservieren und beim naechsten Push wieder auftauchen.
      d.prepare('DELETE FROM folders WHERE id = ?').run(sid);
      return { id: sid, deleted: true, documentsMoved: victims.length, moveDocumentsTo: target || null };
    },

    /* ---------- Karteikarten (SM-2) ---------- */

    createDeck: async (input = {}) => {
      const userId = requireUser(state);
      C.checkTitle(input.title);
      ensureFolder(userId, input.folderId);
      const cards = C.checkCards(input.cards || [], false);
      return saveDocParts(userId, C.newId('n'), {
        title: C.normTitle(input.title),
        folderId: input.folderId ? String(input.folderId) : null,
        pages: [C.blankPage()],
        kind: 'flashcards',
        cards,
        deckOptions: C.normalizeDeckOptions(null),
        reviewLog: [],
      });
    },

    listCards: async (deckId, filter, limit) => {
      const userId = requireUser(state);
      const { parts } = loadDocParts(userId, deckId);
      if (parts.kind !== 'flashcards') throw new Error('Document is not a deck');
      const t = Date.now();
      const max = Math.min(Math.max(Number(limit) || 100, 1), 100);
      let list = parts.cards;
      if (filter === 'due') list = list.filter((c) => C.isDue(c, t));
      else if (filter === 'new') list = list.filter((c) => !c.lastReview && !c.suspended);
      return list.slice(0, max);
    },

    addCards: async (deckId, cards) => {
      const userId = requireUser(state);
      const fresh = C.checkCards(cards, true);
      const { parts } = loadDocParts(userId, deckId);
      if (parts.kind !== 'flashcards') throw new Error('Document is not a deck');
      parts.cards.push(...fresh);
      saveDocParts(userId, deckId, parts);
      return fresh;
    },

    updateCard: async (deckId, cardId, input = {}) => {
      const userId = requireUser(state);
      const { parts } = loadDocParts(userId, deckId);
      if (parts.kind !== 'flashcards') throw new Error('Document is not a deck');
      const card = parts.cards.find((c) => c.id === cardId);
      if (!card) throw notFound('Card not found');
      if (input.front !== undefined) card.front = String(input.front);
      if (input.back !== undefined) card.back = String(input.back);
      if (input.suspended !== undefined) card.suspended = !!input.suspended;
      card.updatedAt = Date.now();
      C.normalizeCard(card);
      saveDocParts(userId, deckId, parts);
      return card;
    },

    deleteCard: async (deckId, cardId) => {
      const userId = requireUser(state);
      const { parts } = loadDocParts(userId, deckId);
      if (parts.kind !== 'flashcards') throw new Error('Document is not a deck');
      const ix = parts.cards.findIndex((c) => c.id === cardId);
      if (ix < 0) throw notFound('Card not found');
      parts.cards.splice(ix, 1);
      saveDocParts(userId, deckId, parts);
      return { deckId, cardId, deleted: true };
    },

    reviewCard: async (deckId, cardId, grade) => {
      const userId = requireUser(state);
      const { parts } = loadDocParts(userId, deckId);
      if (parts.kind !== 'flashcards') throw new Error('Document is not a deck');
      const card = parts.cards.find((c) => c.id === cardId);
      if (!card) throw notFound('Card not found');
      const g = C.normalizeGrade(grade);
      if (!g) throw new Error('grade muss again|hard|good|easy sein');
      C.gradeCardInPlace(card, g);
      // Verlauf anhaengen, nicht ersetzen: er ist die einzige Quelle fuer
      // den Streak in den Deck-Statistiken.
      parts.reviewLog = C.normalizeReviewLog([...parts.reviewLog, { t: Date.now(), g, id: cardId }]);
      saveDocParts(userId, deckId, parts);
      return { card, preview: C.previewIntervals(card) };
    },

    deckStats: async (deckId) => {
      const userId = requireUser(state);
      const { parts } = loadDocParts(userId, deckId);
      if (parts.kind !== 'flashcards') throw new Error('Document is not a deck');
      return { deckId, ...C.deckStats(parts.cards, parts.reviewLog) };
    },

    /* ---------- Lernen ueber LLM (DeepSeek) ---------- */

    askTutor: async (deckId, input) => {
      const userId = requireUser(state);
      const prompt = String((input && input.prompt) || '');
      const modeRaw = String((input && input.mode) || 'explain');
      const mode = ['explain', 'socratic', 'solve', 'quiz'].indexOf(modeRaw) >= 0 ? modeRaw : 'explain';
      const llm = createLlm({ fetchImpl: llmAnalytics.tracedFetch({ spanName: 'ask_tutor' }) });
      const ctx = await tutorContext(userId, deckId);
      const systemPrompt = buildTutorSystemPrompt(mode);
      const userPrompt = buildTutorUserPrompt(mode, prompt, ctx);
      const answer = await llm.ask([
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ], { temperature: 0.2, maxTokens: 3000 });
      return { answer: answer.content, deckId: String(deckId || ''), mode: mode, model: answer.model };
    },

    generateCards: async (deckId, input) => {
      const userId = requireUser(state);
      const prompt = String((input && input.prompt) || '');
      const sourceDeckId = String((input && input.sourceDeckId) || '');
      const count = Math.max(1, Math.min(100, Math.round(Number((input && input.count) || 10)) || 10));
      const llm = createLlm({ fetchImpl: llmAnalytics.tracedFetch({ spanName: 'generate_cards' }) });
      const ctx = await tutorContext(userId, sourceDeckId);
      const systemPrompt = [
        'Du erstellst Karteikarten fuer einen Lern-Deck.',
        'Antworte AUSSCHLIESSLICH mit einem JSON-Array oder Objekt {"cards":[...]}.',
        'Jede Karte: {"front": "Fragewort", "back": "Antwort"}.',
      ].join(' ');
      const userPrompt = [
        'Thema: ' + prompt,
        'Anzahl: ' + count,
      ].join('\n') + '\n\nKontext:\n' + tutorContextText(ctx);
      const gen = await llm.ask([
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ], { temperature: 0.2, maxTokens: 3000 });
      const cards = parseCards(gen.content).slice(0, count);
      if (!cards || !cards.length) throw new Error('LLM hat keine Karten zurueckgegeben');
      if (deckId) {
        const added = await deps.addCards(deckId, cards);
        return { created: false, deckId: String(deckId), added: added.length, cards: added };
      }
      const deck = await deps.createDeck({ title: 'KI-Karten: ' + String(prompt || 'Unbenannt').slice(0, 40), cards });
      return { created: true, deckId: deck.id, added: deck.cards.length, cards: deck.cards };
    },
  };
  return deps;
}

module.exports = createMcpDeps;
