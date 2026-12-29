/* Federwerk: Client-Transport fuer den eigenen Server (server/).
 *
 * Ersetzt die bisherige Appwrite-Schicht. Zwei Dinge fallen weg:
 *
 * - das Session-Secret im localStorage samt X-Appwrite-Session-Header. Jetzt
 *   ein HttpOnly-Cookie; der Browser haengt es von selbst an. Genau deshalb
 *   gibt es hier keine authHeaders()-Funktion mehr - es gibt nichts zu setzen.
 * - der Cookie-Fallback (X-Fallback-Cookies) fuer den Tauri-WebView, der
 *   Third-Party-Cookies verliert. Auf eigenem Origin faellt das weg.
 *
 * Und eines kommt dazu: der Pfad ist meistens leer, also Same-Origin. Das
 * ist Absicht - dadurch greifen die Service-Worker-Regeln aus sw.js auch fuer
 * die API, und der Browser schickt das Cookie ohne Sonderbehandlung mit.
 *
 * Konfiguration: leer = gleicher Origin. Ueberschreiben mit
 *   localStorage['federwerkApiV1'] = { base: 'http://192.168.1.97:8080' }
 * oder bequem einmalig ueber die Adresszeile:
 *   index.html?api=http://192.168.1.97:8080
 */
(function () {
  'use strict';

  const CFG_KEY = 'federwerkApiV1';

  function cfg() {
    let base = '';
    try {
      const q = new URLSearchParams(location.search).get('api');
      if (q) { base = q; try { lsSet({ base: q }); } catch { /* ignore */ } }
      else {
        const raw = lsGet(null);
        if (raw && raw.base) base = String(raw.base);
      }
    } catch { /* location nicht verfuegbar (Node-Tests) */ }
    return { base: String(base || '').replace(/\/+$/, '') };
  }

  // Injizierbarer Speicher fuer Tests - wie im Rest des Repos.
  let lsBackend = null;
  function ls() {
    if (lsBackend) return lsBackend;
    try { if (typeof localStorage !== 'undefined') return localStorage; } catch { /* ignore */ }
    return null;
  }
  function lsGet(fallback) {
    const s = ls();
    if (!s) return fallback;
    try { const v = s.getItem(CFG_KEY); return v == null ? fallback : JSON.parse(v); }
    catch { return fallback; }
  }
  function lsSet(val) {
    const s = ls();
    if (!s) return;
    try { s.setItem(CFG_KEY, JSON.stringify(val)); } catch { /* ignore */ }
  }

  /* Ein Aufruf. Wirft bei Fehlern ein Error mit .status, damit die Aufrufer
   * zwischen 401 (nicht angemeldet) und 500 (Server kaputt) unterscheiden
   * koennen - das alte rest() machte das genauso. */
  const scope = globalThis.FederwerkScope;
  function checkScope() {
    if (scope && !scope.active()) throw new Error('Konto gewechselt.');
  }
  async function accountFetch(url, options) {
    checkScope();
    if (!scope) return fetch(url, options);
    if (scope.base !== cfg().base) throw new Error('Server gewechselt. Bitte neu laden.');
    const auth = url.startsWith(scope.base + '/api/auth/') || url === scope.base + '/api/health';
    if (!auth && !scope.id) throw Object.assign(new Error('Nicht angemeldet.'), {status:401});
    if (!auth || (scope.id && url.endsWith('/auth/logout'))) options.headers['X-Federwerk-Account'] = scope.id;
    const r = await fetch(url, {...options, signal:scope.signal});
    checkScope();
    if (!auth && r.status === 401) void scope.leave();
    return r;
  }

  async function call(method, path, body, opts = {}) {
    const { base } = cfg();
    const headers = {};
    let payload;
    if (body instanceof FormData) {
      payload = body; // Browser setzen den Multipart-Boundary selbst
    } else if (body !== undefined) {
      payload = JSON.stringify(body);
      headers['Content-Type'] = 'application/json';
    }
    for (const [k, v] of Object.entries(opts.headers || {})) headers[k] = v;

    const r = await accountFetch(base + path, { method, headers, body: payload, credentials: 'same-origin' });
    if (r.status === 204 || r.status === 205) return null;

    const ct = r.headers.get('content-type') || '';
    const data = ct.includes('json') ? await r.json().catch(() => ({})) : await r.arrayBuffer();
    checkScope();
    if (!r.ok) {
      const e = new Error((data && data.error) || ('HTTP ' + r.status));
      e.status = r.status;
      e.body = data;
      throw e;
    }
    return data;
  }

  // Sync traffic must survive slow responses and transient gateway/network
  // failures. Fetch itself has no deadline; retry interrupted sync requests
  // forever with bounded backoff, while auth/validation errors still surface.
  async function retrySync(run) {
    let pause = 1000;
    for (;;) {
      try { return await run(); }
      catch (e) {
        const status = Number(e && e.status);
        const retryable = !status || status >= 500 || status === 408 || status === 425 || status === 429;
        if (!retryable || e.corrupt || (scope && !scope.active())) throw e;
        await new Promise(resolve => setTimeout(resolve, pause));
        pause = Math.min(pause * 2, 30000);
      }
    }
  }
  async function syncCall(method, path, body, opts = {}) {
    return retrySync(async () => {
      const { base } = cfg();
      const headers = {};
      let payload;
      if (body instanceof FormData) payload = body;
      else if (body !== undefined) { payload = JSON.stringify(body); headers['Content-Type'] = 'application/json'; }
      for (const [k, v] of Object.entries(opts.headers || {})) headers[k] = v;
      const r = await accountFetch(base + path, { method, headers, body: payload, credentials: 'same-origin' });
      if (r.status === 204 || r.status === 205) return null;
      const ct = r.headers.get('content-type') || '';
      const data = ct.includes('json') ? await r.json() : await r.arrayBuffer();
      checkScope();
      if (!r.ok) throw Object.assign(new Error((data && data.error) || ('HTTP ' + r.status)), { status: r.status, body: data });
      return data;
    });
  }

  /* ---- Auth ---- */

  async function session() {
    if (scope && !scope.id) return null;
    try {
      const user = (await call('GET', '/api/auth/me')).user;
      if (scope && user.id !== scope.id) { void scope.leave(); return null; }
      return user;
    } catch (e) {
      if (e?.status !== 401) throw e;
      if (scope?.id) void scope.leave();
      return null;
    }
  }
  async function authenticate(action, data) {
    const result = await call('POST', '/api/auth/' + action, data);
    if (scope && result.user?.id !== scope.id) scope.change(false, result.user.id);
    return result;
  }
  const login = (email, password) => authenticate('login', { email, password });
  const register = (email, password, name) => authenticate('register', { email, password, name });
  async function logout() {
    let pending = true;
    try {
      const result = await call('POST', '/api/auth/logout');
      pending = false;
      return result;
    } finally { if (scope?.active()) scope.change(pending); }
  }

  /* ---- Dokumente und Ordner ---- */
  // Kennung dieser geladenen Seite: Der Server meldet ihr eigene Schreibzugriffe
  // nicht zurueck. Nur im Speicher, ein duplizierter Tab braucht eine eigene.
  const clientId = Array.from(crypto.getRandomValues(new Uint32Array(4)), n => n.toString(16).padStart(8, '0')).join('');
  const own = { headers: { 'X-Federwerk-Client': clientId } };
  const listDocs = async (since, limit, metadata = false) => {
    const j = await syncCall('GET', '/api/docs?since=' + encodeURIComponent(Number(since) || 0) +
      (limit ? '&limit=' + limit : '') + (metadata ? '&metadata=1' : ''));
    if (!Array.isArray(j && j.items)) throw new Error('Unvollständige Dokumentliste vom Server.');
    return j.items;
  };
  const getDoc = (id) => syncCall('GET', '/api/docs/' + encodeURIComponent(id)).then((j) => j.doc);
  const putDoc = (doc) => syncCall('PUT', '/api/docs', doc, own).then((j) => j.doc);
  const deleteDoc = (id) => syncCall('DELETE', '/api/docs/' + encodeURIComponent(id), undefined, own);

  const listFolders = async () => {
    const j = await syncCall('GET', '/api/folders');
    if (!Array.isArray(j && j.items)) throw new Error('Unvollständige Ordnerliste vom Server.');
    return j.items;
  };
  const putFolder = (f) => syncCall('PUT', '/api/folders', f, own).then((j) => j.folder);
  const deleteFolder = (id) => syncCall('DELETE', '/api/folders/' + encodeURIComponent(id), undefined, own);

  /* ---- Dateien ---- */

  /* Der Server prueft den Inhalt gegen den Namen und lehnt Abweichung mit 422
   * ab. Ein still akzeptierter Bild-Bit-Fehler waere der schlimmste Fall:
   * kaputte Bilder, die erst Wochen spaeter auffallen. */
  async function putFile(sha256, mime, bytes) {
    const fd = new FormData();
    fd.append('sha256', sha256);
    fd.append('mime', mime || 'application/octet-stream');
    fd.append('file', new Blob([bytes]), 'blob');
    return syncCall('POST', '/api/files', fd);
  }
  async function getFile(sha256) {
    return retrySync(async () => {
      const { base } = cfg();
      const r = await accountFetch(base + '/api/files/' + encodeURIComponent(sha256), { headers:{}, credentials: 'same-origin' });
      if (r.status === 404 || r.status === 410) throw Object.assign(new Error('Datei unbekannt.'), { status: r.status });
      if (r.status === 500) throw Object.assign(new Error('Datei auf dem Server beschaedigt.'), { status: 500, corrupt: true });
      if (!r.ok) throw Object.assign(new Error('HTTP ' + r.status), { status: r.status });
      const bytes = new Uint8Array(await r.arrayBuffer());
      checkScope();
      return { bytes, mime: r.headers.get('content-type') || '' };
    });
  }
  const listFiles = async () => {
    const j = await syncCall('GET', '/api/files');
    if (!Array.isArray(j && j.items)) throw new Error('Unvollständige Dateiliste vom Server.');
    return j.items;
  };

  /* ---- Freigaben (Liveshare) ---- */
  // Anonymous guest credentials stay in memory, are never cookies and always
  // go to the current HTTPS origin (not a configurable API host or a query).
  async function guestCall(method, path, body, token) {
    const headers = {};
    if (token) headers.Authorization = 'Bearer ' + token;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const r = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store' });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(data.error || 'Gastfreigabe fehlgeschlagen'), { status: r.status });
    return data;
  }
  const guestWebCreate = input => call('POST', '/api/guest-web-shares', input);
  const guestWebContent = token => guestCall('GET', '/api/guest-web/content', undefined, token);
  const guestWebStatus = token => guestCall('GET', '/api/guest-web/status', undefined, token);
  const sharedOfficeList = (bookId) => call('GET','/api/shared-office'+(bookId?'?bookId='+encodeURIComponent(bookId):'')).then(j=>j.items);
  const sharedOfficeCreate = input => call('POST','/api/shared-office',input);
  const sharedOfficeGet = id => call('GET','/api/shared-office/'+encodeURIComponent(id)).then(j=>j.copy);
  const sharedOfficeSave = (id,input) => call('PUT','/api/shared-office/'+encodeURIComponent(id),input).then(j=>j.copy);
  const sharedOfficeInvite = (id,input) => call('POST','/api/shared-office/'+encodeURIComponent(id)+'/invite',input);
  const sharedOfficeLinks = id => call('GET','/api/shared-office/'+encodeURIComponent(id)+'/links').then(j=>j.items);
  const guestOfficeGet = token => guestCall('GET','/api/guest-office/content',undefined,token).then(j=>j.copy);
  const guestOfficeSave = (token,input) => guestCall('PUT','/api/guest-office/content',input,token).then(j=>j.copy);
  const guestShareList = () => call('GET', '/api/guest-shares').then(j => j.items);
  const guestShareCreate = (input) => call('POST', '/api/guest-shares', input);
  const guestJoin = (invitationToken) => guestCall('POST', '/api/guest/join', { invitationToken });
  const guestEvents = (token, after, limit) => guestCall('GET', '/api/guest/events?after=' +
    encodeURIComponent(Number(after) || 0) + '&limit=' + encodeURIComponent(limit || 200), undefined, token);
  const guestAppend = (token, ev) => guestCall('POST', '/api/guest/events', ev, token);

  const shareCreate = (input) => call('POST', '/api/shares', input).then((j) => j.share);
  const shareGet = (code) => call('GET', '/api/shares/' + encodeURIComponent(code)).then((j) => j.share);
  const sharePatch = (code, input) => call('PATCH', '/api/shares/' + encodeURIComponent(code), input).then((j) => j.share);
  const shareRevoke = (code) => call('DELETE', '/api/shares/' + encodeURIComponent(code));
  const shareList = () => call('GET', '/api/shares').then((j) => j.items);
  const shareEvents = (code, after, limit) =>
    call('GET', '/api/shares/' + encodeURIComponent(code) + '/events?after=' + (Number(after) || 0) +
                (limit ? '&limit=' + limit : ''));
  const shareAppend = (code, ev) =>
    call('POST', '/api/shares/' + encodeURIComponent(code) + '/events', ev);

  /* ---- Lernen: Mission-Fortschritt (XP / Level / Streak) -> Federwerk ---- */
  const saveLearnProgress = (p) => call('PUT', '/api/learn/progress', p).then((j) => j.progress);
  const listLearnProgress = () => call('GET', '/api/learn/progress').then((j) => j.progress);

  /* ---- Stundenplan (WebUntis, serverseitiger Proxy) ---- */
  const timetableConfig = () => call('GET', '/api/timetable/config').then((j) => j.config);
  const saveTimetableConfig = (input) =>
    call('PUT', '/api/timetable/config', input).then((j) => j.config);
  const testTimetableConfig = (input) => call('POST', '/api/timetable/test', input);
  const deleteTimetableConfig = () =>
    call('DELETE', '/api/timetable/config').then((j) => j.config);
  const saveTimetablePreferences = (input) =>
    call('PUT', '/api/timetable/preferences', input).then((j) => j.config);
  const timetableCurrent = (opts) => {
    const o = opts || {};
    const q = new URLSearchParams();
    if (o.date) q.set('date', o.date);
    if (o.from) q.set('from', o.from);
    if (o.to) q.set('to', o.to);
    if (o.refresh) q.set('refresh', '1');
    const qs = q.toString();
    return call('GET', '/api/timetable/current' + (qs ? '?' + qs : ''));
  };

  /* ---- IServ workspace ---- */
  const iservConfig = (checkAddress = false) => call('GET', '/api/iserv/config' + (checkAddress ? '?checkAddress=1' : '')).then((j) => j.config);
  const iservConnect = (input) => call('POST', '/api/iserv/connect', input).then((j) => j.config);
  const iservDisconnect = () => call('POST', '/api/iserv/disconnect');
  const iservList = (area, opts) => {
    const q = new URLSearchParams(opts || {});
    return call('GET', '/api/iserv/' + encodeURIComponent(area) + (q.size ? '?' + q : ''));
  };
  const iservPreview = (filePath) => call('GET', '/api/iserv/preview?path=' + encodeURIComponent(filePath));
  const iservSendMessage = (roomId, text, attachment) => call('POST', '/api/iserv/messages/send', { roomId, text, attachment });
  const iservMatrixSession = () => call('GET', '/api/iserv/matrix-session');
  const iservSendEmail = (input) => call('POST', '/api/iserv/email/send', input);
  const iservSubmitTask = (path, attachment, comment) => call('POST', '/api/iserv/tasks/submit', { path, attachment, comment });

  /* ---- Live-Kanal ----
   *
   * SSE statt WebSocket: Reconnect, Last-Event-ID und die HTTP-Semantik sind
   * schon drin, das alte handgebaute Ping/Reconnect-Geraet entfaellt. Der
   * Kanal traegt bewusst keine Nutzdaten, sondern nur "zieh nach" - die
   * Daten kommen immer ueber einen regulaeren GET.
   */
  function subscribe(channels, shareId, onChange) {
    if (typeof EventSource === 'undefined') throw new Error('kein EventSource');
    const { base } = cfg();
    const url = base + '/api/events?channels=' + encodeURIComponent((channels || []).join(',')) +
                '&client=' + clientId +
                (shareId ? '&share=' + encodeURIComponent(shareId) : '');
    checkScope();
    const es = new EventSource(url, { withCredentials: true });
    scope?.signal.addEventListener('abort', () => es.close(), {once:true});
    es.addEventListener('change', (ev) => {
      if (scope && !scope.active()) return;
      try { onChange(JSON.parse(ev.data)); } catch { onChange({}); }
    });
    return {
      es,
      status: () => (es.readyState === 1 ? ' verbunden' : es.readyState === 2 ? ' geschlossen' : ' verbindet'),
      close: () => { try { es.close(); } catch { /* ignore */ } },
    };
  }

  const health = () => call('GET', '/api/health');

  const api = {
    cfg, call, session, login, register, logout,
    async pairDevice(button) {
      const out=document.getElementById('pairCode');
      button.disabled=true;
      try {
        const {code}=await call('POST','/api/mobile/pair',{});
        out.textContent='Einmalcode für dein iPad (5 Minuten gültig) '+code;
        setTimeout(()=>{if(out.textContent.includes(code))out.textContent=''},300000);
      } catch(e) {out.textContent=e.message}
      finally {button.disabled=false}
    },
    listDocs, getDoc, putDoc, deleteDoc,
    listFolders, putFolder, deleteFolder,
    putFile, getFile, listFiles,
    shareCreate, shareGet, sharePatch, shareRevoke, shareList, shareEvents, shareAppend,
    sharedOfficeList, sharedOfficeCreate, sharedOfficeGet, sharedOfficeSave, sharedOfficeInvite, sharedOfficeLinks, guestOfficeGet, guestOfficeSave,
    guestShareCreate, guestShareList, guestWebCreate, guestWebContent, guestWebStatus, guestJoin, guestEvents, guestAppend,
    subscribe, health,
    saveLearnProgress, listLearnProgress,
    timetableConfig, saveTimetableConfig, testTimetableConfig,
    deleteTimetableConfig, saveTimetablePreferences, timetableCurrent,
    iservConfig, iservConnect, iservDisconnect, iservList, iservPreview, iservSendMessage, iservMatrixSession, iservSendEmail, iservSubmitTask,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else if (typeof window !== 'undefined') window.FederwerkApi = api;
})();
