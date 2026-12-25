/* Minimaler ZIP-Reader (stored + deflate), ohne Abhängigkeiten.
   Reicht für .goodnotes-Container (kein ZIP64, kein Split, kein Verschlüsselung).
   Import-Dateien sind untrusted: harte Limits gegen Zip-Bombs/Out-of-Bounds,
   null-Prototype-Objekt gegen __proto__-Einträge im Archiv. */
var GNZip = (function () {
  'use strict';

  var LIMITS = {
    entries: 4096,
    totalUncompressed: 256 * 1024 * 1024,
    singleEntry: 64 * 1024 * 1024,
    ratio: 200,
    nameBytes: 1024
  };

  function dv(data, o, n) { return new DataView(data.buffer, data.byteOffset + o, n); }
  function u32(data, o) {
    if (o < 0 || o + 4 > data.length) throw new Error('ZIP: Offset außerhalb der Datei');
    return dv(data, o, 4).getUint32(0, true);
  }
  function u16(data, o) {
    if (o < 0 || o + 2 > data.length) throw new Error('ZIP: Offset außerhalb der Datei');
    return dv(data, o, 2).getUint16(0, true);
  }

  function findEOCD(data) {
    for (let i = data.length - 22; i >= 0; i--) {
      if (data[i] === 0x50 && data[i + 1] === 0x4b && data[i + 2] === 0x05 && data[i + 3] === 0x06) return i;
    }
    throw new Error('ZIP: EOCD nicht gefunden');
  }

  function u64(data, o) {
    if (o < 0 || o + 8 > data.length) throw new Error('ZIP64: Offset außerhalb der Datei');
    const v = new DataView(data.buffer, data.byteOffset + o, 8).getBigUint64(0, true);
    if (v > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('ZIP64: Wert außerhalb des sicheren Bereichs');
    return Number(v);
  }

  function zip64Info(data, eocd) {
    let count = u16(data, eocd + 10);
    let cdSize = u32(data, eocd + 12);
    let cdOff = u32(data, eocd + 16);
    if (count !== 0xffff && cdSize !== 0xffffffff && cdOff !== 0xffffffff) return { count, cdSize, cdOff };
    // ZIP64 locator immediately precedes the classic EOCD.
    const loc = eocd - 20;
    if (loc < 0 || u32(data, loc) !== 0x07064b50) throw new Error('ZIP64: Locator fehlt');
    const zoff = u64(data, loc + 8);
    if (u32(data, zoff) !== 0x06064b50) throw new Error('ZIP64: End Record fehlt');
    count = u64(data, zoff + 32);
    cdSize = u64(data, zoff + 40);
    cdOff = u64(data, zoff + 48);
    return { count, cdSize, cdOff };
  }

  async function inflateRaw(raw, maxBytes) {
    // Browser: native DecompressionStream mit laufendem Limit (Zip-Bomb).
    const limit = maxBytes || LIMITS.singleEntry;
    if (typeof DecompressionStream !== 'undefined') {
      const ds = new DecompressionStream('deflate-raw');
      const reader = new Blob([raw]).stream().pipeThrough(ds).getReader();
      const chunks = [];
      let seen = 0;
      for (;;) {
        const r = await reader.read();
        if (r.done) break;
        seen += r.value.byteLength;
        if (seen > limit) {
          try { reader.cancel(); } catch (e) { /* ignore */ }
          throw new Error('ZIP: Entpackte Datei zu gro\u00df (Zip-Bomb?)');
        }
        chunks.push(r.value);
      }
      const out = new Uint8Array(seen);
      let off = 0;
      for (const c of chunks) { out.set(c, off); off += c.byteLength; }
      return out;
    }
    if (typeof require === 'function') {
      const zlib = require('node:zlib');
      return new Uint8Array(zlib.inflateRawSync(Buffer.from(raw), { maxOutputLength: limit }));
    }
    throw new Error('ZIP: Deflate wird von diesem Browser nicht unterst\u00fctzt');
  }

  var CTRL_NAME = new RegExp('[\\u0000-\\u001f\\u007f]', '');

  function safeName(name) {
    const n = String(name || '').replace(/\\/g, '/');
    if (!n || n.length > LIMITS.nameBytes) return null;
    if (n.charAt(0) === '/' || /^[a-z]:/i.test(n)) return null;
    if (n.split('/').some((seg) => seg === '..')) return null;
    if (CTRL_NAME.test(n)) return null;
    return n;
  }

  async function readZip(bytes, options) {
    options = options || {};
    const maxEntry = options.maxEntry || LIMITS.singleEntry;
    const maxTotal = options.maxTotal || LIMITS.totalUncompressed;
    const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (data.length < 22) throw new Error('ZIP: Datei zu klein');
    const eocd = findEOCD(data);
    const zipInfo = zip64Info(data, eocd);
    const count = zipInfo.count;
    const cdOff = zipInfo.cdOff;
    if (count > LIMITS.entries) throw new Error('ZIP: Zu viele Einträge (' + count + ')');
    if (cdOff >= data.length) throw new Error('ZIP: Central Directory außerhalb der Datei');
    const out = Object.create(null);
    let total = 0;
    let p = cdOff;
    for (let i = 0; i < count; i++) {
      if (u32(data, p) !== 0x02014b50) throw new Error('ZIP: Central Directory korrupt');
      const flags = u16(data, p + 8);
      if (flags & 1) throw new Error('ZIP: Verschlüsselte Einträge werden nicht unterstützt');
      const method = u16(data, p + 10);
      let cSize = u32(data, p + 20);
      let uSize = u32(data, p + 24);
      const nameLen = u16(data, p + 28), extraLen = u16(data, p + 30), comLen = u16(data, p + 32);
      const entryBytes = 46 + nameLen + extraLen + comLen;
      if (p + entryBytes > data.length) throw new Error('ZIP: Central Directory abgeschnitten');
      const nameBytes = data.subarray(p + 46, p + 46 + nameLen);
      const rawName = new TextDecoder().decode(nameBytes);
      const name = safeName(rawName);
      if (name === null) {
        p += entryBytes;
        continue;
      }
      let lho = u32(data, p + 42);
      // Resolve ZIP64 values from the central-directory extra field when the
      // legacy 32-bit slots contain their sentinel values.
      if (cSize === 0xffffffff || uSize === 0xffffffff || lho === 0xffffffff) {
        let q = p + 46 + nameLen, end = q + extraLen, z = null;
        while (q + 4 <= end) {
          const tag = u16(data, q), len = u16(data, q + 2), body = q + 4;
          if (body + len > end) throw new Error('ZIP64: Extra Field abgeschnitten');
          if (tag === 1) { z = body; break; }
          q = body + len;
        }
        if (z == null) throw new Error('ZIP64: Eintragsdaten fehlen (' + name + ')');
        let zp = z;
        if (uSize === 0xffffffff) { uSize = u64(data, zp); zp += 8; }
        if (cSize === 0xffffffff) { cSize = u64(data, zp); zp += 8; }
        if (lho === 0xffffffff) lho = u64(data, zp);
      }
      if (u32(data, lho) !== 0x04034b50) throw new Error('ZIP: Local Header korrupt (' + name + ')');
      const lhNameLen = u16(data, lho + 26), lhExtraLen = u16(data, lho + 28);
      const start = lho + 30 + lhNameLen + lhExtraLen;
      if (start + cSize > data.length) throw new Error('ZIP: Datenbereich abgeschnitten (' + name + ')');
      if (name.endsWith('/')) { p += entryBytes; continue; }
      if (method !== 0 && method !== 8) throw new Error('ZIP: Kompressionsmethode ' + method + ' nicht unterstützt');
      if (method === 0 && cSize !== uSize) throw new Error('ZIP: Eintragsgröße stimmt nicht');
      if (uSize > maxEntry) throw new Error('ZIP: Eintrag zu groß (' + name + ')');
      if (cSize > 0 && uSize / cSize > LIMITS.ratio && uSize > 4 * 1024 * 1024) {
        throw new Error('ZIP: Verdächtiges Kompressionsverhältnis (' + name + ')');
      }
      total += uSize;
      if (total > maxTotal) throw new Error('ZIP: Entpackte Gesamtgröße zu groß');
      const raw = data.subarray(start, start + cSize);
      // Stored entries can safely remain views into the input buffer. Avoid a
      // second full-size copy when a GoodNotes container holds a huge PDF.
      out[name] = method === 0 ? raw : await inflateRaw(raw, Math.max(1, uSize));
      if (out[name].length !== uSize) throw new Error('ZIP: Eintragsgröße stimmt nicht');
      if (out[name].length > maxEntry) throw new Error('ZIP: Entpackter Eintrag zu groß (' + name + ')');
      p += entryBytes;
    }
    return out;
  }

  // Range reader for large File/Blob archives. Central directory is read once;
  // member payloads stay on disk until readEntry is called.
  async function readZipFile(file, options) {
    options = options || {};
    if (!file || typeof file.slice !== 'function' || !Number.isSafeInteger(file.size)) throw new Error('ZIP: Dateiobjekt ungültig');
    const tailStart = Math.max(0, file.size - 65557);
    const tail = new Uint8Array(await file.slice(tailStart).arrayBuffer());
    const e = findEOCD(tail);
    const classicCount = u16(tail, e + 10), classicSize = u32(tail, e + 12), classicOff = u32(tail, e + 16);
    let count = classicCount, cdSize = classicSize, cdOff = classicOff;
    if (count === 0xffff || cdSize === 0xffffffff || cdOff === 0xffffffff) {
      const loc = e - 20;
      if (loc < 0 || u32(tail, loc) !== 0x07064b50) throw new Error('ZIP64: Locator fehlt');
      const zoff = u64(tail, loc + 8);
      const z = new Uint8Array(await file.slice(zoff, zoff + 56).arrayBuffer());
      if (u32(z, 0) !== 0x06064b50) throw new Error('ZIP64: End Record fehlt');
      count = u64(z, 32); cdSize = u64(z, 40); cdOff = u64(z, 48);
    }
    if (count > (options.maxEntries || LIMITS.entries)) throw new Error('ZIP: Zu viele Einträge (' + count + ')');
    if (cdSize > (options.maxDirectory || 64 * 1024 * 1024) || cdOff + cdSize > file.size) throw new Error('ZIP: Central Directory ungültig oder zu groß');
    const cd = new Uint8Array(await file.slice(cdOff, cdOff + cdSize).arrayBuffer());
    const entries = Object.create(null);
    let p = 0;
    for (let i = 0; i < count; i++) {
      if (u32(cd, p) !== 0x02014b50) throw new Error('ZIP: Central Directory korrupt');
      const flags = u16(cd, p + 8), method = u16(cd, p + 10), crc = u32(cd, p + 16);
      let cSize = u32(cd, p + 20), uSize = u32(cd, p + 24), lho = u32(cd, p + 42);
      const nl = u16(cd, p + 28), xl = u16(cd, p + 30), cl = u16(cd, p + 32), end = p + 46 + nl + xl + cl;
      if (end > cd.length) throw new Error('ZIP: Central Directory abgeschnitten');
      const name = safeName(new TextDecoder().decode(cd.subarray(p + 46, p + 46 + nl)));
      if (flags & 1) throw new Error('ZIP: Verschlüsselte Einträge werden nicht unterstützt');
      if (name && (cSize === 0xffffffff || uSize === 0xffffffff || lho === 0xffffffff)) {
        let x = p + 46 + nl, xe = x + xl, body = -1;
        while (x + 4 <= xe) { const tag = u16(cd, x), len = u16(cd, x + 2); if (x + 4 + len > xe) throw new Error('ZIP64: Extra Field abgeschnitten'); if (tag === 1) { body = x + 4; break; } x += 4 + len; }
        if (body < 0) throw new Error('ZIP64: Eintragsdaten fehlen (' + name + ')');
        let xp = body;
        if (uSize === 0xffffffff) { uSize = u64(cd, xp); xp += 8; }
        if (cSize === 0xffffffff) { cSize = u64(cd, xp); xp += 8; }
        if (lho === 0xffffffff) lho = u64(cd, xp);
      }
      if (name && !name.endsWith('/')) {
        if (method !== 0 && method !== 8) throw new Error('ZIP: Kompressionsmethode ' + method + ' nicht unterstützt');
        entries[name] = { name, method, crc, cSize, uSize, lho };
      }
      p = end;
    }
    return {
      entries,
      async readEntry(name, limits) {
        const ent = entries[name];
        if (!ent) throw new Error('ZIP: Eintrag fehlt (' + name + ')');
        limits = limits || {};
        if (ent.uSize > (limits.maxEntry || LIMITS.singleEntry)) throw new Error('ZIP: Eintrag zu groß (' + name + ')');
        if (ent.lho + 30 > file.size) throw new Error('ZIP: Local Header außerhalb der Datei');
        const h = new Uint8Array(await file.slice(ent.lho, ent.lho + 30).arrayBuffer());
        if (u32(h, 0) !== 0x04034b50) throw new Error('ZIP: Local Header korrupt (' + name + ')');
        const start = ent.lho + 30 + u16(h, 26) + u16(h, 28);
        if (start + ent.cSize > file.size) throw new Error('ZIP: Datenbereich abgeschnitten (' + name + ')');
        const raw = new Uint8Array(await file.slice(start, start + ent.cSize).arrayBuffer());
        const out = ent.method === 0 ? raw : await inflateRaw(raw, ent.uSize);
        if (out.length !== ent.uSize) throw new Error('ZIP: Größe stimmt nicht (' + name + ')');
        return out;
      }
    };
  }

  return { readZip, readZipFile, LIMITS };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = GNZip;
