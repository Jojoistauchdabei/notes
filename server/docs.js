'use strict';
/* Federwerk: Dokumente und Ordner.
 *
 * Bewusst EINE Tabelle docs fuer alles, was der Client je ein Buch nennt -
 * Notizbuch, Karteikarten-Deck, Office-Dokument. Das entspricht dem
 * bestehenden Datenmodell (SPEC-40: ein Office-Dokument ist ein Buch mit
 * einem zusaetzlichen Feld, kein eigener Bestand) und haelt Ordner, Suche,
 * Verschieben und Sync bei genau einem Pfad.
 */

const db = require('./db.js');
const files = require('./files.js');

const MAX_CONTENT = 64 * 1024 * 1024; // grosse GoodNotes-Buecher enthalten viele Ink-Punkte

function bad(msg) { const e = new Error(msg); e.status = 400; return e; }

function validId(id) {
  const s = String(id || '');
  if (!s || s.length > 64) throw bad('Ungültige ID.');
  if (!/^[A-Za-z0-9_.:-]+$/.test(s)) throw bad('Ungültige ID.');
  return s;
}

function rowToDoc(r) {
  return r ? { ...rowToMeta(r), content: r.content || '' } : null;
}

function rowToFolder(r) {
  return {
    id: r.id,
    name: r.name || '',
    parentId: r.parent_id || null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    deletedAt: r.deleted_at || null,
  };
}

function rowToMeta(r) {
  return {
    id: r.id,
    title: r.title || '',
    folderId: r.folder_id || null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    deletedAt: r.deleted_at || null,
  };
}

/* Dokumente seit einem Zeitpunkt, seitenweise: `next` ist der Cursor fuer die
 * naechste Seite oder null. Passt alles in eine Antwort, ist sie nach
 * Aktualitaet sortiert.
 *
 * Geblaettert wird nach id, nicht nach updated_at: die id aendert sich nie.
 * Ein waehrenddessen geaendertes Dokument behaelt so seinen Platz und kommt
 * weder doppelt vor noch faellt es heraus. */
function page(userId, { since, limit, after, metadataOnly } = {}) {
  const d = db.docs(userId);
  const from = Number(since) || 0;
  const lim = Math.min(Math.max(Math.floor(Number(limit)) || 200, 1), 1000);
  const columns = metadataOnly ? 'id, title, folder_id, created_at, updated_at, deleted_at' : '*';
  const convert = metadataOnly ? rowToMeta : rowToDoc;
  if (!after) {
    const { n } = d.prepare('SELECT count(*) AS n FROM docs WHERE updated_at > ?').get(from);
    if (n <= lim) {
      return {
        items: d.prepare(`SELECT ${columns} FROM docs WHERE updated_at > ? ORDER BY updated_at ASC, id ASC`)
          .all(from).map(convert),
        next: null,
      };
    }
  }
  const lastId = after ? validId(Buffer.from(String(after), 'base64url').toString('utf8')) : '';
  const items = d.prepare(`SELECT ${columns} FROM docs WHERE updated_at > ? AND id > ? ORDER BY id ASC LIMIT ?`)
    .all(from, lastId, lim).map(convert);
  const last = items.at(-1);
  const more = last && d.prepare('SELECT 1 FROM docs WHERE updated_at > ? AND id > ? LIMIT 1').get(from, last.id);
  return { items, next: more ? Buffer.from(last.id).toString('base64url') : null };
}

function get(userId, id) {
  return rowToDoc(db.docs(userId).prepare('SELECT * FROM docs WHERE id = ?').get(validId(id)));
}

