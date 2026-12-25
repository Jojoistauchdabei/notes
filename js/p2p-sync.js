/* Federwerk P2P-Sync – direkter Abgleich zwischen zwei Geräten ohne Cloud.
 *
 * Transport 1 (Standard): WebRTC DataChannel im lokalen Netzwerk. Der
 * Signalisierungsweg ist bewusst manuell (Offer-/Antwort-Code kopieren), damit
 * kein Signalisierungsserver nötig ist. Es werden keine STUN/TURN-Server
 * verwendet; die Kandidaten sind lokale Host-Kandidaten (WLAN/Hotspot/LAN).
 *
 * Transport 2 (optional): Web Bluetooth (GATT). Ein kompatibler BLE-Peer muss
 * den untenstehenden Service mit Write- und Notify-Charakteristik bereitstellen.
 * Der zentrale Browser verbindet sich, abonniert Notifications und schickt
 * dieselben JSON-Nachrichten zeilenweise (UTF-8) über die Charakteristiken.
 *
 * Abgleich: Beide Seiten senden ihren Manifest (Ordner + Buch-ID/Titel/updatedAt).
 * Anschließend fordert jede Seite nur fehlende oder neuere Bücher an; der Peer
 * liefert sie in Chunks (DataChannel-Nachrichten bleiben klein). Ordner werden
 * über ihren Pfad gemergt und die folderId der Bücher auf lokale IDs gemappt.
 */
