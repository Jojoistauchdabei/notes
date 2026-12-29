/* Gegenstueck zu src/pack.blood: `u32 Laenge | JSON | Fuellbytes bis 8 | f64…`, dazu
 * die stueckweisen Aufrufe fuer grosse Dateien. Kein eigenes Modul der App. */
(function (root) {
  'use strict';
  const B = typeof module !== 'undefined' && module.exports ? require('./bridge.js') : root.FederBlood;
  const enc = new TextEncoder(), dec = new TextDecoder();
  const NONE = new Uint8Array(0);

  const exact = new TextDecoder('utf-8', { ignoreBOM: true });
  const whole = (s) => exact.decode(enc.encode(s)); // halbe Ersatzpaare werden U+FFFD
  /* JSON ohne einzelne Ersatzhaelften, die kein UTF-8 kennt. */
  function stringify(value) {
    const s = JSON.stringify(value);
    return /\\ud[89a-f]/i.test(s) ? JSON.stringify(value, (k, v) => (typeof v === 'string' ? whole(v) : v)) : s;
  }
  /* Textantwort; anders als callText bleibt ein BOM am Anfang stehen. */
  const text = (op, input) => exact.decode(B.callBytes(op, input));
  const query = (op, value) => text(op, stringify(value));
  const nums = (op, values) => { const r = B.callBytes(op, new Uint8Array(Float64Array.from(values).buffer)); return new Float64Array(r.buffer, r.byteOffset, r.length >> 3); };

  /* json-Wert, Zahlen (Array oder Float64Array), rohe Bytes dahinter */
  function pack(value, nums, tail) {
    const json = enc.encode(stringify(value));
    const at = (4 + json.length + 7) >> 3 << 3, n = nums ? nums.length : 0;
    const out = new Uint8Array(at + 8 * n + (tail ? tail.length : 0));
    new DataView(out.buffer).setUint32(0, json.length, true);
    out.set(json, 4);
    if (n) new Float64Array(out.buffer, at, n).set(nums);
    if (tail) out.set(tail, at + 8 * n);
    return out;
  }
  function unpack(bytes) {
    const n = new DataView(bytes.buffer, bytes.byteOffset).getUint32(0, true);
    const at = (4 + n + 7) >> 3 << 3;
    return { json: JSON.parse(dec.decode(bytes.subarray(4, 4 + n))), nums: new Float64Array(bytes.buffer, bytes.byteOffset + at, (bytes.length - at) >> 3) };
  }
  /* Antwort `{err}` wird zur Ausnahme wie im Original. */
  function ask(op, input) {
    const r = JSON.parse(B.callText(op, input));
    if (r && typeof r.err === 'string' && !r.entries && !r.members) throw new Error(r.err);
    return r;
  }

  const CHUNK = 1 << 20;
  let scratch = null;
  /* Schickt `bytes` in Stuecken hinter einem Kopf aus `head` Bytes. */
  function chunks(bytes, head, send) {
    const size = Math.min(CHUNK, bytes.length);
    if (!scratch || scratch.length < head.length + size) scratch = new Uint8Array(head.length + size);
    for (let i = 0; i < bytes.length; i += CHUNK) {
      const part = bytes.subarray(i, i + CHUNK);
      scratch.set(head);
      scratch.set(part, head.length);
      head = send(scratch.subarray(0, head.length + part.length)) || head;
    }
    return head;
  }
  function crc32(bytes) {
    const c = chunks(bytes, new Uint8Array(4), (m) => B.callBytes(304, m));
    return new DataView(c.buffer, c.byteOffset, 4).getUint32(0, true);
  }
  function sha256(bytes) {
    if (bytes.length <= CHUNK) return B.callText(300, bytes);
    const h = B.callBytes(301, NONE);
    chunks(bytes, h, (m) => { B.callBytes(302, m); });
    return B.callText(303, h);
  }

  const api = { B, NONE, enc, dec, json: stringify, text, query, nums, pack, unpack, ask, crc32, sha256 };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.FederImport = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
