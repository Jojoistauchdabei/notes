/* Werkzeug der Huellen 400-499: Zahlen als Float64Array statt JSON, IDs als Nummern.
 * Greift erst beim Aufruf auf FederBlood zu, damit ein Skript vor der WASM-Instanz laden darf. */
(function (root) {
  'use strict';
  const node = typeof module !== 'undefined' && module.exports;
  const B = node ? require('./bridge.js') : null;
  const blood = () => B || root.FederBlood;
  // ignoreBOM: ein fuehrendes U+FEFF gehoert zum Text und darf nicht verschwinden.
  const enc = new TextEncoder(), dec = new TextDecoder('utf-8', { ignoreBOM: true });
  const callText = (op, input) => dec.decode(blood().callBytes(op, input));
  const view = (a) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  const pack = (nums) => view(nums instanceof Float64Array ? nums : Float64Array.from(nums));

  // callBytes liefert eine eigene Kopie ab Byte 0, daher ist die Ansicht ausgerichtet.
  const nums = (op, input) => new Float64Array(blood().callBytes(op, pack(input)).buffer);
  const api = {
    nums,
    num: (op, ...input) => nums(op, input)[0],
    text: (op, ...input) => callText(op, pack(input)),
    bytes: (op, bytes) => blood().callBytes(op, Uint8Array.from(bytes)),
    // Nach den Zahlen in `lead` folgt Text.
    withText(op, lead, s) {
      const tail = enc.encode(s), all = new Uint8Array(lead.length * 8 + tail.length);
      all.set(pack(lead)); all.set(tail, lead.length * 8);
      return callText(op, all);
    },
    ofText: (op, s) => new Float64Array(blood().callBytes(op, s).buffer)[0],
    toText: (op, s) => callText(op, s),
    json: (op, s) => JSON.parse(callText(op, s)),
    // Halbe Emoji wuerden als \\ud83d im JSON stehen, das Blood zu Recht ablehnt.
    well: (s) => (s.toWellFormed ? s.toWellFormed() : s),
    // Gleiche Nummer genau dann, wenn `===` gilt (Zeichenketten muessen so nicht hinueber).
    // `asMap`: NaN gilt wie in Map und Set als gleich.
    intern(asMap) {
      const ids = new Map();
      let n = 0;
      return (v) => {
        if (v !== v && !asMap) return n++;
        let i = ids.get(v);
        if (i === undefined) ids.set(v, i = n++);
        return i;
      };
    },
  };
  if (node) module.exports = api;
  else root.FederPack = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
