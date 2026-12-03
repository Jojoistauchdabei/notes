/* Security tests: brute-force, oracle, registration flood, session growth. */
import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'federwerk-sec-'));
process.env.FW_DATA_DIR = TMP;
process.env.FW_FILES_DIR = path.join(TMP, 'files');
process.env.FW_ARCHIVE_DIR = path.join(TMP, 'archive');
fs.mkdirSync(process.env.FW_FILES_DIR, { recursive: true });
fs.mkdirSync(process.env.FW_ARCHIVE_DIR, { recursive: true });

// small thresholds for fast tests
process.env.FW_LOGIN_MAX_FAILS = '3';
process.env.FW_LOGIN_LOCK_MS = String(60 * 1000);

const db = await import('../db.ts');
const auth = await import('../auth.ts');
const { createLimiter } = await import('../ratelimit.ts');

test.after(() => { db.closeAll(); fs.rmSync(TMP, { recursive: true, force: true }); });
test.beforeEach(() => auth.rateLimits.clear());

const LOCK = 60 * 1000;
void LOCK;

/* ---------------------------- Limiter API ---------------------------- */

test('ratelimit: lock only after limit failures, lock not extended', () => {
  let t = 1000;
  const l = createLimiter({ limit: 3, baseMs: 1000, factor: 2, maxMs: 8000, now: () => t });

  l.fail('k'); l.fail('k');
  assert.strictEqual(l.check('k').blocked, false);
  assert.strictEqual(l.check('k').count, 2, 'check() does not count');

  const s = l.fail('k');
  assert.strictEqual(s.blocked, true);
  assert.strictEqual(s.retryAfterMs, 1000, 'first lock = baseMs');

  t += 500;
  const nochmal = l.fail('k');
  assert.strictEqual(nochmal.retryAfterMs, 500, 'lock not extended');
});

test('ratelimit: lock doubles, capped', () => {
  let t = 0;
  const l = createLimiter({ limit: 2, baseMs: 1000, factor: 2, maxMs: 5000, now: () => t });

  const sperren: number[] = [];
  for (let i = 0; i < 6; i++) {
    l.fail('k'); l.fail('k');
    sperren.push(l.check('k').retryAfterMs);
    t += sperren[i]! + 1;
  }
  assert.deepStrictEqual(sperren, [1000, 2000, 4000, 5000, 5000, 5000]);
  const spaet = l.check('k');
  assert.strictEqual(spaet.retryAfterMs, 0);
});

test('ratelimit: ok() resets, check() does not mutate', () => {
  const l = createLimiter({ limit: 3, baseMs: 1000, now: () => 0 });
  l.fail('k'); l.fail('k');
  l.ok('k');
  assert.strictEqual(l.check('k').count, 0);
  l.fail('k'); l.fail('k');
  assert.strictEqual(l.check('k').blocked, false);
});

test('ratelimit: bounded memory, sweep restores', () => {
  let t = 0;
  const MAX = 50;
  const l = createLimiter({ limit: 5, baseMs: 1000, maxMs: 1000, maxEntries: MAX, idleMs: 1000, now: () => t });
  for (let i = 0; i < 5000; i++) l.fail(`angreifer-${i}@example.org`);
  assert.ok(l.size() <= MAX, `map must not grow: ${l.size()} > ${MAX}`);
  t += 100000;
  l.sweep();
  assert.strictEqual(l.size(), 0);
});

/* ---------------------------- Login ---------------------------- */

test('login: lock after 3 fails, then 429 even with correct password', () => {
  auth.createUser('sperre@example.org', 'passwort123');
  for (let i = 0; i < 3; i++) {
    assert.throws(() => auth.login('sperre@example.org', 'falsch', 'test', '10.0.0.1'),
      (e: unknown) => (e as { status?: number }).status === 401);
  }
  assert.throws(() => auth.login('sperre@example.org', 'passwort123', 'test', '10.0.0.1'),
    (e: unknown) => (e as { status?: number }).status === 429 && /gesperrt/i.test((e as Error).message));
});

