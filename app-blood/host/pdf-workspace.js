/* Huelle um Blood (src/imports.blood). Schnittstelle wie js/pdf-workspace.js.
 * PDF aus flachen JPEG-Seiten. Blood schreibt das Geruest samt Verweistabelle; die Bilder
 * selbst (bis 64 MB) bleiben hier und werden nur dazwischen eingesetzt. */
(function (root, factory) {
  const node = typeof module !== 'undefined' && module.exports;
  const api = factory(node ? require('./bridge.js') : null);
  if (node) module.exports = api;
  if (root) root.FederwerkPdfWorkspace = api;
})(typeof window !== 'undefined' ? window : null, function (bridge) {
  'use strict';
  function buildPdf(pages) {
    const list = Array.isArray(pages) ? pages : [];
    const isJpeg = (j) => j instanceof Uint8Array && j.length >= 4 && j[0] === 255 && j[1] === 216;
    // Ueber 200 Seiten reicht die Anzahl fuer die Meldung.
    const facts = Float64Array.from(list.slice(0, 201).flatMap((p) => [Number.isInteger(p.width) ? p.width : NaN, Number.isInteger(p.height) ? p.height : NaN, isJpeg(p.jpeg) ? p.jpeg.length : 0]));
    const out = (bridge || globalThis.FederBlood).callBytes(750, new Uint8Array(facts.buffer));
    if (out[0]) throw new Error(new TextDecoder().decode(out.subarray(8)));
    const sizes = new Float64Array(out.buffer, 8, list.length + 1);
    const pdf = new Uint8Array(sizes.reduce((n, s) => n + s, 0) + list.reduce((n, p) => n + p.jpeg.length, 0));
    let from = 8 + sizes.byteLength, at = 0;
    sizes.forEach((size, i) => {
      pdf.set(out.subarray(from, from + size), at);
      from += size; at += size;
      if (i < list.length) { pdf.set(list[i].jpeg, at); at += list[i].jpeg.length; }
    });
    return pdf;
  }
  return { buildPdf };
});