function upsert(userId, input) {
  const d = db.docs(userId);
  const id = validId(input && input.id);
  const content = String((input && input.content) || '');
  if (Buffer.byteLength(content, 'utf8') > MAX_CONTENT) {
    const e = new Error(`Dokument zu gross (max. ${MAX_CONTENT} Bytes).`);
    e.status = 413;
    throw e;
  }
  let now = Number((input && input.updatedAt)) || Date.now();
  const prev = d.prepare('SELECT created_at, updated_at FROM docs WHERE id = ?').get(id);

  // Compare and write synchronously. An identical retry is already committed.
  if (input.expectedUpdatedAt !== undefined) {
    const current = prev && get(userId, id);
    if (current && !input.deletedAt === !current.deletedAt && current.content === content &&
        current.title === input.title && current.folderId === (input.folderId || null)) return current;
    if ((prev?.updated_at || 0) !== input.expectedUpdatedAt) {
      throw Object.assign(new Error('Dokument wurde parallel geändert. Erneut synchronisieren.'), {status:409});
    }
    now = Math.max(now, (prev?.updated_at || 0) + 1);
  }

  // Last-Write-Wins auf updated_at - und zwar VOLLSTAENDIG oder gar nicht.
  //
  // Ein aelterer eingehender Stand darf keinen neueren Inhalt ueberschreiben.
  // Das ist nicht theoretisch: zwei Geraete, von denen eines offline war,
  // pushen beide. Wenn hier nur updated_at per max() geschuetzt wuerde und
  // title/content trotzdem ueberschrieben, stuende am Ende ein Dokument mit
  // NEUERER Zeit und AELTEREM Inhalt da - genau die Sorte Zustand, die man
  // Wochen spaeter nicht mehr erklaeren kann.
  // Only legacy clients without a revision rely on client clock ordering.
  if (prev && input.expectedUpdatedAt === undefined && input.updatedAt && Number(input.updatedAt) < prev.updated_at) {
    return get(userId, id);
  }

  // Dokument und Referenzindex gemeinsam oder gar nicht: sonst gilt ein Retry
  // nach halbem Schreiben als erledigt, und gc.js haelt benutzte Bilder fuer verwaist.
  d.exec('BEGIN IMMEDIATE');
  try {
    d.prepare(
      `INSERT INTO docs (id, title, folder_id, content, created_at, updated_at, deleted_at)
       VALUES (?,?,?,?,?,?,?)
       ON CONFLICT(id) DO UPDATE SET
         title      = excluded.title,
         folder_id  = excluded.folder_id,
         content    = excluded.content,
         updated_at = excluded.updated_at,
         deleted_at = excluded.deleted_at`
    ).run(
      id,
      String((input && input.title) || '').slice(0, 500),
      input && input.folderId ? validId(input.folderId) : null,
      content,
      prev ? prev.created_at : now,
      now,
      input && input.deletedAt ? Number(input.deletedAt) || now : null
    );

    // Referenzindex mitziehen. Ohne das wuesste gc.js nicht, welche Datei noch
    // gebraucht wird, und wuerde bei leerem Index alles als verwaist melden.
    const refs = files.hashesFromContent(content);
    if (refs.length || prev) files.setRefs(userId, id, refs);
    d.exec('COMMIT');
  } catch (e) {
    if (d.isTransaction) d.exec('ROLLBACK');
    throw e;
  }

  return get(userId, id);
}

function remove(userId, id) {
  const d = db.docs(userId);
  const vid = validId(id);
  const now = Date.now();
  // Auch eine unbekannte ID bekommt ihren Grabstein, sonst braechte sie ein
  // anderes Geraet beim naechsten Push zurueck.
  d.prepare(`INSERT INTO docs (id, created_at, updated_at, deleted_at) VALUES (?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET deleted_at = excluded.deleted_at, updated_at = excluded.updated_at`)
    .run(vid, now, now, now);
  // Die Zeile bleibt als Grabstein, ihre Referenzen nicht. Die Dateien selbst bleiben
  // liegen und werden vom GC bewertet - sie koennen noch in anderen Dokumenten
  // stecken, und das entscheidet der Index, nicht das Loeschen.
  d.prepare('DELETE FROM file_refs WHERE doc_id = ?').run(vid);
  return { id: vid, deletedAt: now };
}

function upsertFolder(userId, input) {
  const d = db.docs(userId);
  const id = validId(input && input.id);
  const now = Number(input && input.updatedAt) || Date.now();
  const prev = d.prepare('SELECT created_at, updated_at FROM folders WHERE id = ?').get(id);

  // Dieselbe Regel wie bei Dokumenten. Ein aelterer Push darf den neueren
  // Ordnernamen nicht ueberschreiben - sonst stuende am Ende ein Ordner mit
  // NEUERER Zeit und AELTEREM Namen da.
  if (prev && input && input.updatedAt && Number(input.updatedAt) < prev.updated_at) {
    return rowToFolder(prev);
  }

  d.prepare(
    `INSERT INTO folders (id, name, parent_id, created_at, updated_at, deleted_at)
     VALUES (?,?,?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET
       name       = excluded.name,
       parent_id  = excluded.parent_id,
       updated_at = excluded.updated_at,
       deleted_at = excluded.deleted_at`
  ).run(id, String((input && input.name) || '').slice(0, 300),
        input && input.parentId ? validId(input.parentId) : null,
        prev ? prev.created_at : now, now,
        input && input.deletedAt ? Number(input.deletedAt) || now : null);
  return rowToFolder(d.prepare('SELECT * FROM folders WHERE id = ?').get(id));
}

function removeFolder(userId, id) {
  const d = db.docs(userId);
  const vid = validId(id);
  const now = Date.now();
  d.prepare(`INSERT INTO folders (id, created_at, updated_at, deleted_at) VALUES (?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET deleted_at = excluded.deleted_at, updated_at = excluded.updated_at`)
    .run(vid, now, now, now);
  return { id: vid, deletedAt: now };
}

function allFolders(userId) {
  return db.docs(userId).prepare('SELECT * FROM folders ORDER BY updated_at ASC, id ASC').all().map(rowToFolder);
}

module.exports = { page, get, upsert, remove, upsertFolder, removeFolder, allFolders, rowToFolder };