test('login: lock before hash, no counting while locked', () => {
  auth.createUser('teuer@example.org', 'passwort123');
  const key = 'login:mail:teuer@example.org';
  for (let i = 0; i < 3; i++) assert.throws(() => auth.login('teuer@example.org', 'falsch', 't', '10.0.0.2'));
  assert.ok(auth.rateLimits.login.check(key).blocked);
  const vorher = auth.rateLimits.login.peek(key).count;
  assert.throws(() => auth.login('teuer@example.org', 'falsch', 't', '10.0.0.2'));
  assert.strictEqual(auth.rateLimits.login.peek(key).count, vorher);
});

test('login: IP key stops spray', () => {
  auth.createUser('ziel-a@example.org', 'passwort123');
  auth.createUser('ziel-b@example.org', 'passwort123');
  const ip = '10.0.0.3';
  assert.throws(() => auth.login('ziel-a@example.org', 'falsch', 't', ip));
  assert.throws(() => auth.login('ziel-b@example.org', 'falsch', 't', ip));
  assert.throws(() => auth.login('gibt-es-nicht@example.org', 'falsch', 't', ip));
  assert.throws(() => auth.login('ziel-a@example.org', 'passwort123', 't', ip), (e: unknown) => (e as { status?: number }).status === 429);
});

test('login: no oracle - unknown == known email', () => {
  auth.createUser('real@example.org', 'passwort123');
  const beobachten = (adresse: string, ip: string) => {
    auth.rateLimits.clear();
    const antworten: unknown[] = [];
    for (let i = 0; i < 3; i++) {
      try { auth.login(adresse, 'falsch', 't', ip); antworten.push({ ok: true }); }
      catch (e) { antworten.push({ status: (e as { status?: number }).status, message: (e as Error).message }); }
    }
    try { auth.login(adresse, 'falsch', 't', ip); antworten.push({ ok: true }); }
    catch (e) { antworten.push({ status: (e as { status?: number }).status, message: (e as Error).message }); }
    return antworten;
  };
  const bekannt = beobachten('real@example.org', '10.0.0.4');
  const unbekannt = beobachten('erfindet@example.org', '10.0.0.5');
  assert.deepStrictEqual(unbekannt, bekannt);
  assert.ok(!JSON.stringify(bekannt).includes('existiert'));
});

test('login: IP + port normalized, IPv4-mapped IPv6 same address', () => {
  auth.createUser('norm@example.org', 'passwort123');
  const k1 = 'login:ip:203.0.113.9';
  for (let i = 0; i < 3; i++) assert.throws(() => auth.login('norm@example.org', 'falsch', 't', '203.0.113.9'));
  assert.ok(auth.rateLimits.login.check(k1).blocked);
  assert.throws(() => auth.login('norm@example.org', 'passwort123', 't', '::ffff:203.0.113.9:54321'),
    (e: unknown) => (e as { status?: number }).status === 429);
});

test('login: successful login resets counter', () => {
  auth.createUser('reset@example.org', 'passwort123');
  const key = 'login:mail:reset@example.org';
  assert.throws(() => auth.login('reset@example.org', 'falsch', 't', '10.0.0.6'));
  assert.throws(() => auth.login('reset@example.org', 'falsch', 't', '10.0.0.6'));
  assert.strictEqual(auth.rateLimits.login.peek(key).count, 2);
  const s = auth.login('reset@example.org', 'passwort123', 't', '10.0.0.6');
  assert.ok(s.token);
  assert.strictEqual(auth.rateLimits.login.peek(key).count, 0);
  assert.strictEqual(auth.rateLimits.login.check('login:ip:10.0.0.6').count, 0);
});

/* ---------------------------- Registration ---------------------------- */

