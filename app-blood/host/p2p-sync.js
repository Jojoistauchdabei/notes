/* Huelle um Blood (src/p2p.blood, src/p2p_view.blood). Schnittstelle wie js/p2p-sync.js.
 *
 * In Blood: Verbindungscodes, Fingerabdruck, der Automat aus Paarung, Kontopruefung,
 * Fristen, Nachrichtenfolge und Mengengrenzen, Abgleichsplan, Konfliktentscheidung, Dialog.
 * Hier: WebRTC, fetch, Timer, Uhr und die Buecher selbst - bis 48 MB JSON wandern nicht
 * hinueber, nur Laenge und Nummer jedes Teils.
 *
 * Auftraege des Automaten laufen streng nacheinander; wirft einer, wird getrennt. */
(function (root) {
  'use strict';
  const inNode = typeof module !== 'undefined' && module.exports;
  const B = inNode ? require('./bridge.js') : root.FederBlood;
  const Dom = inNode ? null : root.FederDom;
  const OPEN = 500, STEP = 501, CLOSE = 502, CALL = 572;

  const CHUNK_SIZE = 24000;
  const MAX_BOOK_CHARS = 48 * 1024 * 1024;

  const call = (f, args) => B.callText(CALL, JSON.stringify(Object.assign({ f }, args)));
  // JSON kennt kein Unendlich; Zeitstempel fremder Geraete koennen es sein.
  const num = (v) => (Number.isFinite(v) ? v : v === Infinity ? Number.MAX_VALUE : v === -Infinity ? -Number.MAX_VALUE : null);

  /* ---------- reine, testbare Helfer ---------- */

  function encodeSignal(desc) {
    if (!desc || typeof desc !== 'object' || !desc.sdp || !desc.type) throw new Error('Ungültige Signalisierung');
    return call('encode', { s: JSON.stringify({ type: String(desc.type), sdp: String(desc.sdp) }) });
  }
  function decodeSignal(code) {
    const [fault, type, sdp] = JSON.parse(call('decode', { s: String(code == null ? '' : code) }));
    if (fault) throw new Error(fault);
    return { type, sdp };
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
  function manifestOf(books) {
    const out = [];
    for (const b of (Array.isArray(books) ? books : [])) {
      if (!b || !b.id || b._guestSession) continue;
      out.push({
        id: String(b.id),
        title: String(b.title || ''),
        updatedAt: Number(b.updatedAt) || 0,
      });
    }
    return out;
  }
  function planRequests(localManifest, remoteManifest) {
    const rows = (list) => (Array.isArray(list) ? list : []).filter((r) => r && r.id)
      .map((r) => ({ id: String(r.id), at: num(Number(r.updatedAt) || 0) }));
    return JSON.parse(call('plan', { local: rows(localManifest), remote: rows(remoteManifest) }));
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
  function ensureRemoteFolders(localFolders, remoteFolders, foldersApi) {
    const api = foldersApi || root.GrimoireFolders;
    if (!api || typeof api.createFolder !== 'function') throw new Error('Ordnerverwaltung nicht verfügbar');
    const list = Array.isArray(localFolders) ? localFolders : [];
    const map = Object.create(null);
    const remote = cleanFolders(remoteFolders);
    const paths = JSON.parse(call('folders', { folders: remote }));
    const withPath = remote.map((folder, i) => ({ folder, segs: paths[i] }))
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
    const { p2pBase: base, serverRev = 0 } = clean;
    delete clean.serverRev;
    clean.p2pBase = Number(clean.updatedAt) || 0;
    if (existing) {
      const meta = root.FederwerkSync?.loadRowMap()[existing.id] || {};
      const exact = (v) => (typeof v === 'number' ? num(v) : null);
      const action = call('book', {
        mine: num(Number(existing.updatedAt) || 0), theirs: num(Number(clean.updatedAt) || 0),
        mineBase: exact(existing.p2pBase), theirBase: exact(base),
        syncedAt: exact(meta.syncedLocalMs), serverRev: num(Number(serverRev)), knownRev: num(Number(meta.remoteUpdatedAtMs)),
      });
      if (action === 'skip') return { action: 'skipped', book: existing };
      if (action === 'copy') {
        const sync = root.FederwerkSync;
        const copy = cloneClean(existing);
        delete copy.cloudRowId;
        copy.id = 'k' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
        copy.title = sync.makeConflictTitle(existing.title, Date.now());
        state.books.splice(state.books.indexOf(existing) + 1, 0, copy);
        sync.recordConflictCopies([{ id: copy.id, title: copy.title, sourceId: existing.id }]);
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

  /* ---------- Dialog ---------- */

  let pc = null, channel = null, session = null, bound = false, ui = null;
  function doc() { return typeof document !== 'undefined' ? document : null; }
  function el(id) { const d = doc(); return d ? d.getElementById(id) : null; }
  function dialog() {
    const node = el('p2pOverlay');
    if (!ui && Dom && node && node.ownerDocument) ui = Dom.mount(node, 'p2p-dialog');
    return ui;
  }
  function setStatus(text) {
    const d = dialog(), node = el('p2pStatus');
    if (d) d.send('status', { text });
    else if (node) node.textContent = text;
  }
  function showCode(which, id, text) {
    const d = dialog(), node = el(id);
    if (d) d.send(which, { text });
    else if (node) node.value = text;
  }
  function state() {
    const s = root.state;
    return (s && Array.isArray(s.books)) ? s : null;
  }

  /* ---------- Sitzung: fuehrt die Auftraege aus src/p2p.blood aus ---------- */

  const quietly = (name, ...args) => { if (typeof root[name] === 'function') { try { root[name](...args); } catch { /* ignore */ } } };

  function attachDataChannel(connection, ch) {
    if (connection !== pc || channel || ch.label !== 'federwerk' || !ch.ordered) {
      ch.close();
      return;
    }
    channel = ch;
    const machine = B.callText(OPEN, 'p2p-session');
    let gone = false, finished = false, timer = 0, pending = Promise.resolve();
    let raw = null;        // die gerade bearbeitete Nachricht
    let incoming = null;   // das gerade gepruefte Buch
    let folderMap = Object.create(null);
    const parts = new Map(); // Buch-ID -> Textteile
    const current = () => pc === connection && channel === ch && ch.readyState === 'open';

    session = {
      end() { // Verbindung weg: alles Weitere wird verweigert
        if (gone) return;
        gone = true;
        clearInterval(timer);
        B.callText(CLOSE, machine);
      },
    };
    const step = (msg, data) => (gone ? [{ run: 'deny', args: {}, reply: '' }]
      : JSON.parse(B.callText(STEP, JSON.stringify({ h: machine, msg, data: { now: performance.now(), ...data } }))).fx);
    async function drive(msg, data) {
      for (const { run, args, reply } of step(msg, data)) {
        let result = perform[run](args);
        if (result && result.then) result = await result;
        if (reply) await drive(reply, result);
      }
    }
    function reject() {
      if (ch !== channel) return;
      cleanupPeer();
      // Schliesst die Gegenseite nach getaner Arbeit, meldet der Browser das als Fehler.
      if (finished) return;
      setStatus('P2P beendet. Beide Geräte müssen online und im selben Konto angemeldet sein.');
    }
    function enqueue(fn) {
      pending = pending.then(async () => { if (current()) await fn(); }).catch(reject);
    }

    async function authorize(body) {
      // Never send pairing challenges to a configurable third-party API.
      const base = root.FederwerkApi.cfg().base || location.origin;
      if (base !== location.origin || !navigator.onLine) throw new Error('Anmeldung nicht verfügbar.');
      const response = await fetch('/api/p2p', {
        method: 'POST', credentials: 'same-origin', redirect: 'error', cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error('Paarung abgelehnt.');
      const result = await response.json();
      if (!current()) throw new Error('Verbindung beendet.');
      if (body.action === 'issue') return { challenge: result?.challenge };
      return {
        ok: !!result?.ok, user: !!result?.userId,
        owner: localStorage.getItem('federwerkSyncOwnerV1') || '', claim: JSON.stringify([base, result?.userId]),
      };
    }
    /* Senden nur gepaart und mit frischer Bestaetigung; das entscheidet der Automat. */
    async function send(msg) {
      try {
        await drive('send', { t: msg.t });
        ch.send(JSON.stringify(msg));
      } catch (e) {
        if (!gone) await drive('failed');
        throw e;
      }
    }
    async function sendBook(book) {
      if (typeof root.flushLibraryBeforeSwitch === 'function') await root.flushLibraryBeforeSwitch();
      let source = book;
      if (root.GrimoireStore && typeof root.GrimoireStore.inlineBook === 'function') {
        source = await root.GrimoireStore.inlineBook(book);
      }
      const serverRev = root.FederwerkSync?.loadRowMap()[book.id]?.remoteUpdatedAtMs;
      const json = JSON.stringify({ ...portableBook(source), serverRev });
      if (json.length > MAX_BOOK_CHARS) throw new Error('Buch ist für P2P zu groß.');
      const chunks = Math.max(1, Math.ceil(json.length / CHUNK_SIZE));
      await send({ t: 'bookStart', id: book.id, chunks, updatedAt: Number(book.updatedAt) || 0 });
      for (let i = 0; i < chunks; i++) {
        await send({ t: 'chunk', id: book.id, i, data: json.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE) });
      }
      await send({ t: 'bookEnd', id: book.id });
      await drive('book-sent');
    }

    const perform = {
      deny() { throw new Error('Keine Paarung.'); },
      reject() { reject(); throw new Error('Getrennt.'); },
      close() { cleanupPeer(); },
      status({ text }) { setStatus(text); },
      async authorize(body) {
        try { return await authorize(body); } catch (e) { reject(); throw e; }
      },
      transmit(msg) { ch.send(JSON.stringify(msg)); },
      send,
      timer({ kind }) {
        clearInterval(timer);
        finished = kind === 'done'; // Abgleich in beide Richtungen fertig
        if (kind === 'pairing') timer = setTimeout(reject, 30000);
        else if (kind === 'done') timer = setTimeout(() => { if (current()) cleanupPeer(); }, 10000);
        else timer = setInterval(() => { drive('beat').catch(reject); }, 4000);
      },
      async begin() {
        if (typeof root.flushLibraryBeforeSwitch === 'function') await root.flushLibraryBeforeSwitch();
        const s = state();
        if (!s) { setStatus('Lokale Bibliothek ist noch nicht geladen.'); return; }
        try { root.GrimoireFolders?.ensureFolders?.(s); } catch { /* ignore */ }
        await send({ t: 'hello', v: 1, folders: cleanFolders(s.folders), manifest: manifestOf(s.books) });
        setStatus('Verbunden – vergleiche Bibliotheken …');
      },
      async plan() {
        const s = state();
        if (!s) return { state: false };
        const api = root.GrimoireFolders, res = { state: true, folders: 0, failed: false };
        if (api && api.createFolder) {
          try {
            if (api.ensureFolders) api.ensureFolders(s);
            const merged = ensureRemoteFolders(s.folders, raw.folders, api);
            folderMap = merged.map;
            res.folders = merged.created;
            if (merged.created && typeof root.persistNow === 'function') {
              root.persistNow();
              if (typeof root.flushLibraryBeforeSwitch === 'function') await root.flushLibraryBeforeSwitch();
            }
          } catch { res.failed = true; }
        }
        res.ids = planRequests(manifestOf(s.books), raw.manifest);
        return res;
      },
      async books() {
        const s = state();
        const ids = Array.isArray(raw.ids) ? raw.ids.filter(x => typeof x === 'string').slice(0, 2000) : [];
        for (const id of s ? ids : []) {
          const book = s.books.find(b => b && b.id === id && !b._guestSession);
          if (!book) continue;
          try { await sendBook(book); }
          catch (e) { if (gone) throw e; await drive('failed'); }
        }
      },
      expect({ id }) { parts.set(id, []); },
      forget({ id }) { parts.delete(id); },
      store({ id }) { parts.get(id)[Number(raw.i)] = raw.data; },
      parse({ id }) {
        const json = parts.get(id).join('');
        parts.delete(id);
        try { incoming = JSON.parse(json); } catch { return { id, ok: false }; }
        const s = state();
        return { id, ok: true, state: !!s, same: incoming?.id === id, guest: !!s && s.books.some(b => b.id === id && b._guestSession) };
      },
      async take() {
        try {
          const res = mergeRemoteBook(state(), incoming, folderMap);
          if (res.action !== 'skipped') {
            if (root.GrimoireStore && root.GrimoireStore.extractBook) {
              try { await root.GrimoireStore.extractBook(res.book); } catch { /* Bilder bleiben inline */ }
            }
            if (typeof root.persistNow === 'function') {
              root.persistNow();
              if (typeof root.flushLibraryBeforeSwitch === 'function') await root.flushLibraryBeforeSwitch();
            }
            for (const name of ['renderLibrary', 'renderAll']) quietly(name);
          }
          return { action: res.action };
        } catch (e) { return { action: '', fault: String((e && e.message) || e) }; }
        finally { incoming = null; }
      },
    };

    ch.onopen = () => enqueue(async () => {
      const { type, sdp } = connection.localDescription;
      await drive('open', { role: type, local: sdp, remote: connection.remoteDescription.sdp });
    });
    ch.onmessage = ev => enqueue(async () => {
      const m = raw = JSON.parse(ev.data);
      if (!m || typeof m !== 'object') return reject();
      const text = typeof m.data === 'string', str = (v) => (typeof v === 'string' ? v : '');
      // Nur Angaben ueber die Nachricht: Inhalte bleiben hier.
      await drive('message', {
        t: str(m.t), value: str(m.value), id: String(m.id || ''),
        v1: m.v === 1, account: 'account' in m, lists: Array.isArray(m.manifest) && Array.isArray(m.folders),
        chunks: num(Number(m.chunks) || 0), i: num(Number(m.i)), text, len: text ? m.data.length : 0,
      });
    });
    ch.onclose = () => {
      if (channel !== ch) return;
      drive('closed').catch(() => {}); // Meldung, falls der Abgleich nicht fertig war
      cleanupPeer();
    };
    ch.onerror = reject;
  }

  function cleanupPeer() {
    if (session) session.end();
    session = null;
    try { if (channel) channel.close(); } catch { /* ignore */ }
    try { if (pc) pc.close(); } catch { /* ignore */ }
    channel = null; pc = null;
  }

  function waitForIce(connection) {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        resolve(connection.localDescription);
      };
      const timer = setTimeout(done, 7000);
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
    showCode('offer-out', 'p2pOfferOut', encodeSignal({ type: desc.type, sdp: desc.sdp }));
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
    showCode('answer-out', 'p2pAnswerOut', encodeSignal({ type: local.type, sdp: local.sdp }));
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
    if (bound || !Dom) return;
    bound = true;
    const bind = (name, fn) => Dom.handle('p2p-' + name, () => {
      Promise.resolve().then(fn).catch((e) => setStatus((e && e.message) || String(e)));
    });
    bind('host', hostOffer);
    bind('join', joinWithOffer);
    bind('finish', finishHost);
    bind('copy-offer', () => copyField('p2pOfferOut'));
    bind('copy-answer', () => copyField('p2pAnswerOut'));
    bind('close', close);
  }

  function open() {
    const d = dialog();
    if (!d) return;
    bindUi();
    d.send('open');
  }
  function close() {
    if (ui) ui.send('close');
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
  };
  if (root) root.FederwerkP2P = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
