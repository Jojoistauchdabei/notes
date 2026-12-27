/* Federwerk P2P-Sync – direkter Abgleich zwischen zwei Geräten mit Serveranmeldung.
 *
 * Transport 1 (Standard): WebRTC DataChannel im lokalen Netzwerk. Der
 * Signalisierungsweg ist bewusst manuell (Offer-/Antwort-Code kopieren), damit
 * kein Signalisierungsserver nötig ist. Es werden keine STUN/TURN-Server
 * verwendet; die Kandidaten sind lokale Host-Kandidaten (WLAN/Hotspot/LAN).
 *
 * Der Server bestätigt beide Sitzungen vor dem Austausch von Daten.
 *
 * Abgleich: Beide Seiten senden ihren Manifest (Ordner + Buch-ID/Titel/updatedAt).
 * Anschließend fordert jede Seite nur fehlende oder neuere Bücher an; der Peer
 * liefert sie in Chunks (DataChannel-Nachrichten bleiben klein). Ordner werden
 * über ihren Pfad gemergt und die folderId der Bücher auf lokale IDs gemappt.
 *
 * Nur Clients im selben Account (gleiche Anmeldung) tauschen Bibliotheken
 * über P2P aus; ein Hello ohne account-Info bleibt im Gast-Modus erlaubt.
 */
