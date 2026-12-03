/* Federwerk – Ordner-Modell (Bibliothek). TypeScript ESM.
 *
 * Port von js/folders.js (GrimoireFolders). DOM-freie, testbare Helpers für
 * Ordner-Support (V2: verschachtelter Baum, OS-artig – parentId aktiv genutzt).
 *
 * - Ordner: { id, name, parentId|null, createdAt, updatedAt }
 * - Buch: trägt optional folderId (string|null). null = "Unsortiert".
 * - State: { books: [...], folders: [...] }. Altbestände ohne folders
 *   werden via ensureFolders() migriert (leere Liste, Bücher -> null).
 */

/* ---------- Folder model ---------- */

export interface Folder {
  id: string;
  name: string;
  parentId: string | null;
  createdAt: number;
  updatedAt: number;
}

/** Verschachtelter Baumknoten: Folder + sortierte Kinder. */
export interface FolderNode extends Folder {
  children: FolderNode[];
}

/** Minimaler Buch-Typ für Ordner-Operationen (Rest bleibt erhalten). */
export interface FolderBook {
  id?: string;
  folderId?: string | null;
  updatedAt?: number;
  [key: string]: unknown;
}

/** State mit Büchern + Ordnern (Zusatzfelder bleiben erhalten). */
export interface FoldersState {
  books: FolderBook[];
  folders: Folder[];
  [key: string]: unknown;
}

/** Eingabe für ensureFolders: Altbestände ohne folders/folderId sind erlaubt. */
export type FoldersStateInput = Partial<FoldersState> | null | undefined;

/** Sync-Mirror-Eintrag (federwerkFoldersV1). */
export interface FolderMirrorEntry {
  name?: string;
  parentId?: string | null;
  updatedAtMs?: number;
  deleted?: boolean;
  [key: string]: unknown;
}

/** Sync-Mirror: id -> Eintrag. */
export type FolderMirror = Record<string, FolderMirrorEntry>;

/** Zähler-Ergebnis von countByFolder/countSubtree. */
export interface FolderCounts {
  all: number;
  unsorted: number;
  byId: Record<string, number>;
}

/** Filter: 'all' | 'unsorted' | <folderId>. */
export type FolderFilter = string;

/* ---------- interne Helfer ---------- */

interface CryptoLike {
  randomUUID?: () => string;
}

function uid(): string {
  try {
    const w = (globalThis as unknown as { window?: { crypto?: CryptoLike } }).window;
    if (w && w.crypto && typeof w.crypto.randomUUID === 'function') {
      return w.crypto.randomUUID().replace(/-/g, '').slice(0, 12);
    }
  } catch { /* fallback */ }
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

function normName(n: unknown): string {
  return String(n == null ? '' : n).trim().slice(0, 60);
}

function normParentId(p: unknown): string | null {
  return (typeof p === 'string' && p) ? p : null;
}

function byNameDe(a: Folder, b: Folder): number {
  return String((a && a.name) || '').localeCompare(String((b && b.name) || ''), 'de');
}

const ID_OK = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

function safeId(raw: unknown): string {
  const id = String(raw == null ? '' : raw);
  return ID_OK.test(id) ? id : uid();
}

/** Rohdaten -> Folder oder null (ungültig/leer). */
export function normalizeFolder(raw: unknown): Folder | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as {
    name?: unknown;
    id?: unknown;
    parentId?: unknown;
    createdAt?: unknown;
    updatedAt?: unknown;
  };
  const name = normName(r.name);
  if (!name) return null;
  return {
    id: safeId(r.id),
    name,
    parentId: normParentId(r.parentId),
    createdAt: Number(r.createdAt) || Date.now(),
    updatedAt: Number(r.updatedAt) || Date.now(),
  };
}

function byIdMap(folders: Folder[]): Map<string, Folder> {
  const m = new Map<string, Folder>();
  for (const f of folders || []) {
    if (f && f.id && !m.has(f.id)) m.set(f.id, f);
  }
  return m;
}

/* ---------- Zyklen-Heilung ---------- */