(function (root) {
  'use strict';

  const SIGNAL_PREFIX = 'FWP2P1.';
  const CHUNK_SIZE = 24000;
  const MAX_BOOK_CHARS = 48 * 1024 * 1024;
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

  let pc = null, channel = null, activeSession = null, bleDevice = null, bleWrite = null, bound = false;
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
    await sendMessage(session, {
      t: 'hello', v: 1,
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
    const before = s.books.find(b => b && b.id === incoming.id);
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
          catch (e) { session.stats.errors++; }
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
      session.incoming[id] = { total, parts: new Array(total), got: 0, bytes: 0 };
      return;
    }
    if (msg.t === 'chunk') {
      const id = String(msg.id || '');
      const rec = session.incoming[id];
      if (!rec) return;
      const i = Number(msg.i);
      if (!Number.isInteger(i) || i < 0 || i >= rec.total || rec.parts[i] != null || typeof msg.data !== 'string') {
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

  function attachDataChannel(ch) {
    channel = ch;
    ch.onopen = async () => {
      const session = createSession({
        type: 'webrtc',
        send: async (msg) => {
          if (!ch || ch.readyState !== 'open') throw new Error('Datenverbindung nicht offen.');
          ch.send(JSON.stringify(msg));
        },
      });
      try { await beginSession(session); }
      catch (e) { setStatus('P2P-Fehler: ' + (e.message || e)); }
    };
    ch.onmessage = async (ev) => {
      const session = activeSession;
      if (!session) return;
      let msg;
      try { msg = JSON.parse(String(ev.data)); } catch { return; }
      try { await handleMessage(session, msg); }
      catch (e) { session.stats.errors++; setStatus('P2P-Fehler: ' + (e.message || e)); }
    };
    ch.onclose = () => {
      if (!activeSession || activeSession.finished) return;
      setStatus('Verbindung geschlossen.');
    };
    ch.onerror = () => setStatus('Datenverbindung meldet einen Fehler.');
  }

  function cleanupPeer() {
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
    if (typeof RTCPeerConnection === 'undefined') throw new Error('WebRTC wird von diesem Browser nicht unterstützt.');
  }

  async function hostOffer() {
    cleanupPeer();
    requireRtc();
    const connection = new RTCPeerConnection({ iceServers: [] });
    pc = connection;
    const ch = connection.createDataChannel('federwerk', { ordered: true });
    attachDataChannel(ch);
    connection.onconnectionstatechange = () => {
      if (connection.connectionState === 'failed') setStatus('Verbindung fehlgeschlagen (gleiches WLAN/Hotspot?).');
      else if (connection.connectionState === 'connected') setStatus('Verbunden – tausche Bibliotheken …');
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
    connection.ondatachannel = (ev) => attachDataChannel(ev.channel);
    connection.onconnectionstatechange = () => {
      if (connection.connectionState === 'failed') setStatus('Verbindung fehlgeschlagen (gleiches WLAN/Hotspot?).');
      else if (connection.connectionState === 'connected') setStatus('Verbunden – tausche Bibliotheken …');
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

  function decodeBleText(data) {
    if (!data) return '';
    try { return new TextDecoder().decode(data); } catch { return ''; }
  }

  async function connectBluetooth() {
    const bt = root.navigator && root.navigator.bluetooth;
    if (!bt) throw new Error('Web Bluetooth nicht verfügbar (Chromium/Android und HTTPS erforderlich).');
    cleanupPeer();
    setStatus('Bluetooth-Gerät auswählen …');
    let device;
    try {
      device = await bt.requestDevice({ acceptAllDevices: true, optionalServices: [BLE_SERVICE] });
    } catch (e) {
      if (e && e.name === 'NotFoundError') throw new Error('Bluetooth-Auswahl abgebrochen.');
      throw e;
    }
    bleDevice = device;
    setStatus('Verbinde Bluetooth mit ' + (device.name || 'Peer') + ' …');
    const server = await device.gatt.connect();
    let service;
    try { service = await server.getPrimaryService(BLE_SERVICE); }
    catch { throw new Error('Dieser BLE-Peer bietet den Federwerk-Sync-Service nicht an.'); }
    const writeChar = await service.getCharacteristic(BLE_WRITE);
    const notifyChar = await service.getCharacteristic(BLE_NOTIFY);
    bleWrite = writeChar;
    await notifyChar.startNotifications();
    let buffer = '';
    const session = createSession({
      type: 'ble',
      send: async (msg) => {
        const bytes = new TextEncoder().encode(JSON.stringify(msg) + '\n');
        for (let off = 0; off < bytes.length; off += 180) {
          const part = bytes.slice(off, Math.min(bytes.length, off + 180));
          if (writeChar.writeValueWithoutResponse) await writeChar.writeValueWithoutResponse(part);
          else await writeChar.writeValue(part);
        }
      },
    });
    notifyChar.addEventListener('characteristicvaluechanged', (ev) => {
      buffer += decodeBleText(ev.target && ev.target.value);
      let nl;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        handleMessage(session, msg).catch((e) => {
          session.stats.errors++;
          setStatus('P2P-Fehler: ' + (e.message || e));
        });
      }
    });
    device.addEventListener('gattserverdisconnected', () => {
      if (activeSession && activeSession.transport.type === 'ble' && !activeSession.finished) {
        setStatus('Bluetooth-Verbindung getrennt.');
      }
    });
    await beginSession(session);
    setStatus('Bluetooth verbunden – tausche Bibliotheken …');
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
    bind('p2pBtBtn', connectBluetooth);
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
    if (activeSession) activeSession.finished = true;
    activeSession = null;
    if (bleDevice && bleDevice.gatt && bleDevice.gatt.connected) {
      try { bleDevice.gatt.disconnect(); } catch { /* ignore */ }
    }
    bleDevice = null; bleWrite = null;
  }

  if (typeof root.addEventListener === 'function') {
    root.addEventListener('DOMContentLoaded', bindUi, { once: true });
  }

  const api = {
    open, close,
    hostOffer, join: joinWithOffer, finishHost, connectBluetooth,
    encodeSignal, decodeSignal,
    portableBook, manifestOf, planRequests, ensureRemoteFolders, mergeRemoteBook,
    safeFolderPath: folderSegments,
    BLE_SERVICE, BLE_WRITE, BLE_NOTIFY,
  };
  if (root) root.FederwerkP2P = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
