'use strict';
/* Dokument und Referenzindex werden gemeinsam gespeichert oder gar nicht. */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Worker } = require('node:worker_threads');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'federwerk-tx-'));
process.env.FW_DATA_DIR = TMP;
process.env.FW_FILES_DIR = path.join(TMP, 'files');
process.env.FW_ARCHIVE_DIR = path.join(TMP, 'archive');

const db = require('../db.js');
const docs = require('../docs.js');
const files = require('../files.js');

test.after(() => { db.closeAll(); fs.rmSync(TMP, { recursive: true, force: true }); });

const A = 'a'.repeat(64), B = 'b'.repeat(64);
const content = (...hashes) => JSON.stringify(hashes.map((h) => 'awfile:' + h));
const refs = (user, id) => db.docs(user)
  .prepare('SELECT sha256 FROM file_refs WHERE doc_id = ? ORDER BY sha256').all(id).map((r) => r.sha256);

// Echter SQLite-Fehler beim Eintragen der Referenz, also nach dem DELETE in setRefs.
function failRefs(user) {
  db.docs(user).exec(`CREATE TRIGGER fail_refs BEFORE INSERT ON file_refs WHEN NEW.sha256 = '${B}'
    BEGIN SELECT RAISE(ABORT, 'Index kaputt'); END`);
  return () => db.docs(user).exec('DROP TRIGGER fail_refs');
}

test('docs: identischer Retry nach Fehler im Referenzindex stellt die Referenzen her', () => {
  const user = 'u_retry';
  const input = { id: 'd', title: 'T', content: content(A, B), updatedAt: 100, expectedUpdatedAt: 0 };
  const repair = failRefs(user);
  assert.throws(() => docs.upsert(user, input), /Index kaputt/);
  assert.equal(docs.get(user, 'd'), null);
  assert.equal(db.docs(user).isTransaction, false);

  repair();
  docs.upsert(user, input);
  assert.deepEqual(refs(user, 'd'), [A, B]);
});

test('docs: gescheitertes Update rollt Dokument, Referenzen und Zeitstempel zurueck', () => {
  const user = 'u_update';
  const image = Buffer.from('bild'), used = files.sha256(image);
  files.put(user, used, 'image/png', image);
  const before = docs.upsert(user, { id: 'd', title: 'alt', content: content(A), updatedAt: 100, expectedUpdatedAt: 0 });
  db.docs(user).prepare('UPDATE files SET last_used_at = 1').run();

  failRefs(user);
  assert.throws(() => docs.upsert(user, {
    id: 'd', title: 'neu', content: content(used, B), updatedAt: 200, expectedUpdatedAt: before.updatedAt,
  }), /Index kaputt/);
  assert.deepEqual(docs.get(user, 'd'), before);
  assert.deepEqual(refs(user, 'd'), [A]);
  assert.equal(files.list(user)[0].last_used_at, 1);
});

test('docs: Speichern wartet, solange eine zweite Verbindung kurz schreibt', async () => {
  const user = 'u_lock';
  db.docs(user);
  // Eigener Thread: DatabaseSync blockiert diesen hier waehrend des Wartens.
  const worker = new Worker(`
    const { parentPort, workerData } = require('node:worker_threads');
    const { DatabaseSync } = require('node:sqlite');
    const d = new DatabaseSync(workerData);
    d.exec('BEGIN IMMEDIATE');
    parentPort.postMessage('locked');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
    d.exec('COMMIT');
    d.close();
  `, { eval: true, workerData: db.docs(user).location() });
  const exited = new Promise((resolve, reject) => { worker.once('exit', resolve); worker.once('error', reject); });
  await new Promise((resolve, reject) => { worker.once('message', resolve); worker.once('error', reject); });

  const start = Date.now();
  docs.upsert(user, { id: 'd', content: content(A), updatedAt: 100 });
  assert.ok(Date.now() - start >= 100, 'muss auf die Sperre gewartet haben');
  assert.deepEqual(refs(user, 'd'), [A]);
  await exited;
});
