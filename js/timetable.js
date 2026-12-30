'use strict';
/* Federwerk – Stundenplan (WebUntis).
 *
 * Die Zugangsdaten und der eigentliche WebUntis-Aufruf liegen auf dem Server
 * (/api/timetable/*). Dieses Modul ist nur die Darstellung:
 *   - Einstellungen: Verbindung einrichten, testen, trennen, Integration
 *     deaktivieren und den optionalen Restzeit-Timer aktivieren.
 *   - Dashboard: kompakte Karte mit laufender/nächster Stunde und optionalem
 *     Countdown, wie lange die aktuelle Stunde noch dauert.
 *   - Overlay: Tagesansicht mit Navigation und Aktualisieren.
 *
 * Die reinen Zeit-/Darstellungshelfer sind ohne DOM nutzbar und werden in
 * tests/timetable.test.js geprüft.
 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.FederwerkTimetable = api;
})(typeof window !== 'undefined' ? window : null, function (root) {
  'use strict';

  const WEEKDAYS = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];
  const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni',
    'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  const POLL_MS = 60 * 1000;
  const GONG_VIEWS = ['jetzt', 'tag', 'woche', 'countdown', 'ausfall', 'klausur'];

  function pad2(n) { return String(n).padStart(2, '0'); }

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    ));
  }

  /* Reine Helfer                                                       */

  function formatRemaining(ms) {
    const total = Math.max(0, Math.ceil((Number(ms) || 0) / 1000));
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const seconds = total % 60;
    return pad2(hours) + ':' + pad2(minutes) + ':' + pad2(seconds);
  }

  function parseTimeToMinutes(value) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(value == null ? '' : value).trim());
    if (!m) return -1;
    const h = Number(m[1]);
    const min = Number(m[2]);
    if (h < 0 || h > 23 || min < 0 || min > 59) return -1;
    return h * 60 + min;
  }

  function localTodayIso(now) {
    const d = now instanceof Date ? now : new Date(now == null ? Date.now() : now);
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function isValidDate(value) {
    if (!DATE_RE.test(String(value || ''))) return false;
    const d = new Date(value + 'T00:00:00Z');
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
  }

  function shiftDate(value, days) {
    if (!isValidDate(value)) return value;
    const d = new Date(value + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + Number(days || 0));
    return d.toISOString().slice(0, 10);
  }

  function formatDateLabel(value) {
    if (!isValidDate(value)) return String(value || '');
    const d = new Date(value + 'T00:00:00Z');
    return WEEKDAYS[d.getUTCDay()] + ', ' + d.getUTCDate() + '. ' + MONTHS[d.getUTCMonth()] + ' ' + d.getUTCFullYear();
  }

  const formatters = new Map();
  function zonedParts(ms, timeZone) {
    const tz = timeZone || 'Europe/Berlin';
    let fmt = formatters.get(tz);
    if (!fmt) {
      try {
        fmt = new Intl.DateTimeFormat('en-CA', {
          timeZone: tz,
          year: 'numeric', month: '2-digit', day: '2-digit',
          hour: '2-digit', minute: '2-digit', second: '2-digit',
          hourCycle: 'h23',
        });
      } catch {
        fmt = new Intl.DateTimeFormat('en-CA', {
          year: 'numeric', month: '2-digit', day: '2-digit',
          hour: '2-digit', minute: '2-digit', second: '2-digit',
          hourCycle: 'h23', timeZone: 'UTC',
        });
      }
      formatters.set(tz, fmt);
    }
    const parts = fmt.formatToParts(new Date(ms));
    const get = (type) => {
      const part = parts.find((p) => p.type === type);
      return part ? part.value : '';
    };
    return {
      date: get('year') + '-' + get('month') + '-' + get('day'),
      hour: Number(get('hour')) % 24,
      minute: Number(get('minute')),
      second: Number(get('second')),
    };
  }

  function lessonMinutes(lesson) {
    const start = Number.isFinite(lesson && lesson.startMinute)
      ? lesson.startMinute : parseTimeToMinutes(lesson && lesson.start);
    const end = Number.isFinite(lesson && lesson.endMinute)
      ? lesson.endMinute : parseTimeToMinutes(lesson && lesson.end);
    return { start, end };
  }

  /* Aktueller Zustand aus den geladenen Stunden und der Serverzeit. Die
   * Uhrzeit wird in der Zeitzone der Schule berechnet (nicht in der des
   * Browsers), damit iPad/Rechner mit anderer Zeitzone denselben Stand sehen. */
  function computeState(data, nowMs) {
    const out = {
      date: '', time: '', minutes: -1, seconds: -1,
      current: null, next: null, remainingMs: 0, progress: 0,
    };
    if (!data || !Array.isArray(data.lessons)) return out;
    const at = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
    const parts = zonedParts(at, data.timeZone || 'Europe/Berlin');
    out.date = parts.date;
    out.time = pad2(parts.hour) + ':' + pad2(parts.minute);
    out.seconds = parts.hour * 3600 + parts.minute * 60 + parts.second;
    out.minutes = Math.floor(out.seconds / 60);
    let currentBounds = null;
    const lessons = lessonsForDate(data, parts.date);
    for (const lesson of lessons) {
      if (lesson.cancelled) continue;
      const { start, end } = lessonMinutes(lesson);
      if (start < 0 || end < 0) continue;
      if (start <= out.minutes && out.minutes < end && !out.current) {
        out.current = lesson;
        currentBounds = { start, end };
      }
      if (start > out.minutes && !out.next) out.next = lesson;
    }
    if (out.current && currentBounds) {
      const startSec = currentBounds.start * 60;
      const endSec = currentBounds.end * 60;
      out.remainingMs = Math.max(0, (endSec - out.seconds) * 1000);
      const total = Math.max(1, endSec - startSec);
      out.progress = Math.max(0, Math.min(1, (out.seconds - startSec) / total));
    }
    return out;
  }

  function lessonMeta(lesson) {
    if (!lesson) return '';
    const parts = [];
    if (lesson.rooms) parts.push('Raum ' + lesson.rooms);
    if (lesson.teachers) parts.push(lesson.teachers);
    if (lesson.classes) parts.push('Klasse ' + lesson.classes);
    if (lesson.studentGroup) parts.push(lesson.studentGroup);
    return parts.join(' · ');
  }

  function lessonTime(lesson) {
    if (!lesson) return '';
    return String(lesson.start || '') + '–' + String(lesson.end || '');
  }

  function lessonDuration(lesson) {
    const { start, end } = lessonMinutes(lesson || {});
    if (start < 0 || end <= start) return '';
    return (end - start) + ' Min.';
  }

  function lessonsForDate(data, date) {
    if (!data || !Array.isArray(data.lessons)) return [];
    return data.lessons
      .filter((lesson) => lesson && lesson.date === date)
      .slice()
      .sort((a, b) => String(a.start).localeCompare(String(b.start))
        || String(a.end).localeCompare(String(b.end))
        || String(a.subject || '').localeCompare(String(b.subject || '')));
  }

  /* Laufzeitzustand (nur im Browser)                                   */

  let config = null;
  let configLoaded = false;
  let settingsText = '';
  let settingsError = false;
  let settingsBusy = false;

  let todayData = null;
  let todayError = '';
  let todayLoading = false;
  let todayLoadedAt = 0;
  let clockOffsetMs = 0;

  let viewDate = '';
  let viewData = null;
  let viewError = '';
  let viewLoading = false;
  let viewLoadedAt = 0;

  let gongView = 'tag';

  let overlayOpen = false;
  let tickTimer = null;
  let pollTimer = null;
  let widgetLiveKey = '';
  let overlayLiveKey = '';
  let configRequest = 0;

  function $(id) {
    return document.getElementById(id);
  }

  function getApi() {
    return root && root.FederwerkApi ? root.FederwerkApi : null;
  }

  function isActive() {
    return !!(config && config.configured && config.enabled);
  }

  function serverNow() {
    return Date.now() + clockOffsetMs;
  }

  function adoptClock(data) {
    if (data && Number.isFinite(Number(data.serverNow))) {
      clockOffsetMs = Number(data.serverNow) - Date.now();
    }
  }

  function errorMessage(error, fallback) {
    if (!error) return fallback;
    if (error.status === 401) return 'Bitte zuerst bei Federwerk anmelden.';
    const raw = String(error.message || '');
    if (/Failed to fetch|NetworkError|Load failed|fetch failed/i.test(raw)) {
      return 'Server nicht erreichbar.';
    }
    return raw || fallback;
  }

  function stateKey(state) {
    return (state && state.current && state.current.uid || '') + '|' +
      (state && state.next && state.next.uid || '');
  }

  /* Timer / Aktualisierung                                             */

  function stopPolling() {
    if (tickTimer) { clearInterval(tickTimer); tickTimer = null; }
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  }

  function startPolling() {
    if (tickTimer) return;
    tickTimer = setInterval(tick, 1000);
    pollTimer = setInterval(() => {
      if (document.hidden) return;
      if (!isActive()) return;
      if (!todayData || Date.now() - todayLoadedAt > POLL_MS - 5000) loadToday({ silent: true });
      if (overlayOpen && (!viewData || Date.now() - viewLoadedAt > POLL_MS - 5000)) loadView({ silent: true });
    }, POLL_MS);
  }

  function tick() {
    if (!isActive()) { stopPolling(); return; }
    if (document.hidden) return;
    const now = serverNow();
    if (todayData) {
      const st = computeState(todayData, now);
      const key = stateKey(st);
      if (key !== widgetLiveKey) renderWidget();
      else updateWidgetLive(st);
      if (todayData.from && st.date && st.date !== todayData.from && Date.now() - todayLoadedAt > 5000) {
        loadToday({ silent: true });
      }
    }
    if (overlayOpen && viewData) {
      const st = computeState(viewData, now);
      const key = stateKey(st);
      if (key !== overlayLiveKey) renderOverlay();
      else updateOverlayLive(st);
    }
  }

  /* Darstellung: Dashboard-Karte                                       */

  function updateWidgetLive(state) {
    if (!state || !state.current || !config || !config.lessonTimer) return;
    const remaining = $('timetableWidgetRemaining');
    if (remaining) remaining.textContent = formatRemaining(state.remainingMs);
    const progress = $('timetableWidgetProgress');
    if (progress) progress.style.width = Math.round(state.progress * 100) + '%';
  }

  function renderWidget() {
    const widget = $('timetableWidget');
    if (!widget) return;
    if (!isActive()) {
      widget.hidden = true;
      widgetLiveKey = '';
      return;
    }
    widget.hidden = false;
    const kicker = $('timetableWidgetKicker');
    const title = $('timetableWidgetTitle');
    const meta = $('timetableWidgetMeta');
    const timer = $('timetableWidgetTimer');

    if (todayError && !todayData) {
      if (kicker) kicker.textContent = 'Stundenplan';
      if (title) title.textContent = 'Nicht erreichbar';
      if (meta) meta.textContent = todayError;
      if (timer) timer.hidden = true;
      widgetLiveKey = 'error|' + todayError;
      return;
    }
    if (!todayData) {
      if (kicker) kicker.textContent = 'Stundenplan';
      if (title) title.textContent = todayLoading ? 'Stundenplan wird geladen …' : 'Keine Daten';
      if (meta) meta.textContent = '';
      if (timer) timer.hidden = true;
      widgetLiveKey = 'loading';
      return;
    }

    const st = computeState(todayData, serverNow());
    const isToday = !todayData.from || !st.date || todayData.from === st.date;
    const lesson = isToday && (st.current || st.next);
    const live = !!lesson && lesson === st.current;
    if (lesson) {
      if (kicker) kicker.textContent = live ? 'Jetzt' : 'Als Nächstes';
      if (title) title.textContent = lesson.subject || 'Unterricht';
      if (meta) {
        const extra = lessonMeta(lesson);
        meta.textContent = lessonTime(lesson) + (extra ? ' · ' + extra : '');
      }
    } else {
      if (kicker) kicker.textContent = isToday ? 'Heute' : 'Stundenplan';
      if (title) title.textContent = isToday ? 'Keine weiteren Stunden' : 'Stundenplan';
      if (meta) meta.textContent = formatDateLabel(todayData.from || st.date);
    }
    if (timer) timer.hidden = !(live && config.lessonTimer);
    if (live) updateWidgetLive(st);
    widgetLiveKey = stateKey(st);
  }

  /* Darstellung: Overlay                                               */

  function lessonCard(lesson, opts) {
    const isCurrent = !!(opts && opts.isCurrent);
    const classes = ['timetable-lesson'];
    if (isCurrent) classes.push('is-current');
    if (lesson.cancelled) classes.push('is-cancelled');
    const meta = lessonMeta(lesson);
    const duration = lessonDuration(lesson);
    let side = '';
    if (isCurrent) {
      side += '<span class="timetable-badge timetable-badge--live">Jetzt</span>';
      if (opts && opts.showRemaining) {
        side += '<span class="timetable-lesson-remaining" data-tt-remaining>' +
          esc(formatRemaining(opts.remainingMs)) + '</span>';
      }
    }
    if (lesson.cancelled) side += '<span class="timetable-badge timetable-badge--cancel">Entfällt</span>';
    else if (lesson.irregular) side += '<span class="timetable-badge">Unregelmäßig</span>';
    else if (!isCurrent) side += '<span class="timetable-badge">Stunde</span>';
    let note = '';
    if (lesson.note) note = '<div class="timetable-lesson-note">' + esc(lesson.note) + '</div>';
    return '<article class="' + classes.join(' ') + '">' +
      '<div class="timetable-lesson-time">' + esc(lessonTime(lesson)) +
        (duration ? '<span class="timetable-lesson-duration">' + esc(duration) + '</span>' : '') +
      '</div>' +
      '<div class="timetable-lesson-main">' +
        '<div class="timetable-lesson-subject">' + esc(lesson.subject || 'Unterricht') + '</div>' +
        (meta ? '<div class="timetable-lesson-meta">' + esc(meta) + '</div>' : '') +
        note +
      '</div>' +
      '<div class="timetable-lesson-side">' + side + '</div>' +
      '</article>';
  }

  function updateOverlayLive(state) {
    if (!state || !state.current || !config || !config.lessonTimer) return;
    const text = formatRemaining(state.remainingMs);
    const body = $('timetableBody');
    if (!body) return;
    body.querySelectorAll('[data-tt-remaining]').forEach((el) => { el.textContent = text; });
  }

  function gongViewLessons(data, view) {
    if (!data || !Array.isArray(data.lessons)) return [];
    if (view === 'tag') return lessonsForDate(data, (data.from || ''));
    if (view === 'woche') return data.lessons;
    if (view === 'ausfall') return data.lessons.filter((lesson) => lesson.cancelled);
    if (view === 'klausur') return [];
    // 'jetzt': nur die heutigen Stunden (aktuell + naechste)
    return data.lessons.filter((lesson) => !lesson.date || lesson.date === (data.serverDate || lesson.date));
  }

  function updateGongViewButtons() {
    document.querySelectorAll('[data-gong-view]').forEach((btn) => {
      btn.classList.toggle('picked', btn.getAttribute('data-gong-view') === gongView);
    });
  }

  function setGongView(view) {
    if (!GONG_VIEWS.includes(view)) return;
    gongView = view;
    updateGongViewButtons();
    // Re-Rendern mit dem gewaehlten Filter, ohne neue Daten zu laden.
    renderOverlay();
  }

  function renderOverlay() {
    const body = $('timetableBody');
    if (!body) return;
    if (config && config.gongDesign) body.className = 'timetable-body design-' + config.gongDesign;
    else body.className = 'timetable-body';
    const toolbar = document.querySelector('.timetable-toolbar');
    const dateInput = $('timetableDate');
    const foot = $('timetableFoot');
    if (dateInput && viewDate) dateInput.value = viewDate;
    if (foot) foot.textContent = '';
    if (toolbar) toolbar.hidden = !isActive();
    overlayLiveKey = '';

    if (!configLoaded || !config) {
      body.innerHTML = '<div class="timetable-empty">Stundenplan wird geladen …</div>';
      return;
    }
    if (config.unauthenticated) {
      body.innerHTML = '<div class="timetable-message"><strong>Anmeldung erforderlich</strong>' +
        'Bitte melde dich zuerst bei Federwerk an, um den WebUntis-Stundenplan zu nutzen.' +
        '<div class="settings-actions"><button type="button" class="mini-button" onclick="FederwerkTimetable.openSettings()">Einstellungen öffnen</button></div></div>';
      return;
    }
    if (!config.configured) {
      body.innerHTML = '<div class="timetable-message"><strong>WebUntis ist noch nicht eingerichtet</strong>' +
        'Hinterlege in den Einstellungen Server, Schule und Zugang deines WebUntis-Kontos. Die Zugangsdaten werden verschlüsselt auf dem Server gespeichert.</div>' +
        '<div class="settings-actions"><button type="button" class="mini-button" onclick="FederwerkTimetable.openSettings()">In den Einstellungen einrichten</button></div></div>';
      return;
    }
    if (!config.enabled) {
      body.innerHTML = '<div class="timetable-message"><strong>Stundenplan ist deaktiviert</strong>' +
        'Die WebUntis-Integration ist in den Einstellungen ausgeschaltet. Dort kannst du sie jederzeit wieder aktivieren.' +
        '<div class="settings-actions"><button type="button" class="mini-button" onclick="FederwerkTimetable.openSettings()">Einstellungen öffnen</button></div></div>';
      return;
    }
    const viewSwitch = document.querySelector('.timetable-view-switch');
    if (viewSwitch) viewSwitch.hidden = !config.gongEnabled;
    updateGongViewButtons();

    if (viewError && !viewData) {
      body.innerHTML = '<div class="timetable-message is-error"><strong>Stundenplan konnte nicht geladen werden</strong>' +
        esc(viewError) +
        '<div class="settings-actions"><button type="button" class="mini-button" onclick="FederwerkTimetable.refresh(true)">Erneut versuchen</button></div></div>';
      return;
    }
    if (!viewData) {
      body.innerHTML = '<div class="timetable-empty">Stundenplan wird geladen …</div>';
      return;
    }

    const today = (todayData && todayData.serverDate) || viewData.serverDate || '';
    const st = computeState(viewData, serverNow());
    const displayDate = viewData.from || viewDate || st.date;
    const isToday = !!today && displayDate === today;
    const lessons = gongViewLessons(viewData, gongView);
    const lesson = isToday && (st.current || st.next);
    const live = !!lesson && lesson === st.current;
    let summary;
    if (lesson) {
      const meta = lessonMeta(lesson);
      summary = '<div class="timetable-summary">' +
        '<span class="timetable-summary-kicker">' + (live ? 'Jetzt' : 'Als Nächstes') + '</span>' +
        '<strong class="timetable-summary-title">' + esc(lesson.subject || 'Unterricht') + '</strong>' +
        '<span class="timetable-summary-meta">' + esc(lessonTime(lesson) + (meta ? ' · ' + meta : '')) + '</span>' +
        (live ? '<div class="timetable-summary-timer"' + (config.lessonTimer ? '' : ' hidden') + '>' +
          '<span>Stunde endet in</span>' +
          '<strong data-tt-remaining>' + esc(formatRemaining(st.remainingMs)) + '</strong>' +
        '</div>' : '') +
      '</div>';
    } else {
      summary = '<div class="timetable-summary">' +
        '<span class="timetable-summary-kicker">' + esc(formatDateLabel(displayDate)) + '</span>' +
        '<strong class="timetable-summary-title">' + esc(isToday ? 'Keine weiteren Stunden' : 'Tagesplan') + '</strong>' +
        '<span class="timetable-summary-meta">' + esc(lessons.length ? lessons.length + (lessons.length === 1 ? ' Stunde' : ' Stunden') : 'Keine Stunden eingetragen') + '</span>' +
      '</div>';
    }

    let list = '';
    if (!lessons.length) {
      list = '<div class="timetable-empty">Keine Stunden an diesem Tag.</div>';
    } else {
      list = '<div class="timetable-list">' + lessons.map((lesson) => lessonCard(lesson, {
        isCurrent: isToday && st.current && st.current.uid === lesson.uid,
        showRemaining: !!(config.lessonTimer && isToday && st.current && st.current.uid === lesson.uid),
        remainingMs: st.remainingMs,
      })).join('') + '</div>';
    }
    body.innerHTML = summary + list;
    overlayLiveKey = stateKey(st);
    if (foot) {
      let stamp = '';
      if (viewData.fetchedAt) {
        try {
          stamp = new Date(viewData.fetchedAt).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
        } catch { stamp = ''; }
      }
      foot.textContent = (viewLoading ? 'Aktualisiere …' : 'Stand: ' + stamp) + ' · Quelle: WebUntis';
    }
  }

  /* Laden: Konfiguration, Heute, Tagesansicht                          */

  function applyConfig() {
    const active = isActive();
    const topBtn = $('timetableTopbarBtn');
    if (topBtn) topBtn.hidden = !active;
    if (!active) {
      todayData = null;
      todayError = '';
      todayLoading = false;
      todayLoadedAt = 0;
      viewData = null;
      viewError = '';
      viewLoading = false;
      viewLoadedAt = 0;
      overlayLiveKey = '';
      renderWidget();
      stopPolling();
      if (overlayOpen) renderOverlay();
      return;
    }
    startPolling();
    if (!todayData && !todayLoading) loadToday({ silent: true });
    else renderWidget();
    if (overlayOpen) {
      if (!viewData && !viewLoading) loadView({ silent: true });
      else renderOverlay();
    }
  }

  async function loadConfig(opts) {
    const api = getApi();
    if (!api || !api.timetableConfig) return null;
    const nonce = ++configRequest;
    try {
      const result = await api.timetableConfig();
      if (nonce !== configRequest) return config;
      config = result || { configured: false, enabled: true, lessonTimer: false };
      configLoaded = true;
      settingsText = '';
      settingsError = false;
      fillSettingsForm();
      applyConfig();
      renderSettings();
      return config;
    } catch (error) {
      if (nonce !== configRequest) return config;
      configLoaded = true;
      if (error && error.status === 401) {
        config = { configured: false, enabled: false, lessonTimer: false, unauthenticated: true };
        settingsText = 'Bitte zuerst bei Federwerk anmelden, um den Stundenplan einzurichten.';
        settingsError = true;
        applyConfig();
        renderSettings();
        return config;
      }
      if (!opts || !opts.silent) {
        settingsText = errorMessage(error, 'Einstellungen konnten nicht geladen werden.');
        settingsError = true;
        renderSettings();
      }
      return config;
    }
  }

  async function loadToday(opts) {
    if (!isActive() || todayLoading) return;
    const api = getApi();
    if (!api || !api.timetableCurrent) return;
    todayLoading = true;
    if (!opts || !opts.silent) todayError = '';
    renderWidget();
    try {
      const data = await api.timetableCurrent({ refresh: !!(opts && opts.refresh) });
      if (!isActive()) return;
      adoptClock(data);
      todayData = data;
      todayError = '';
      todayLoadedAt = Date.now();
    } catch (error) {
      if (error && error.status === 409) loadConfig({ silent: true });
      if (isActive()) todayError = errorMessage(error, 'Stundenplan konnte nicht geladen werden.');
    } finally {
      todayLoading = false;
      renderWidget();
    }
  }

  async function loadView(opts) {
    if (!isActive() || viewLoading) return;
    const api = getApi();
    if (!api || !api.timetableCurrent) return;
    viewLoading = true;
    if (!opts || !opts.silent) viewError = '';
    renderOverlay();
    try {
      const data = await api.timetableCurrent({
        date: viewDate || undefined,
        refresh: !!(opts && opts.refresh),
      });
      if (!overlayOpen) return;
      adoptClock(data);
      viewData = data;
      viewError = '';
      viewLoadedAt = Date.now();
      if (!viewDate) viewDate = data.from || data.serverDate || '';
    } catch (error) {
      if (error && error.status === 409) loadConfig({ silent: true });
      if (overlayOpen) viewError = errorMessage(error, 'Stundenplan konnte nicht geladen werden.');
    } finally {
      viewLoading = false;
      if (overlayOpen) renderOverlay();
    }
  }

  /* Öffentliche Aktionen (Overlay)                                     */

  function open() {
    const ov = $('timetableOverlay');
    if (!ov) return;
    overlayOpen = true;
    ov.classList.add('active');
    if (!viewDate) viewDate = (todayData && todayData.serverDate) || localTodayIso();
    viewData = null;
    viewError = '';
    viewLoading = false;
    renderOverlay();
    if (isActive() && !viewData) loadView({ silent: true });
    loadConfig({ silent: true });
  }

  function close() {
    const ov = $('timetableOverlay');
    if (ov) ov.classList.remove('active');
    overlayOpen = false;
    viewData = null;
    viewError = '';
    viewLoading = false;
    overlayLiveKey = '';
  }

  function setDate(value) {
    if (!isValidDate(value)) { renderOverlay(); return; }
    viewDate = value;
    const dateInput = $('timetableDate');
    if (dateInput) dateInput.value = viewDate;
    viewData = null;
    viewError = '';
    loadView({});
  }

  function shiftDay(delta) {
    const base = viewDate || (todayData && todayData.serverDate) || localTodayIso();
    setDate(shiftDate(base, delta));
  }

  function goToday() {
    setDate((todayData && todayData.serverDate) ||
      (viewData && viewData.serverDate) || localTodayIso());
  }

  function refresh(force) {
    if (!isActive()) return;
    loadToday({ refresh: !!force });
    if (overlayOpen) loadView({ refresh: !!force });
  }

  function openSettings() {
    close();
    root.openSettingsPage();
    setTimeout(() => {
      $('timetableSettingsSection').scrollIntoView({ block: 'nearest' });
      if (!(config && config.configured)) $('timetableServer').focus();
    }, 40);
  }

  /* Einstellungen                                                      */

  function fillSettingsForm() {
    if (!configLoaded) return;
    const server = $('timetableServer');
    const school = $('timetableSchool');
    const username = $('timetableUsername');
    const password = $('timetablePassword');
    if (server) server.value = config && config.server || '';
    if (school) school.value = config && config.school || '';
    if (username) username.value = config && config.username || '';
    if (password) {
      password.value = '';
      password.required = !(config && config.configured);
      password.placeholder = config && config.configured
        ? 'Gespeichert – leer lassen, um es zu behalten'
        : 'Wird verschlüsselt auf dem Server gespeichert';
    }
  }

  function derivedSettingsText() {
    if (!configLoaded || !config) return 'Wird geladen …';
    if (config.unauthenticated) return 'Bitte zuerst bei Federwerk anmelden, um den Stundenplan einzurichten.';
    if (!config.configured) {
      return config.enabled === false
        ? 'Noch nicht mit WebUntis verbunden · Integration ist deaktiviert.'
        : 'Noch nicht mit WebUntis verbunden. Server, Schule und Zugang eintragen.';
    }
    const base = 'Verbunden mit ' + (config.server || 'WebUntis') + ' · ' +
      (config.school || '') + ' · ' + (config.username || '');
    let text = base + (config.enabled === false ? ' · Integration ist deaktiviert.' : '');
    if (config.lessonTimer) text += ' · Timer für die Restzeit der laufenden Stunde aktiv';
    return text;
  }

  function renderSettings() {
    const status = $('timetableSettingsStatus');
    const enabled = $('timetableEnabled');
    const timer = $('timetableLessonTimer');
    const testBtn = $('timetableTestBtn');
    const saveBtn = $('timetableSaveBtn');
    const disconnectBtn = $('timetableDisconnectBtn');
    const busy = settingsBusy;
    if (status) {
      status.textContent = settingsText || derivedSettingsText();
      status.classList.toggle('is-error', !!settingsError);
    }
    if (enabled) {
      enabled.checked = !!(config && config.enabled);
      enabled.disabled = busy || !configLoaded || !config || !!config.unauthenticated;
    }
    if (timer) {
      timer.checked = !!(config && config.lessonTimer);
      timer.disabled = busy || !configLoaded || !config || !!config.unauthenticated;
    }
    const gongEnabled = $('gongEnabled');
    if (gongEnabled) {
      gongEnabled.checked = !!(config && config.gongEnabled);
      gongEnabled.disabled = busy || !configLoaded || !config || !!config.unauthenticated;
    }
    const gongDesign = $('gongDesign');
    if (gongDesign) {
      gongDesign.value = (config && config.gongDesign) || 'auto';
      gongDesign.disabled = busy || !configLoaded || !config || !!config.unauthenticated;
    }
    if (testBtn) testBtn.disabled = busy || !configLoaded || !config || !!config.unauthenticated;
    if (saveBtn) saveBtn.disabled = busy || !configLoaded || !config || !!config.unauthenticated;
    if (disconnectBtn) {
      disconnectBtn.hidden = !(config && config.configured);
      disconnectBtn.disabled = busy || !configLoaded || !config || !!config.unauthenticated;
    }
  }

  function onSettingsOpen() {
    settingsText = '';
    settingsError = false;
    renderSettings();
    loadConfig({ silent: false });
  }

  function readCredentials() {
    const server = ($('timetableServer') && $('timetableServer').value || '').trim();
    const school = ($('timetableSchool') && $('timetableSchool').value || '').trim();
    const username = ($('timetableUsername') && $('timetableUsername').value || '').trim();
    const passwordEl = $('timetablePassword');
    const password = passwordEl ? passwordEl.value : '';
    if (!server) return { error: 'Bitte WebUntis-Server angeben.' };
    if (!school) return { error: 'Bitte Schule (Login-Name) angeben.' };
    if (!username) return { error: 'Bitte Benutzername angeben.' };
    if (!password && !(config && config.configured)) return { error: 'Bitte Passwort angeben.' };
    const payload = { server, school, username };
    if (password) payload.password = password;
    return { payload };
  }

  async function saveCredentials() {
    if (settingsBusy) return;
    const api = getApi();
    if (!api || !api.saveTimetableConfig) return;
    const read = readCredentials();
    if (read.error) {
      settingsText = read.error;
      settingsError = true;
      renderSettings();
      return;
    }
    settingsBusy = true;
    settingsText = 'Verbinde mit WebUntis und prüfe die Zugangsdaten …';
    settingsError = false;
    renderSettings();
    try {
      const updated = await api.saveTimetableConfig(read.payload);
      config = updated || config;
      configLoaded = true;
      todayData = null;
      todayError = '';
      viewData = null;
      viewError = '';
      clockOffsetMs = 0;
      settingsText = 'Gespeichert. Die Verbindung zu WebUntis wurde erfolgreich geprüft.';
      settingsError = false;
      fillSettingsForm();
      applyConfig();
    } catch (error) {
      settingsText = errorMessage(error, 'Speichern fehlgeschlagen.');
      settingsError = true;
    } finally {
      settingsBusy = false;
      renderSettings();
    }
  }

  async function testCredentials() {
    if (settingsBusy) return;
    const api = getApi();
    if (!api || !api.testTimetableConfig) return;
    const read = readCredentials();
    if (read.error) {
      settingsText = read.error;
      settingsError = true;
      renderSettings();
      return;
    }
    settingsBusy = true;
    settingsText = 'Teste Verbindung mit WebUntis …';
    settingsError = false;
    renderSettings();
    try {
      await api.testTimetableConfig(read.payload);
      settingsText = 'Verbindung erfolgreich: WebUntis hat den Zugang akzeptiert.';
      settingsError = false;
    } catch (error) {
      settingsText = errorMessage(error, 'Verbindungstest fehlgeschlagen.');
      settingsError = true;
    } finally {
      settingsBusy = false;
      renderSettings();
    }
  }

  async function disconnect() {
    if (settingsBusy) return;
    const api = getApi();
    if (!api || !api.deleteTimetableConfig) return;
    const ok = await root.FederwerkDialog.confirm('WebUntis-Verbindung wirklich trennen? Die gespeicherten Zugangsdaten werden auf dem Server gelöscht.', { title: 'Verbindung trennen', okLabel: 'Trennen', danger: true }).catch(() => false);
    if (!ok || settingsBusy) return;
    settingsBusy = true;
    settingsText = 'Trenne WebUntis-Verbindung …';
    settingsError = false;
    renderSettings();
    try {
      const updated = await api.deleteTimetableConfig();
      config = updated || { configured: false, enabled: true, lessonTimer: false };
      configLoaded = true;
      settingsText = 'Verbindung getrennt. Die gespeicherten Zugangsdaten wurden gelöscht.';
      settingsError = false;
      fillSettingsForm();
      applyConfig();
    } catch (error) {
      settingsText = errorMessage(error, 'Trennen fehlgeschlagen.');
      settingsError = true;
    } finally {
      settingsBusy = false;
      renderSettings();
    }
  }

  async function savePreference(patch, busyText, doneText) {
    if (settingsBusy) { renderSettings(); return; }
    const api = getApi();
    if (!api || !api.saveTimetablePreferences) { renderSettings(); return; }
    settingsBusy = true;
    settingsText = busyText;
    settingsError = false;
    renderSettings();
    try {
      const updated = await api.saveTimetablePreferences(patch);
      config = updated || config;
      configLoaded = true;
      settingsText = doneText;
      settingsError = false;
    } catch (error) {
      settingsText = errorMessage(error, 'Umschalten fehlgeschlagen.');
      settingsError = true;
    } finally {
      settingsBusy = false;
      applyConfig();
      renderSettings();
    }
  }

  function setEnabled(checked) {
    return savePreference({ enabled: !!checked },
      checked ? 'Aktiviere Stundenplan-Integration …' : 'Deaktiviere Stundenplan-Integration …',
      checked
        ? 'Stundenplan-Integration ist aktiv.'
        : 'Stundenplan-Integration ist deaktiviert. Es werden keine Stunden mehr von WebUntis geladen.');
  }

  function setLessonTimer(checked) {
    return savePreference({ lessonTimer: !!checked },
      checked ? 'Aktiviere Stundentimer …' : 'Deaktiviere Stundentimer …',
      checked
        ? 'Timer aktiviert: Die Restzeit der laufenden Stunde wird angezeigt.'
        : 'Timer deaktiviert: Die Restzeit der laufenden Stunde wird nicht mehr angezeigt.');
  }

  function setGongEnabled(checked) {
    return savePreference({ gongEnabled: !!checked },
      checked ? 'Aktiviere Gong-Ansichten …' : 'Deaktiviere Gong-Ansichten …',
      checked ? 'Gong-Ansichten sind aktiv.' : 'Gong-Ansichten sind deaktiviert.');
  }

  function setGongDesign(value) {
    return savePreference({ gongDesign: value }, 'Setze Gong-Design …', 'Gong-Design gesetzt: ' + value + '.');
  }

  /* Initialisierung                                                    */

  function parseSchoolLink(value) {
    const raw = value.trim();
    try {
      const url = new URL(raw.includes('://') ? raw : 'https://' + raw);
      if (url.protocol !== 'https:' || url.username || url.password ||
          !url.hostname.endsWith('.webuntis.com')) return null;
      const hash = new URLSearchParams(url.hash.slice(1).split('?').pop());
      const school = url.searchParams.get('school') || hash.get('school') || '';
      return { server: url.origin, school };
    } catch { return null; }
  }

  function init() {
    const server = $('timetableServer');
    const fillSchool = () => {
      const info = parseSchoolLink(server.value);
      if (!info) return;
      server.value = info.server;
      if (info.school) $('timetableSchool').value = info.school;
    };
    server?.addEventListener?.('change', fillSchool);
    server?.addEventListener?.('input', event => {
      if (event.inputType === 'insertFromPaste') fillSchool();
    });
    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || !overlayOpen || event.defaultPrevented) return;
      const ov = $('timetableOverlay');
      if (ov && ov.classList.contains('active')) {
        event.preventDefault();
        close();
      }
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden || !isActive()) return;
      if (!todayData || Date.now() - todayLoadedAt > POLL_MS) loadToday({ silent: true });
      if (overlayOpen && (!viewData || Date.now() - viewLoadedAt > POLL_MS)) loadView({ silent: true });
    });
    loadConfig({ silent: true });
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
  }

  return {
    // Öffentliche UI-Aktionen
    open, close, refresh, shiftDay, goToday, setDate, openSettings,
    onSettingsOpen, saveCredentials, testCredentials, disconnect,
    setEnabled, setLessonTimer, setGongEnabled, setGongDesign,
    // Für Tests und Wiederverwendung
    parseSchoolLink, formatRemaining, computeState, dateTimeParts: zonedParts,
    localTodayIso, isValidDate, shiftDate, formatDateLabel,
    lessonMeta, lessonTime, lessonDuration, lessonsForDate,
    setGongView, gongViewLessons,
  };
});
