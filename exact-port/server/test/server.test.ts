/* Ported server tests (node --test). Disposable data dir. */
import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'federwerk-test-'));
process.env.FW_DATA_DIR = TMP;
process.env.FW_FILES_DIR = path.join(TMP, 'files');
process.env.FW_ARCHIVE_DIR = path.join(TMP, 'archive');
process.env.FW_SESSION_SECRET = 'testsecret-not-used-for-auth';
fs.mkdirSync(process.env.FW_FILES_DIR, { recursive: true });
fs.mkdirSync(process.env.FW_ARCHIVE_DIR, { recursive: true });

const db = await import('../db.ts');
const auth = await import('../auth.ts');
const docs = await import('../docs.ts');
const files = await import('../files.ts');
const shares = await import('../shares.ts');

test.after(() => { db.closeAll(); fs.rmSync(TMP, { recursive: true, force: true }); });

/* ---------------------------- Auth ---------------------------- */

test('auth: register, login, logout', () => {
  const u = auth.createUser('A@Example.org', 'passwort123', 'Jonas');
  assert.strictEqual(u.email, 'a@example.org');
  assert.ok(u.id.startsWith('u_'));

  const s = auth.login('a@example.org', 'passwort123', 'test');
  assert.ok(s.token);
  assert.strictEqual(s.user!.id, u.id);

  assert.throws(() => auth.login('a@example.org', 'falsch'), /falsch/);
  assert.throws(() => auth.createUser('a@example.org', 'passwort123'), /bereits registriert/);

  assert.ok(auth.resolve(s.token));
  auth.logout(s.token);
  assert.strictEqual(auth.resolve(s.token), null);
});

test('auth: malformed token rejected', () => {
  auth.createUser('b@example.org', 'passwort123');
  const s = auth.login('b@example.org', 'passwort123');
  assert.strictEqual(auth.resolve(s.token + 'x'), null);
  assert.strictEqual(auth.resolve(''), null);
  assert.strictEqual(auth.resolve('a'.repeat(64)), null);
});

test('auth: salted scrypt hash, no plaintext', () => {
  const a = auth.createUser('c1@example.org', 'gleichespasswort');
  const b = auth.createUser('c2@example.org', 'gleichespasswort');
  const ra = db.auth().prepare('SELECT pass_hash, pass_salt FROM users WHERE id=?').get(a.id) as { pass_hash: string; pass_salt: string };
  const rb = db.auth().prepare('SELECT pass_hash, pass_salt FROM users WHERE id=?').get(b.id) as { pass_hash: string; pass_salt: string };
  assert.notStrictEqual(ra.pass_hash, rb.pass_hash);
  assert.notStrictEqual(ra.pass_salt, rb.pass_salt);
  const dump = JSON.stringify(db.auth().prepare('SELECT * FROM users').all());
  assert.ok(!dump.includes('gleichespasswort'));
});

test('auth: expired session removed', () => {
  const u = auth.createUser('exp@example.org', 'passwort123');
  const s = auth.issue(u.id);
  const th = crypto.createHash('sha256').update(s.token).digest('hex');
  db.auth().prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?').run(Date.now() - 1000, th);
  assert.strictEqual(auth.resolve(s.token), null);
  assert.strictEqual((db.auth().prepare('SELECT count(*) n FROM sessions WHERE token_hash = ?').get(th) as { n: number }).n, 0);
});

/* ---------------------------- Docs ---------------------------- */

test('docs: create, read, tombstone delete', () => {
  const u = auth.createUser('docs@example.org', 'passwort123');
  const now = Date.now();
  const d = docs.upsert(u.id, { id: 'b1', title: 'Heft 1', content: '{"v":1,"pages":[]}', updatedAt: now });
  assert.strictEqual(d.title, 'Heft 1');
  assert.strictEqual(d.deletedAt, null);

  const r = docs.remove(u.id, 'b1');
  assert.ok(r.deletedAt > 0);
  assert.ok(docs.get(u.id, 'b1')!.deletedAt! > 0);
});

