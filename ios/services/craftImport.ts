/** Import von Craft-Dateien (PSD/SVG/IDML) aus dem Datei-Auswahl-Sheet.
 *
 * Art-Erkennung ist ein Port von craft-wasm/src/lib.rs (`sniff` +
 * `looks_like_svg` + `designcraft_idml::is_idml`), weil das WASM-Modul im
 * React Native Runtime nicht laeuft – die Checks sind aber trivial
 * (Signatur / XML-Start / ZIP-mimetype). */

import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system';
import { randomId } from '../utils/ui';
import { check, run, session } from './sqlite';
import { enqueueCraftImport } from './sync';
import type { CraftImport } from './types';

/** Art der Datei nach Sniff (1:1 aus craft-wasm sniff()). */
export type SniffedKind = { kind: string; psd: boolean; svg: boolean; idml: boolean };

/** Labels fuer die UI. */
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

/** Bytes von einem String an einem Index. */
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
  if (bytes.length < 38 || !prefixMatch(bytes.slice(30, 38), ascii('mimetype'))) return false;
  const extra = bytes.length >= 30 ? bytes[28] + (bytes[29] << 8) : 0;
  const rest = bytes.slice(38 + extra);
  return rest.length > 0 && prefixMatch(rest, ascii('application/vnd.adobe.indesign-idml-package'));
}
/** SVG: fuehrendes BOM/XML ueberspringen, dann auf <svg pruefen
 * (Port von looks_like_svg). */
function looksLikeSvg(bytes: Uint8Array): boolean {
  const head = bytes.slice(0, Math.min(bytes.length, 1024));
  const text = String.fromCharCode(...head).replace(/^(\uFEFF)+/, '').trimStart().toLowerCase();
  return text.startsWith('<?xml') || text.startsWith('<svg') || (text.startsWith('<') && text.includes('<svg'));
}

/** Sniff-Port von craft-wasm sniff(): Art erkennen (psd/svg/idml oder ""). */
export function sniffBytes(bytes: Uint8Array): SniffedKind {
  const psd = isPsdFile(bytes);
  const idml = isIdml(bytes);
  const svg = looksLikeSvg(bytes);
  const kind = psd ? 'psd' : idml ? 'idml' : svg ? 'svg' : '';
  return { kind, psd, svg, idml };
}

const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** Base64-Bytes decodieren (Hermes hat kein Buffer/atob zuverlaessig). */
function base64ToBytes(b64: string): Uint8Array {
  const cleaned = b64.replace(/\s+/g, '').replace(/=+$/, '');
  const out: number[] = [];
  let acc = 0;
  let bits = 0;
  for (const ch of cleaned) {
    const v = B64_CHARS.indexOf(ch);
    if (v < 0) continue;
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((acc >> bits) & 0xff);
    }
  }
  return new Uint8Array(out);
}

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
    const sniffed = sniffBytes(bytes);
    if (!sniffed.kind) {
      return { ok: false, error: `Keine Craft-Datei erkannt (${fileName}). PSD, SVG und IDML werden unterstützt.` };
    }

    const id = randomId();
    const dir = FileSystem.documentDirectory ?? FileSystem.cacheDirectory ?? 'file:///tmp/';
    const dest = `${dir}craft-${id}-${fileName.replace(/[^A-Za-z0-9._-]/g, '_')}`.slice(0, 200);
    await FileSystem.copyAsync({ from: asset.uri, to: dest }).catch(() => undefined);

    const entry: CraftImport = {
      id,
      kind: sniffed.kind,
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