// Zyklen-Heilung: Eltern-Ketten ablaufen, bei Rückbezug parentId kappen.
export function healParents(list: Folder[]): Folder[] {
  const valid = new Set<string>(list.map(f => f.id));
  for (const f of list) {
    if (f.parentId && !valid.has(f.parentId)) f.parentId = null;
    if (f.parentId === f.id) f.parentId = null;
  }
  // Zyklen (A->B->A, A->B->C->A, ...) aufbrechen: pro Ordner Kette prüfen.
  const byId = byIdMap(list);
  for (const f of list) {
    const seen = new Set<string>([f.id]);
    let cur: Folder | null | undefined = f.parentId ? byId.get(f.parentId) : null;
    while (cur) {
      if (seen.has(cur.id)) {
        // Kante von f kappen (f wird Wurzel) – minimaler, stabiler Eingriff.
        f.parentId = null;
        break;
      }
      seen.add(cur.id);
      cur = cur.parentId ? byId.get(cur.parentId) : null;
    }
  }
  return list;
}

/* ---------- State-Migration ---------- */

// State-Migration: folders-Array sicherstellen, folderId auf Büchern heilen.
export function ensureFolders(state: FoldersStateInput): FoldersState {
  if (!state || typeof state !== 'object') return { books: [], folders: [] };
  const s = state as { books?: unknown; folders?: unknown };

  let rawFolders: unknown[];
  if (Array.isArray(s.folders)) rawFolders = s.folders;
  else { rawFolders = []; s.folders = []; }

  let rawBooks: unknown[];
  if (Array.isArray(s.books)) rawBooks = s.books;
  else { rawBooks = []; s.books = []; }

  const valid = new Set<string>();
  const cleanFolders: Folder[] = [];
  for (const f of rawFolders) {
    const n = normalizeFolder(f);
    if (!n || valid.has(n.id)) continue;
    valid.add(n.id);
    cleanFolders.push(n);
  }
  healParents(cleanFolders);
  s.folders = cleanFolders;

  const validAfter = new Set<string>(cleanFolders.map(f => f.id));
  for (const b of rawBooks) {
    if (!b || typeof b !== 'object') continue;
    const book = b as FolderBook;
    if (book.folderId != null && (typeof book.folderId !== 'string' || !validAfter.has(book.folderId))) {
      book.folderId = null;
    }
    if (book.folderId === undefined) book.folderId = null;
  }
  // Sortierung: alphabetisch (stabile UI), behält aber createdAt bei
  cleanFolders.sort(byNameDe);
  return state as FoldersState;
}

/* ---------- Ordner-Operationen ---------- */

// parentId optional (3. Arg); Duplikate nur innerhalb desselben Parents.
export function createFolder(folders: Folder[], name: string, parentId?: string | null): Folder | null {
  const clean = normName(name);
  if (!clean) return null;
  const list: Folder[] = Array.isArray(folders) ? folders : [];
  const pid = normParentId(parentId);
  if (pid) {
    const parentOk = list.some(f => f && f.id === pid);
    if (!parentOk) return null;
  }
  // Duplikate (case-insensitiv) im selben Parent wiederverwenden
  const dup = list.find(f => f
    && String(f.name || '').toLowerCase() === clean.toLowerCase()
    && normParentId(f.parentId) === pid);
  if (dup) return dup;
  const f: Folder = { id: uid(), name: clean, parentId: pid, createdAt: Date.now(), updatedAt: Date.now() };
  list.push(f);
  list.sort(byNameDe);
  return f;
}

export function renameFolder(folders: Folder[], id: string, name: string): boolean {
  const clean = normName(name);
  if (!clean || !Array.isArray(folders)) return false;
  const f = folders.find(x => x && x.id === id);
  if (!f) return false;
  f.name = clean;
  f.updatedAt = Date.now();
  folders.sort(byNameDe);
  return true;
}

// Löscht Ordner + Nachfahren; Bücher des gelöschten Teilbaums -> Unsortiert.
export function deleteFolder(state: FoldersState, id: string): boolean {
  if (!state || !Array.isArray(state.folders)) return false;
  const ix = state.folders.findIndex(f => f && f.id === id);
  if (ix < 0) return false;
  const doomed = new Set<string>([id]);
  for (const d of getDescendants(state.folders, id)) {
    if (d && d.id) doomed.add(d.id);
  }
  state.folders = state.folders.filter(f => !(f && doomed.has(f.id)));
  // Bücher nicht löschen – nur ent-ordnen ("Unsortiert")
  for (const b of state.books || []) {
    if (b && typeof b.folderId === 'string' && doomed.has(b.folderId)) b.folderId = null;
  }
  return true;
}