test('register: per-IP limit', () => {
  const ip = '10.1.1.1';
  for (let i = 0; i < 5; i++) {
    const u = auth.createUser(`flut-${i}@example.org`, 'passwort123', 'Flut', ip);
    assert.ok(u.id);
  }
  assert.throws(() => auth.createUser('flut-6@example.org', 'passwort123', 'Flut', ip),
    (e: unknown) => (e as { status?: number }).status === 429 && /gesperrt/i.test((e as Error).message));
  assert.doesNotThrow(() => auth.createUser('flut-andere-ip@example.org', 'passwort123', 'X', '10.1.1.2'));
});

test('register: failures count too', () => {
  const ip = '10.1.1.3';
  auth.createUser('doppelt@example.org', 'passwort123', 'X', ip);
  for (let i = 0; i < 2; i++) assert.throws(() => auth.createUser('doppelt@example.org', 'passwort123', 'X', ip), /bereits registriert/);
  for (let i = 0; i < 2; i++) assert.throws(() => auth.createUser(`neu-${i}@example.org`, 'kurz', 'X', ip), /mindestens 8/);
  assert.throws(() => auth.createUser('soll-nicht-mehr-gehen@example.org', 'passwort123', 'X', ip), (e: unknown) => (e as { status?: number }).status === 429);
  assert.strictEqual((db.auth().prepare('SELECT count(*) n FROM users WHERE email=?').get('soll-nicht-mehr-gehen@example.org') as { n: number }).n, 0);
});

test('register: without IP not counted', () => {
  for (let i = 0; i < 12; i++) assert.doesNotThrow(() => auth.createUser(`intern-${i}@example.org`, 'passwort123'));
});

/* ---------------------------- Sessions ---------------------------- */

test('sessions: purgeSessions', () => {
  const u = auth.createUser('purge@example.org', 'passwort123');
  const alt = auth.issue(u.id, 'test');
  const neu = auth.issue(u.id, 'test');
  const th = (t: string) => crypto.createHash('sha256').update(t).digest('hex');
  db.auth().prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?').run(Date.now() - 1000, th(alt.token));
  const entfernt = auth.purgeSessions();
  assert.strictEqual(entfernt, 1);
  assert.strictEqual((db.auth().prepare('SELECT count(*) n FROM sessions WHERE token_hash=?').get(th(alt.token)) as { n: number }).n, 0);
  assert.ok(auth.resolve(neu.token));
});

test('sessions: new session purges old', () => {
  const u = auth.createUser('mitraeum@example.org', 'passwort123');
  const a = auth.issue(u.id);
  const b = auth.issue(u.id);
  auth.issue(u.id);
  const th = (t: string) => crypto.createHash('sha256').update(t).digest('hex');
  db.auth().prepare('UPDATE sessions SET expires_at = ? WHERE token_hash IN (?,?)').run(Date.now() - 1000, th(a.token), th(b.token));
  const d = auth.issue(u.id, 'test');
  for (const t of [a.token, b.token]) {
    assert.strictEqual(auth.resolve(t), null);
    assert.strictEqual((db.auth().prepare('SELECT count(*) n FROM sessions WHERE token_hash=?').get(th(t)) as { n: number }).n, 0);
  }
  assert.ok(auth.resolve(d.token));
});

test('sessions: growth bounded', () => {
  const u = auth.createUser('wachstum@example.org', 'passwort123');
  for (let i = 0; i < 25; i++) auth.issue(u.id, 'test');
  const vorher = (db.auth().prepare('SELECT count(*) n FROM sessions').get() as { n: number }).n;
  db.auth().prepare('UPDATE sessions SET expires_at = ?').run(Date.now() - 1000);
  auth.purgeSessions();
  assert.strictEqual((db.auth().prepare('SELECT count(*) n FROM sessions').get() as { n: number }).n, 0);
  assert.ok(vorher >= 25);
});
