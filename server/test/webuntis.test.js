'use strict';
/* Tests fuer die WebUntis-Integration (server/webuntis.js).
 * Eine lokale HTTP-"Schulserver"-Stelle steht auf Loopback und antwortet
 * mit JSON-RPC (authenticate / getTimetable / logout). Damit lassen sich
 * Speichern, Testen, Abfragen und das Deaktivieren testen, ohne echte
 * Zugangsdaten oder einen fremden Server zu brauchen.
 *
 * Laeuft ausserhalb von npm test (wie server.test.js) oder via
 * node --test; die Env-Variablen muessen vor dem Laden gesetzt sein.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'federwerk-webuntis-'));
process.env.FW_DATA_DIR = TMP;
process.env.FW_WEBUNTIS_ALLOW_LOCAL = '1';
process.env.FW_SESSION_SECRET = 'testsecret-webuntis';
const webuntis = require('../webuntis.js');

const USER = 'user-webuntis';
const server = http.createServer(async (req, res) => {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  let msg;
  try { msg = JSON.parse(raw); } catch { res.statusCode = 400; return res.end('{}'); }
  if (msg.jsonrpc !== '2.0') { res.statusCode = 400; return res.end('{}'); }
  if (msg.method === 'authenticate') {
    if (msg.params.user === 'schueler' && msg.params.password === 'geheim') {
      res.setHeader('set-cookie', 'JSESSIONID=abc123; Path=/');
      res.setHeader('content-type', 'application/json');
      return res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { personId: 7, personType: 2 } }));
    }
    return res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -8509, message: 'bad credentials' } }));
  }
  if (msg.method === 'getTimetable') {
    if ((req.headers.cookie || '') !== 'JSESSIONID=abc123') {
      res.statusCode = 401;
      return res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -8509, message: 'not authenticated' } }));
    }
    const lessons = [
      { date: '20260105', startTime: '0900', endTime: '1030', su: 'Mathe' },
      { date: '20260105', startTime: '1100', endTime: '1145', su: 'Englisch' },
      { date: '20260105', startTime: '1300', endTime: '1500', su: 'Physik', code: 'cancelled' },
    ];
    res.setHeader('content-type', 'application/json');
    return res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: lessons }));
  }
  if (msg.method === 'logout') {
    res.setHeader('content-type', 'application/json');
    return res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }));
  }
  res.statusCode = 400;
  res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'unknown method' } }));
});

const baseConfig = { server: '', school: 'schule', username: 'schueler', password: 'geheim' };

async function main() {
  const ready = new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port)));
  await ready;
  const upstreamPort = server.address().port;

  /* --- Validierung --- */
  assert.throws(() => webuntis.normalizeServer('http://example.com'), /HTTPS/i);
  assert.throws(() => webuntis.normalizeServer('https://'), /Ungültige/);
  assert.throws(() => webuntis.normalizeServer('https://schule.example/plan'), /Server-Adresse/);
  assert.throws(() => webuntis.normalizeServer('https://user:pw@schule.example'), /Zugangsdaten/);
  assert.throws(() => webuntis.normalizeSchool(''), /Schule/);
  assert.throws(() => webuntis.normalizeSchool('kein!name'), /Schulname/);
  assert.throws(() => webuntis.normalizeConfigInput({ server: 'https://s.example', school: 'schule', username: '', password: 'x' }, null), /Benutzername/);
  assert.throws(() => webuntis.normalizeConfigInput({ server: 'https://s.example', school: 'schule', username: 'u' }, null), /Passwort/);
  assert.equal(webuntis.normalizeServer('https://schule.example'), 'https://schule.example');
  assert.equal(webuntis.normalizeServer('http://127.0.0.1'), 'http://127.0.0.1');

  // Private IPv4 mit HTTPS muss im SSRF-Check blockiert werden.
  await assert.rejects(
    () => webuntis.saveConfig(USER, { ...baseConfig, server: 'https://192.168.1.10' }),
    (e) => e.status === 400 && e.code === 'webuntis_ssrf'
  );

  /* --- Default-Konfiguration --- */
  let cfg = webuntis.getConfig(USER);
  assert.deepEqual(cfg, { configured: false, enabled: true, lessonTimer: false, gongEnabled: false, gongDesign: 'auto' });

  /* --- Konfiguration mit lokalem Testserver --- */
  baseConfig.server = 'http://127.0.0.1:' + upstreamPort;
  cfg = await webuntis.saveConfig(USER, baseConfig);
  assert.equal(cfg.configured, true);
  assert.equal(cfg.enabled, true);
  assert.equal(cfg.lessonTimer, false);
  assert.equal(cfg.server, baseConfig.server);

  assert.deepEqual(await webuntis.testConfig(USER, baseConfig), { ok: true });

  // Passwort darf nur verschlüsselt gespeichert werden.
  const storeDir = path.join(TMP, 'webuntis');
  for (const f of fs.readdirSync(storeDir)) {
    if (!f.endsWith('.json')) continue;
    const txt = fs.readFileSync(path.join(storeDir, f), 'utf8');
    assert.ok(!txt.includes('geheim'), 'Passwort im Klartext im Store: ' + f);
  }

  /* --- Stundenplan holen (mit Cache und Aktualisierung) --- */
  const data1 = await webuntis.getTimetable(USER, { date: '2026-01-05' });
  assert.equal(data1.cached, false);
  assert.equal(data1.from, '2026-01-05');
  assert.equal(data1.to, '2026-01-05');
  assert.equal(data1.lessons.length, 3); // inkl. der Entfallen-Stunde
  assert.equal(data1.days.length, 1);
  assert.equal(data1.days[0].lessons.length, 3);
  assert.equal(data1.current, null);
  assert.equal(data1.next, null);
  const data2 = await webuntis.getTimetable(USER, { date: '2026-01-05' });
  assert.equal(data2.cached, true);
  const data3 = await webuntis.getTimetable(USER, { date: '2026-01-05', refresh: true });
  assert.equal(data3.cached, false);

  // Aktive/nächste Stunde im fiktiven Datum.
  const lessons = webuntis.normalizeLessons([
    { date: '20260105', startTime: '0900', endTime: '1030', su: 'Mathe' },
    { date: '20260105', startTime: '1100', endTime: '1145', su: 'Englisch' },
    { date: '20260105', startTime: '1300', endTime: '1500', su: 'Physik', code: 'cancelled' },
  ], '2026-01-05', '2026-01-05');
  const info = webuntis.currentAndNext(lessons, new Date('2026-01-05T08:45:00Z'), 'Europe/Berlin');
  assert.equal(info.date, '2026-01-05');
  assert.equal(info.current.subject, 'Mathe');
  assert.equal(info.next.subject, 'Englisch');

  // Ungültige Parameter.
  await assert.rejects(() => webuntis.getTimetable(USER, { date: '2026-1-5' }), /Ungültiges Datum/);
  await assert.rejects(() => webuntis.getTimetable(USER, { date: '2026-01-05', to: '2025-12-01' }), /Startdatum/);
  await assert.rejects(() => webuntis.getTimetable(USER, { from: '2025-12-01', to: '2026-01-20' }), /Zeitraum/);

  /* --- Einstellungen: deaktivierbar, Timer optional --- */
  let cfg2 = webuntis.getConfig(USER);
  assert.equal(cfg2.enabled, true);
  assert.equal(cfg2.lessonTimer, false);

  const prefs = await webuntis.savePreferences(USER, { enabled: false });
  assert.equal(prefs.enabled, false);
  assert.equal(prefs.lessonTimer, false);
  cfg2 = webuntis.getConfig(USER);
  assert.equal(cfg2.enabled, false);
  assert.equal(cfg2.configured, true);
  await assert.rejects(() => webuntis.getTimetable(USER, { date: '2026-01-05' }), (e) => e.status === 409 && e.code === 'disabled');
  // Ohne Verbindung bleibt es trotzdem deaktiviert...
  await assert.rejects(() => webuntis.getTimetable('nobody', { date: '2026-01-05' }),
    (e) => e.status === 409 && e.code === 'not_configured');

  const prefs2 = await webuntis.savePreferences(USER, { enabled: true, lessonTimer: true });
  assert.equal(prefs2.enabled, true);
  assert.equal(prefs2.lessonTimer, true);
  cfg2 = webuntis.getConfig(USER);
  assert.equal(cfg2.enabled, true);
  assert.equal(cfg2.lessonTimer, true);
  const prefs3 = await webuntis.savePreferences(USER, { gongEnabled: true, gongDesign: 'hell' });
  assert.equal(prefs3.gongEnabled, true);
  assert.equal(prefs3.gongDesign, 'hell');
  cfg2 = webuntis.getConfig(USER);
  assert.equal(cfg2.gongEnabled, true);
  assert.equal(cfg2.gongDesign, 'hell');
  assert.throws(() => webuntis.savePreferences(USER, { gongDesign: 'invalid' }), (e) => e.status === 400);
  // Nach dem Re-Aktivieren funktioniert der Abruf wieder.
  const data4 = await webuntis.getTimetable(USER, { date: '2026-01-05' });
  assert.equal(data4.cached, false);
  assert.equal(data4.lessons.length, 3);

  /* --- Verbindungs-Trennung --- */
  cfg = await webuntis.deleteConfig(USER);
  assert.equal(cfg.configured, false);
  assert.equal(cfg.enabled, true);
  assert.equal(cfg.lessonTimer, true); // Timer bleibt gespeichert
  const cfg3 = webuntis.getConfig(USER);
  assert.equal(cfg3.configured, false);

  server.close();
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log('webuntis.test: OK');
}

main().catch((e) => { try { server.close(); } catch { /* ignore */ } console.error(e); process.exit(1); });
