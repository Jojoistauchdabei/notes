const K = require('./fuzzkit.cjs'), { r, pick, junk } = K, [O, H] = K.pair('appwrite-files');
const crypto = require('node:crypto');
const mimes = ['image/JPG', 'image/png; q=1', ' text/HTML ', '', 'İ', ';', 'audio/webm;codecs=opus', '\u00a0a/b'];
const heads = ['data:', 'data', 'image/jpg', ';', 'base64', ';base64', ',', 'x=1', 'QUJD', '%C3%A4', '%', '\n', 'ä', ';base64,', ' ', '=', '\u2028'];
const words = ['a', 'B', '7', '!', 'ä', '😀', ' ', '@', '.', 'x@y.de', '@@', '\u00a0', 'Passwort'];
const word = (n) => Array.from({ length: r(n) }, () => pick(words)).join('');
const view = (fn) => () => { const v = fn(); return v && v.bytes ? [v.mime, Buffer.from(v.bytes).toString('hex')] : v; };
for (let i = 0; i < 15000; i++) {
  const one = (n, ...a) => K.compare(n, view(() => O[n](...a)), view(() => H[n](...a)), a);
  one('normalizeMime', r(9) ? pick(mimes) : junk());
  one('dataUrlToBytes', r(20) ? 'data:' + Array.from({ length: r(7) }, () => pick(heads)).join('') : r(2) ? Array.from({ length: r(6) }, () => pick(heads)).join('') : pick([null, undefined, '', 5]));
  const p = word(16);
  one('passwordStrength', r(20) ? p : junk());
  one('validateRegister', r(30) ? { name: r(9) ? word(9) : word(9).repeat(40), email: pick([word(7), 'a@b.de', ' a@b.de ']), password: p, confirm: r(3) ? p : word(9) } : pick([null, undefined, {}, { password: 5 }]));
}
(async () => {
  // Ersatz-Hash ohne crypto.subtle (http im Heimnetz) gegen die Bibliothek von Node.
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: {} });
  for (let i = 0; i < 1500; i++) { const b = crypto.randomBytes(i < 300 ? i : r(5000)); K.check('sha256', crypto.createHash('sha256').update(b).digest('hex'), await H.sha256Hex(b), b.length); }
  const big = crypto.randomBytes(5e6), sha = require('../.repo/js/sha256.js');
  K.timing('Ersatz-Hash 5 MB (JS = js/sha256.js)', () => sha(big), () => H.sha256Hex(big), 4);
  Object.defineProperty(globalThis, 'crypto', saved);
  K.done('appwrite-files');
})();
