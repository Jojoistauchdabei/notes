/* Federwerk: Client-Transport fuer den eigenen Server (server/).
 *
 * Die Session steckt in einem HttpOnly-Cookie, das der Browser von selbst
 * anhaengt - deshalb gibt es hier nichts an Auth-Headern zu setzen.
 *
 * Der Pfad ist meistens leer, also Same-Origin. Das ist Absicht - dadurch
 * greifen die Service-Worker-Regeln aus sw.js auch fuer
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
    if (scope?.native) return {base:''};
    let base = '';
    try {
      const q = new URLSearchParams(location.search).get('api');
      if (q) { base = q; try { localStorage.setItem(CFG_KEY, JSON.stringify({ base: q })); } catch { /* ignore */ } }
      else {
        const raw = JSON.parse(localStorage.getItem(CFG_KEY));
        if (raw && raw.base) base = String(raw.base);
      }
    } catch { /* Speicher gesperrt oder defekt, location fehlt (Node-Tests) */ }
    return { base: String(base || '').replace(/\/+$/, '') };
  }

  /* Ein Aufruf. Wirft bei Fehlern ein Error mit .status, damit die Aufrufer
   * zwischen 401 (nicht angemeldet) und 500 (Server kaputt) unterscheiden
   * koennen - das alte rest() machte das genauso. */
  const scope = globalThis.FederwerkScope;
  function checkScope() {
    if (scope && !scope.active()) throw new Error('Konto gewechselt.');
  }
  /* Antwortzeit kleiner, regelmaessiger Anfragen. Sie reist mit der naechsten davon
   * zum Server und erscheint dort in der Verwaltungsansicht. */
  const PINGED = /^\/api\/(ping$|guest\/events\?|guest-web\/status$|shares\/[^/]+\/events\?)/;
  let lastPing = 0;
  async function timed(path, headers, run) {
    if (!PINGED.test(path)) return run();
    if (lastPing) headers['X-Federwerk-Ping'] = String(lastPing);
    lastPing = 0;
    const started = performance.now();
    const r = await run();
    lastPing = Math.max(1, Math.round(performance.now() - started));
    return r;
  }
  let sessionVerification;
  async function accountFetch(url, options) {
    checkScope();
    if (!scope) return fetch(url, options);
    if (scope.base !== cfg().base) throw new Error('Server gewechselt. Bitte neu laden.');
    const auth = url.startsWith(scope.base + '/api/auth/') || url === scope.base + '/api/health';
    if (!auth && !scope.id) throw Object.assign(new Error('Nicht angemeldet.'), {status:401});
    if (!auth || (scope.id && url.endsWith('/auth/logout'))) options.headers['X-Federwerk-Account'] = scope.id;
    const r = await fetch(url, {...options, signal:scope.signal});
    checkScope();
    // IServ and other integrations can reject their own credentials while
    // Federwerk is still signed in. Only session() can confirm a scope change.
    if (!auth && r.status === 401) {
      sessionVerification ??= session().finally(() => { sessionVerification = null; });
      try { await sessionVerification; } catch { /* preserve the original service error */ }
    }
    return r;
  }

  async function call(method, path, body, { strictJson = false, headers: extra } = {}) {
    const { base } = cfg();
    const headers = { ...extra };
    let payload;
    if (body instanceof FormData) {
      payload = body; // Browser setzen den Multipart-Boundary selbst
    } else if (body !== undefined) {
      payload = JSON.stringify(body);
      headers['Content-Type'] = 'application/json';
    }

    const r = await timed(path, headers, () => accountFetch(base + path, { method, headers, body: payload, credentials: 'same-origin' }));
    if (r.status === 204 || r.status === 205) return null;

    const ct = r.headers.get('content-type') || '';
    const data = ct.includes('json')
      ? await (strictJson ? r.json() : r.json().catch(() => ({})))
      : await r.arrayBuffer();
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
  // Strenges JSON: eine abgeschnittene Antwort muss den Retry ausloesen.
  const syncCall = (method, path, body, opts) => retrySync(() => call(method, path, body, { ...opts, strictJson: true }));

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
    // Before scope.change: it reloads the page.
    globalThis.posthog?.capture(action === 'register' ? 'user_signed_up' : 'user_logged_in', { method: 'password' });
    if (scope && result.user?.id !== scope.id) scope.change(false, result.user.id);
    return result;
  }
  const login = (email, password) => authenticate('login', { email, password });
  const register = (email, password, name) => authenticate('register', { email, password, name });
  async function logout() {
    // An anonymous page may be waiting for an owner-bound offline logout.
    if (scope && !scope.id) return;
    let pending = true;
    try {
      // Lock locally before waiting for a network that is known to be down.
      if (scope && globalThis.navigator?.onLine === false) return;
      const result = await call('POST', '/api/auth/logout');
      if (result?.ok !== true) throw new Error('Abmeldung nicht bestätigt.');
      pending = false;
      return result;
    } finally { if (scope?.active()) scope.change(pending); }
  }

  /* ---- Dokumente und Ordner ---- */
  // Kennung dieser geladenen Seite: Der Server meldet ihr eigene Schreibzugriffe
  // nicht zurueck. Nur im Speicher, ein duplizierter Tab braucht eine eigene.
  const clientId = Array.from(crypto.getRandomValues(new Uint32Array(4)), n => n.toString(16).padStart(8, '0')).join('');
  const own = { headers: { 'X-Federwerk-Client': clientId } };
  // Folgt dem Cursor `next` bis null. Ein Server ohne `next` kann nicht blaettern:
  // eine volle Seite waere dort womoeglich abgeschnitten.
  const listDocs = async (since, limit, metadata = false) => {
    const items = [];
    let after = '';
    for (;;) {
      const j = await syncCall('GET', '/api/docs?since=' + encodeURIComponent(Number(since) || 0) +
        (limit ? '&limit=' + limit : '') + (metadata ? '&metadata=1' : '') +
        (after ? '&after=' + encodeURIComponent(after) : ''));
      if (!Array.isArray(j && j.items) || (j.next && j.next === after) ||
          (j.next === undefined && limit && j.items.length >= limit)) {
        throw new Error('Unvollständige Dokumentliste vom Server.');
      }
      items.push(...j.items);
      if (!j.next) return items;
      after = j.next;
    }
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
    const r = await timed(path, headers, () => fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store' }));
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
  const shareEvents = (code, after, limit) =>
    call('GET', '/api/shares/' + encodeURIComponent(code) + '/events?after=' + (Number(after) || 0) +
                (limit ? '&limit=' + limit : ''));
  const shareAppend = (code, ev) =>
    call('POST', '/api/shares/' + encodeURIComponent(code) + '/events', ev, own);

  /* ---- Lernen: Mission-Fortschritt (XP / Level / Streak) -> Federwerk ---- */
  const saveLearnProgress = (p) => call('PUT', '/api/learn/progress', p).then((j) => j.progress);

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
   * Der allgemeine Change-Kanal traegt nur "zieh nach"; autorisierte Liveshare-
   * Kanaele koennen die Freigabezeile direkt als share-event liefern.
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
    es.addEventListener('share-event', (ev) => {
      if (scope && !scope.active()) return;
      try { onChange({ shareEvent: JSON.parse(ev.data) }); } catch { /* polling recovers */ }
    });
    return {
      es,
      close: () => { try { es.close(); } catch { /* ignore */ } },
    };
  }

  const health = () => call('GET', '/api/health');
  // Zweimal: die erste Anfrage misst, die zweite liefert den Wert ab.
  const ping = () => call('GET', '/api/ping').then(() => call('GET', '/api/ping'));

  const api = {
    cfg, call, session, login, register, logout, clientId,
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
    shareCreate, shareGet, sharePatch, shareRevoke, shareEvents, shareAppend,
    sharedOfficeList, sharedOfficeCreate, sharedOfficeGet, sharedOfficeSave, sharedOfficeInvite, sharedOfficeLinks, guestOfficeGet, guestOfficeSave,
    guestShareCreate, guestShareList, guestWebCreate, guestWebContent, guestWebStatus, guestJoin, guestEvents, guestAppend,
    subscribe, health, ping,
    saveLearnProgress,
    timetableConfig, saveTimetableConfig, testTimetableConfig,
    deleteTimetableConfig, saveTimetablePreferences, timetableCurrent,
    iservConfig, iservConnect, iservDisconnect, iservList, iservPreview, iservSendMessage, iservMatrixSession, iservSendEmail, iservSubmitTask,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else if (typeof window !== 'undefined') window.FederwerkApi = api;
})();