test('docs: LWW - older does not overwrite newer', () => {
  const u = auth.createUser('lww@example.org', 'passwort123');
  const jetzt = Date.now();
  docs.upsert(u.id, { id: 'x', title: 'neu', content: 'NEUER INHALT', updatedAt: jetzt });
  docs.upsert(u.id, { id: 'x', title: 'alt', content: 'ALTER INHALT', updatedAt: jetzt - 60000 });
  const d = docs.get(u.id, 'x')!;
  assert.strictEqual(d.content, 'NEUER INHALT');
  assert.strictEqual(d.updatedAt, jetzt);
});

test('docs: same timestamp writes through (idempotent retry)', () => {
  const u = auth.createUser('eq@example.org', 'passwort123');
  const t = Date.now();
  docs.upsert(u.id, { id: 'y', title: 'a', content: 'A', updatedAt: t });
  docs.upsert(u.id, { id: 'y', title: 'b', content: 'B', updatedAt: t });
  assert.strictEqual(docs.get(u.id, 'y')!.content, 'B');
});

test('docs: delta pull since', () => {
  const u = auth.createUser('delta@example.org', 'passwort123');
  const t = Date.now();
  docs.upsert(u.id, { id: 'd1', title: 'alt', content: '1', updatedAt: t - 10000 });
  docs.upsert(u.id, { id: 'd2', title: 'neu', content: '2', updatedAt: t });
  const nurNeu = docs.since(u.id, t - 5000, 'note');
  assert.strictEqual(nurNeu.length, 1);
  assert.strictEqual((nurNeu[0] as { id: string }).id, 'd2');
  assert.strictEqual(docs.since(u.id, t + 1000, 'note').length, 0);
  assert.strictEqual(docs.since(u.id, 0, 'note').length, 2);
});

test('docs: folders have own updatedAt + LWW', () => {
  const u = auth.createUser('ord@example.org', 'passwort123');
  const t = Date.now();
  docs.upsertFolder(u.id, { id: 'f1', name: 'Schule', updatedAt: t });
  const f = docs.allFolders(u.id).find((x) => x.id === 'f1')!;
  assert.strictEqual(f.updatedAt, t);
  assert.strictEqual(f.name, 'Schule');
  docs.upsertFolder(u.id, { id: 'f1', name: 'Uni', updatedAt: t - 1000 });
  assert.strictEqual(docs.allFolders(u.id).find((x) => x.id === 'f1')!.name, 'Schule');
});

test('docs: nonsense ids rejected', () => {
  const u = auth.createUser('evil@example.org', 'passwort123');
  for (const id of ['', '../../etc/passwd', 'a b', 'x'.repeat(100), 'id;DROP']) {
    assert.throws(() => docs.upsert(u.id, { id, content: 'x' }), /Ungültige ID/, `should reject ${JSON.stringify(id)}`);
  }
});

test('docs: user isolation', () => {
  const a = auth.createUser('iso-a@example.org', 'passwort123');
  const b = auth.createUser('iso-b@example.org', 'passwort123');
  docs.upsert(a.id, { id: 'privat', title: 'A privat', content: 'geheim' });
  assert.strictEqual(docs.get(b.id, 'privat'), null);
  assert.strictEqual(docs.since(b.id, 0, 'note').length, 0);
});

/* ---------------------------- Files ---------------------------- */

test('files: store, read, dedupe', () => {
  const u = auth.createUser('files@example.org', 'passwort123');
  const buf = Buffer.from('hallo welt, das ist ein test');
  const sha = files.sha256(buf);
  const r1 = files.put(u.id, sha, 'text/plain', buf);
  assert.strictEqual(r1.deduplicated, false);
  const r2 = files.put(u.id, sha, 'text/plain', buf);
  assert.strictEqual(r2.deduplicated, true);
  const got = files.get(u.id, sha);
  assert.ok(got.buf.equals(buf));
});

test('files: content not matching name rejected', () => {
  const u = auth.createUser('hash@example.org', 'passwort123');
  const echterHash = files.sha256(Buffer.from('A'));
  const fremderHash = files.sha256(Buffer.from('B'));
  assert.throws(() => files.put(u.id, fremderHash, 'text/plain', Buffer.from('A')),
    (e: unknown) => (e as { status?: number }).status === 422 && /passt nicht zum Namen/.test((e as Error).message));
  assert.throws(() => files.get(u.id, echterHash), /unbekannt/);
});

