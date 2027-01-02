/* Huelle um Blood (src/timetable_ui.blood). Schnittstelle wie js/timetable.js.
 *
 * Hier bleibt, was nur der Browser kann: Uhr, Zeitzonen (Intl), Sortierung nach
 * Sprachregeln, Netz, Formularfelder und Dialoge. */
(function (root) {
  'use strict';
  const node = typeof module === 'object' && module.exports;
  const B = node ? require('./bridge.js') : root.FederBlood;
  const Dom = node ? require('./dom.js') : root.FederDom;
  const pure = (fn, args) => B.callJson(540, { fn, ...args });

  /* Uhr und Zeitzonen */
  const pad2 = (n) => String(n).padStart(2, '0');
  function localTodayIso(now) {
    const d = now instanceof Date ? now : new Date(now == null ? Date.now() : now);
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }
  const formatters = new Map();
  function zonedParts(ms, timeZone) {
    const tz = timeZone || 'Europe/Berlin';
    let fmt = formatters.get(tz);
    if (!fmt) {
      const o = { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' };
      try { fmt = new Intl.DateTimeFormat('en-CA', { ...o, timeZone: tz }); } catch { fmt = new Intl.DateTimeFormat('en-CA', { ...o, timeZone: 'UTC' }); }
      formatters.set(tz, fmt);
    }
    const p = {};
    for (const { type, value } of fmt.formatToParts(new Date(ms))) p[type] = value;
    return { date: p.year + '-' + p.month + '-' + p.day, hour: Number(p.hour) % 24, minute: Number(p.minute), second: Number(p.second) };
  }
  const secondsOf = (p) => p.hour * 3600 + p.minute * 60 + p.second;

  /* Reine Helfer; Stunden bleiben dieselben Objekte, hinueber gehen nur Kopien. */
  const usable = (data) => !!(data && Array.isArray(data.lessons));
  function orderOf(lessons) {
    return lessons.map((l, i) => [l, i]).filter(([l]) => l).sort(([a], [b]) => String(a.start).localeCompare(String(b.start))
      || String(a.end).localeCompare(String(b.end))
      || String(a.subject || '').localeCompare(String(b.subject || ''))).map(([, i]) => i);
  }
  const lessonsForDate = (data, date) => (usable(data) ? orderOf(data.lessons).map((i) => data.lessons[i]).filter((l) => l.date === date) : []);
  function computeState(data, nowMs) {
    const out = { date: '', time: '', minutes: -1, seconds: -1, current: null, next: null, remainingMs: 0, progress: 0 };
    if (!usable(data)) return out;
    const p = zonedParts(Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now(), data.timeZone);
    out.date = p.date;
    out.time = pad2(p.hour) + ':' + pad2(p.minute);
    out.seconds = secondsOf(p);
    out.minutes = Math.floor(out.seconds / 60);
    const [current, next, remaining, progress] = pure('moment', { data, order: orderOf(data.lessons), s: p.date, n: out.seconds });
    return { ...out, current: data.lessons[current] || null, next: data.lessons[next] || null, remainingMs: remaining, progress };
  }
  const gongViewLessons = (data, view) => (usable(data) ? pure('shown', { data, order: orderOf(data.lessons), s: String(view) }).map((i) => data.lessons[i]) : []);
  const helpers = {
    formatRemaining: (ms) => pure('remaining', { n: Number(ms) || 0 }),
    computeState, dateTimeParts: zonedParts, localTodayIso,
    isValidDate: (v) => typeof v === 'string' && pure('valid', { s: v }),
    shiftDate: (v, days) => (typeof v === 'string' ? pure('shift', { s: v, n: Number(days || 0) }) : v),
    formatDateLabel: (v) => pure('label', { s: String(v || '') }),
    lessonMeta: (l) => (l ? pure('lesson', { data: l })[0] : ''),
    lessonTime: (l) => (l ? pure('lesson', { data: l })[1] : ''),
    lessonDuration: (l) => pure('lesson', { data: l || {} })[2],
    lessonsForDate, gongViewLessons,
  };

  /* Oberflaeche */
  const $ = (id) => document.getElementById(id);
  const zones = new Set(['Europe/Berlin']);
  let offset = 0; // Serveruhr minus eigene Uhr
  let ui = null, password = '';
  let ticks = null, polls = null;

  function clock() {
    const now = Date.now();
    return { now, today: localTodayIso(now), zones: [...zones].map((tz) => { const p = zonedParts(now + offset, tz); return { tz, date: p.date, seconds: secondsOf(p) }; }) };
  }
  const send = (msg, data) => (ui ? ui.send(msg, { ...clock(), ...data }) : Promise.resolve());
  // Handlung des Nutzers: danach zeigen Schalter wieder, was wirklich gilt.
  function act(msg, data) { const done = send(msg, data); if (ui) ui.restore(); return done; }

  async function call(name, args, extra) {
    const api = root && root.FederwerkApi;
    if (!api || !api[name]) return { skip: true, ...extra };
    try {
      const data = await api[name](...args);
      return { ok: true, data: data === undefined ? null : data, ...extra };
    } catch (e) { return { error: String((e && e.message) || ''), status: (e && e.status) || 0, ...extra }; }
  }
  function credentials() {
    const value = (id) => (($(id) && $(id).value) || '').trim();
    password = ($('timetablePassword') && $('timetablePassword').value) || '';
    return { server: value('timetableServer'), school: value('timetableSchool'), username: value('timetableUsername') };
  }
  function payload() { const p = credentials(); if (password) p.password = password; password = ''; return p; }
  function stampOf(at) {
    if (!at) return '';
    try { return new Date(at).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }); } catch { return ''; }
  }

  const jobs = {
    'tt-config': async (a) => ({ ...(await call('timetableConfig', [], a)), ...clock() }),
    async 'tt-current'({ req, refresh, date }) {
      const r = await call('timetableCurrent', [date === undefined ? { refresh } : { date: date || undefined, refresh }], { req });
      const d = r.data;
      if (d) {
        // Eine Tagesantwort nach dem Schliessen wird verworfen, also auch ihre Uhr.
        const used = date === undefined || $('timetableOverlay').classList.contains('active');
        if (used && Number.isFinite(Number(d.serverNow))) offset = Number(d.serverNow) - Date.now();
        if (d.timeZone) zones.add(String(d.timeZone));
        r.stamp = stampOf(d.fetchedAt);
        if (Array.isArray(d.lessons)) r.order = orderOf(d.lessons);
      }
      return { ...r, ...clock() };
    },
    async 'tt-save'() {
      const r = await call('saveTimetableConfig', [payload()]);
      if (r.ok) offset = 0;
      return { ...r, ...clock() };
    },
    'tt-test': async () => ({ ...(await call('testTimetableConfig', [payload()])), ...clock() }),
    'tt-disconnect': async () => ({ ...(await call('deleteTimetableConfig', [])), ...clock() }),
    'tt-prefer': async ({ patch }) => ({ ...(await call('saveTimetablePreferences', [patch])), ...clock() }),
    async 'tt-confirm'() {
      const api = root.FederwerkApi;
      if (!api || !api.deleteTimetableConfig) return { yes: false };
      return { yes: !!(await root.FederwerkDialog.confirm('WebUntis-Verbindung wirklich trennen? Die gespeicherten Zugangsdaten werden auf dem Server gelöscht.', { title: 'Verbindung trennen', okLabel: 'Trennen', danger: true }).catch(() => false)) };
    },
    async 'tt-fill'(values) {
      for (const [id, v] of [['timetableServer', values.server], ['timetableSchool', values.school], ['timetableUsername', values.username], ['timetablePassword', '']]) if ($(id)) $(id).value = v;
      const field = $('timetablePassword');
      if (!field) return;
      field.required = !values.configured;
      field.placeholder = values.configured ? 'Gespeichert – leer lassen, um es zu behalten' : 'Wird verschlüsselt auf dem Server gespeichert';
    },
    async 'tt-poll'({ on }) {
      clearInterval(ticks); clearInterval(polls); ticks = polls = null;
      if (!on) return;
      ticks = setInterval(() => { if (!document.hidden) send('tick'); }, 1000);
      polls = setInterval(() => { if (!document.hidden) send('poll'); }, 60000);
    },
    async 'tt-open-settings'({ focus }) {
      root.openSettingsPage();
      setTimeout(() => {
        $('timetableSettingsSection').scrollIntoView({ block: 'nearest' });
        if (focus) $('timetableServer').focus();
      }, 40);
    },
  };

  function parseSchoolLink(value) {
    const raw = String(value || '').trim();
    try {
      const url = new URL(raw.includes('://') ? raw : 'https://' + raw);
      if (url.protocol !== 'https:' || url.username || url.password || !url.hostname.endsWith('.webuntis.com')) return null;
      const hash = new URLSearchParams(url.hash.slice(1).split('?').pop());
      return { server: url.origin, school: url.searchParams.get('school') || hash.get('school') || '' };
    } catch { return null; }
  }
  function init() {
    ui = Dom.attach(document, 'timetable', null, jobs);
    const server = $('timetableServer');
    const fillSchool = () => {
      const info = parseSchoolLink(server.value);
      if (!info) return;
      server.value = info.server;
      if (info.school) $('timetableSchool').value = info.school;
    };
    server?.addEventListener?.('change', fillSchool);
    server?.addEventListener?.('input', (event) => { if (event.inputType === 'insertFromPaste') fillSchool(); });
    document.addEventListener('keydown', (event) => {
      const ov = $('timetableOverlay');
      if (event.key !== 'Escape' || event.defaultPrevented || !ov || !ov.classList.contains('active')) return;
      event.preventDefault();
      send('close');
    });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) send('visible'); });
    send('init');
  }
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
  }

  const login = (msg) => { const c = credentials(); return act(msg, { ...c, password: !!password }); };
  const api = {
    open() { if ($('timetableOverlay')) act('open'); },
    close() { send('close'); },
    refresh(force) { send('refresh', { force: !!force }); },
    shiftDay(days) { act('shift-day', { days: Number(days || 0) }); },
    goToday() { act('go-today'); },
    setDate(value) { act('set-date', { value: String(value || '') }); },
    openSettings() { send('open-settings'); },
    onSettingsOpen() { act('settings-open'); },
    saveCredentials: () => login('save'),
    testCredentials: () => login('test'),
    disconnect: () => act('disconnect'),
    parseSchoolLink,
    setEnabled: (on) => act('set-enabled', { on: !!on }),
    setLessonTimer: (on) => act('set-timer', { on: !!on }),
    setGongEnabled: (on) => act('set-gong', { on: !!on }),
    setGongDesign: (value) => act('set-design', { value: String(value) }),
    setGongView(view) { act('gong-view', { view: String(view) }); },
    ...helpers,
  };
  if (node) module.exports = api;
  if (root) root.FederwerkTimetable = api;
})(typeof window !== 'undefined' ? window : null);
