/* Federwerk Dateien und Konto. Huelle um Blood (src/account.blood), Schnittstelle wie
 * js/appwrite-files.js: Pruefungen, Dateitypen und Ersatz-Hash in Blood, Transport und DOM hier.
 *
 * Bilder liegen lokal als `blob:<id>`-Refs (js/store.js) und auf dem Server
 * unter dem SHA-256 ihres Inhalts (server/files.js). Dieses Modul hasht sie,
 * lädt sie hoch und herunter und bündelt Anmeldung, Registrierung und die
 * zugehörige Oberfläche. Reine Kernfunktionen sind ohne DOM in Node testbar.
 */
(function () {
  'use strict';
  const B = globalThis.FederBlood || require('./bridge.js');

  const REALTIME_KEY = 'federwerkRealtimeV1';
  const MAX_UPLOAD = 64 * 1024 * 1024 - 4096; // MAX_BODY in server/index.js minus Multipart-Rahmen

  // Injizierbarer Speicher (Tests nutzen Memory statt localStorage).
  let lsBackend = null;
  function ls() {
    if (lsBackend) return lsBackend;
    try { if (typeof localStorage !== 'undefined') return globalThis.FederwerkScope?.storage || localStorage; } catch { /* ignore */ }
    return null;
  }
  function lsGet(key, fallback) {
    const s = ls();
    if (!s) return fallback;
    try { const v = s.getItem(key); return v == null ? fallback : JSON.parse(v); }
    catch { return fallback; }
  }
  function lsSet(key, val) {
    const s = ls();
    if (!s) return;
    try { s.setItem(key, JSON.stringify(val)); } catch { /* ignore */ }
  }

  /* ---------- reine Helfer (testbar) ---------- */

  const wire = (v) => String(v).toWellFormed();
  const normalizeMime = (m) => B.callText(770, wire(m || ''));
  // crypto.subtle gibt es nur im sicheren Kontext (HTTPS, localhost). Ueber http im Heimnetz
  // rechnet Blood; das Ergebnis muss exakt stimmen, sonst lehnt der Server mit 422 ab.
  async function sha256Hex(bytes) {
    const subtle = (typeof crypto !== 'undefined' && crypto.subtle) || null;
    const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const d = subtle ? new Uint8Array(await subtle.digest('SHA-256', arr)) : B.callBytes(774, arr);
    return Array.from(d, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  function base64ToBytes(b64) {
    const bin = (typeof atob !== 'undefined') ? atob(b64) : Buffer.from(b64, 'base64').toString('binary');
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function bytesToBase64(bytes) {
    if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64');
    let bin = '';
    const CH = 8192;
    for (let i = 0; i < bytes.length; i += CH) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
    return btoa(bin);
  }
  // Nur der Kopf geht nach Blood, nicht die Nutzdaten (bis 64 MB).
  function dataUrlToBytes(du) {
    const text = String(du || ''), comma = text.indexOf(','), head = comma < 0 ? '' : B.callText(771, wire(text.slice(0, comma)));
    const body = text.slice(comma + 1);
    if (!head || /[\n\r\u2028\u2029]/.test(body)) throw new Error('kein dataURL');
    return { mime: head.slice(1), bytes: head[0] === 'b' ? base64ToBytes(body) : new TextEncoder().encode(decodeURIComponent(body)) };
  }
  const str = (v) => String(v == null ? '' : v);
  function validateRegister(input) {
    const i = input || {};
    const errors = JSON.parse(B.callText(772, JSON.stringify({ name: wire(str(i.name)), email: wire(str(i.email)), password: wire(str(i.password)), confirm: wire(str(i.confirm)) })));
    return { ok: errors.length === 0, errors };
  }
  function passwordStrength(pw) {
    const score = new Float64Array(B.callBytes(773, wire(str(pw))).buffer)[0];
    if (score < 0) return { score: 0, label: '—', hint: 'Mind. 8 Zeichen.' };
    return {
      score, label: ['sehr schwach', 'schwach', 'mittel', 'stark', 'sehr stark'][score],
      hint: ['Mind. 8 Zeichen wählen.', 'Länger + Groß-/Kleinschreibung mischen.', 'Noch Ziffern und Sonderzeichen ergänzen.', 'Gut – länger oder Sonderzeichen für sehr stark.', 'Sehr stark.'][score],
    };
  }

  /* ---------- Konfiguration ---------- */

  // Der Server spricht unter eigenem Origin mit uns; die Basis steht in
  // js/api.js. Hier bleibt nur, was die Oberflaeche anzeigt.
  function loadConfig() {
    const a = api();
    return { base: a.cfg().base, realtime: !!lsGet(REALTIME_KEY, true) };
  }
  function saveConfig(patch) {
    if (patch && 'realtime' in patch) lsSet(REALTIME_KEY, !!patch.realtime);
    return loadConfig();
  }

  /* ---------- Transport ---------- */

  function api() {
    if (typeof window !== 'undefined' && window.FederwerkApi) return window.FederwerkApi;
    if (typeof require === 'function') {
      for (const f of ['./api.js', '../.repo/js/api.js', '../../js/api.js']) { try { return require(f); } catch { /* naechster Ort */ } }
    }
    throw new Error('FederwerkApi fehlt (js/api.js einbinden)');
  }

  /* ---------- Sync-Logik ---------- */

  async function resolveLocalBytes(refOrDataUrl, store) {
    if (typeof refOrDataUrl === 'string' && refOrDataUrl.startsWith('data:')) {
      return dataUrlToBytes(refOrDataUrl);
    }
    if (store && store.dataUrl) {
      const du = await store.dataUrl(refOrDataUrl);
      return dataUrlToBytes(du);
    }
    throw new Error('unauflösbar');
  }
  // books: [{pages:[{images:[{src}], bg}], cards:[{frontImg, backImg}]}] – store: GrimoireStore-artig.
  async function collectLocalEntries(books, store, onUnresolved) {
    const refs = new Set();
    for (const b of books || []) {
      if (!b) continue;
      for (const p of b.pages || []) {
        for (const im of p.images || []) if (im && im.src) refs.add(im.src);
        if (p.bg) refs.add(p.bg);
        if (p.audio && p.audio.src) refs.add(p.audio.src);
      }
      for (const c of b.cards || []) for (const ref of [c?.frontImg, c?.backImg]) if (ref) refs.add(ref);
    }
    const entries = {};
    for (const ref of refs) {
      try {
        const { mime, bytes } = await resolveLocalBytes(ref, store);
        const hash = await sha256Hex(bytes);
        if (!entries[hash]) entries[hash] = { hash, size: bytes.length, mime, ref };
      } catch (error) { try { onUnresolved?.({ ref, error }); } catch { /* optionaler Fehlerbericht */ } }
    }
    return entries;
  }
  // Der Server prüft den Inhalt gegen den Hash und lehnt jede Abweichung mit 422
  // ab. Deshalb gehen genau die Bytes hinaus, die gehasht wurden.
  async function uploadEntry(hash, bytes, mime) {
    // Ueber MAX_BODY trennt der Server die Verbindung, und putFile wuerde das
    // als Netzfehler endlos wiederholen.
    if (bytes.length > MAX_UPLOAD) {
      throw Object.assign(new Error(`Datei zu groß für den Sync (${Math.ceil(bytes.length / 1048576)} MB, erlaubt sind knapp 64 MB).`), { status: 413 });
    }
    const r = await api().putFile(hash, normalizeMime(mime), bytes);
    return { dedup: !!r.deduplicated, size: bytes.length };
  }
  async function downloadEntry(sha256) {
    const r = await api().getFile(sha256);
    return { bytes: r.bytes, mime: normalizeMime(r.mime) };
  }

  const Files = {
    loadConfig, saveConfig,
    normalizeMime, sha256Hex,
    dataUrlToBytes, bytesToBase64, base64ToBytes,
    validateRegister, passwordStrength,
    collectLocalEntries, uploadEntry, downloadEntry,

    // Die Anmeldung liefert {user}.
    session: () => api().session(),
    loginEmail: (email, password) => api().login(email, password),
    async registerAccount(input) {
      const i = input || {};
      const name = String(i.name == null ? '' : i.name).trim();
      const email = String(i.email == null ? '' : i.email).trim();
      const password = String(i.password == null ? '' : i.password);
      if (!email || !password) throw new Error('E-Mail und Passwort erforderlich.');
      if (password.length < 8) throw new Error('Passwort muss mindestens 8 Zeichen haben.');
      return api().register(email, password, name ? name.slice(0, 128) : '');
    },
    logout: () => api().logout(),
    // Lädt jede lokal benutzte Datei hoch, auch bereits bekannte: Der Server
    // verwirft Duplikate und legt eine auf seiner Ablage verlorene Datei neu an.
    async syncNow(progress) {
      if (typeof window !== 'undefined') {
        await window.federwerkReady;
        if (typeof window.flushLibraryBeforeSwitch === 'function') await window.flushLibraryBeforeSwitch();
      }
      const cfg = loadConfig();
      const say = typeof progress === 'function' ? progress : () => {};
      const me = await Files.session();
      if (!me) throw new Error('Bitte zuerst in den Server-Einstellungen einloggen.');
      // Gleiche Bindung wie beim Dokument-Sync.
      const owner = JSON.stringify([cfg.base || window.location.origin, me.id]);
      if (lsGet('federwerkSyncOwnerV1', owner) !== owner) {
        throw new Error('Diese lokale Bibliothek ist mit einem anderen Konto oder Server verknüpft. Bitte das ursprüngliche Konto oder ein separates Browserprofil verwenden.');
      }
      lsSet('federwerkSyncOwnerV1', owner);
      const books = (typeof window !== 'undefined' && window.state && Array.isArray(window.state.books))
        ? window.state.books : [];
      const store = (typeof window !== 'undefined' && window.GrimoireStore) ? window.GrimoireStore : null;
      say('Sammle lokale Dateien …');
      const errors = [];
      const local = await collectLocalEntries(books, store, ({ error }) => errors.push('Lokale Datei nicht lesbar: ' + (error?.message || String(error))));
      const hashes = Object.keys(local);
      let uploaded = 0, upToDate = 0;
      for (const [i, hash] of hashes.entries()) {
        say(`Lade hoch ${i + 1}/${hashes.length} …`);
        try {
          const { mime, bytes } = await resolveLocalBytes(local[hash].ref, store);
          if ((await uploadEntry(hash, bytes, mime)).dedup) upToDate++;
          else uploaded++;
        } catch (err) { errors.push('upload ' + hash.slice(0, 8) + ': ' + err.message); }
      }
      return { uploaded, upToDate, errors };
    },
    _internals: {
      _setLsBackend(b) { lsBackend = b; },
      _resetLs() { lsBackend = null; },
    },
  };

  /* ---------- UI-Glue (nur Browser) ---------- */
  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    const UI = {
      _el(id) { try { return document.getElementById(id); } catch { return null; } },
      _say(t) { const el = UI._el('awStatus'); if (el) el.textContent = t; },
      _msg(t, isErr) {
        const el = UI._el('awMsg');
        if (el) { el.textContent = t; el.style.color = isErr ? 'var(--aw-err, #a33)' : ''; }
      },
      switchAuthTab(tab) {
        const isReg = tab === 'register';
        const tL = UI._el('awTabLogin'), tR = UI._el('awTabRegister');
        if (tL) { tL.classList.toggle('active', !isReg); tL.setAttribute('aria-selected', String(!isReg)); }
        if (tR) { tR.classList.toggle('active', isReg); tR.setAttribute('aria-selected', String(isReg)); }
        const pL = UI._el('awLoginPane'), pR = UI._el('awRegisterPane');
        if (pL) pL.hidden = isReg;
        if (pR) pR.hidden = !isReg;
        const bL = UI._el('awBtnLogin'), bR = UI._el('awBtnRegister');
        if (bL) bL.style.display = isReg ? 'none' : '';
        if (bR) bR.style.display = isReg ? '' : 'none';
        UI._msg('');
        UI.updatePwStrength();
      },
      updatePwStrength() {
        const pwEl = UI._el('awRegPass');
        const hint = UI._el('awPwHint');
        if (!hint) return;
        try {
          const s = Files.passwordStrength(pwEl ? pwEl.value : '');
          hint.textContent = pwEl && pwEl.value ? `Stärke: ${s.label} – ${s.hint}` : 'Mind. 8 Zeichen, am besten lang + gemischt.';
          hint.dataset.score = String(s.score);
        } catch { /* ignore */ }
      },
      refresh(showLogin) {
        try {
          const base = Files.loadConfig().base || location.origin;
          UI._say(`Server: ${base}`);
          if (showLogin) {
            Files.session().then(
              me => {
                const signed = UI._el('fwSignedIn');
                if (signed) {
                  signed.hidden = !me;
                  UI._el('fwSignIn').hidden = !!me;
                  UI._el('fwIdentity').textContent = me ? me.email || me.name || me.id : '';
                }
                return UI._say(me ? `Angemeldet als ${me.email || me.name || me.id}` : 'Nicht angemeldet – bitte in ⚙ einloggen.'); },
              () => UI._say('Server offline oder nicht erreichbar.')
            );
          }
        } catch { /* ignore */ }
      },
      openSettings() {
        const cfg = Files.loadConfig();
        const rt = UI._el('awRealtime'); if (rt) rt.checked = !!cfg.realtime;
        UI._msg('');
        const ov = UI._el('awOverlay');
        if (ov) ov.classList.add('active');
        UI.refresh(true);
      },
      closeSettings() { const ov = UI._el('awOverlay'); if (ov) ov.classList.remove('active'); },
      save() {
        Files.saveConfig({ realtime: !!(UI._el('awRealtime') || {}).checked });
        UI._msg('Einstellungen gespeichert.');
        window.dispatchEvent(new Event('federwerk:account-change'));
        UI.refresh(true);
      },
      async login() {
        const get = id => { const el = UI._el(id); return el ? el.value : ''; };
        UI._msg('Logge ein …');
        try {
          await Files.loginEmail(get('awEmail'), get('awPass'));
          const pw = UI._el('awPass'); if (pw) pw.value = '';
          UI._msg('Eingeloggt.');
          window.dispatchEvent(new Event('federwerk:account-change'));
          UI.refresh(true);
        } catch (e) { UI._msg('Login fehlgeschlagen: ' + e.message, true); }
      },
      async register() {
        const get = id => { const el = UI._el(id); return el ? el.value : ''; };
        const input = {
          name: get('awRegName'),
          email: get('awRegEmail'),
          password: get('awRegPass'),
          confirm: get('awRegPass2'),
        };
        const v = Files.validateRegister(input);
        if (!v.ok) {
          UI._msg('Registrierung prüfen: ' + v.errors.join(' '), true);
          return;
        }
        UI._msg('Registriere …');
        try {
          await Files.registerAccount({ name: input.name, email: input.email, password: input.password });
          for (const id of ['awRegPass', 'awRegPass2']) {
            const el = UI._el(id); if (el) el.value = '';
          }
          UI.updatePwStrength();
          UI._msg('Konto erstellt – eingeloggt.');
          window.dispatchEvent(new Event('federwerk:account-change'));
          UI.refresh(true);
          UI.closeSettings();
        } catch (e) { UI._msg('Registrierung fehlgeschlagen: ' + e.message, true); }
      },
      async requestAccountDeletion(button) {
        if (button.disabled) return;
        button.disabled = true;
        UI._msg('');
        try {
          const user = await Files.session();
          if (!user?.id) throw new Error('Bitte erneut anmelden.');
          const confirmed = await window.FederwerkDialog.confirm(
            'Die Löschung des Federwerk-Kontos ' + user.email + ' und der zugehörigen Serverdaten beantragen? Die Anfrage löscht noch keine Daten.',
            {title:'Kontolöschung beantragen', okLabel:'Anfrage senden', danger:true});
          if (!confirmed) return;
          const result = await api().call('POST', '/api/account/deletion-request', {confirmAccountId:user.id});
          if (result?.status !== 'pending') throw new Error('Keine Bestätigung erhalten.');
          UI._msg('Löschanfrage eingegangen. Dein Konto ist noch aktiv.');
        } catch { UI._msg('Löschanfrage nicht bestätigt. Bitte Anmeldung und Verbindung prüfen.', true); }
        finally { button.disabled = false; }
      },
      async logout() {
        try { await Files.logout(); }
        catch { UI._msg('Abmeldung fehlgeschlagen. Verbindung prüfen.', true); return; }
        UI._msg('Ausgeloggt.');
        window.dispatchEvent(new Event('federwerk:account-change'));
        UI.refresh(true);
      },
      async syncNow() {
        UI._say('☁ Dateien werden synchronisiert …');
        try {
          const r = await Files.syncNow(s => UI._say('☁ ' + s));
          let s = `☁ Dateien fertig: ⬆${r.uploaded} ✓(${r.upToDate})`;
          if (r.errors.length) s += ` | ⚠ ${r.errors.length} Fehler: ${r.errors[0]}`;
          UI._say(s + ' · ' + new Date().toLocaleTimeString('de-DE'));
        } catch (e) {
          UI._say('☁ Datei-Sync fehlgeschlagen: ' + e.message);
          if (typeof alert !== 'undefined') alert('Datei-Sync fehlgeschlagen:\n' + e.message);
        }
      },
    };
    window.FederwerkFilesUI = UI;
    document.addEventListener('DOMContentLoaded', () => UI.refresh(false));
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = Files;
  else if (typeof window !== 'undefined') window.FederwerkFiles = Files;
})();