// Ordner in anderen Ordner verschieben (Zirkel-Schutz: nicht in sich/Descendant).
// newParentId null/'' = auf Wurzel-Ebene.
export function moveFolder(folders: Folder[], id: string, newParentId: string | null): boolean {
  if (!Array.isArray(folders)) return false;
  const node = folders.find(f => f && f.id === id);
  if (!node) return false;
  const pid = normParentId(newParentId);
  if (pid === id) return false;
  if (pid) {
    const parent = folders.find(f => f && f.id === pid);
    if (!parent) return false;
    if (isDescendant(folders, pid, id)) return false;
  }
  node.parentId = pid;
  node.updatedAt = Date.now();
  folders.sort(byNameDe);
  return true;
}

export function moveBook(books: FolderBook[], bookId: string, folderIdOrNull: string | null, folders?: Folder[]): boolean {
  if (!Array.isArray(books)) return false;
  const b = books.find(x => x && x.id === bookId);
  if (!b) return false;
  if (folderIdOrNull == null || folderIdOrNull === '' || folderIdOrNull === 'unsorted') {
    b.folderId = null;
    b.updatedAt = Date.now();
    return true;
  }
  if (Array.isArray(folders) && !folders.some(f => f && f.id === folderIdOrNull)) return false;
  b.folderId = folderIdOrNull;
  b.updatedAt = Date.now();
  return true;
}

/* ---------- Baum-Helfer (V2, rein & testbar) ---------- */

// Direkte Kinder eines Parents (sortiert).
export function childrenOf(folders: Folder[] | null | undefined, parentId: string | null): Folder[] {
  const pid = normParentId(parentId);
  return (Array.isArray(folders) ? folders : [])
    .filter(f => f && normParentId(f.parentId) === pid)
    .slice()
    .sort(byNameDe);
}

// Verschachtelter Baum: [{...folder, children:[...]}], Wurzeln sortiert.
export function buildTree(folders: Folder[] | null | undefined): FolderNode[] {
  const list = Array.isArray(folders) ? folders : [];
  const byParent = new Map<string, Folder[]>(); // pidKey -> [folders]
  for (const f of list) {
    if (!f || !f.id) continue;
    const key = normParentId(f.parentId) || '\0root';
    let arr = byParent.get(key);
    if (!arr) { arr = []; byParent.set(key, arr); }
    arr.push(f);
  }
  for (const arr of byParent.values()) arr.sort(byNameDe);
  const visit = (pid: string | null): FolderNode[] => {
    const kids = byParent.get(pid || '\0root') || [];
    return kids.map(f => Object.assign({}, f, { children: visit(f.id) }) as FolderNode);
  };
  return visit(null);
}

// Alle Nachfahren (transitiv) eines Ordners, Dokument-Reihenfolge (BFS).
export function getDescendants(folders: Folder[] | null | undefined, id: string): Folder[] {
  const list = Array.isArray(folders) ? folders : [];
  if (!id) return [];
  const kids = new Map<string, Folder[]>();
  for (const f of list) {
    if (!f || !f.id) continue;
    const key = normParentId(f.parentId) || '\0root';
    let arr = kids.get(key);
    if (!arr) { arr = []; kids.set(key, arr); }
    arr.push(f);
  }
  const out: Folder[] = [];
  const queue: Folder[] = (kids.get(String(id)) || []).slice();
  const seen = new Set<string>([String(id)]);
  while (queue.length) {
    const cur = queue.shift();
    if (!cur || (seen.has(cur.id) && out.includes(cur))) continue;
    if (seen.has(cur.id) && cur.id !== String(id)) {
      // bereits besucht (Zyklus-Schutz)
      continue;
    }
    seen.add(cur.id);
    out.push(cur);
    const next = kids.get(cur.id) || [];
    for (const n of next) queue.push(n);
  }
  return out;
}

export function isDescendant(folders: Folder[] | null | undefined, id: string, ancestorId: string): boolean {
  if (!id || !ancestorId || id === ancestorId) return false;
  const list = Array.isArray(folders) ? folders : [];
  const byId = byIdMap(list);
  let cur: Folder | undefined = byId.get(String(id));
  const seen = new Set<string>();
  while (cur && cur.parentId) {
    if (seen.has(cur.id)) return false; // Zyklus-Schutz
    seen.add(cur.id);
    if (cur.parentId === ancestorId) return true;
    cur = byId.get(cur.parentId);
  }
  return false;
}