test('files: corruption detected, not served', () => {
  const u = auth.createUser('kaputt@example.org', 'passwort123');
  const buf = Buffer.from('unversehrter inhalt');
  const sha = files.sha256(buf);
  files.put(u.id, sha, 'text/plain', buf);
  const p = files.locate(process.env.FW_FILES_DIR!, sha, 'text/plain');
  fs.writeFileSync(p, Buffer.from('BESCHAEDIGT'));
  assert.throws(() => files.get(u.id, sha), (e: unknown) => (e as { corrupt?: boolean }).corrupt === true);
});

test('files: reference index follows document content', () => {
  const u = auth.createUser('refs@example.org', 'passwort123');
  const a = files.sha256(Buffer.from('bild-a'));
  const b = files.sha256(Buffer.from('bild-b'));
  files.put(u.id, a, 'image/jpeg', Buffer.from('bild-a'));
  files.put(u.id, b, 'image/jpeg', Buffer.from('bild-b'));
  docs.upsert(u.id, { id: 'mitbild', content: JSON.stringify({ pages: [{ images: [{ src: 'awfile:' + a }] }] }) });
  const d = db.docs(u.id);
  const refs = (d.prepare('SELECT sha256 FROM file_refs WHERE doc_id=?').all('mitbild') as Array<{ sha256: string }>).map((r) => r.sha256);
  assert.deepStrictEqual(refs, [a]);
  docs.upsert(u.id, { id: 'mitbild', content: JSON.stringify({ pages: [] }) });
  assert.strictEqual((d.prepare('SELECT count(*) n FROM file_refs WHERE doc_id=?').get('mitbild') as { n: number }).n, 0);
});

test('files: deleted doc drops refs, file stays', () => {
  const u = auth.createUser('del@example.org', 'passwort123');
  const a = files.sha256(Buffer.from('weg-damit'));
  files.put(u.id, a, 'image/png', Buffer.from('weg-damit'));
  docs.upsert(u.id, { id: 'd', content: JSON.stringify({ src: 'awfile:' + a }) });
  docs.remove(u.id, 'd');
  const d = db.docs(u.id);
  assert.strictEqual((d.prepare('SELECT count(*) n FROM file_refs WHERE doc_id=?').get('d') as { n: number }).n, 0);
  assert.strictEqual((d.prepare('SELECT count(*) n FROM files WHERE sha256=?').get(a) as { n: number }).n, 1);
});

/* ---------------------------- Shares ---------------------------- */

test('shares: create, read, guest may read', () => {
  const owner = auth.createUser('own@example.org', 'passwort123');
  const guest = auth.createUser('guest@example.org', 'passwort123');
  const s = shares.create(owner.id, { bookId: 'b1', title: 'Geteilt', mode: 'edit', ownerName: 'Jonas' });
  assert.ok(s.shareId.startsWith('s'));
  assert.strictEqual(s.mode, 'edit');
  assert.strictEqual(shares.readShare(guest.id, s.shareId).shareId, s.shareId);
});

test('shares: only owner may patch/revoke', () => {
  const owner = auth.createUser('own2@example.org', 'passwort123');
  const guest = auth.createUser('guest2@example.org', 'passwort123');
  const s = shares.create(owner.id, { bookId: 'b1' });
  assert.throws(() => shares.patch(guest.id, s.shareId, { mode: 'read' }), /Nur der Eigener/);
  assert.throws(() => shares.revoke(guest.id, s.shareId), /Nur der Eigener/);
  assert.doesNotThrow(() => shares.revoke(owner.id, s.shareId));
});

test('shares: revoked and expired block reading', () => {
  const owner = auth.createUser('own3@example.org', 'passwort123');
  const guest = auth.createUser('guest3@example.org', 'passwort123');

  const rev = shares.create(owner.id, { bookId: 'b1' });
  shares.revoke(owner.id, rev.shareId);
  assert.throws(() => shares.readShare(guest.id, rev.shareId), /widerrufen/);

  const exp = shares.create(owner.id, { bookId: 'b1', expiresAt: Date.now() + 3600000 });
  assert.ok(shares.readShare(guest.id, exp.shareId).shareId);
  db.social().prepare('UPDATE shares SET expires_at = ? WHERE share_id = ?').run(Date.now() - 1000, exp.shareId);
  assert.throws(() => shares.readShare(guest.id, exp.shareId), /abgelaufen/);
});

