/* Huelle um Blood (src/gnzip.blood). Schnittstelle wie js/gnzip.js.
 *
 * Hier bleiben Dateizugriff und Zusammensetzen der Ergebnisse. Entpackt wird stueckweise:
 * im WASM-Speicher liegen nie mehr als etwa 2 MB, egal wie gross das Archiv ist. */
var GNZip = (function () {
  'use strict';
  const P = typeof module !== 'undefined' && module.exports ? require('./import-pack.js') : globalThis.FederImport;
  const B = P.B;
  const LIMITS = { entries: 4096, totalUncompressed: 256 * 1024 * 1024, singleEntry: 64 * 1024 * 1024, ratio: 200, nameBytes: 1024 };
  const IN = 256 * 1024, STEP = 512 * 1024, BREATHE = 8 * 1024 * 1024;

  const flagged = (last, bytes) => {
    const m = new Uint8Array(1 + bytes.length);
    m[0] = last ? 1 : 0;
    m.set(bytes, 1);
    return m;
  };
  async function finish(end, read) {
    return end.at64 == null ? end : P.ask(311, await read(end.at64, 56));
  }
  /* EOCD von hinten in 1-MB-Fenstern suchen. */
  function endOf(data) {
    for (let e = data.length; ;) {
      const s = Math.max(0, e - (1 << 20));
      const r = P.ask(310, flagged(s === 0, data.subarray(s, e)));
      if (!r.more) return r;
      e = s + 41; // 21 Bytes EOCD-Rest und 20 Bytes ZIP64-Locator ueberlappen
    }
  }
  /* Verzeichnis lesen; op 312 = alle Eintraege, 313 = nur Dateien. */
  function directory(op, count, cd, guess) {
    for (let n = Math.min(cd.length, guess); ; n = Math.min(cd.length, n * 4)) {
      const m = new Uint8Array(9 + n);
      new DataView(m.buffer).setFloat64(0, count, true);
      m[8] = n === cd.length ? 1 : 0;
      m.set(cd.subarray(0, n), 9);
      const r = P.ask(op, m);
      if (!r.more) return r;
    }
  }

  const pause = () => new Promise((r) => setTimeout(r, 0));
  async function inflateRaw(raw, maxBytes) {
    const limit = maxBytes || LIMITS.singleEntry;
    const h = B.callBytes(316, P.NONE);
    const msg = new Uint8Array(8 + Math.min(IN, raw.length));
    msg.set(h);
    // Deflate schafft hoechstens 1032:1; eine erfundene Groesse reserviert also nichts.
    let out = new Uint8Array(Math.min(limit, raw.length * 1032 + 64)), seen = 0, rest = BREATHE, open = true;
    try {
      const push = (m) => {
        let part;
        try { part = B.callBytes(317, m); } catch (e) { open = false; throw new Error('ZIP: Komprimierte Daten sind beschädigt'); }
        if (seen + part.length > limit) throw new Error('ZIP: Entpackte Datei zu groß (Zip-Bomb?)');
        out.set(part, seen);
        seen += part.length;
        rest -= part.length;
        return part.length;
      };
      for (let i = 0; i < raw.length; i += IN) {
        const part = raw.subarray(i, i + IN);
        msg.set(part, 8);
        for (let n = push(msg.subarray(0, 8 + part.length)); n >= STEP; n = push(h)) {
          if (rest <= 0) { rest = BREATHE; await pause(); }
        }
        if (rest <= 0) { rest = BREATHE; await pause(); }
      }
      while (push(h));
    } finally {
      if (open) {
        let clean = true;
        try { B.callBytes(318, h); } catch (e) { clean = false; }
        open = clean;
      }
    }
    if (!open) throw new Error('ZIP: Komprimierte Daten sind beschädigt');
    return seen === out.length ? out : out.slice(0, seen);
  }

  async function readZip(bytes, options) {
    options = options || {};
    const maxEntry = options.maxEntry || LIMITS.singleEntry;
    const maxTotal = options.maxTotal || LIMITS.totalUncompressed;
    const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (data.length < 22) throw new Error('ZIP: Datei zu klein');
    const { count, cd_size, cd_off } = await finish(endOf(data), (o, n) => data.subarray(o, o + n));
    if (count > LIMITS.entries) throw new Error('ZIP: Zu viele Einträge (' + count + ')');
    if (cd_off >= data.length) throw new Error('ZIP: Central Directory außerhalb der Datei');
    const list = directory(312, count, data.subarray(cd_off), cd_size + 64);
    const heads = new Uint8Array(32 * list.entries.length);
    list.entries.forEach((e, i) => {
      const h = data.subarray(e.lho, e.lho + 30);
      heads[32 * i] = h.length;
      heads.set(h, 32 * i + 1);
    });
    const plan = P.ask(314, P.pack(list, [data.length, maxEntry, maxTotal], heads));
    const out = Object.create(null);
    for (const { at, start } of plan.members) {
      const e = list.entries[at], raw = data.subarray(start, start + e.c_size);
      // Unkomprimiertes bleibt eine Ansicht auf die Eingabe.
      const got = out[e.name] = e.method === 0 ? raw : await inflateRaw(raw, Math.max(1, e.u_size));
      if (got.length !== e.u_size) throw new Error('ZIP: Eintragsgröße stimmt nicht');
    }
    if (plan.err != null) throw new Error(plan.err);
    return out;
  }

  /* Grosse Dateien: Verzeichnis einmal, Inhalte erst bei readEntry. */
  async function readZipFile(file, options) {
    options = options || {};
    if (!file || typeof file.slice !== 'function' || !Number.isSafeInteger(file.size)) throw new Error('ZIP: Dateiobjekt ungültig');
    const read = async (o, n) => new Uint8Array(await file.slice(o, o + n).arrayBuffer());
    const tail = await read(Math.max(0, file.size - 65557), 65557);
    const { count, cd_size, cd_off } = await finish(P.ask(310, flagged(true, tail)), read);
    if (count > (options.maxEntries || LIMITS.entries)) throw new Error('ZIP: Zu viele Einträge (' + count + ')');
    if (cd_size > (options.maxDirectory || 64 * 1024 * 1024) || cd_off + cd_size > file.size) throw new Error('ZIP: Central Directory ungültig oder zu groß');
    const cd = await read(cd_off, cd_size);
    const list = directory(313, count, cd, cd.length);
    if (list.err != null) throw new Error(list.err);
    const entries = Object.create(null);
    for (const e of list.entries) entries[e.name] = { name: e.name, method: e.method, crc: e.crc, cSize: e.c_size, uSize: e.u_size, lho: e.lho };
    return {
      entries,
      async readEntry(name, limits) {
        const ent = entries[name];
        if (!ent) throw new Error('ZIP: Eintrag fehlt (' + name + ')');
        const nums = [file.size, (limits || {}).maxEntry || LIMITS.singleEntry, ent.uSize, ent.cSize, ent.lho];
        P.ask(315, P.pack({ name }, nums));
        const { start } = P.ask(315, P.pack({ name }, nums, await read(ent.lho, 30)));
        const raw = await read(start, ent.cSize);
        const out = ent.method === 0 ? raw : await inflateRaw(raw, ent.uSize);
        if (out.length !== ent.uSize) throw new Error('ZIP: Größe stimmt nicht (' + name + ')');
        return out;
      }
    };
  }
  return { readZip, readZipFile, LIMITS };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = GNZip;
