/* Reine Helfer fuer gespeicherte Handschrift-OCR-Transkripte.
 * DOM-frei und in Node testbar: Signatur der Striche + Gueltigkeitspruefung.
 * Ein Transkript gilt nur fuer exakt denselben Strichstand; aendert sich
 * die Handschrift, wird es automatisch ignoriert (nicht geloescht). */
(function (root) {
  'use strict';

  function signature(p) {
    let hash = 2166136261;
    for (const stroke of (p && p.strokes) || []) {
      hash = Math.imul(hash ^ ((stroke.points && stroke.points.length) || 0), 16777619);
      for (const pt of (stroke.points || [])) {
        const x = Number(pt && pt.x), y = Number(pt && pt.y);
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        hash = Math.imul(hash ^ Math.round(x * 10), 16777619);
        hash = Math.imul(hash ^ Math.round(y * 10), 16777619);
      }
    }
    return String(hash >>> 0);
  }

  function transcript(p) {
    if (!p || !p.handwriting || typeof p.handwriting.text !== 'string') return '';
    if (p.handwriting.source !== signature(p)) return '';
    return p.handwriting.text;
  }

  const api = { signature, transcript };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) {
    root.FederwerkHandwritingCore = api;
    root.inkTranscript = transcript;
  }
})(typeof window !== 'undefined' ? window : globalThis);