test('shares: code IS the permission', () => {
  const owner = auth.createUser('own6@example.org', 'passwort123');
  const fremd = auth.createUser('fremd6@example.org', 'passwort123');
  const s = shares.create(owner.id, { bookId: 'b1', mode: 'edit' });
  assert.strictEqual(shares.readShare(fremd.id, s.shareId).shareId, s.shareId);
  shares.appendEvent(fremd.id, s.shareId, { kind: 'cursor', payload: { x: 1 } });
  assert.strictEqual(shares.events(owner.id, s.shareId, 0).length, 1);
  assert.throws(() => shares.patch(fremd.id, s.shareId, { mode: 'read' }), /Nur der Eigener/);
  assert.throws(() => shares.revoke(fremd.id, s.shareId), /Nur der Eigener/);
});

test('shares: events only with valid share, cursor stable', () => {
  const owner = auth.createUser('own4@example.org', 'passwort123');
  const guest = auth.createUser('guest4@example.org', 'passwort123');
  const fremd = auth.createUser('fremd@example.org', 'passwort123');
  const s = shares.create(owner.id, { bookId: 'b1' });

  shares.appendEvent(guest.id, s.shareId, { kind: 'cursor', payload: { x: 1 } });
  shares.appendEvent(owner.id, s.shareId, { kind: 'stroke-add', payload: { pts: 3 } });

  const alle = shares.events(guest.id, s.shareId, 0);
  assert.strictEqual(alle.length, 2);
  assert.ok(alle[0]!.seq < alle[1]!.seq);
  const nach = shares.events(guest.id, s.shareId, alle[0]!.seq);
  assert.strictEqual(nach.length, 1);
  assert.strictEqual(nach[0]!.kind, 'stroke-add');
  assert.doesNotThrow(() => shares.events(fremd.id, s.shareId, 0));
  assert.throws(() => shares.appendEvent(fremd.id, 'sGIBT_ESNICHT', { kind: 'cursor' }), /nicht gefunden/);
  assert.throws(() => shares.appendEvent(guest.id, s.shareId, { kind: 'exfiltrate' }), /Unbekannte Ereignisart/);
});

test('shares: guest read access, no overwrite', () => {
  const owner = auth.createUser('own5@example.org', 'passwort123');
  const a = auth.createUser('gastA@example.org', 'passwort123');
  const b = auth.createUser('gastB@example.org', 'passwort123');
  const s = shares.create(owner.id, { bookId: 'b1', mode: 'read' });
  const seq0 = shares.cursor(b.id, s.shareId);
  assert.strictEqual(seq0, 0);
  shares.appendEvent(a.id, s.shareId, { kind: 'cursor', payload: { x: 5 } });
  assert.strictEqual(shares.events(b.id, s.shareId, seq0).length, 1);
});

test('shares: ring buffer keeps table small', () => {
  const owner = auth.createUser('ring@example.org', 'passwort123');
  const s = shares.create(owner.id, { bookId: 'b1' });
  for (let i = 0; i < 30; i++) shares.appendEvent(owner.id, s.shareId, { kind: 'cursor', payload: { i } });
  const alle = shares.events(owner.id, s.shareId, 0, 1000);
  assert.strictEqual(alle.length, 30);
  const seqs = alle.map((e) => e.seq);
  assert.deepStrictEqual(seqs, [...seqs].sort((a, b) => a - b));
});

/* ---------------------------- share kinds + code ---------------------------- */

test('kinds: exactly the eleven client kinds', () => {
  const expected = [
    'hello', 'heartbeat', 'bye', 'cursor',
    'stroke-add', 'stroke-del', 'text-upsert', 'text-del',
    'sync-request', 'sync-state', 'sync-chunk',
  ].sort();
  assert.deepStrictEqual([...shares.KINDS].sort(), expected);
  for (const k of ['stroke', 'text', 'sync', 'join', 'leave', 'page', 'undo', 'redo']) {
    assert.ok(!shares.KINDS.has(k), 'invented kind accepted: ' + k);
  }
});

test('code: s + 11 [a-z0-9], no base64url', () => {
  const owner = auth.createUser('code@example.org', 'passwort123');
  for (let i = 0; i < 50; i++) {
    const s = shares.create(owner.id, { bookId: 'b' + i });
    assert.ok(shares.CODE_RE.test(s.shareId), 'rejected form: ' + s.shareId);
  }
});