(function (root) {
  'use strict';

  const SIGNAL_PREFIX = 'FWP2P1.';
  const CHUNK_SIZE = 24000;
  const MAX_BOOK_CHARS = 48 * 1024 * 1024;
  const MAX_INCOMING_BOOKS = 2;
  const MAX_CHUNK_CHARS = 24000;
  const MAX_SIGNAL_CHARS = 200000;
  const BLE_SERVICE = '6f646531-7379-6e63-0001-666564657277';
  const BLE_WRITE = '6f646531-7379-6e63-0002-666564657277';
  const BLE_NOTIFY = '6f646531-7379-6e63-0003-666564657277';

  /* ---------- reine, testbare Helfer ---------- */

  function bytesToBase64(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    if (typeof root.btoa === 'function') return root.btoa(bin);
    if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64');
    throw new Error('Base64 nicht verfügbar');
  }
  function base64ToBytes(text) {
    if (typeof root.atob === 'function') {
      const bin = root.atob(text);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    }
    if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(text, 'base64'));
    throw new Error('Base64 nicht verfügbar');
  }

  function encodeSignal(desc) {
    if (!desc || typeof desc !== 'object' || !desc.sdp || !desc.type) throw new Error('Ungültige Signalisierung');
    const bytes = new TextEncoder().encode(JSON.stringify({ type: String(desc.type), sdp: String(desc.sdp) }));
    return SIGNAL_PREFIX + bytesToBase64(bytes);
  }
  function decodeSignal(code) {
    const raw = String(code == null ? '' : code).trim();
    if (!raw) throw new Error('Kein Verbindungscode eingefügt.');
    if (raw.length > MAX_SIGNAL_CHARS) throw new Error('Verbindungscode ist zu lang.');
    if (raw.indexOf(SIGNAL_PREFIX) !== 0) throw new Error('Ungültiger Verbindungscode (Präfix fehlt).');
    const body = raw.slice(SIGNAL_PREFIX.length).replace(/\s+/g, '');
    if (!body || !/^[A-Za-z0-9+/]+={0,2}$/.test(body)) throw new Error('Ungültiger Verbindungscode (Base64).');
    let parsed;
    try { parsed = JSON.parse(new TextDecoder().decode(base64ToBytes(body))); }
    catch { throw new Error('Ungültiger Verbindungscode (Inhalt).'); }
    if (!parsed || (parsed.type !== 'offer' && parsed.type !== 'answer') || typeof parsed.sdp !== 'string' || !parsed.sdp.trim()) {
      throw new Error('Ungültiger Verbindungscode (SDP).');
    }
    return { type: parsed.type, sdp: parsed.sdp };
  }

  function cloneClean(value) {
    return JSON.parse(JSON.stringify(value, (key, val) => (key && key[0] === '_' ? undefined : val)));
  }
  function portableBook(book) {
    if (!book || typeof book !== 'object' || !book.id) throw new Error('Ungültiges Buch');
    const copy = cloneClean(book);
    delete copy.cloudRowId;
    return copy;
  }
  function fingerprintBook(book) {
    const pages = Array.isArray(book && book.pages) ? book.pages : [];
    return JSON.stringify([
      String(book && book.title || ''),
      book && book.folderId || null,
      pages.length,
      pages.map(p => [
        Array.isArray(p && p.strokes) ? p.strokes.length : 0,
        Array.isArray(p && p.texts) ? p.texts.length : 0,
        Array.isArray(p && p.images) ? p.images.length : 0,
        p && p.bg ? 1 : 0,
        p && p.handwriting ? 1 : 0,
      ]),
    ]);
  }
  function manifestOf(books) {
    const out = [];
    for (const b of (Array.isArray(books) ? books : [])) {
      if (!b || !b.id || b._guestSession) continue;
      out.push({
        id: String(b.id),
        title: String(b.title || ''),
        updatedAt: Number(b.updatedAt) || 0,
        sig: fingerprintBook(b),
      });
    }
    return out;
  }
  /* Nur Clients im selben Account tauschen Bibliotheken ueber P2P aus. */
  function accountIdOf(me) {
    return (me && me.id) ? String(me.id) : null;
  }
  function sameAccount(a, b) {
    if (!a || !b) return !a && !b;
    return a === b;
  }
  function planRequests(localManifest, remoteManifest) {
    const local = Object.create(null);
    for (const row of (Array.isArray(localManifest) ? localManifest : [])) {
      if (row && row.id) local[row.id] = row;
    }
    const ids = [];
    for (const row of (Array.isArray(remoteManifest) ? remoteManifest : [])) {
      if (!row || !row.id) continue;
      const mine = local[row.id];
      const ru = Number(row.updatedAt) || 0;
      const lu = mine ? (Number(mine.updatedAt) || 0) : -1;
      if (!mine || ru > lu) {
        if (ids.indexOf(String(row.id)) < 0) ids.push(String(row.id));
      }
    }
    return ids;
  }
  function cleanFolders(folders) {
    const out = [];
    for (const f of (Array.isArray(folders) ? folders : [])) {
      if (!f || typeof f.id !== 'string' || !f.id) continue;
      const name = String(f.name == null ? '' : f.name).trim();
      if (!name) continue;
      out.push({
        id: f.id,
        name,
        parentId: (typeof f.parentId === 'string' && f.parentId) ? f.parentId : null,
        updatedAt: Number(f.updatedAt) || 0,
      });
    }
    return out;
  }
  function folderSegments(byId, folder) {
    const segs = [];
    const seen = new Set();
    let cur = folder;
    while (cur && !seen.has(cur.id) && segs.length < 32) {
      seen.add(cur.id);
      segs.unshift(String(cur.name || '').trim());
      cur = cur.parentId ? byId.get(cur.parentId) : null;
    }
    return segs.filter(Boolean);
  }
  function ensureRemoteFolders(localFolders, remoteFolders, foldersApi) {
    const api = foldersApi || root.GrimoireFolders;
    if (!api || typeof api.createFolder !== 'function') throw new Error('Ordnerverwaltung nicht verfügbar');
    const list = Array.isArray(localFolders) ? localFolders : [];
    const map = Object.create(null);
    const remote = cleanFolders(remoteFolders);
    const byId = new Map(remote.map(f => [f.id, f]));
    const withPath = remote.map(f => ({ folder: f, segs: folderSegments(byId, f) }))
      .filter(x => x.segs.length)
      .sort((a, b) => a.segs.length - b.segs.length || String(a.folder.id).localeCompare(String(b.folder.id)));
    const before = list.length;
    for (const item of withPath) {
      let parentId = null;
      for (const seg of item.segs) {
        const next = api.createFolder(list, seg, parentId);
        if (!next || !next.id) { parentId = null; break; }
        parentId = next.id;
      }
      if (parentId) map[item.folder.id] = parentId;
    }
    return { map, created: list.length - before };
  }
  function mergeRemoteBook(state, incoming, folderMap) {
    if (!state || !Array.isArray(state.books)) throw new Error('Lokaler Zustand nicht verfügbar');
    if (!incoming || typeof incoming !== 'object' || typeof incoming.id !== 'string' || !incoming.id) throw new Error('Ungültiges Buch');
    if (incoming._guestSession) throw new Error('Gastbücher werden nicht synchronisiert.');
    if (!Array.isArray(incoming.pages)) throw new Error('Buch ohne Seiten');
    const clean = cloneClean(incoming);
    delete clean.cloudRowId;
    clean.id = String(clean.id);
    clean.title = String(clean.title == null ? 'Importiert' : clean.title);
    if (clean.folderId) {
      const mapped = folderMap && folderMap[clean.folderId];
      if (mapped) clean.folderId = mapped;
      else if (!(state.folders || []).some(f => f && f.id === clean.folderId)) clean.folderId = null;
    } else clean.folderId = null;
    const existing = state.books.find(b => b && b.id === clean.id);
    if (existing) {
      if ((Number(existing.updatedAt) || 0) > (Number(clean.updatedAt) || 0)) {
        return { action: 'skipped', book: existing };
      }
      const keepCloudId = existing.cloudRowId;
      for (const key of Object.keys(existing)) {
        if (key !== 'cloudRowId') delete existing[key];
      }
      Object.assign(existing, clean);
      if (keepCloudId) existing.cloudRowId = keepCloudId;
      return { action: 'updated', book: existing };
    }
    state.books.unshift(clean);
    return { action: 'added', book: clean };
  }

  /* ---------- Browser-Transport & UI ---------- */

  let pc = null, channel = null, activeSession = null, bound = false;
  let overlayEl = null;
  function doc() { return typeof document !== 'undefined' ? document : null; }
  function el(id) { const d = doc(); return d ? d.getElementById(id) : null; }
  function setStatus(text) {
    const node = el('p2pStatus');
    if (node) node.textContent = text;
  }
  function state() {
    const s = root.state;
    return (s && Array.isArray(s.books)) ? s : null;
  }

  async function currentAccountId() {
    try {
      const api = root.FederwerkApi;
      if (api && typeof api.session === 'function') {
        const me = await api.session();
        return accountIdOf(me);
      }
    } catch { /* API nicht verfuegbar oder nicht angemeldet */ }
    return null;
  }

  function createSession(transport) {
    return {
      transport,
      finished: false,
      remoteManifest: [],
      folderMap: Object.create(null),
      requests: [],
      incoming: Object.create(null),
      replySent: false,
      replyReceived: false,
      stats: { added: 0, updated: 0, skipped: 0, sent: 0, folders: 0, errors: 0 },
    };
  }

  async function sendMessage(session, msg) {
    try { await session.transport.send(msg); }
    catch (e) { session.stats.errors++; throw e; }
  }

  async function beginSession(session) {
    if (activeSession && activeSession !== session) activeSession.finished = true;
    activeSession = session;
    const s = state();
    if (!s) { setStatus('Lokale Bibliothek ist noch nicht geladen.'); return; }
    try {
      if (root.GrimoireFolders && root.GrimoireFolders.ensureFolders) root.GrimoireFolders.ensureFolders(s);
    } catch { /* ignore */ }
    let account = null;
    try { account = await currentAccountId(); } catch { /* ignore */ }
    await sendMessage(session, {
      t: 'hello', v: 1, account: account,
      folders: cleanFolders(s.folders),
      manifest: manifestOf(s.books),
    });
    setStatus('Verbunden – vergleiche Bibliotheken …');
  }

  async function sendBook(session, book) {
    let source = book;
    if (root.GrimoireStore && typeof root.GrimoireStore.inlineBook === 'function') {
      source = await root.GrimoireStore.inlineBook(book);
    }
    const json = JSON.stringify(portableBook(source));
    if (json.length > MAX_BOOK_CHARS) throw new Error('Buch ist für P2P zu groß.');
    const chunks = Math.max(1, Math.ceil(json.length / CHUNK_SIZE));
    await sendMessage(session, { t: 'bookStart', id: book.id, chunks, updatedAt: Number(book.updatedAt) || 0 });
    for (let i = 0; i < chunks; i++) {
      await sendMessage(session, { t: 'chunk', id: book.id, i, data: json.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE) });
    }
    await sendMessage(session, { t: 'bookEnd', id: book.id });
    session.stats.sent++;
  }

  async function receiveBook(session, id, json) {
    let incoming;
    try { incoming = JSON.parse(json); }
    catch { throw new Error('Beschädigtes Buch empfangen.'); }
    const s = state();
    if (!s) throw new Error('Lokale Bibliothek nicht verfügbar.');
    if (incoming.id !== id || !session.requests.includes(id) || s.books.some(b => b.id === id && b._guestSession)) {
      throw new Error('Unerwartetes Buch.');
    }
    const res = mergeRemoteBook(s, incoming, session.folderMap);
    if (res.action === 'skipped') { session.stats.skipped++; return; }
    if (root.GrimoireStore && root.GrimoireStore.extractBook) {
      try { await root.GrimoireStore.extractBook(res.book); } catch { /* Bilder bleiben inline */ }
    }
    if (res.action === 'added') session.stats.added++;
    else session.stats.updated++;
    if (typeof root.persistNow === 'function') { try { root.persistNow(); } catch { /* ignore */ } }
    if (typeof root.renderLibrary === 'function') { try { root.renderLibrary(); } catch { /* ignore */ } }
    if (typeof root.renderAll === 'function') { try { root.renderAll(); } catch { /* ignore */ } }
  }

  function finalizeIfDone(session) {
    if (session.finished || !session.replySent || !session.replyReceived) return;
    session.finished = true;
    const st = session.stats;
    setStatus('Abgleich abgeschlossen: ' + st.added + ' neu, ' + st.updated + ' aktualisiert, '
      + st.skipped + ' unverändert, ' + st.sent + ' gesendet, ' + st.folders + ' Ordner neu'
      + (st.errors ? ', ' + st.errors + ' Fehler' : '') + '.');
  }

  async function handleMessage(session, msg) {
    if (!msg || typeof msg !== 'object' || typeof msg.t !== 'string') return;
    if (msg.t === 'hello') {
      // Nur Clients im selben Account tauschen Bibliotheken ueber P2P aus.
      const remoteAccount = (typeof msg.account === 'string' && msg.account) ? msg.account : null;
      let localAccount = null;
      try { localAccount = await currentAccountId(); } catch { /* ignore */ }
      if (!sameAccount(localAccount, remoteAccount)) {
        setStatus('P2P nur zwischen Geräten im selben Account.');
        return;
      }
      const s = state();
      if (!s) return;
      const remoteFolders = Array.isArray(msg.folders) ? msg.folders : [];
      const foldersApi = root.GrimoireFolders;
      if (foldersApi && foldersApi.createFolder) {
        try {
          if (foldersApi.ensureFolders) foldersApi.ensureFolders(s);
          const merged = ensureRemoteFolders(s.folders, remoteFolders, foldersApi);
          session.folderMap = merged.map;
          session.stats.folders = merged.created;
          if (merged.created && typeof root.persistNow === 'function') { try { root.persistNow(); } catch { /* ignore */ } }
        } catch (e) { session.stats.errors++; }
      }
      session.remoteManifest = Array.isArray(msg.manifest) ? msg.manifest : [];
      session.requests = planRequests(manifestOf(s.books), session.remoteManifest);
      await sendMessage(session, { t: 'req', ids: session.requests });
      setStatus('Vergleiche abgeschlossen – ' + session.requests.length + ' Buch/Bücher werden angefordert …');
      return;
    }
    if (msg.t === 'req') {
      const s = state();
      const ids = Array.isArray(msg.ids) ? msg.ids.filter(x => typeof x === 'string').slice(0, 2000) : [];
      if (s) {
        for (const id of ids) {
          const book = s.books.find(b => b && b.id === id && !b._guestSession);
          if (!book) continue;
          try { await sendBook(session, book); }
          catch (e) { if (session.finished) throw e; session.stats.errors++; }
        }
      }
      session.replySent = true;
      await sendMessage(session, { t: 'replyDone' });
      setStatus('Sende Bücher (' + session.stats.sent + ') … warte auf Gegenrichtung …');
      finalizeIfDone(session);
      return;
    }
    if (msg.t === 'replyDone') {
      session.replyReceived = true;
      finalizeIfDone(session);
      return;
    }
    if (msg.t === 'bookStart') {
      const id = String(msg.id || '');
      const total = Number(msg.chunks) || 0;
      if (!id || total < 1 || total > 2000) { session.stats.errors++; return; }
      if (!session.incoming[id] && Object.keys(session.incoming).length >= MAX_INCOMING_BOOKS) {
        session.stats.errors++;
        return;
      }
      session.incoming[id] = { total, parts: new Array(total), got: 0, bytes: 0 };
      return;
    }
    if (msg.t === 'chunk') {
      const id = String(msg.id || '');
      const rec = session.incoming[id];
      if (!rec) return;
      const i = Number(msg.i);
      if (!Number.isInteger(i) || i < 0 || i >= rec.total || rec.parts[i] != null || typeof msg.data !== 'string' || msg.data.length > MAX_CHUNK_CHARS) {
        session.stats.errors++; return;
      }
      rec.bytes += msg.data.length;
      if (rec.bytes > MAX_BOOK_CHARS) { session.stats.errors++; delete session.incoming[id]; return; }
      rec.parts[i] = msg.data;
      rec.got++;
      return;
    }
    if (msg.t === 'bookEnd') {
      const id = String(msg.id || '');
      const rec = session.incoming[id];
      if (!rec) return;
      delete session.incoming[id];
      if (rec.got !== rec.total) { session.stats.errors++; return; }
      try { await receiveBook(session, id, rec.parts.join('')); }
      catch (e) { session.stats.errors++; setStatus('Buch konnte nicht übernommen werden: ' + (e.message || e)); }
      return;
    }
  }

  function certificate(desc) {
    const lines = desc.sdp.split(/\r?\n/).filter(line => /^a=fingerprint:/i.test(line));
    const match = /^a=fingerprint:sha-256 ((?:[\da-f]{2}:){31}[\da-f]{2})$/i.exec(lines[0]);
    if (lines.length !== 1 || !match) throw new Error('Zertifikat fehlt.');
    return match[1].replace(/:/g, '').toUpperCase();
  }

  function attachDataChannel(connection, ch) {
    if (connection !== pc || channel || ch.label !== 'federwerk' || !ch.ordered) {
      ch.close();
      return;
    }
    channel = ch;
    let phase = 'opening', mine, peer, deadline = 0;
    let pending = Promise.resolve();
    const current = () => pc === connection && channel === ch && ch.readyState === 'open';
    function reject() {
      if (ch !== channel) return;
      cleanupPeer();
      setStatus('P2P beendet. Beide Geräte müssen online und im selben Konto angemeldet sein.');
    }
    async function authorize(action, extra = {}) {
      // Never send pairing challenges to a configurable third-party API.
      const base = root.FederwerkApi.cfg().base || location.origin;
      if (base !== location.origin || !navigator.onLine) throw new Error('Anmeldung nicht verfügbar.');
      const response = await fetch('/api/p2p', {
        method: 'POST', credentials: 'same-origin', redirect: 'error', cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, mine, peer, ...extra }),
      });
      if (!response.ok) throw new Error('Paarung abgelehnt.');
      const result = await response.json();
      if (!current()) throw new Error('Verbindung beendet.');
      if (action !== 'issue') {
        const owner = localStorage.getItem('federwerkSyncOwnerV1');
        if (!result?.ok || !result.userId || (owner && owner !== JSON.stringify([base, result.userId]))) {
          throw new Error('Falsches Konto.');
        }
      }
      if (action === 'check') deadline = performance.now() + 10000;
      return result;
    }
    const session = createSession({
      type: 'webrtc',
      send: async msg => {
        if (!current() || phase !== 'paired' || session.finished) throw new Error('Keine Paarung.');
        if (msg.t !== 'chunk' || performance.now() >= deadline) {
          try { await authorize('check'); }
          catch (err) { reject(); throw err; }
        }
        ch.send(JSON.stringify(msg));
      },
    });
    function enqueue(fn) {
      pending = pending.then(async () => { if (current()) await fn(); }).catch(reject);
    }
    ch.onopen = () => enqueue(async () => {
      activeSession = session;
      setStatus('Prüfe beide Anmeldungen …');
      session.timer = setTimeout(reject, 30000);
      const ticket = await authorize('issue', {
        role: connection.localDescription.type,
        local: certificate(connection.localDescription),
        remote: certificate(connection.remoteDescription),
      });
      mine = ticket?.challenge;
      if (!/^[\w-]{43}$/.test(mine)) return reject();
      phase = 'challenge';
      ch.send(JSON.stringify({ t: 'challenge', value: mine }));
    });
    ch.onmessage = ev => enqueue(async () => {
      const msg = JSON.parse(ev.data);
      if (phase === 'challenge' && msg.t === 'challenge' && typeof msg.value === 'string' && /^[\w-]{43}$/.test(msg.value)) {
        peer = msg.value;
        await authorize('confirm');
        phase = 'ready';
        ch.send(JSON.stringify({ t: 'ready' }));
        return;
      }
      if (phase === 'ready' && msg.t === 'ready') {
        await authorize('check');
        clearTimeout(session.timer);
        phase = 'paired';
        session.timer = setInterval(() => {
          if (performance.now() >= deadline) return reject();
          authorize('check').catch(reject);
        }, 4000);
        await beginSession(session);
        return;
      }
      if (phase === 'done' && msg.t === 'ack') {
        // Only the initiator closes, after the peer processed its last frame.
        if (connection.localDescription.type === 'offer') cleanupPeer();
        return;
      }
      if (phase !== 'paired' || session.finished) return reject();
      if (!session.hello) {
        if (msg.t !== 'hello' || msg.v !== 1 || 'account' in msg ||
            !Array.isArray(msg.manifest) || !Array.isArray(msg.folders)) return reject();
        session.hello = true;
      } else if (!['req', 'bookStart', 'chunk', 'bookEnd', 'replyDone'].includes(msg.t)) return reject();
      if (msg.t !== 'chunk' || performance.now() >= deadline) await authorize('check');
      await handleMessage(session, msg);
      if (session.finished && current()) {
        phase = 'done';
        clearInterval(session.timer);
        session.timer = setTimeout(() => { if (current()) cleanupPeer(); }, 10000);
        ch.send(JSON.stringify({ t: 'ack' }));
      }
    });
    ch.onclose = () => {
      if (channel !== ch) return;
      if (!session.finished) setStatus('Verbindung geschlossen.');
      cleanupPeer();
    };
    ch.onerror = reject;
  }

  function cleanupPeer() {
    if (activeSession) {
      clearInterval(activeSession.timer);
      activeSession.finished = true;
      activeSession = null;
    }
    try { if (channel) channel.close(); } catch { /* ignore */ }
    try { if (pc) pc.close(); } catch { /* ignore */ }
    channel = null; pc = null;
  }

  function waitForIce(connection, timeoutMs) {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        try { resolve(connection.localDescription); }
        catch { resolve(null); }
      };
      const timer = setTimeout(done, timeoutMs || 7000);
      if (connection.iceGatheringState === 'complete') { done(); return; }
      const check = () => { if (connection.iceGatheringState === 'complete') done(); };
      connection.addEventListener('icegatheringstatechange', check);
      connection.addEventListener('icecandidate', (ev) => { if (!ev.candidate) done(); });
    });
  }

  function requireRtc() {
    if (!root.navigator.onLine) throw new Error('P2P benötigt eine Online-Anmeldung.');
    if (typeof RTCPeerConnection === 'undefined') throw new Error('WebRTC wird von diesem Browser nicht unterstützt.');
  }

  async function hostOffer() {
    cleanupPeer();
    requireRtc();
    const connection = new RTCPeerConnection({ iceServers: [] });
    pc = connection;
    const ch = connection.createDataChannel('federwerk', { ordered: true });
    attachDataChannel(connection, ch);
    connection.onconnectionstatechange = () => {
      if (connection.connectionState === 'failed') setStatus('Verbindung fehlgeschlagen (gleiches WLAN/Hotspot?).');
      else if (connection.connectionState === 'connected') setStatus('Verbunden – prüfe Paarung …');
    };
    const offer = await connection.createOffer();
    await connection.setLocalDescription(offer);
    const desc = await waitForIce(connection);
    if (!desc || !desc.sdp) throw new Error('Keine lokalen Netzwerk-Kandidaten gefunden.');
    const out = el('p2pOfferOut');
    if (out) out.value = encodeSignal({ type: desc.type, sdp: desc.sdp });
    setStatus('Offer-Code erzeugt. Auf Gerät B einfügen, Antwort-Code zurückkopieren und „Verbinden“ drücken.');
  }

  async function joinWithOffer() {
    cleanupPeer();
    requireRtc();
    const input = el('p2pOfferIn');
    const desc = decodeSignal(input && input.value);
    if (desc.type !== 'offer') throw new Error('Hier wird ein Offer-Code von Gerät A erwartet.');
    const connection = new RTCPeerConnection({ iceServers: [] });
    pc = connection;
    connection.ondatachannel = (ev) => attachDataChannel(connection, ev.channel);
    connection.onconnectionstatechange = () => {
      if (connection.connectionState === 'failed') setStatus('Verbindung fehlgeschlagen (gleiches WLAN/Hotspot?).');
      else if (connection.connectionState === 'connected') setStatus('Verbunden – prüfe Paarung …');
    };
    await connection.setRemoteDescription({ type: 'offer', sdp: desc.sdp });
    const answer = await connection.createAnswer();
    await connection.setLocalDescription(answer);
    const local = await waitForIce(connection);
    if (!local || !local.sdp) throw new Error('Keine lokalen Netzwerk-Kandidaten gefunden.');
    const out = el('p2pAnswerOut');
    if (out) out.value = encodeSignal({ type: local.type, sdp: local.sdp });
    setStatus('Antwort-Code erzeugt. Auf Gerät A einfügen und dort „Verbinden & abgleichen“ drücken.');
  }

  async function finishHost() {
    if (!pc) throw new Error('Zuerst auf Gerät A einen Offer-Code erzeugen.');
    const input = el('p2pAnswerIn');
    const desc = decodeSignal(input && input.value);
    if (desc.type !== 'answer') throw new Error('Hier wird ein Antwort-Code von Gerät B erwartet.');
    await pc.setRemoteDescription({ type: 'answer', sdp: desc.sdp });
    setStatus('Antwort übernommen – warte auf Datenverbindung …');
  }

  async function copyField(id) {
    const node = el(id);
    if (!node || !node.value) throw new Error('Zuerst einen Code erzeugen.');
    try {
      if (root.navigator && root.navigator.clipboard && root.navigator.clipboard.writeText) {
        await root.navigator.clipboard.writeText(node.value);
      } else {
        node.focus(); node.select();
        if (!doc().execCommand('copy')) throw new Error('Kopieren nicht verfügbar.');
      }
      setStatus('Code kopiert.');
    } catch (e) {
      node.focus(); node.select();
      setStatus('Kopieren nicht verfügbar – Code ist markiert.');
    }
  }

  function bindUi() {
    if (bound) return;
    bound = true;
    const bind = (id, fn) => {
      const node = el(id);
      if (!node) return;
      node.addEventListener('click', () => {
        Promise.resolve().then(fn).catch((e) => setStatus((e && e.message) || String(e)));
      });
    };
    bind('p2pHostBtn', hostOffer);
    bind('p2pJoinBtn', joinWithOffer);
    bind('p2pFinishHost', finishHost);
    bind('p2pCopyOffer', () => copyField('p2pOfferOut'));
    bind('p2pCopyAnswer', () => copyField('p2pAnswerOut'));
  }

  function open() {
    const node = el('p2pOverlay');
    if (!node) return;
    bindUi();
    node.classList.add('active');
    setStatus('Bereit.');
  }
  function close() {
    const node = el('p2pOverlay');
    if (node) node.classList.remove('active');
    cleanupPeer();
  }

  if (typeof root.addEventListener === 'function') {
    root.addEventListener('federwerk:account-change', () => {
      if (pc) setStatus('P2P beendet. Anmeldung geändert.');
      close();
    });
    root.addEventListener('offline', () => {
      if (pc) setStatus('P2P beendet. Lokales Bearbeiten ist offline möglich.');
      cleanupPeer();
    });
    root.addEventListener('pagehide', cleanupPeer);
    root.addEventListener('DOMContentLoaded', bindUi, { once: true });
  }

  const api = {
    open, close,
    hostOffer, join: joinWithOffer, finishHost,
    encodeSignal, decodeSignal,
    portableBook, manifestOf, planRequests, ensureRemoteFolders, mergeRemoteBook,
    safeFolderPath: folderSegments,
    accountIdOf, sameAccount,
  };
  if (root) root.FederwerkP2P = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
