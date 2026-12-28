/** Offline-Sync: SQLite <-> shared Backend (Federwerk), op-basierte Sync-Queue. */

import { createCraftImport, createNote, deleteNote, listNotes, updateNote } from './backend';
import { check, query, run, session } from './sqlite';
import type { CraftImport, PkNoteDraft, SyncResult } from './types';

export async function enqueueNote(note: PkNoteDraft, expected = session()): Promise<void> {
  const payload = JSON.stringify({
    title: note.title,
    starred: note.starred,
    image_data: note.image_data,
  });
  check(expected);
  const {db} = expected;
  if (!db) throw new Error('Bitte zuerst das iPad koppeln.');
  db.withTransactionSync(() => {
    db.runSync(
      `INSERT INTO notes (id, title, created, updated, starred, image_data, synced)
       VALUES (?, ?, ?, ?, ?, ?, 0)
       ON CONFLICT(id) DO UPDATE SET
         title=excluded.title, updated=excluded.updated,
         starred=excluded.starred, image_data=excluded.image_data`,
      [note.id, note.title, note.created, note.updated, note.starred ? 1 : 0, note.image_data],
    );
    db.runSync('INSERT INTO sync_queue (op, note_id, payload) VALUES (?, ?, ?)', ['create', note.id, payload]);
  });
}

export async function enqueueNoteUpdate(id: string, note: Partial<Pick<PkNoteDraft, 'title' | 'starred'>>): Promise<void> {
  const payload = JSON.stringify(note);
  await run(
    `INSERT INTO sync_queue (op, note_id, payload) VALUES (?, ?, ?)`,
    ['update', id, payload],
  );
}

export async function enqueueNoteDelete(id: string): Promise<void> {
  await run(`INSERT INTO sync_queue (op, note_id) VALUES (?, ?)`, ['delete', id]);
}

/** Craft-Import zum Sync-Queue dazu: note_id = CraftImport-ID, Payload = Datei-Info. */
export async function enqueueCraftImport(entry: CraftImport): Promise<void> {
  await run(
    `INSERT INTO sync_queue (op, note_id, payload) VALUES (?, ?, ?)`,
    ['craft_import', entry.id, JSON.stringify({ title: entry.title, kind: entry.kind, file_uri: entry.file_uri, size: entry.size, created: entry.created })],
  );
}

/** Bestehende lokale Notizen alle einmal auf das Backend hochladen. */
export async function syncNow(): Promise<SyncResult> {
  const expected = session();
  const result: SyncResult = { ok: true, uploaded: 0, deleted: 0 };

  try {
    const ops = await query<{ id: number; op: string; note_id: string; payload: string | null }>(
      'SELECT id, op, note_id, payload FROM sync_queue ORDER BY id', [], expected,
    );
    for (const op of ops) {
      check(expected);
      if (op.op === 'create') {
        const payload = op.payload ? JSON.parse(op.payload) : {};
        await createNote({...payload,id:op.note_id});
        await run("UPDATE notes SET synced=1 WHERE id=?", [op.note_id], expected);
        result.uploaded++;
      } else if (op.op === 'update') {
        const payload = op.payload ? JSON.parse(op.payload) : {};
        await updateNote(op.note_id, payload);
        result.uploaded++;
      } else if (op.op === 'craft_import') {
        const payload = op.payload ? JSON.parse(op.payload) : {};
        await createCraftImport({...payload,id:op.note_id});
        await run('UPDATE craft_imports SET synced = 1 WHERE id = ?', [op.note_id ?? ''], expected);
        result.uploaded++;
      } else if (op.op === 'delete') {
        await deleteNote(op.note_id);
        await run('DELETE FROM notes WHERE id = ?', [op.note_id], expected);
        result.deleted++;
      }
      await run('DELETE FROM sync_queue WHERE id = ?', [op.id], expected);
    }
    await pullNotes(expected);
  } catch (error) {
    result.ok = false;
    result.error = error instanceof Error ? error.message : String(error);
  }
  return result;
}

/** Optional: Notizen vom Backend in SQLite holen (unterstützt, falls gewünscht). */
export async function pullNotes(expected = session()): Promise<number> {
  let n = 0;
  for (let page=1;;page++) {
    check(expected);
    const { items } = await listNotes(20,page);
    check(expected);
    for (const item of items) {
      if (!item.id) continue;
      await run(
        `INSERT INTO notes (id, title, created, updated, starred, image_data, synced)
         VALUES (?, ?, ?, ?, ?, ?, 1)
         ON CONFLICT(id) DO UPDATE SET title=excluded.title, updated=excluded.updated, starred=excluded.starred, image_data=excluded.image_data, synced=1 WHERE NOT EXISTS (SELECT 1 FROM sync_queue WHERE note_id=excluded.id)`,
        [item.id, item.title ?? '', item.created ?? '', item.updated ?? '', item.starred ? 1 : 0, item.image_data ?? null], expected,
      );
      n++;
    }
    if(items.length<20) break;
  }
  return n;
}