// Pfad Wurzel -> ... -> Ordner (inklusive). Leer wenn unbekannt.
export function getPath(folders: Folder[] | null | undefined, id: string): Folder[] {
  const list = Array.isArray(folders) ? folders : [];
  const byId = byIdMap(list);
  const node = byId.get(String(id));
  if (!node) return [];
  const chain: Folder[] = [node];
  const seen = new Set<string>([node.id]);
  let cur: Folder = node;
  while (cur.parentId) {
    const p = byId.get(cur.parentId);
    if (!p || seen.has(p.id)) break;
    seen.add(p.id);
    chain.unshift(p);
    cur = p;
  }
  return chain;
}

// Flache Liste in Baum-Reihenfolge sortieren (in place): nach vollem Pfad.
export function sortTree(folders: Folder[]): Folder[] {
  if (!Array.isArray(folders)) return folders;
  const byId = byIdMap(folders);
  const pathKey = (f: Folder): string =>
    getPath(folders, f.id).map(x => String(x.name || '').toLowerCase()).join('\0');
  // Falls getPath wegen defekter Refs leer ist, Fallback auf Namen.
  const withKey = folders.map(f => ({
    f,
    k: (byId.has(f.id) && f) ? (pathKey(f) || String(f.name || '').toLowerCase()) : '',
  }));
  withKey.sort((a, b) => String(a.k).localeCompare(String(b.k), 'de'));
  for (let i = 0; i < withKey.length; i++) folders[i] = withKey[i].f;
  return folders;
}

/* ---------- Namen / Pfade ---------- */

export function folderName(folders: Folder[] | null | undefined, folderId: string | null): string {
  if (folderId == null) return 'Unsortiert';
  const f = (Array.isArray(folders) ? folders : []).find(x => x && x.id === folderId);
  return f ? f.name : 'Unsortiert';
}

// Pfad-Label "Arbeit / Uni" für Breadcrumb/Titel.
export function folderPathName(folders: Folder[] | null | undefined, folderId: string | null, sep?: string): string {
  if (folderId == null) return 'Unsortiert';
  const p = getPath(folders, folderId);
  if (!p.length) return 'Unsortiert';
  return p.map(f => f.name || 'Ordner').join(sep || ' / ');
}

/* ---------- Zähler ---------- */

export function countByFolder(books: FolderBook[] | null | undefined): FolderCounts {
  const out: FolderCounts = { all: 0, unsorted: 0, byId: {} };
  for (const b of books || []) {
    out.all++;
    const fid = (b && typeof b.folderId === 'string' && b.folderId) ? b.folderId : null;
    if (!fid) out.unsorted++;
    else out.byId[fid] = (out.byId[fid] || 0) + 1;
  }
  return out;
}

// Zähler inkl. Teilbaum: byId[id] = direkt + alle Nachfahren.
export function countSubtree(books: FolderBook[] | null | undefined, folders: Folder[] | null | undefined): FolderCounts {
  const direct = countByFolder(books);
  const out: FolderCounts = { all: direct.all, unsorted: direct.unsorted, byId: {} };
  const list = Array.isArray(folders) ? folders : [];
  const kids = new Map<string, string[]>();
  for (const f of list) {
    if (!f || !f.id) continue;
    const key = normParentId(f.parentId) || '\0root';
    let arr = kids.get(key);
    if (!arr) { arr = []; kids.set(key, arr); }
    arr.push(f.id);
  }
  const memo = new Map<string, number>();
  const sum = (id: string, stack: Set<string>): number => {
    if (memo.has(id)) return memo.get(id) as number;
    if (stack.has(id)) return 0; // Zyklus-Schutz
    stack.add(id);
    let n = direct.byId[id] || 0;
    for (const c of kids.get(String(id)) || []) n += sum(c, stack);
    stack.delete(id);
    memo.set(id, n);
    return n;
  };
  for (const f of list) {
    if (f && f.id) out.byId[f.id] = sum(f.id, new Set<string>());
  }
  return out;
}

