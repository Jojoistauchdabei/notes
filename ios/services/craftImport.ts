/** Import von Craft-Dateien (PSD/SVG/IDML) aus dem Datei-Auswahl-Sheet.
 *
 * Die Art wird an Signatur, XML-Start oder ZIP-mimetype erkannt. */

import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system';
import { randomId } from '../utils/ui';
import { check, run, session } from './sqlite';
import { enqueueCraftImport } from './sync';
import type { CraftImport } from './types';

export function craftKindLabel(kind: string): string {
  switch (kind) {
    case 'psd': return 'PSD (Foto)';
    case 'svg': return 'SVG (Vektor)';
    case 'idml': return 'IDML (Layout)';
    default: return kind || 'Craft';
  }
}

function ascii(s: string): number[] {
  return [...s].map((c) => c.charCodeAt(0));
}

function prefixMatch(bytes: Uint8Array, prefix: number[]): boolean {
  if (bytes.length < prefix.length) return false;
  return prefix.every((v, i) => bytes[i] === v);
}

/** 8BPS = "Photoshop" (Port von is_psd). */
function isPsdFile(bytes: Uint8Array): boolean {
  return bytes.length > 4 && prefixMatch(bytes, ascii('8BPS'));
}

/** IDML-ZIP (Port von designcraft_idml::is_idml): PK\x03\x04, Eintrag
 * "mimetype" bei 30..38, dahinter das IDML-Mimetype-Tag. */
function isIdml(bytes: Uint8Array): boolean {
  if (!prefixMatch(bytes, ascii('PK\x03\x04'))) return false;
  if (!prefixMatch(bytes.slice(30, 38), ascii('mimetype'))) return false;
  const extra = bytes[28] + (bytes[29] << 8);
  return prefixMatch(bytes.slice(38 + extra), ascii('application/vnd.adobe.indesign-idml-package'));
}
/** SVG: fuehrendes BOM/XML ueberspringen, dann auf <svg pruefen
 * (Port von looks_like_svg). */
function looksLikeSvg(bytes: Uint8Array): boolean {
  const head = bytes.slice(0, Math.min(bytes.length, 1024));
  const text = String.fromCharCode(...head).replace(/^(\uFEFF)+/, '').trimStart().toLowerCase();
  return text.startsWith('<?xml') || text.startsWith('<svg') || (text.startsWith('<') && text.includes('<svg'));
}

/** Art erkennen (psd/svg/idml oder ""). */
export function sniffBytes(bytes: Uint8Array): string {
  return isPsdFile(bytes) ? 'psd' : isIdml(bytes) ? 'idml' : looksLikeSvg(bytes) ? 'svg' : '';
}

const base64ToBytes = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

export function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

/** Datei auswaehlen und importieren: Sniffen, als Datei speichern, in SQLite
 * anlegen und zum Sync-Queue dazu. Liefert { ok, kind, title, size }. */
export async function importCraftFile(): Promise<{ ok: boolean; kind?: string; title?: string; size?: number; error?: string }> {
  try {
    const expected = session();
    const picked = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true });
    if (picked.canceled || !picked.assets?.length) return { ok: false, error: 'Keine Datei ausgewählt.' };
    const asset = picked.assets[0];

    const fileName = asset.name;
    const bytes = base64ToBytes(await FileSystem.readAsStringAsync(asset.uri, { encoding: 'base64' }));
    const kind = sniffBytes(bytes);
    if (!kind) {
      return { ok: false, error: `Keine Craft-Datei erkannt (${fileName}). PSD, SVG und IDML werden unterstützt.` };
    }

    const id = randomId();
    const dir = FileSystem.documentDirectory ?? FileSystem.cacheDirectory ?? 'file:///tmp/';
    const dest = `${dir}craft-${id}-${fileName.replace(/[^A-Za-z0-9._-]/g, '_')}`.slice(0, 200);
    await FileSystem.copyAsync({ from: asset.uri, to: dest }).catch(() => undefined);

    const entry: CraftImport = {
      id,
      kind,
      title: fileName,
      file_uri: dest,
      size: bytes.length,
      created: new Date().toISOString(),
      synced: 0,
    };
    await run(
      `INSERT INTO craft_imports (id, kind, title, file_uri, size, created, synced)
       VALUES (?, ?, ?, ?, ?, ?, 0)`,
      [entry.id, entry.kind, entry.title, entry.file_uri, entry.size, entry.created], expected,
    );
    check(expected);
    await enqueueCraftImport(entry);
    return { ok: true, kind: entry.kind, title: entry.title, size: entry.size };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}
