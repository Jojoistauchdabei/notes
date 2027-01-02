/* Federwerk Liveshare – gemeinsam auf einer Seite schreiben.
 *
 * Freigaben und Events (Strokes, Texte, Cursor, Presence, Sync) liegen auf dem
 * Federwerk-Server (server/shares.js), der Session und Schreibrechte prüft.
 * Ein SSE-Kanal meldet Neues, das Polling (POLL_MS) ist der Rückfallweg.
 *
 * Merge: Last-Writer-Wins pro Stroke/Text-ID, kein Full-Overwrite.
 * Remote-Cursor: DIV-Overlay (kein Canvas-Konflikt mit Laser/Hover).
 *
 * Reine Kernfunktionen sind DOM-frei und in Node testbar
 * (tests/liveshare.test.js). */
(function () {
  'use strict';

  const CODE_RE = /^s[a-z0-9]{11}$/;
  const KINDS = [
    'hello', 'heartbeat', 'bye',
    'stroke-add', 'stroke-del',
    'text-upsert', 'text-del',
    'cursor', 'sync-request', 'sync-state', 'sync-chunk',
  ];
  const SHARE_TABLE = 'shares';
  const EVENT_TABLE = 'share_events';
  const PRESENCE_TIMEOUT_MS = 25000;
  const HEARTBEAT_MS = 10000;
  const CURSOR_MIN_MS = 120;
  const SNAPSHOT_MAX_BYTES = 48000;
  const CHUNK_SIZE = 30000;
  const CHUNK_MAX = 8;
  const POLL_MS = 4000;
  const MAX_PAYLOAD_BYTES = 256 * 1024; // wie MAX_PAYLOAD in server/shares.js

  const PALETTE = [
    '#c0392b', '#8e44ad', '#2471a3', '#16a085',
    '#af601a', '#2e86c1', '#ca6f1e', '#7d3c98',
  ];

  function nowMs() { return Date.now(); }
  // Kryptografisch sicherer Zufall ist Pflicht für Share-Codes: ohne
  // crypto.getRandomValues lieber hart abbrechen als vorhersagbare
  // Math.random()-Codes zu erzeugen (stilles Fallback = erratbar).
  function secureRandom(n) {
    const c = (typeof crypto !== 'undefined' && crypto.getRandomValues) ? crypto : null;
    if (!c) throw new Error('Kein sicherer Zufallsgenerator verfügbar (crypto.getRandomValues fehlt)');
    const buf = new Uint8Array(n);
    c.getRandomValues(buf);
    return buf;
  }
  function uid(n) {
    const abc = 'abcdefghijklmnopqrstuvwxyz0123456789';
    const buf = secureRandom(n || 11);
    let out = '';
    for (let i = 0; i < buf.length; i++) out += abc[buf[i] % 36];
    return out;
  }

  /* ---------- Share-Code & Link (rein) ---------- */

  function makeShareCode() { return 's' + uid(11); }
  function isValidShareCode(code) {
    return typeof code === 'string' && CODE_RE.test(code.trim());
  }
  function normalizeCode(code) {
    const s = String(code == null ? '' : code).trim();
    return isValidShareCode(s) ? s : null;
  }
  function encodeShareLink(origin, pathname, code) {
    const c = normalizeCode(code);
    if (!c) throw new Error('ungültiger Share-Code');
    const o = String(origin || '').replace(/\/$/, '');
    const p = String(pathname || '/');
    return o + p + '#share=' + c;
  }
  // Findet den Code in Location-Hash, Query (?share=) oder rohem Text.
  function parseShareCode(input) {
    if (input == null) return null;
    const s = String(input);
    const m = s.match(/s[a-z0-9]{11}/);
    return m && isValidShareCode(m[0]) ? m[0] : null;
  }
  function parseGuestInvitation(input) {
    const m = /(?:^|#)guest=([A-Za-z0-9_-]{43})$/.exec(String(input || '').trim());
    return m ? m[1] : null;
  }

  function parseShareCodeFromHash(hash) {
    if (!hash) return null;
    const s = String(hash).replace(/^#/, '');
    const q = s.match(/(?:^|[&#?])share=([^&#]*)/);
    if (q) {
      const c = normalizeCode(decodeURIComponent(q[1] || ''));
      if (c) return c;
    }
    return parseShareCode(s);
  }

  /* ---------- Ablauf & Rechte (rein) ---------- */

  function msToIso(ms) {
    try { return new Date(ms).toISOString(); } catch { return new Date(0).toISOString(); }
  }
  function isoToMs(iso) {
    const t = Date.parse(iso || '');
    return Number.isFinite(t) ? t : 0;
  }
  function expiryIso(ttlHours, baseMs) {
    if (ttlHours == null || !(ttlHours > 0)) return null; // nie
    return msToIso((baseMs == null ? nowMs() : +baseMs) + ttlHours * 3600 * 1000);
  }
  function isExpired(expiresAtIso, atMs) {
    if (!expiresAtIso) return false;
    const t = isoToMs(expiresAtIso);
    if (!t) return false;
    return (atMs == null ? nowMs() : +atMs) >= t;
  }
  function shareUsable(shareRow, atMs) {
    const r = shareRow || {};
    if (!r.shareId && !r.$id) return { ok: false, reason: 'unbekannt' };
    if (r.revoked) return { ok: false, reason: 'zurückgezogen' };
    if (isExpired(r.expiresAt, atMs)) return { ok: false, reason: 'abgelaufen' };
    return { ok: true, reason: '' };
  }
  function canWrite(mode, isOwner) {
    if (isOwner) return true;
    return mode === 'edit';
  }
  function normalizeMode(m) { return m === 'edit' ? 'edit' : 'read'; }

  /* ---------- Absender-Rechte (rein, Client-Enforcement) ---------- */

  // Mutationen, die den Seiteninhalt ändern (Gast darf sie nur im edit-Modus senden).
  const MUTATING_KINDS = [
    'stroke-add', 'stroke-del',
    'text-upsert', 'text-del',
    'sync-state', 'sync-chunk',
  ];
  // Nur der Owner verschickt Snapshots (Gäste fragen per sync-request an).
  const OWNER_ONLY_KINDS = ['sync-state', 'sync-chunk'];
  function isMutatingKind(kind) { return MUTATING_KINDS.indexOf(kind) >= 0; }
  // Darf DIESER Absender (senderIsOwner) diese Kind bei diesem Modus senden?
  // Rein clientseitig – die verbindliche Prüfung macht server/shares.js.
  function canSendKind(kind, senderIsOwner, mode) {
    if (KINDS.indexOf(kind) < 0) return false;
    if (!isMutatingKind(kind)) return true; // Presence/Cursor/Sync-Request: jeder Teilnehmer
    if (OWNER_ONLY_KINDS.indexOf(kind) >= 0) return !!senderIsOwner;
    return canWrite(normalizeMode(mode), !!senderIsOwner);
  }
  // Vollprüfung eines eingehenden/ausgehenden Events gegen die Share-Row:
  // Share nutzbar (nicht revoked/abgelaufen) + Absender darf diese Kind senden.
  function isEventAllowed(shareRow, senderIsOwner, kind, atMs) {
    const use = shareUsable(shareRow, atMs);
    if (!use.ok) return false;
    return canSendKind(kind, senderIsOwner, (shareRow || {}).mode);
  }

  function pickColor(userId) {
    const s = String(userId || '?');
    let h = 0;
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    return PALETTE[h % PALETTE.length];
  }
  function shortName(name, userId) {
    const n = String(name || '').trim();
    if (n) return n.slice(0, 24);
    return 'Gast-' + String(userId || '?').slice(-4);
  }

  /* ---------- Events (rein) ---------- */

  function buildEvent(input) {
    const i = input || {};
    const shareId = normalizeCode(i.shareId);
    if (!shareId) throw new Error('shareId ungültig');
    if (KINDS.indexOf(i.kind) < 0) throw new Error('kind ungültig: ' + i.kind);
    const ev = {
      shareId,
      userId: String(i.userId || ''),
      userName: String(i.userName || '').slice(0, 64),
      userColor: String(i.userColor || '').slice(0, 16),
      kind: i.kind,
      payload: typeof i.payload === 'string' ? i.payload : JSON.stringify(i.payload == null ? {} : i.payload),
      createdAt: i.createdAt || msToIso(nowMs()),
    };
    if (!ev.userId) throw new Error('userId fehlt');
    const size = new TextEncoder().encode(ev.payload).length;
    if (size > MAX_PAYLOAD_BYTES) throw new Error('Payload zu groß (' + size + ' Bytes)');
    return ev;
  }
  function validateEvent(ev) {
    if (!ev || typeof ev !== 'object') return false;
    if (!normalizeCode(ev.shareId)) return false;
    if (KINDS.indexOf(ev.kind) < 0) return false;
    if (!ev.userId || typeof ev.payload !== 'string') return false;
    return true;
  }
  function parsePayload(ev) {
    try { return JSON.parse(ev.payload || '{}'); }
    catch { return null; }
  }

  /* ---------- Strokes: IDs + LWW-Merge (rein) ---------- */

  function genStrokeId() {
    return 'st' + nowMs().toString(36) + uid(6);
  }
  // Vergibt fehlende IDs/in-place-Timestamps (ändert übergebene Strokes).
  function ensureStrokeIds(strokes, gen) {
    const g = typeof gen === 'function' ? gen : genStrokeId;
    let fixed = 0;
    for (const s of strokes || []) {
      if (!s || typeof s !== 'object') continue;
      if (typeof s.id !== 'string' || !s.id) { s.id = g(); fixed++; }
      if (!(s.updatedAt > 0)) s.updatedAt = nowMs();
    }
    return fixed;
  }
  // Ein Remote-Stroke: addieren oder per updatedAt ersetzen. Nie löschen.
  function mergeStroke(strokes, remote) {
    const list = Array.isArray(strokes) ? strokes : [];
    if (!remote || !remote.id) return { strokes: list, changed: false, applied: 'ignored' };
    const ix = list.findIndex(s => s && s.id === remote.id);
    if (ix < 0) {
      list.push(remote);
      return { strokes: list, changed: true, applied: 'added' };
    }
    const cur = list[ix];
    const rc = Number(remote.updatedAt) || 0, lc = Number(cur.updatedAt) || 0;
    if (rc > lc) {
      list[ix] = remote;
      return { strokes: list, changed: true, applied: 'replaced' };
    }
    return { strokes: list, changed: false, applied: 'stale' };
  }
  function applyStrokeDeletes(strokes, ids) {
    const list = Array.isArray(strokes) ? strokes : [];
    const gone = new Set(Array.isArray(ids) ? ids : []);
    if (!gone.size) return { strokes: list, removed: 0 };
    const before = list.length;
    const kept = list.filter(s => !(s && gone.has(s.id)));
    return { strokes: kept, removed: before - kept.length };
  }

  /* ---------- Texte: LWW (rein) ---------- */

  // Every inbound text (single edit or snapshot) is stored sanitized, not
  // just sanitized when the main editor happens to render it. Fail closed if
  // the sanitizer was not loaded or fails: markup becomes literal text.
  function safeLiveTextHtml(html) {
    const raw = typeof html === 'string' ? html.slice(0, 20000) : '';
    try {
      if (typeof GrimoireSanitize !== 'undefined' && GrimoireSanitize.sanitizeHtml) {
        return GrimoireSanitize.sanitizeHtml(raw);
      }
    } catch { /* literal text below */ }
    return raw.replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
  function mergeText(texts, remote) {
    const list = Array.isArray(texts) ? texts : [];
    if (!remote || !remote.id) return { texts: list, changed: false, applied: 'ignored' };
    remote = { ...remote, html: safeLiveTextHtml(remote.html) };
    const ix = list.findIndex(t => t && t.id === remote.id);
    if (ix < 0) {
      list.push(remote);
      return { texts: list, changed: true, applied: 'added' };
    }
    const rc = Number(remote.updatedAt) || 0, lc = Number(list[ix].updatedAt) || 0;
    if (rc >= lc) {
      list[ix] = remote;
      return { texts: list, changed: true, applied: 'replaced' };
    }
    return { texts: list, changed: false, applied: 'stale' };
  }
  function applyTextDeletes(texts, ids) {
    const list = Array.isArray(texts) ? texts : [];
    const gone = new Set(Array.isArray(ids) ? ids : []);
    if (!gone.size) return { texts: list, removed: 0 };
    const kept = list.filter(t => !(t && gone.has(t.id)));
    return { texts: kept, removed: list.length - kept.length };
  }

  /* ---------- Snapshot (rein) ---------- */

  // Snapshot behält alle Stil-Felder (fill/dash/alpha, fontSize/color/align),
  // damit Remote-Seiten identisch rendern – nur HTML wird längenbegrenzt.
  function stripStroke(s) {
    const c = Object.assign({}, s);
    if (!c.id) c.id = genStrokeId();
    if (!(c.updatedAt > 0)) c.updatedAt = nowMs();
    return c;
  }
  function stripText(t) {
    const c = Object.assign({}, t);
    if (typeof c.html === 'string') {
      c.html = safeLiveTextHtml(c.html).slice(0, 20000);
    }
    if (!(c.updatedAt > 0)) c.updatedAt = nowMs();
    return c;
  }
  function buildPageSnapshot(page) {
    const p = page || {};
    const strokes = (Array.isArray(p.strokes) ? p.strokes : []).map(stripStroke);
    const texts = (Array.isArray(p.texts) ? p.texts : []).map(stripText);
    return { pageId: p.id || null, strokes, texts, at: msToIso(nowMs()) };
  }
  function snapshotBytes(snap) {
    return new TextEncoder().encode(JSON.stringify(snap)).length;
  }
  function snapshotFits(snap, maxBytes) {
    return snapshotBytes(snap) <= (maxBytes == null ? SNAPSHOT_MAX_BYTES : maxBytes);
  }
  // Vereinigt Snapshot in die Seite (LWW pro ID, löscht nichts).
  function applyPageSnapshot(page, snap) {
    const p = page || {};
    if (!Array.isArray(p.strokes)) p.strokes = [];
    if (!Array.isArray(p.texts)) p.texts = [];
    const s = snap || {};
    for (const rs of s.strokes || []) mergeStroke(p.strokes, rs);
    for (const rt of s.texts || []) mergeText(p.texts, rt);
  }

  /* ---------- Chunking für große Sync-States (rein) ---------- */

  function chunkString(str, size) {
    const s = String(str == null ? '' : str);
    const n = Math.max(1, size || CHUNK_SIZE);
    const out = [];
    for (let i = 0; i < s.length; i += n) out.push(s.slice(i, i + n));
    return out;
  }
  function makeSyncChunks(shareId, user, snapshotJson, transferId) {
    const parts = chunkString(snapshotJson, CHUNK_SIZE);
    if (parts.length > CHUNK_MAX) throw new Error('Snapshot zu groß für Live-Sync (Bilder bitte entfernen)');
    const tid = transferId || ('tr' + nowMs().toString(36) + uid(4));
    return parts.map((chunk, i) => buildEvent({
      shareId, userId: user.userId, userName: user.userName,
      userColor: user.userColor, kind: 'sync-chunk',
      payload: { transferId: tid, index: i, total: parts.length, chunk },
    }));
  }
  // Sammelt sync-chunk-Events; gibt {complete, json} zurück.
  function collectSyncChunks(store, ev) {
    const p = parsePayload(ev);
    if (!p || !p.transferId || !(p.chunk != null)) return { complete: false, json: null };
    const key = String(p.transferId);
    const cur = store[key] || { total: p.total, parts: [] };
    cur.total = p.total;
    cur.parts[Number(p.index)] = String(p.chunk);
    store[key] = cur;
    const filled = cur.parts.filter(x => typeof x === 'string').length;
    if (filled >= cur.total && cur.total > 0) {
      const json = cur.parts.slice(0, cur.total).join('');
      delete store[key];
      return { complete: true, json };
    }
    return { complete: false, json: null };
  }

  /* ---------- Presence (rein) ---------- */

  // peers: {userId: {userId, userName, userColor, pageId, cursor, lastSeenMs, isOwner}}
  function presenceSee(peers, info, atMs) {
    const now = atMs == null ? nowMs() : +atMs;
    const p = peers || {};
    if (!info || !info.userId) return p;
    const prev = p[info.userId] || {};
    p[info.userId] = {
      userId: info.userId,
      userName: info.userName || prev.userName || 'Gast',
      userColor: info.userColor || prev.userColor || pickColor(info.userId),
      pageId: info.pageId !== undefined ? info.pageId : prev.pageId,
      cursor: info.cursor !== undefined ? info.cursor : prev.cursor,
      isOwner: !!info.isOwner || !!prev.isOwner,
      lastSeenMs: now,
    };
    return p;
  }
  function presencePrune(peers, atMs, timeoutMs) {
    const now = atMs == null ? nowMs() : +atMs;
    const t = timeoutMs == null ? PRESENCE_TIMEOUT_MS : timeoutMs;
    const out = {};
    for (const k of Object.keys(peers || {})) {
      const p = peers[k];
      if (p && (now - (p.lastSeenMs || 0)) <= t) out[k] = p;
    }
    return out;
  }
  function presenceList(peers) {
    return Object.keys(peers || {}).map(k => peers[k])
      .sort((a, b) => String(a.userName).localeCompare(String(b.userName, 'de')));
  }
  function shouldSendCursor(lastSentMs, atMs, minMs) {
    const m = minMs == null ? CURSOR_MIN_MS : minMs;
    return ((atMs == null ? nowMs() : +atMs) - (lastSentMs || 0)) >= m;
  }

  /* ---------- Freigabe-Zeile ---------- */

  function shareRowBody(input) {
    const i = input || {};
    return {
      shareId: normalizeCode(i.shareId),
      bookId: String(i.bookId || ''),
      ownerId: String(i.ownerId || ''),
      ownerName: String(i.ownerName || '').slice(0, 64),
      title: String(i.title || 'Geteilte Seite').slice(0, 160),
      mode: normalizeMode(i.mode),
      pageId: i.pageId == null ? null : String(i.pageId),
      expiresAt: i.expiresAt || null,
      revoked: !!i.revoked,
      snapshot: typeof i.snapshot === 'string' ? i.snapshot : JSON.stringify(i.snapshot == null ? {} : i.snapshot),
      createdAt: i.createdAt || msToIso(nowMs()),
      updatedAt: i.updatedAt || msToIso(nowMs()),
    };
  }
  function eventRowBody(input) {
    const ev = buildEvent(input);
    return { row: {
      shareId: ev.shareId,
      userId: ev.userId,
      userName: ev.userName,
      userColor: ev.userColor,
      kind: ev.kind,
      payload: ev.payload,
      createdAt: ev.createdAt,
    } };
  }

  const Live = {
    // Konstanten + Reines
    KINDS,
    SHARE_TABLE, EVENT_TABLE,
    PRESENCE_TIMEOUT_MS, CURSOR_MIN_MS,
    CHUNK_SIZE, CHUNK_MAX,
    makeShareCode, isValidShareCode, normalizeCode,
    encodeShareLink, parseShareCode, parseShareCodeFromHash, parseGuestInvitation,
    msToIso, isoToMs, expiryIso, isExpired, shareUsable,
    canWrite, normalizeMode, pickColor, shortName,
    uid, MUTATING_KINDS, OWNER_ONLY_KINDS, canSendKind, isEventAllowed,
    buildEvent, validateEvent, parsePayload,
    genStrokeId, ensureStrokeIds, mergeStroke, applyStrokeDeletes,
    mergeText, applyTextDeletes,
    buildPageSnapshot, snapshotBytes, snapshotFits, applyPageSnapshot,
    makeSyncChunks, collectSyncChunks,
    presenceSee, presencePrune, presenceList, shouldSendCursor,
    shareRowBody, eventRowBody,
  };

  /* ---------- Browser-Transport + Session (nur Browser) ---------- */

  const isBrowser = (typeof window !== 'undefined' && typeof document !== 'undefined');

  if (isBrowser) {
    const S = {
      share: null,       // Share-Row (remote)
      guestToken: null, // scoped session, memory only
      guestInvitation: null, // owner copy link, memory only
      isOwner: false,
      joined: false,
      peers: {},
      me: null,          // {userId, userName, userColor}
      wsOk: false,
      pollTimer: 0, hbTimer: 0,
      lastCursorSent: 0,
      // Poll-Cursor: die seq des Ereignisstroms. Sie ist streng monoton, ein
      // Zeitstempel waere bei gleicher Millisekunde nicht eindeutig.
      lastEventAt: null,
      seenEventSeqs: new Set(),
      chunkStore: {},
      statusEl: null,
    };

    function filesApi() {
      if (window.FederwerkFiles) return window.FederwerkFiles;
      throw new Error('FederwerkFiles fehlt (js/appwrite-files.js einbinden)');
    }
    function api() {
      if (window.FederwerkApi) return window.FederwerkApi;
      throw new Error('FederwerkApi fehlt (js/api.js einbinden)');
    }
    async function currentUser() {
      const me = await filesApi().session();
      if (!me) throw new Error('Bitte zuerst in ⚙ einloggen (Liveshare braucht einen Account).');
      const name = me.name || me.email || me.id;
      return { userId: me.id, userName: shortName(name, me.id), userColor: pickColor(me.id) };
    }

    /* ----- Share-Rows ----- */

    // Den Freigabe-Code vergibt der Server.
    async function createShareRow(body) {
      const share = await api().shareCreate({
        bookId: body.bookId,
        title: body.title,
        mode: body.mode,
        pageId: body.pageId,
        expiresAt: body.expiresAt ? Date.parse(body.expiresAt) || body.expiresAt : null,
        snapshot: body.snapshot,
        ownerName: body.ownerName,
      });
      return { ...body, $id: share.shareId, shareId: share.shareId };
    }
    async function deleteShareRow(code) {
      try { await api().shareRevoke(code); }
      catch (e) { if (!(e && e.status === 404)) throw e; }
    }

    /* Server-Feldnamen -> Zeilenform, die die Liveshare-Logik erwartet.
       Bewusst zentral: hier steht die komplette Abbildung, nicht in den
       einzelnen Zugriffen. */
    function shareToRow(s) {
      if (!s) return null;
      return {
        $id: s.shareId,
        shareId: s.shareId,
        bookId: s.bookId,
        ownerId: s.ownerId,
        ownerName: s.ownerName || '',
        title: s.title || '',
        mode: s.mode,
        pageId: s.pageId || null,
        expiresAt: s.expiresAt ? new Date(s.expiresAt).toISOString() : null,
        revoked: !!s.revoked,
        // Der Snapshot wird hier geparst - ensureLiveBook() greift auf
        // snap.strokes und snap.truncated zu, erwartet also ein Objekt.
        // Das Event-payload dagegen bleibt ein String: validateEvent()
        // prueft genau darauf, und routeEvent() parst es selbst. Zwei
        // verschiedene Regeln an einer Stelle - daher beide hier ausdruecklich.
        snapshot: (() => {
          if (s.snapshot == null) return null;
          if (typeof s.snapshot === 'object') return s.snapshot;
          try { return JSON.parse(s.snapshot); } catch { return null; }
        })(),
        createdAt: new Date(s.createdAt).toISOString(),
        updatedAt: new Date(s.updatedAt).toISOString(),
      };
    }

    /* ----- Events ----- */
    // Ob die Freigabe existiert und noch gilt, prueft der Server bei jedem Event.
    async function postEvent(ev) {
      const payload = {
        kind: ev.kind,
        payload: ev.payload,
        userName: ev.userName,
        userColor: ev.userColor,
      };
      return S.guestToken ? api().guestAppend(S.guestToken, payload)
        : api().shareAppend(ev.shareId || S.share && S.share.shareId, payload);
    }
    async function listEvents(code, sinceSeq) {
      const j = S.guestToken ? await api().guestEvents(S.guestToken, sinceSeq, 200)
        : await api().shareEvents(code, sinceSeq, 200);
      if (S.guestToken && j.share && S.share && S.share.shareId === j.share.shareId) {
        S.share.mode = j.share.mode;
      }
      return (j.items || []).map((e) => ({
        $id: String(e.seq),
        seq: e.seq,
        shareId: e.shareId,
        userId: e.userId,
        senderClient: e.senderClient || '',
        userName: e.userName,
        userColor: e.userColor,
        kind: e.kind,
        payload: e.payload, // bleibt JSON-Text, validateEvent() verlangt das
        createdAt: new Date(e.createdAt).toISOString(),
      }));
    }

    /* ----- Lokales Buch/Seite finden ----- */

    function appGlobals() {
      const g = (typeof window !== 'undefined') ? window : {};
      return {
        state: g.state || null,
        openBook: (typeof g.openBook === 'function') ? g.openBook : null,
        currentPage: (typeof g.currentPage === 'function') ? g.currentPage : null,
renderAll: (typeof g.renderAll === 'function') ? g.renderAll : null,
    renderCanvas: (typeof g.renderCanvas === 'function') ? g.renderCanvas : null,
    // Fremde Tinte aendert die Thumbnails, ohne den Seitenstempel zu beruehren.
    invalidateRail: (typeof g.invalidateRail === 'function') ? g.invalidateRail : null,
        persistSoon: (typeof g.persistSoon === 'function') ? g.persistSoon : null,
        openBookInPane: (typeof g.openBookInPane === 'function') ? g.openBookInPane : null,
      };
    }
    function liveBook() {
      const { state } = appGlobals();
      if (!state || !S.share) return null;
      const id = 'live-' + S.share.shareId;
      return (state.books || []).find(b => b && b.id === id) || null;
    }
    function livePage() {
      const b = liveBook();
      if (!b) return null;
      const pid = S.share.pageId;
      if (pid) {
        const p = (b.pages || []).find(p => p && p.id === pid);
        if (p) return p;
      }
      return (b.pages || [])[0] || null;
    }
    // Zielseite für Remote-Events: Owner schreibt ins Original, Gast ins Live-Buch.
    // Owner ohne Original (Zweitgerät ohne Cloud-Sync) nutzt die Live-Kopie.
    function targetPage() {
      const A = appGlobals();
      if (S.isOwner) {
        try {
          const b = (A.state.books || []).find(x => x && x.id === S.share.bookId);
          if (b) {
            const p = S.share.pageId ? (b.pages || []).find(p => p && p.id === S.share.pageId) : b.pages[0];
            if (p) return p;
          }
        } catch { /* Fallback Live-Kopie */ }
        return livePage();
      }
      return livePage();
    }
    function touchAndRender() {
      try {
        const A = appGlobals();
        const b = (S.isOwner
          ? (A.state.books || []).find(x => x && x.id === S.share.bookId)
          : null) || liveBook();
        if (b) b.updatedAt = Date.now();
        if (A.invalidateRail) A.invalidateRail();
        if (A.persistSoon) A.persistSoon();
        // Die betroffene Seite gezielt neu zeichnen: im Continuous-Scroll-Modus
        // kann eine fremde Aenderung auf einer sichtbaren Nachbarseite landen,
        // nicht auf der gerade aktiven. repaintPage trifft beide Faelle; der
        // Rueckfall auf renderCanvas/renderAll bleibt fuer aeltere Stände.
        if (A.repaintPage && currentPageId && currentPageId()) A.repaintPage(currentPageId(), S.share && S.share.bookId);
        else if (A.renderCanvas) A.renderCanvas();
        else if (A.renderAll) A.renderAll();
      } catch { /* ignore */ }
    }

    /* ----- Event-Verarbeitung ----- */

    function myId() { return S.me && S.me.userId; }
    function handleRemoteRow(row, fromPoll = false) {
      try {
        const ev = {
          shareId: row.shareId, userId: row.userId, userName: row.userName,
          userColor: row.userColor, kind: row.kind, payload: row.payload,
          createdAt: row.createdAt || row.$createdAt || null,
        };
        if (ev.shareId !== (S.share && (S.share.shareId || S.share.$id))) return;
        // Der Cursor rueckt auch bei eigenen und ungueltigen Events vor. Sonst
        // liefert jeder Poll dieselben 200 Zeilen und Spaeteres kommt nie an.
        const seq = Number(row.seq || 0);
        if (seq) {
          // Nur der geordnete, dauerhafte Poll verschiebt den Resume-Cursor.
          // Ein spaet eintreffendes SSE-Event darf keine frueheren Zeilen
          // ueberspringen, die beim Reconnect noch per Poll nachzuholen sind.
          if (fromPoll && (!S.lastEventAt || seq > S.lastEventAt)) S.lastEventAt = seq;
          if (S.seenEventSeqs.has(seq)) return;
          S.seenEventSeqs.add(seq);
          if (S.seenEventSeqs.size > 2048) S.seenEventSeqs.delete(S.seenEventSeqs.values().next().value);
        }
        const clientId = api().clientId;
        if (!validateEvent(ev) || (ev.userId === myId() && (!row.senderClient || row.senderClient === clientId))) return;
        routeEvent(ev);
      } catch { /* ignoriere defekte Rows */ }
    }
    function routeEvent(ev) {
      const payload = parsePayload(ev) || {};
      // Presence immer aktualisieren
      S.peers = presenceSee(S.peers, {
        userId: ev.userId, userName: ev.userName, userColor: ev.userColor,
        pageId: payload.pageId, cursor: ev.kind === 'cursor' ? payload : undefined,
        isOwner: !!(S.share && ev.userId === S.share.ownerId),
      });
      renderLiveBar();
      renderCursors();
      if (!S.joined) return;
      const page = targetPage();
      // Zusaetzlich zur Pruefung in server/shares.js: Mutationen von Absendern
      // ohne Schreibrecht werden auch hier verworfen.
      const senderOwner = !!(S.share && ev.userId === S.share.ownerId);
      if (isMutatingKind(ev.kind) && !isEventAllowed(S.share, senderOwner, ev.kind, nowMs())) return;
      switch (ev.kind) {
        case 'hello':
        case 'heartbeat':
          if (S.isOwner && (payload.wantSync || ev.kind === 'hello')) sendSnapshot();
          break;
        case 'bye':
          delete S.peers[ev.userId];
          renderLiveBar(); renderCursors();
          break;
        case 'stroke-add':
          if (payload.stroke && page) {
            const r = mergeStroke(page.strokes, payload.stroke);
            if (r.changed) touchAndRender();
          }
          break;
        case 'stroke-del':
          if (page && payload.ids) {
            const r = applyStrokeDeletes(page.strokes, payload.ids);
            if (r.removed) { page.strokes = r.strokes; touchAndRender(); }
          }
          break;
        case 'text-upsert':
          if (payload.text && page) {
            const r = mergeText(page.texts, payload.text);
            if (r.changed) touchAndRender();
          }
          break;
        case 'text-del':
          if (page && payload.ids) {
            const r = applyTextDeletes(page.texts, payload.ids);
            if (r.removed) { page.texts = r.texts; touchAndRender(); }
          }
          break;
        case 'sync-request':
          if (S.isOwner) sendSnapshot();
          break;
        case 'sync-state': {
          if (S.isOwner) break;
          const snap = payload.snapshot;
          if (snap && page) {
            applyPageSnapshot(page, snap);
            touchAndRender();
          }
          break;
        }
        case 'sync-chunk': {
          if (S.isOwner) break;
          const r = collectSyncChunks(S.chunkStore, ev);
          if (r.complete && r.json && page) {
            try {
              const snap = JSON.parse(r.json);
              applyPageSnapshot(page, snap);
              touchAndRender();
            } catch { /* defekter Transfer */ }
          }
          break;
        }
      }
    }

    /* ----- Senden ----- */

    async function send(kind, payload) {
      if (!S.share || !S.me) return;
      // Eigene Sendeberechtigung (Gast im read-Modus sendet keine Mutationen).
      // Schützt die UI-Pfade; direkte postEvent-Aufrufe begrenzt nur der Server.
      if (!canSendKind(kind, S.isOwner, (S.share && S.share.mode) || 'read')) return;
      const ev = buildEvent({
        shareId: S.share.shareId || S.share.$id,
        userId: S.me.userId, userName: S.me.userName, userColor: S.me.userColor,
        kind, payload: Object.assign({ pageId: S.share.pageId, isOwner: S.isOwner }, payload || {}),
      });
      await postEvent(ev).catch((err) => {
        // Nicht verschlucken: Sonst zeigt die Leiste "Live", waehrend nichts ankommt.
        if (typeof console !== 'undefined') console.warn('[liveshare] send(' + kind + ') fehlgeschlagen:', err);
      });
    }
    function currentPageId() {
      try {
        const A = appGlobals();
        if (A.currentPage) { const p = A.currentPage(); return (p && p.id) || null; }
      } catch { /* ignore */ }
      return (S.share && S.share.pageId) || null;
    }
    async function sendSnapshot() {
      // Full-Snapshot an alle (Events sind Broadcast, kein DM). Nur aus dem
      // Original: eine Live-Kopie koennte geloeschte Striche zurueckbringen.
      try {
        const b = (appGlobals().state.books || []).find(x => x && x.id === S.share.bookId);
        const page = b && (S.share.pageId ? (b.pages || []).find(p => p && p.id === S.share.pageId) : b.pages[0]);
        if (!page) return;
        const snap = buildPageSnapshot(page);
        if (snapshotFits(snap)) {
          await send('sync-state', { snapshot: snap });
          return;
        }
        for (const c of makeSyncChunks(S.share.shareId || S.share.$id, S.me, JSON.stringify(snap))) await postEvent(c);
      } catch (e) {
        console.warn('[liveshare] Snapshot fehlgeschlagen:', e);
        const msg = el('liveMsg');
        if (msg) msg.textContent = 'Seite konnte nicht übertragen werden: ' + (e && e.message ? e.message : e);
      }
    }

    /* ----- Realtime + Polling ----- */
    //
    // Share-Events kommen direkt ueber den autorisierten SSE-Kanal; Polling
    // laeuft als Rueckfall und holt nach Verbindungsabbruechen verpasste Zeilen.
    function startRealtime() {
      stopRealtime();
      try {
        if (S.guestToken) return; // authenticated polling only, no guest SSE
        const code = S.share && (S.share.shareId || S.share.$id);
        if (!code) return; // noch keine Freigabe - nichts zu abonnieren
        const handle = api().subscribe([EVENT_TABLE, SHARE_TABLE], code, (change) => {
          if (change && change.shareEvent) handleRemoteRow(change.shareEvent);
          else pollOnce();
        });
        S.es = handle.es;
        S.wsOk = handle.es.readyState === 1;
        const pollStatus = setInterval(() => {
          const ok = S.es && S.es.readyState === 1;
          if (ok === S.wsOk) return;
          S.wsOk = ok;
          updateStatus();
        }, 2000);
        S.esStatusTimer = pollStatus;
        updateStatus();
      } catch { /* nur Polling */ }
    }
    function stopRealtime() {
      clearInterval(S.esStatusTimer);
      S.esStatusTimer = 0;
      try { if (S.es) S.es.close(); } catch { /* ignore */ }
      S.es = null; S.wsOk = false;
    }
    async function pollOnce() {
      if (!S.share || !S.joined) return;
      try {
        const rows = await listEvents(S.share.shareId || S.share.$id, S.lastEventAt);
        for (const r of rows) handleRemoteRow(r, true);
      } catch (e) {
        if (S.guestToken && (e.status === 403 || e.status === 401 || e.status === 404)) {
          // No reconnect or stale writes after expiry/revocation. Previously
          // delivered page data is a temporary view, removed upon leaving.
          S.guestToken = null;
          stopLoops(); stopRealtime(); removeLiveBook();
          S.share = null; S.isOwner = false; S.joined = false;
          renderLiveBar(); renderCursors(); updateStatus();
          const msg = el('liveMsg');
          openDialog('join');
          if (msg) msg.textContent = 'Gastfreigabe beendet oder abgelaufen.';
        }
      }
    }
    function startLoops() {
      stopLoops(false);
      S.pollTimer = setInterval(pollOnce, POLL_MS);
      const beat = async () => {
        if (!S.share || !S.joined) return;
        S.peers = presencePrune(S.peers);
        renderLiveBar(); renderCursors();
        await send(S.joined ? 'heartbeat' : 'hello', { wantSync: !S.isOwner }).catch(() => null);
      };
      beat();
      S.hbTimer = setInterval(beat, HEARTBEAT_MS);
    }
    function stopLoops(resetLast) {
      clearInterval(S.pollTimer);
      clearInterval(S.hbTimer);
      S.pollTimer = 0; S.hbTimer = 0;
      if (resetLast !== false) S.lastEventAt = null;
      if (resetLast !== false) S.seenEventSeqs.clear();
    }

    /* ----- Live-Buch (Gast) ----- */

    function ensureLiveBook(shareRow, snapshot) {
      const A = appGlobals();
      if (!A.state) throw new Error('App-State fehlt');
      const id = 'live-' + (shareRow.shareId || shareRow.$id);
      let b = (A.state.books || []).find(x => x && x.id === id);
      if (!b) {
        b = {
          id, title: '🔴 ' + (shareRow.title || 'Live'),
          kind: 'notebook', paper: 'grid-a4', updatedAt: Date.now(),
          folderId: null, pages: [{ id: (shareRow.pageId || 'p1'), strokes: [], texts: [], images: [], bg: null }],
          _guestSession: !!S.guestToken,
        };
        A.state.books.unshift(b);
      }
      b.title = '🔴 ' + (shareRow.title || 'Live');
      if (S.guestToken) b._guestSession = true;
      const page = b.pages[0];
      if (shareRow.pageId) page.id = shareRow.pageId;
      if (snapshot && (snapshot.strokes || snapshot.texts)) {
        applyPageSnapshot(page, snapshot);
      }
      try { if (A.persistSoon) A.persistSoon(); } catch { /* ignore */ }
      return b;
    }
    function removeLiveBook() {
      try {
        const A = appGlobals();
        if (!A.state || !S.share) return;
        const id = 'live-' + (S.share.shareId || S.share.$id);
        const ix = (A.state.books || []).findIndex(x => x && x.id === id);
        if (ix >= 0) {
          // Gast-Kopie ist Wegwerf-Sicht: nicht in Cloud syncen, einfach entfernen.
          A.state.books.splice(ix, 1);
          if (A.invalidateRail) A.invalidateRail();
          if (A.persistSoon) A.persistSoon();
          if (A.renderAll) A.renderAll();
        }
      } catch { /* ignore */ }
    }

    /* ----- UI: Status, Bar, Cursor, Dialog ----- */

    function el(id) { return document.getElementById(id); }
    function esc(s) {
      return String(s == null ? '' : s).replace(/[&<>"']/g, c => (
        { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }
    function updateStatus() {
      const t = el('liveStatus');
      if (!t) return;
      if (!S.joined) { t.textContent = 'Liveshare: aus – über „🔴 Live“ starten.'; return; }
      const n = presenceList(S.peers).length + 1;
      t.textContent = '🔴 Live (' + n + ' online' + (S.wsOk ? ', realtime' : ', polling') + ')';
    }
    function renderLiveBar() {
      updateStatus();
      let bar = el('liveBar');
      if (!bar || !S.joined) { if (bar) bar.style.display = 'none'; return; }
      bar.style.display = 'flex';
      const peers = presenceList(S.peers);
      const dots = peers.map(p =>
        '<span class="live-avatar" title="' + esc(p.userName) + '" style="background:' + esc(p.userColor) + '">' +
        esc(String(p.userName || '?').slice(0, 1).toUpperCase()) + '</span>').join('');
      // Inhalt vergleichen, statt bei jedem Event neu aufzubauen: Cursor-Events
      // kommen je Peer bis zu alle 120 ms.
      const html =
        '<span class="live-dot"></span><span>Live · ' + (peers.length + 1) + '</span>' +
        '<span class="live-avatars">' + dots +
        '<span class="live-avatar live-me" title="' + esc(S.me ? S.me.userName : 'ich') + '">ich</span></span>' +
        '<button class="mini-button" onclick="window.FederwerkLive.copyLink()" title="Share-Link kopieren">🔗</button>' +
        '<button class="mini-button" onclick="window.FederwerkLive.leave()" title="Live verlassen">✕</button>';
      if (bar._html !== html) { bar.innerHTML = html; bar._html = html; }
    }
    function renderCursors() {
      try {
        const peers = presenceList(S.peers);
        for (const idx of [0, 1]) {
          const stage = document.getElementById(idx === 0 ? 'stage' : 'stageB');
          if (!stage) continue;
          let layer = stage.querySelector(':scope > .live-cursors');
          if (!layer) {
            layer = document.createElement('div');
            layer.className = 'live-cursors';
            layer.setAttribute('aria-hidden', 'true');
            stage.appendChild(layer);
          }
          const myPage = currentPageId();
          const html = peers
            .filter(p => p.cursor && p.cursor.nx != null && (!p.cursor.pageId || p.cursor.pageId === myPage))
            .map(p => {
              const nx = Math.max(0, Math.min(1, Number(p.cursor.nx) || 0)) * 100;
              const ny = Math.max(0, Math.min(1, Number(p.cursor.ny) || 0)) * 100;
              return '<div class="live-cursor" style="left:' + nx + '%;top:' + ny + '%">' +
                '<div class="live-cursor-dot" style="background:' + esc(p.userColor) + '"></div>' +
                '<div class="live-cursor-name" style="background:' + esc(p.userColor) + '">' + esc(p.userName) + '</div></div>';
            }).join('');
          if (layer._html !== html) { layer.innerHTML = html; layer._html = html; }
        }
      } catch { /* ignore */ }
    }
    function openDialog(mode) {
      const ov = el('liveOverlay');
      if (!ov) return;
      ov.classList.add('active');
      const tabH = el('liveTabHost'), tabJ = el('liveTabJoin');
      const pH = el('liveHostPane'), pJ = el('liveJoinPane');
      const host = mode !== 'join';
      if (tabH) tabH.classList.toggle('picked', host);
      if (tabJ) tabJ.classList.toggle('picked', !host);
      if (pH) pH.style.display = host ? '' : 'none';
      if (pJ) pJ.style.display = host ? 'none' : '';
      if (host) fillHostPane(); else fillJoinPane('');
      updateStatus();
    }
    function closeDialog() {
      const ov = el('liveOverlay');
      if (ov) ov.classList.remove('active');
    }
    function linkForShare() {
      if (!S.share) return '';
      return S.guestInvitation ? location.origin + location.pathname + '#guest=' + S.guestInvitation
        : encodeShareLink(location.origin, location.pathname, S.share.shareId || S.share.$id);
    }
    async function refreshGuestShares() {
      const area = el('liveGuestShares');
      if (!area) return;
      try {
        const rows = await api().guestShareList();
        area.replaceChildren();
        const active = rows.filter(r => !r.revoked && r.expiresAt > Date.now());
        if (!active.length) return;
        const heading = document.createElement('div');
        heading.textContent = 'Aktive Gastlinks (auch nach Neuladen widerrufbar):';
        area.append(heading);
        for (const row of active) {
          const line = document.createElement('div');
          const button = document.createElement('button');
          button.type = 'button'; button.className = 'mini-button';
          button.textContent = 'Widerrufen';
          line.append(document.createTextNode((row.title || 'Notizbuch') + ' · ' +
            (row.mode === 'edit' ? 'Bearbeiten' : 'Lesen') + ' · ' +
            new Date(row.expiresAt).toLocaleString('de-DE') + ' '), button);
          button.addEventListener('click', async () => {
            try {
              await api().shareRevoke(row.shareId);
              if (S.share?.shareId === row.shareId && S.isOwner) await leave(true);
              await refreshGuestShares();
            } catch (e) { const msg = el('liveMsg'); if (msg) msg.textContent = 'Fehler: ' + e.message; }
          });
          area.append(line);
        }
      } catch { area.replaceChildren(); }
    }
    function fillHostPane() {
      try {
        const pane = el('liveHostPane');
        if (pane && !el('liveAllowGuest')) {
          const label = document.createElement('label');
          label.className = 'live-guest-option';
          const checkbox = document.createElement('input');
          checkbox.type = 'checkbox'; checkbox.id = 'liveAllowGuest';
          label.append(checkbox, document.createTextNode(' Gäste ohne Konto zulassen (maximal 7 Tage)'));
          const linkRow = el('liveLink')?.parentElement;
          if (linkRow) pane.insertBefore(label, linkRow);
          else pane.append(label);
          const management = document.createElement('div');
          management.id = 'liveGuestShares'; management.className = 'live-hint';
          pane.append(management);
        }

        refreshGuestShares();
        const A = appGlobals();
        const sel = el('liveBookSel');
        if (sel && A.state) {
          const books = (A.state.books || []).filter(b => b && !String(b.id || '').startsWith('live-'));
          sel.innerHTML = books.map(b =>
            '<option value="' + esc(b.id) + '">' + esc(b.title || 'Unbenannt') + '</option>').join('');
          const cur = A.openBook ? A.openBook() : null;
          if (cur) sel.value = cur.id;
        }
        const link = el('liveLink');
        if (link) link.value = linkForShare();
        const meta = el('liveHostMeta');
        if (meta) {
          meta.textContent = S.share
            ? ('Aktiv: ' + (S.share.mode === 'edit' ? '✎ Edit' : '👁 Lesen') +
              (S.share.expiresAt ? ' · läuft ab ' + new Date(S.share.expiresAt).toLocaleString('de-DE') : ' · ohne Ablauf'))
            : 'Noch keine aktive Freigabe auf diesem Gerät.';
        }
      } catch { /* ignore */ }
    }
    function fillJoinPane(code) {
      const inp = el('liveCode');
      if (inp && code !== undefined) inp.value = code || '';
    }

    /* ----- Öffentliche Aktionen ----- */

    async function host() {
      const msg = el('liveMsg');
      const say = t => { if (msg) msg.textContent = t; };
      try {
        const A = appGlobals();
        S.me = await currentUser();
        const bookId = (el('liveBookSel') || {}).value || (A.openBook ? (A.openBook() || {}).id : null);
        if (!bookId) throw new Error('Kein Buch gewählt.');
        const book = (A.state.books || []).find(b => b && b.id === bookId);
        if (!book || book.office || book.kind === 'flashcards') throw new Error('Bitte ein Notizbuch wählen.');
        const anonymous = !!el('liveAllowGuest')?.checked;
        if (S.joined) throw new Error('Bitte zuerst die aktuelle Live-Sitzung verlassen oder freigeben.');

        const mode = normalizeMode((el('liveMode') || {}).value);
        const ttl = parseFloat((el('liveExpiry') || {}).value);
        if (anonymous && (!Number.isFinite(ttl) || ttl <= 0 || ttl > 168)) throw new Error('Gastfreigaben benötigen eine Ablaufzeit bis 7 Tage.');
        const page = (A.currentPage && A.openBook && A.openBook() && A.openBook().id === bookId)
          ? A.currentPage()
          : (book.pages || [])[0];
        if (!page) throw new Error('Seite fehlt.');
        ensureStrokeIds(page.strokes || []);
        const snap = buildPageSnapshot(page);
        const body = shareRowBody({
          bookId: book.id, ownerId: S.me.userId,
          ownerName: S.me.userName, title: book.title || 'Geteilte Seite',
          mode, pageId: page.id, expiresAt: expiryIso(Number.isFinite(ttl) ? ttl : null),
          revoked: false, snapshot: snapshotFits(snap) ? snap : { pageId: page.id, strokes: [], texts: [], at: snap.at, truncated: true },
          createdAt: msToIso(nowMs()), updatedAt: msToIso(nowMs()),
        });
        say('Erstelle Freigabe …');
        let row;
        S.guestToken = null; S.guestInvitation = null;
        if (anonymous) {
          const result = await api().guestShareCreate({ bookId: body.bookId, pageId: body.pageId,
            title: body.title, ownerName: body.ownerName, mode: body.mode,
            expiresAt: Date.parse(body.expiresAt), snapshot: body.snapshot });
          row = { ...body, $id: result.share.shareId, shareId: result.share.shareId };
          S.guestInvitation = result.invitationToken;
        } else row = await createShareRow(body);
        S.share = row;
        S.isOwner = true;
        S.joined = true;
        globalThis.posthog?.capture('share_link_created', { share_type: 'live_notebook', mode, allows_guests: anonymous });
        S.peers = {};
        S.chunkStore = {};
        S.lastEventAt = null;
        startRealtime(); startLoops();
        const link = linkForShare();
        const linkEl = el('liveLink');
        if (linkEl) linkEl.value = link;
        try { await navigator.clipboard.writeText(link); say('Link kopiert – teile ihn mit deinen Leuten.'); }
        catch { say('Freigabe aktiv – Link kopieren und teilen.'); }
        fillHostPane(); renderLiveBar();
        if (!snapshotFits(snap)) {
          // Großer Snapshot folgt per Chunk-Events für bereits Wartende.
          sendSnapshot();
        }
      } catch (e) {
        say('Fehler: ' + (e && e.message ? e.message : e));
        if (e && e.status === 404) {
          say('Freigabe nicht gefunden – evtl. widerrufen oder abgelaufen.');
        }
      }
    }
    async function join(codeIn) {
      const msg = el('liveMsg');
      const say = t => { if (msg) msg.textContent = t; };
      try {
        if (S.joined) throw new Error('Bitte zuerst die aktuelle Live-Sitzung verlassen.');
        const input = codeIn != null ? codeIn : ((el('liveCode') || {}).value || '');
        const invitation = parseGuestInvitation(input);
        let code, row;
        if (invitation) {
          const result = await api().guestJoin(invitation);
          if (result.kind !== 'notebook') throw new Error('Das ist ein HTML-Gastlink. Bitte den vollständigen Link öffnen.');
          S.guestToken = result.token;
          const g = result.guest;
          S.me = { userId: g.id, userName: g.name, userColor: pickColor(g.id) };
          row = shareToRow(result.share); code = row.shareId;
          if (el('liveCode')) el('liveCode').value = '';
        } else {
          code = normalizeCode(input) || parseShareCode(input);
          if (!code) throw new Error('Bitte einen gültigen Share-Code einfügen (z. B. aus dem Link).');
          S.guestToken = null; S.me = await currentUser();
          row = shareToRow(await api().shareGet(code));
        }
        say('Trete bei …');
        const share = Object.assign({}, row, { shareId: code });
        const use = shareUsable(share, nowMs());
        if (!use.ok) throw new Error('Freigabe nicht nutzbar: ' + use.reason + '.');
        const snap = share.snapshot;
        S.share = share;
        S.isOwner = share.ownerId === S.me.userId;
        S.joined = true;
        S.peers = {};
        S.chunkStore = {};
        S.lastEventAt = null;
        if (!S.isOwner) {
          const b = ensureLiveBook(share, snap && !snap.truncated ? snap : null);
          try {
            const A = appGlobals();
            if (A.openBookInPane) A.openBookInPane(b.id, 0);
            else if (A.renderAll) A.renderAll();
          } catch { /* ignore */ }
          if (!snap || snap.truncated) {
            // Vollbild beim Owner anfordern (Antwort kommt per Event).
            setTimeout(() => send('sync-request', { wantSync: true }).catch(() => null), 800);
          }
        } else {
          // Owner (z. B. Zweitgerät): Original suchen, sonst Live-Kopie wie Gast.
          try {
            const A = appGlobals();
            const orig = A.state && (A.state.books || []).find(x => x && x.id === share.bookId);
            if (!orig) {
              const b = ensureLiveBook(share, snap && !snap.truncated ? snap : null);
              if (A.openBookInPane) A.openBookInPane(b.id, 0);
              else if (A.renderAll) A.renderAll();
            }
          } catch { /* Wunschzustand, kein Muss */ }
        }
        startRealtime(); startLoops();
        globalThis.posthog?.capture('share_joined', { mode: normalizeMode(share.mode), via_guest_invitation: !!invitation, is_owner: S.isOwner });
        say(S.isOwner ? 'Eigene Freigabe geöffnet.' : 'Beigetreten – Live-Seite ist da. ' + (normalizeMode(share.mode) === 'edit' ? 'Du darfst mitschreiben.' : 'Lesemodus: zuschauen.'));
        closeDialogSoon();
        renderLiveBar();
      } catch (e) {
        say('Fehler: ' + (e && e.message ? e.message : e));
      }
    }
    let closeT = 0;
    function closeDialogSoon() {
      clearTimeout(closeT);
      closeT = setTimeout(closeDialog, 900);
    }
    async function leave(removeGuestBook) {
      await send('bye', {}).catch(() => null);
      stopLoops(); stopRealtime();
      // Live-Kopie (live-<code>) ist reine Wegwerf-Sicht: auf jedem Gerät
      // entfernen – auf dem Owner-Hauptgerät existiert sie eh nicht (No-op).
      if (removeGuestBook !== false) removeLiveBook();
      S.share = null; S.guestToken = null; S.guestInvitation = null; S.isOwner = false; S.joined = false;
      S.peers = {}; S.chunkStore = {};
      renderLiveBar(); renderCursors(); updateStatus();
      fillHostPane();
    }
    async function revoke() {
      if (!S.share || !S.isOwner) return;
      const msg = el('liveMsg');
      try {
        const code = S.share.shareId || S.share.$id;
        await deleteShareRow(code);
        S.share.revoked = true;
        if (msg) msg.textContent = 'Freigabe zurückgezogen.';
        await leave(true).catch(() => null);
        refreshGuestShares();
      } catch (e) { if (msg) msg.textContent = 'Fehler: ' + e.message; }
    }
    async function setMode(mode) {
      if (!S.share || !S.isOwner) return;
      const msg = el('liveMsg');
      try {
        const m = normalizeMode(mode != null ? mode : ((el('liveMode') || {}).value || 'read'));
        const code = S.share.shareId || S.share.$id;
        await api().sharePatch(code, { mode: m });
        S.share.mode = m;
        if (msg) msg.textContent = 'Modus: ' + (m === 'edit' ? '✎ Edit' : '👁 Lesen') + '.';
        fillHostPane();
      } catch (e) { if (msg) msg.textContent = 'Fehler: ' + e.message; }
    }
    async function copyLink() {
      try {
        if (!S.share) return;
        const link = linkForShare();
        await navigator.clipboard.writeText(link);
        const msg = el('liveMsg');
        if (msg) msg.textContent = 'Link kopiert.';
      } catch { /* ignore */ }
    }

    /* ----- Lokale Hooks (ruft app.js auf) ----- */

    function onSharedPage() {
      if (!S.share) return false;
      const A = appGlobals();
      const book = A.openBook && A.openBook();
      const page = A.currentPage && A.currentPage();
      const expectedBook = S.isOwner && book?.id === S.share.bookId ? S.share.bookId : 'live-' + S.share.shareId;
      return !!(book?.id === expectedBook && page?.id === S.share.pageId);
    }
    function emitLocalStroke(stroke) {
      if (!S.joined || !stroke || !onSharedPage()) return;
      send('stroke-add', { stroke }).catch(() => null);
    }
    function emitLocalStrokeDeletes(ids) {
      if (!S.joined || !ids || !ids.length || !onSharedPage()) return;
      send('stroke-del', { ids }).catch(() => null);
    }
    function emitLocalText(text) {
      if (!S.joined || !text || !onSharedPage()) return;
      send('text-upsert', { text }).catch(() => null);
    }
    function isReadonlyGuest() {
      return S.joined && !S.isOwner && onSharedPage() && normalizeMode((S.share && S.share.mode) || 'read') === 'read';
    }
    function activeShare() { return S.joined ? S.share : null; }

    /* ----- Cursor-Sender (eigene Stage-Listener) ----- */

    /* Cursor senden. Gebunden wird an den Scroll-Container, nicht an #stage:
     * im Continuous-Scroll-Modus wandern die kanonischen IDs zwischen den
     * Buehnen, ein an #stage gebundener Listener haette nach dem naechsten
     * Seitenwechsel an einem Element ohne ID gehangen. Der Slot unter dem
     * Zeiger bestimmt Buehne UND Seiten-ID – sonst wuerde der Cursor auf einer
     * Nachbarseite fuer die falsche Seite gemeldet. */
    function bindCursorSenders() {
      try {
        for (const scId of ['stageScroll', 'stageScrollB']) {
          const sc = document.getElementById(scId);
          if (!sc || sc._liveBound) continue;
          sc._liveBound = true;
          sc.addEventListener('pointermove', (ev) => {
            try {
              if (!S.joined || !S.me || !onSharedPage()) return;
              const now = Date.now();
              if (!shouldSendCursor(S.lastCursorSent, now)) return;
              const slot = ev.target && ev.target.closest ? ev.target.closest('.page-slot') : null;
              if (!slot) return;
              const st = slot.querySelector('.stage');
              if (!st) return;
              const r = st.getBoundingClientRect();
              if (!r.width || !r.height) return;
              S.lastCursorSent = now;
              const nx = (ev.clientX - r.left) / r.width;
              const ny = (ev.clientY - r.top) / r.height;
              const pid = slot.getAttribute('data-page-id') || currentPageId();
              if (pid !== S.share.pageId) return;
              send('cursor', { nx, ny, pageId: pid }).catch(() => null);
            } catch { /* ignore */ }
          }, { passive: true });
        }
      } catch { /* ignore */ }
    }

    /* ----- Hash-Autojoin ----- */

    function checkHash() {
      try {
        const guest = parseGuestInvitation(location.hash || '');
        if (guest && !S.joined) {
          // Erase the capability from the address bar; leave explicit join action.
          history.replaceState(null, '', location.pathname + location.search);
          openDialog('join'); fillJoinPane('#guest=' + guest); return;
        }
        const code = parseShareCodeFromHash(location.hash || '');
        if (code && !S.joined) {
          openDialog('join');
          fillJoinPane(code);
        }
      } catch { /* ignore */ }
    }

    const UI = {
      openDialog, closeDialog, host, join, leave, revoke, setMode, copyLink,
      emitLocalStroke, emitLocalStrokeDeletes, emitLocalText,
      isReadonlyGuest, activeShare,
      _state: S,
      _pollOnce: pollOnce,
      _handleRemoteRow: handleRemoteRow,
    };
    window.FederwerkLive = UI;
    document.addEventListener('DOMContentLoaded', () => {
      bindCursorSenders();
      setTimeout(bindCursorSenders, 2000);
      setTimeout(checkHash, 800);
    });
    window.addEventListener('hashchange', checkHash);
    window.addEventListener('beforeunload', () => {
      try {
        if (S.joined && S.share && S.me && !S.guestToken) {
          const code = S.share.shareId || S.share.$id;
          const ev = buildEvent({
            shareId: code,
            userId: S.me.userId, userName: S.me.userName, userColor: S.me.userColor,
            kind: 'bye', payload: {},
          });
          // sendBeacon kann keine Header setzen; das Session-Cookie haengt der
          // Browser bei gleichem Origin selbst an.
          const base = api().cfg().base;
          navigator.sendBeacon && navigator.sendBeacon(
            base + '/api/shares/' + encodeURIComponent(code) + '/events',
            new Blob([JSON.stringify({
              kind: ev.kind, payload: ev.payload,
              userName: ev.userName, userColor: ev.userColor,
            })], { type: 'application/json' }));
        }
      } catch { /* ignore */ }
    });
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = Live;
})();
