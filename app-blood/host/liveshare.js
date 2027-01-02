/* Huelle um Blood (src/liveshare.blood, src/live_view.blood). Schnittstelle wie js/liveshare.js.
 *
 * In Blood: Codes und Links, Rechte, Ereignisweiche, Last-Writer-Wins, Pruefungen vor dem
 * Hosten, Dialog, Leiste und Cursor. Hier: Seitenobjekte (Objektidentitaet), Server-
 * Aufrufe, SSE und Timer, Uhr und Zufall, sanitize.js, localeCompare. */
(function () {
  'use strict';
  const inNode = typeof module !== 'undefined' && module.exports;
  const B = inNode ? require('./bridge.js') : globalThis.FederBlood;
  const Dom = inNode ? null : globalThis.FederDom;
  const CALL = 570, MERGE = 571;

  const KINDS = [
    'hello', 'heartbeat', 'bye',
    'stroke-add', 'stroke-del',
    'text-upsert', 'text-del',
    'cursor', 'sync-request', 'sync-state', 'sync-chunk',
  ];
  const PRESENCE_TIMEOUT_MS = 25000;
  const HEARTBEAT_MS = 10000;
  const CURSOR_MIN_MS = 120;
  const SNAPSHOT_MAX_BYTES = 48000;
  const CHUNK_SIZE = 30000;
  const CHUNK_MAX = 8;
  const POLL_MS = 4000;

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

  const call = (f, args) => B.callText(CALL, JSON.stringify(Object.assign({ f }, args)));
  // JSON kennt weder NaN noch Unendlich; der Vergleich mit Fristen bleibt so gleich.
  const num = (v) => (Number.isFinite(v) ? v : v === Infinity ? Number.MAX_VALUE : -Number.MAX_VALUE);

  /* ---------- Share-Code & Link ---------- */

  function makeShareCode() { return 's' + uid(11); }
  function isValidShareCode(code) { return typeof code === 'string' && call('code', { s: code }) !== ''; }
  function normalizeCode(code) { return call('code', { s: String(code == null ? '' : code) }) || null; }
  function encodeShareLink(origin, pathname, code) {
    const c = normalizeCode(code);
    if (!c) throw new Error('ungültiger Share-Code');
    return String(origin || '').replace(/\/$/, '') + String(pathname || '/') + '#share=' + c;
  }
  function parseShareCode(input) { return input == null ? null : call('find', { s: String(input) }) || null; }
  function parseGuestInvitation(input) { return call('guest', { s: String(input || '') }) || null; }
  function parseShareCodeFromHash(hash) {
    if (!hash) return null;
    const c = call('hash', { s: String(hash) });
    if (c === '!') throw new URIError('URI malformed');
    return c || null;
  }

  /* ---------- Ablauf & Rechte ---------- */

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
    return shareUsable({ shareId: 1, expiresAt: expiresAtIso }, atMs).reason === 'abgelaufen';
  }
  const rowFacts = (r, atMs) => ({
    hasId: !!(r.shareId || r.$id), revoked: !!r.revoked,
    expires: r.expiresAt ? isoToMs(r.expiresAt) : 0, now: num(atMs == null ? nowMs() : +atMs),
  });
  function shareUsable(shareRow, atMs) {
    const reason = call('usable', rowFacts(shareRow || {}, atMs));
    return { ok: !reason, reason };
  }
  function canWrite(mode, isOwner) { return !!isOwner || mode === 'edit'; }
  function normalizeMode(m) { return m === 'edit' ? 'edit' : 'read'; }

  const MUTATING_KINDS = [
    'stroke-add', 'stroke-del',
    'text-upsert', 'text-del',
    'sync-state', 'sync-chunk',
  ];
  const OWNER_ONLY_KINDS = ['sync-state', 'sync-chunk'];
  function canSendKind(kind, senderIsOwner, mode) {
    return typeof kind === 'string' && call('send', { kind, owner: !!senderIsOwner, edit: mode === 'edit' }) === '1';
  }
  function isEventAllowed(shareRow, senderIsOwner, kind, atMs) {
    return shareUsable(shareRow, atMs).ok && canSendKind(kind, senderIsOwner, (shareRow || {}).mode);
  }

  function pickColor(userId) { return call('color', { s: String(userId || '?') }); }
  function shortName(name, userId) {
    const n = String(name || '').trim();
    if (n) return n.slice(0, 24);
    return 'Gast-' + String(userId || '?').slice(-4);
  }

  /* ---------- Events ---------- */

  function buildEvent(input) {
    const i = input || {};
    const ev = {
      shareId: normalizeCode(i.shareId),
      userId: String(i.userId || ''),
      userName: String(i.userName || '').slice(0, 64),
      userColor: String(i.userColor || '').slice(0, 16),
      kind: i.kind,
      payload: '',
      createdAt: i.createdAt || msToIso(nowMs()),
    };
    const check = (user, size) => {
      const fault = call('event', { share: ev.shareId || '', kind: typeof i.kind === 'string' ? i.kind : '', user, size });
      if (fault) throw new Error(fault === 'kind ungültig' ? fault + ': ' + i.kind : fault);
    };
    check('-', 0);
    ev.payload = typeof i.payload === 'string' ? i.payload : JSON.stringify(i.payload == null ? {} : i.payload);
    // Bis zu 256 KB: nur die Laenge geht hinueber.
    check(ev.userId, new TextEncoder().encode(ev.payload).length);
    return ev;
  }
  function validateEvent(ev) {
    if (!ev || typeof ev !== 'object') return false;
    if (!ev.userId || typeof ev.payload !== 'string' || typeof ev.kind !== 'string') return false;
    return !call('event', { share: String(ev.shareId == null ? '' : ev.shareId), kind: ev.kind, user: '-', size: 0 });
  }
  function parsePayload(ev) {
    try { return JSON.parse(ev.payload || '{}'); }
    catch { return null; }
  }

  /* ---------- Striche ---------- */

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
  /* ---------- Zusammenfuehren (Regel in Blood) ---------- */

  // Kennungen als Text, streng unterscheidbar wie bei ===.
  const refs = new WeakMap();
  let refCount = 0;
  function idKey(v) {
    if (typeof v === 'string') return /[\ud800-\udfff]/.test(v) ? 'j' + JSON.stringify(v) : 's' + v;
    if ((typeof v === 'object' && v) || typeof v === 'function') {
      if (!refs.has(v)) refs.set(v, ++refCount);
      return 'o' + refs.get(v);
    }
    return typeof v + String(v);
  }
  const stamp = (v) => (v && Number(v.updatedAt)) || 0;
  /* -> je Fremdem die Zielstelle (>= Laenge = anhaengen) oder -1 = veraltet. */
  function mergePlan(text, locals, remotes) {
    const all = locals.concat(remotes);
    const ids = new TextEncoder().encode(JSON.stringify(all.map((s) => (s ? idKey(s.id) : ''))));
    const buf = new ArrayBuffer(16 + all.length * 8 + ids.length);
    new Uint32Array(buf, 0, 3).set([text ? 1 : 0, locals.length, remotes.length]);
    new Float64Array(buf, 16, all.length).set(all.map(stamp));
    new Uint8Array(buf, 16 + all.length * 8).set(ids);
    return new Int32Array(B.callBytes(MERGE, new Uint8Array(buf)).buffer);
  }
  /* Ein Eintrag: die Stelle sucht die Huelle, damit nicht je Strich alle Kennungen wandern. */
  function mergeOne(text, list, remote) {
    const ix = list.findIndex((s) => s && s.id === remote.id);
    const at = mergePlan(text, ix < 0 ? [] : [list[ix]], [remote])[0];
    if (at < 0) return 'stale';
    if (ix < 0) { list.push(remote); return 'added'; }
    list[ix] = remote;
    return 'replaced';
  }
  function mergeAll(text, list, remotes) {
    const fresh = Array.from(remotes || []).filter((r) => r && r.id);
    if (!fresh.length) return;
    mergePlan(text, list, fresh).forEach((at, i) => { if (at >= 0) list[at] = text ? cleanText(fresh[i]) : fresh[i]; });
  }
  function mergeStroke(strokes, remote) {
    const list = Array.isArray(strokes) ? strokes : [];
    const applied = remote && remote.id ? mergeOne(false, list, remote) : 'ignored';
    return { strokes: list, changed: applied === 'added' || applied === 'replaced', applied };
  }
  function dropIds(list, ids) {
    const gone = new Set(Array.isArray(ids) ? ids : []);
    return gone.size ? list.filter((s) => !(s && gone.has(s.id))) : list;
  }
  function applyStrokeDeletes(strokes, ids) {
    const list = Array.isArray(strokes) ? strokes : [], kept = dropIds(list, ids);
    return { strokes: kept, removed: list.length - kept.length };
  }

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
  const cleanText = (t) => ({ ...t, html: safeLiveTextHtml(t.html) });
  function mergeText(texts, remote) {
    const list = Array.isArray(texts) ? texts : [];
    const applied = remote && remote.id ? mergeOne(true, list, cleanText(remote)) : 'ignored';
    return { texts: list, changed: applied === 'added' || applied === 'replaced', applied };
  }
  function applyTextDeletes(texts, ids) {
    const list = Array.isArray(texts) ? texts : [], kept = dropIds(list, ids);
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
    mergeAll(false, p.strokes, s.strokes);
    mergeAll(true, p.texts, s.texts);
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

  const Live = {
    // Konstanten + Reines
    KINDS,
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
    shareRowBody,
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
          userColor: row.userColor, senderClient: row.senderClient || '', kind: row.kind, payload: row.payload,
          createdAt: row.createdAt || row.$createdAt || null,
        };
        if (ev.shareId !== (S.share && (S.share.shareId || S.share.$id))) return;
        // Der Cursor rueckt auch bei eigenen und ungueltigen Events vor. Sonst
        // liefert jeder Poll dieselben 200 Zeilen und Spaeteres kommt nie an.
        const seq = Number(row.seq || 0);
        if (seq) {
          // A live row can overtake an earlier event missed during reconnect.
          // Only the ordered delta pull may advance its cursor.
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
      const share = S.share || {};
      // Zusaetzlich zur Pruefung in server/shares.js verwirft die Weiche Mutationen
      // von Absendern ohne Schreibrecht.
      const todo = call('route', {
        ...rowFacts(share), kind: ev.kind, owner: S.isOwner, edit: share.mode === 'edit', page: !!page,
        senderOwner: !!(S.share && ev.userId === S.share.ownerId), wantSync: !!payload.wantSync,
      });
      switch (todo) {
        case 'snapshot': sendSnapshot(); break;
        case 'bye':
          delete S.peers[ev.userId];
          renderLiveBar(); renderCursors();
          break;
        case 'stroke-add':
          if (payload.stroke && mergeStroke(page.strokes, payload.stroke).changed) touchAndRender();
          break;
        case 'text-upsert':
          if (payload.text && mergeText(page.texts, payload.text).changed) touchAndRender();
          break;
        case 'stroke-del': {
          const r = applyStrokeDeletes(page.strokes, payload.ids);
          if (r.removed) { page.strokes = r.strokes; touchAndRender(); }
          break;
        }
        case 'text-del': {
          const r = applyTextDeletes(page.texts, payload.ids);
          if (r.removed) { page.texts = r.texts; touchAndRender(); }
          break;
        }
        case 'sync-state':
          if (payload.snapshot) { applyPageSnapshot(page, payload.snapshot); touchAndRender(); }
          break;
        case 'sync-chunk': {
          const r = collectSyncChunks(S.chunkStore, ev);
          if (r.complete && r.json && page) {
            try { applyPageSnapshot(page, JSON.parse(r.json)); touchAndRender(); } catch { /* defekter Transfer */ }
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
        say('Seite konnte nicht übertragen werden: ' + (e && e.message ? e.message : e));
      }
    }

    /* ----- Realtime + Polling ----- */
    //
    // Autorisierte Share-Events kommen direkt ueber SSE. Polling bleibt als
    // Rueckfall fuer verpasste Zeilen nach Verbindungsabbruechen aktiv.
    function startRealtime() {
      stopRealtime();
      try {
        if (S.guestToken) return; // authenticated polling only, no guest SSE
        const code = S.share && (S.share.shareId || S.share.$id);
        if (!code) return; // noch keine Freigabe - nichts zu abonnieren
        const handle = api().subscribe(['share_events', 'shares'], code, (change) => {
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
          openDialog('join');
          say('Gastfreigabe beendet oder abgelaufen.');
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
    // Bauteile erst einhaengen, wenn ihr Platz im DOM steht.
    const parts = new Map(); // Element -> Bauteil
    function part(node, name) {
      if (!node || !Dom) return null;
      if (!parts.has(node)) parts.set(node, Dom.mount(node, name));
      return parts.get(node);
    }
    const dialog = () => part(el('liveOverlay'), 'live-dialog');
    function say(text) {
      const d = dialog();
      if (d) { d.send('say', { text }); return; }
      const msg = el('liveMsg');
      if (msg) msg.textContent = text;
    }
    const peerRow = (p) => ({
      name: String(p.userName), color: String(p.userColor),
      initial: ([...String(p.userName || '?')][0] || '').toUpperCase(),
    });
    function updateStatus() {
      const t = el('liveStatus');
      if (!t) return;
      if (!S.joined) { t.textContent = 'Liveshare: aus – über „🔴 Live“ starten.'; return; }
      const n = presenceList(S.peers).length + 1;
      t.textContent = '🔴 Live (' + n + ' online' + (S.wsOk ? ', realtime' : ', polling') + ')';
    }
    function renderLiveBar() {
      updateStatus();
      const bar = part(el('liveBar'), 'live-bar');
      if (bar) bar.send('peers', { joined: S.joined, me: S.me ? S.me.userName : 'ich', peers: S.joined ? presenceList(S.peers).map(peerRow) : [] });
    }
    function renderCursors() {
      try {
        const myPage = currentPageId();
        const peers = presenceList(S.peers)
          .filter(p => p.cursor && p.cursor.nx != null && (!p.cursor.pageId || p.cursor.pageId === myPage))
          .map(p => ({ ...peerRow(p), nx: Number(p.cursor.nx) || 0, ny: Number(p.cursor.ny) || 0 }));
        // Buehnen kommen und gehen beim Scrollen: Bauteile entfernter Ebenen freigeben.
        for (const [node, ui] of parts) if (!node.isConnected) { ui.close(); parts.delete(node); }
        for (const id of ['stage', 'stageB']) {
          const stage = el(id);
          if (!stage) continue;
          let layer = stage.querySelector(':scope > .live-cursors');
          if (!layer) stage.appendChild(layer = document.createElement('div'));
          part(layer, 'live-cursors').send('peers', { peers });
        }
      } catch { /* ignore */ }
    }
    function openDialog(mode) {
      const d = dialog();
      if (!d) return;
      const join = mode === 'join';
      d.send('open', { join });
      if (join) fillJoinPane(''); else fillHostPane();
      updateStatus();
    }
    function closeDialog() {
      const d = dialog();
      if (d) d.send('close');
    }
    function linkForShare() {
      if (!S.share) return '';
      return S.guestInvitation ? location.origin + location.pathname + '#guest=' + S.guestInvitation
        : encodeShareLink(location.origin, location.pathname, S.share.shareId || S.share.$id);
    }
    const until = (ms) => new Date(ms).toLocaleString('de-DE');
    async function refreshGuestShares() {
      const d = dialog();
      if (!d) return;
      let rows = [];
      try {
        rows = (await api().guestShareList()).map(r => ({ id: String(r.shareId), title: r.title || '', mode: r.mode, revoked: !!r.revoked, expires: r.expiresAt, until: until(r.expiresAt) }));
      } catch { /* leer */ }
      d.send('guests', { now: Date.now(), rows });
    }
    async function dropGuestShare(shareId) {
      try {
        await api().shareRevoke(shareId);
        if (S.share?.shareId === shareId && S.isOwner) await leave(true);
        await refreshGuestShares();
      } catch (e) { say('Fehler: ' + e.message); }
    }
    function fillHostPane() {
      try {
        const d = dialog();
        if (!d) return;
        refreshGuestShares();
        const A = appGlobals();
        if (A.state) {
          const books = (A.state.books || []).filter(b => b && !String(b.id || '').startsWith('live-'))
            .map(b => ({ id: String(b.id == null ? '' : b.id), title: String(b.title || 'Unbenannt') }));
          const cur = A.openBook ? A.openBook() : null;
          d.send('books', { books, hasCurrent: !!cur, current: cur ? String(cur.id) : '' });
        }
        d.send('link', { text: linkForShare() });
        d.send('share', { active: !!S.share, mode: S.share ? S.share.mode : '', until: S.share && S.share.expiresAt ? until(S.share.expiresAt) : '' });
      } catch { /* ignore */ }
    }
    function fillJoinPane(code) {
      const d = dialog();
      if (d && code !== undefined) d.send('code', { text: code || '' });
    }

    /* ----- Öffentliche Aktionen ----- */

    async function host() {
      try {
        const A = appGlobals();
        S.me = await currentUser();
        const bookId = (el('liveBookSel') || {}).value || (A.openBook ? (A.openBook() || {}).id : null);
        const book = (A.state.books || []).find(b => b && b.id === bookId);
        const anonymous = !!el('liveAllowGuest')?.checked;
        const mode = normalizeMode((el('liveMode') || {}).value);
        const ttl = parseFloat((el('liveExpiry') || {}).value);
        const page = !book ? null : (A.currentPage && A.openBook && A.openBook() && A.openBook().id === bookId)
          ? A.currentPage()
          : (book.pages || [])[0];
        const fault = call('host', {
          book: String(bookId || ''), notebook: !!book && !book.office && book.kind !== 'flashcards',
          joined: S.joined, guest: anonymous, ttl: Number.isFinite(ttl) ? ttl : 0, page: !!page,
        });
        if (fault) throw new Error(fault);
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
        S.peers = {};
        S.chunkStore = {};
        S.lastEventAt = null;
        startRealtime(); startLoops();
        const link = linkForShare();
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
          fillJoinPane('');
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
      try {
        const code = S.share.shareId || S.share.$id;
        await deleteShareRow(code);
        S.share.revoked = true;
        say('Freigabe zurückgezogen.');
        await leave(true).catch(() => null);
        refreshGuestShares();
      } catch (e) { say('Fehler: ' + e.message); }
    }
    async function setMode(mode) {
      if (!S.share || !S.isOwner) return;
      try {
        const m = normalizeMode(mode != null ? mode : ((el('liveMode') || {}).value || 'read'));
        const code = S.share.shareId || S.share.$id;
        await api().sharePatch(code, { mode: m });
        S.share.mode = m;
        say('Modus: ' + (m === 'edit' ? '✎ Edit' : '👁 Lesen') + '.');
        fillHostPane();
      } catch (e) { say('Fehler: ' + e.message); }
    }
    async function copyLink() {
      try {
        if (!S.share) return;
        const link = linkForShare();
        await navigator.clipboard.writeText(link);
        say('Link kopiert.');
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

    // Auftraege der Bauteile
    if (Dom) {
      const on = {
        open: openDialog, host: () => host(), join: () => join(), leave: () => leave(), revoke, copy: copyLink,
        mode: setMode, 'drop-guest': dropGuestShare, 'select-link': () => { const l = el('liveLink'); if (l) l.select(); },
      };
      for (const name of Object.keys(on)) Dom.handle('live-' + name, on[name]);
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
