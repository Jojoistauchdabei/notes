/* Zufallsvergleich gnzip/sha256 gegen die Originale: gueltige, veraenderte und kaputte Archive. */
const zlib = require('zlib'), path = require('path');
const repo = path.join(__dirname, '../.repo/js/');
const A = require(repo + 'gnzip.js'), Z = require('../host/gnzip.js');
const shaA = require(repo + 'sha256.js'), shaZ = require('../host/sha256.js'), P = require('../host/import-pack.js');
const crcA = require(repo + 'goodnotes.js')._internals.crc32;
let rnd = Number(process.argv[2]) || 7; const r = (n) => (rnd = (rnd * 48271) % 2147483647) % n;
const names = ['a.txt', 'notes/x', 'dir/', '../x', '/abs', 'C:\\x', 'ä/ö😀.pdf', '__proto__', 'constructor', 'a\\b', 'x\u0001', '\ufeffbom', 'k'.repeat(1030), '', 'a/../b', 'ok..name', 'Übung.goodnotes', 'x//y', '..', 'ß'.repeat(1000)];
function data() {
  const n = [0, 1, 40, 700, 5000, 70000, 300000][r(r(20) ? 5 : 7)], b = Buffer.alloc(n), m = r(3);
  for (let i = 0; i < n; i++) b[i] = m === 0 ? 65 : m === 1 ? r(256) : 65 + r(4);
  return b;
}
function zip() {
  const files = [], cen = []; let off = 0;
  const put = (b) => { files.push(b); off += b.length; };
  if (!r(5)) put(Buffer.alloc(r(30), 80));
  const n = r(6);
  for (let i = 0; i < n; i++) {
    const nb = r(20) ? Buffer.from(names[r(names.length)]) : Buffer.from([0xff, 0xc3, 0x41, r(256)]);
    const d = data(), deflated = r(2), raw = deflated ? zlib.deflateRawSync(d, { level: r(10) }) : d;
    const size = r(25) ? d.length : r(1e6), z64 = !r(6), lie = !r(40);
    const l = Buffer.alloc(30); l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(nb.length, 26);
    const ex = Buffer.alloc(r(4) ? 0 : 5); l.writeUInt16LE(ex.length, 28);
    const at = off; put(l); put(nb); put(ex); put(raw);
    const parts = []; const h = Buffer.alloc(46);
    h.writeUInt32LE(0x02014b50, 0); h.writeUInt16LE(r(40) ? 0 : 1, 8); h.writeUInt16LE(r(40) ? (deflated ? 8 : 0) : r(12), 10);
    h.writeUInt32LE(r(4e9), 16);
    const v = (x, o) => { if (z64 && r(2)) { h.writeUInt32LE(0xffffffff, o); const q = Buffer.alloc(8); q.writeBigUInt64LE(BigInt(lie ? 2 ** 60 : x)); return q; } h.writeUInt32LE(x, o); return null; };
    const u = v(size, 24), c = v(raw.length, 20), o = v(at, 42);
    const body = Buffer.concat([u, c, o].filter(Boolean));
    if (z64) { if (!r(3)) parts.push(Buffer.from([9, 0, 2, 0, 1, 2])); const t = Buffer.alloc(4); t.writeUInt16LE(1, 0); t.writeUInt16LE(body.length, 2); if (r(15)) parts.push(t, body); }
    const extra = Buffer.concat(parts), cm = Buffer.alloc(r(6) ? 0 : 9);
    h.writeUInt16LE(nb.length, 28); h.writeUInt16LE(extra.length, 30); h.writeUInt16LE(cm.length, 32);
    cen.push(h, nb, extra, cm);
  }
  const cd = Buffer.concat(cen), cdOff = off; put(cd);
  const e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); let cnt = n;
  if (!r(30)) cnt = r(2) ? 5000 : n + 1;
  e.writeUInt16LE(cnt, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(cdOff, 16);
  if (!r(5)) {
    const z = Buffer.alloc(56); z.writeUInt32LE(0x06064b50, 0); z.writeBigUInt64LE(BigInt(cnt), 32); z.writeBigUInt64LE(BigInt(cd.length), 40); z.writeBigUInt64LE(BigInt(cdOff), 48);
    const l = Buffer.alloc(20); l.writeUInt32LE(0x07064b50, 0); l.writeBigUInt64LE(BigInt(off), 8);
    put(z); if (r(10)) put(l); e.writeUInt32LE(0xffffffff, 16);
  }
  put(e); if (!r(5)) put(Buffer.alloc(r(200), 1));
  let out = new Uint8Array(Buffer.concat(files));
  if (!r(3)) for (let k = r(4); k >= 0; k--) { const back = Math.min(out.length, cd.length + 100); const i = r(2) ? out.length - 1 - r(back) : r(out.length); if (i >= 0) out[i] = r(3) ? r(256) : [0, 255][r(2)]; }
  if (!r(12)) out = out.slice(0, r(out.length + 1));
  return out;
}
// Meldungen defekter Deflate-Daten stammen im Original vom Browser: nur „Fehler“ vergleichen.
const say = (e) => /^ZIP/.test(e.message) && !/beschädigt/.test(e.message) ? e.message : 'inflate';
const run = async (f) => { try { return await f(); } catch (e) { return say(e); } };
const show = (x) => (typeof x === 'string' ? x : JSON.stringify(Object.keys(x)));
// Strom beschaedigt UND laenger als angegeben: beide lehnen ab; welche Meldung zuerst kommt,
// haengt davon ab, in welchen Stuecken der Browser entpackt.
let either = 0;
const bomb = (x) => typeof x === 'string' && x.includes('Zip-Bomb');
const text = (x) => (ArrayBuffer.isView(x) ? Buffer.from(x).toString('latin1') : x);
const refused = (a, b) => (a === 'inflate' && bomb(b)) || (b === 'inflate' && bomb(a));
function same(a, b) {
  if (refused(a, b)) { either++; return true; }
  if (typeof a === 'string' || typeof b === 'string') return a === b;
  const k = Object.keys(a); if (JSON.stringify(k) !== JSON.stringify(Object.keys(b))) return false;
  return k.every((n) => Buffer.compare(a[n], b[n]) === 0 || (refused(text(a[n]), text(b[n])) && ++either));
}
(async () => {
  const N = Number(process.argv[3]) || 10000, seen = {}; let bad = 0;
  for (let i = 0; i < N; i++) {
    const z = zip(), opt = r(10) ? {} : { maxEntry: 600, maxTotal: 5000 };
    const a = await run(() => A.readZip(z, opt)), b = await run(() => Z.readZip(z, opt));
    const key = typeof a === 'string' ? a.replace(/\(.*/, '').replace(/\d{2,}|(?<=methode )\d/, 'n') : 'gelesen'; seen[key] = (seen[key] || 0) + 1;
    if (!same(a, b)) { if (bad++ < 6) console.log('readZip', i, show(a), '|', show(b)); }
    if (i % 3) continue;
    const all = (M) => run(async () => { const f = await M.readZipFile(new Blob([z])); const o = Object.create(null); o['$'] = Buffer.from(JSON.stringify(f.entries)); for (const n in f.entries) o[n] = Buffer.from(await run(() => f.readEntry(n, opt))); return o; });
    const c = await all(A), d = await all(Z);
    if (!same(c, d)) { if (bad++ < 6) console.log('readZipFile', i, show(c), '|', show(d)); }
  }
  for (let i = 0; i < 3000; i++) { const b = new Uint8Array(r(300)).map(() => r(256)); if (shaA(b) !== shaZ(b) || crcA(b) !== P.crc32(b)) bad++; }
  for (const n of [1048575, 1048576, 1048577, 2500000]) { const b = new Uint8Array(n).map((_, i) => i * 7); if (shaA(b) !== shaZ(b) || crcA(b) !== P.crc32(b)) { bad++; console.log('hash', n); } }
  console.log(seen); console.log(bad ? 'ABWEICHUNGEN ' + bad : 'identisch: ' + N + ' Archive, 3004 Hashes; beide abgelehnt mit anderer Meldung: ' + either);
  process.exit(bad ? 1 : 0);
})();