/* ---------- Filter ---------- */

export function filterBooks(books: FolderBook[] | null | undefined, folderFilter: FolderFilter): FolderBook[] {
  const list = Array.isArray(books) ? books : [];
  if (!folderFilter || folderFilter === 'all') return list;
  if (folderFilter === 'unsorted') {
    return list.filter(b => !b || !b.folderId);
  }
  return list.filter(b => b && b.folderId === folderFilter);
}

// Filter inkl. Unterordner (OS-artig): Ordner zeigt rekursiv den Teilbaum.
export function filterBooksTree(books: FolderBook[] | null | undefined, folderFilter: FolderFilter, folders?: Folder[] | null): FolderBook[] {
  const list = Array.isArray(books) ? books : [];
  if (!folderFilter || folderFilter === 'all') return list;
  if (folderFilter === 'unsorted') {
    return list.filter(b => !b || !b.folderId);
  }
  const ids = new Set<string>([String(folderFilter)]);
  for (const d of getDescendants(folders, folderFilter)) {
    if (d && d.id) ids.add(d.id);
  }
  return list.filter(b => b && typeof b.folderId === 'string' && ids.has(b.folderId));
}

/* ---------- Sync-Brücke: state.folders <-> federwerkFoldersV1-Mirror ---------- */

// Sync-Brücke: state.folders <-> federwerkFoldersV1-Mirror {id:{name,parentId,updatedAtMs,deleted?}}
export function toMirror(folders: Folder[] | null | undefined): FolderMirror {
  const out = Object.create(null) as FolderMirror;
  for (const f of folders || []) {
    if (!f || !f.id) continue;
    out[f.id] = { name: f.name || '', parentId: f.parentId || null, updatedAtMs: Number(f.updatedAt) || Date.now() };
  }
  return out;
}

export function fromMirror(mirror: FolderMirror | null | undefined): Folder[] {
  const out: Folder[] = [];
  const m = (mirror && typeof mirror === 'object') ? mirror : {};
  for (const id of Object.keys(m)) {
    const e = (m as Record<string, FolderMirrorEntry>)[id];
    if (!e || e.deleted) continue;
    const n = normalizeFolder({ id, name: e.name, parentId: e.parentId, updatedAt: e.updatedAtMs, createdAt: e.updatedAtMs });
    if (n) out.push(n);
  }
  healParents(out);
  out.sort((a, b) => a.name.localeCompare(b.name, 'de'));
  return out;
}

// Merge: Cloud-Mirror + lokale Ordner (neueste updatedAt gewinnt, lokale
// Namen ohne Remote bleiben erhalten). Für den Sync-Glue in app.js.
// parentId wird mitgesynct; danach Refs geheilt (Geister-Eltern, Zyklen).
export function mergeFolders(localFolders: Folder[] | null | undefined, mirror: FolderMirror | null | undefined): Folder[] {
  interface MergeEntry { name: string; parentId: string | null; updatedAtMs: number; createdAt: number }
  const byId = Object.create(null) as Record<string, MergeEntry>;
  for (const f of localFolders || []) {
    if (f && f.id) byId[f.id] = { name: f.name, parentId: f.parentId || null, updatedAtMs: Number(f.updatedAt) || 0, createdAt: Number(f.createdAt) || 0 };
  }
  const m = (mirror && typeof mirror === 'object') ? mirror : {};
  for (const id of Object.keys(m)) {
    const e = (m as Record<string, FolderMirrorEntry>)[id];
    if (!e) continue;
    if (e.deleted) { delete byId[id]; continue; }
    const rms = Number(e.updatedAtMs) || 0;
    const cur = byId[id];
    if (!cur || rms >= (cur.updatedAtMs || 0)) {
      byId[id] = { name: e.name || '', parentId: e.parentId || null, updatedAtMs: rms, createdAt: cur ? cur.createdAt : rms };
    }
  }
  const merged = Object.keys(byId).map(id => normalizeFolder({
    id,
    name: byId[id].name,
    parentId: byId[id].parentId,
    updatedAt: byId[id].updatedAtMs,
    createdAt: byId[id].createdAt,
  })).filter((n): n is Folder => n !== null);
  healParents(merged);
  merged.sort((a, b) => a.name.localeCompare(b.name, 'de'));
  return merged;
}
