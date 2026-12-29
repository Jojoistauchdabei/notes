/* Huelle um Blood (src/imports.blood). Schnittstelle wie js/craft-notebook-import.js.
 * Hier bleiben XML-Parser, Canvas und Dateien; PSD-Dekodierung und SVG-Regeln in Blood.
 * Ergebnis sind bewusst flache Vorschauen und Textauszuege, keine Dokument-Editoren. */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined') module.exports = api;
  if (root) root.CraftNotebookImport = api;
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';
  const B = typeof module !== 'undefined' && module.exports ? require('./bridge.js') : globalThis.FederBlood;
  const MAX_PSD = 32 * 1024 * 1024, MAX_PIXELS = 12000000;
  const MAX_SVG = 2 * 1024 * 1024, MAX_IDML = 32 * 1024 * 1024;
  const kind = (name) => B.callText(752, String(name || '')) || null;
  // Erstes Wort 1 = Meldung folgt, 0 = Nutzdaten ab Byte 8.
  function result(op, input) {
    const out = B.callBytes(op, input);
    if (out[0]) throw new Error(new TextDecoder().decode(out.subarray(8)));
    return out;
  }
  function decodePsd(input) {
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    // Vor dem Kopieren: zu grosse Dateien belegen keinen WASM-Speicher.
    if (bytes.length > MAX_PSD) throw new Error('PSD ist zu groß oder abgeschnitten');
    const out = result(751, bytes), d = new DataView(out.buffer);
    return { width: d.getUint32(8, true), height: d.getUint32(12, true), rgba: new Uint8ClampedArray(out.buffer, 16) };
  }

  // Den Baum liefert der XML-Parser des Browsers, die Regeln stehen in Blood.
  function sanitizeSvg(text, parser, serializer) {
    if (typeof text !== 'string' || text.length > MAX_SVG || /<!DOCTYPE|<!ENTITY/i.test(text))
      throw new Error('SVG ist zu groß oder enthält nicht unterstützte XML-Deklarationen');
    const doc = parser.parseFromString(text, 'image/svg+xml'), svg = doc.documentElement;
    if (!svg || svg.localName !== 'svg' || svg.namespaceURI !== 'http://www.w3.org/2000/svg' || doc.querySelector('parsererror'))
      throw new Error('Ungültige SVG-Datei');
    const nodes = [svg, ...svg.querySelectorAll('*')];
    if (nodes.length > 10000) throw new Error('SVG enthält zu viele Elemente');
    const rows = nodes.flatMap((el) => [[el.namespaceURI === svg.namespaceURI ? 'e' : '!', el.localName], ...Array.from(el.attributes, (x) => ['a', x.localName, x.value])]);
    const error = B.callText(755, JSON.stringify(rows.map((r) => r.map((v) => v.toWellFormed()))));
    if (error) throw new Error(error);
    return serializer.serializeToString(svg);
  }
  function extractIdml(members, parser) {
    const utf8 = new TextDecoder('utf-8', {fatal:true});
    if (!members.mimetype || utf8.decode(members.mimetype).trim() !== 'application/vnd.adobe.indesign-idml-package')
      throw new Error('Ungültiges IDML-Paket');
    const sections = [];
    let total = 0;
    for (const key of Object.keys(members).filter(k=>/^Stories\/Story[^/]*\.xml$/i.test(k)).sort()) {
      if (members[key].length > 2*1024*1024 || sections.length >= 400) throw new Error('IDML enthält zu viele oder zu große Textabschnitte');
      const value = utf8.decode(members[key]);
      if (/<!DOCTYPE|<!ENTITY/i.test(value)) throw new Error('Nicht unterstützte XML-Deklaration in IDML');
      const doc = parser.parseFromString(value, 'application/xml');
      if (doc.querySelector('parsererror')) throw new Error('Ungültiger IDML-Textabschnitt');
      const text = Array.from(doc.getElementsByTagNameNS('*','Content')).map(node=>node.textContent).join('\n').trim();
      total += text.length;
      if (total > 1000000) throw new Error('IDML enthält zu viel Text');
      if (text) sections.push({title:'Textabschnitt '+(sections.length+1),text});
    }
    if (!sections.length) throw new Error('IDML enthält keinen importierbaren Text; bitte als PDF exportieren');
    return sections;
  }
  function pngFile(canvas, name) {
    return new Promise((resolve,reject)=>canvas.toBlob(blob=>blob
      ? resolve(new File([blob],name.replace(/\.[^.]+$/,'.png'),{type:'image/png'}))
      : reject(new Error('Bild konnte nicht konvertiert werden')), 'image/png'));
  }
  async function convert(file) {
    const type = kind(file.name);
    if(type==='psd') {
      if(file.size>MAX_PSD) throw new Error('PSD ist zu groß (maximal 32 MB)');
      const result = decodePsd(await file.arrayBuffer());
      const canvas=document.createElement('canvas');canvas.width=result.width;canvas.height=result.height;
      canvas.getContext('2d').putImageData(new ImageData(result.rgba,result.width,result.height),0,0);
      return {image:await pngFile(canvas,file.name), note:'PSD-Kompositbild – Ebenen und Bearbeitbarkeit nicht übernommen'};
    } else if(type==='svg') {
      if(file.size>MAX_SVG) throw new Error('SVG ist zu groß (maximal 2 MB)');
      const value=sanitizeSvg(await file.text(),new DOMParser(),new XMLSerializer());
      const url=URL.createObjectURL(new Blob([value],{type:'image/svg+xml'}));
      try {
        const img=new Image();
        await new Promise((resolve,reject)=>{img.onload=resolve;img.onerror=()=>reject(new Error('SVG konnte nicht gerendert werden'));img.src=url;});
        const w=img.naturalWidth,h=img.naturalHeight;
        if(!w||!h||w*h>MAX_PIXELS) throw new Error('SVG-Abmessungen zu groß');
        const ratio=Math.min(1,1600/Math.max(w,h)), canvas=document.createElement('canvas');
        canvas.width=Math.max(1,Math.round(w*ratio));canvas.height=Math.max(1,Math.round(h*ratio));
        const ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(img,0,0,canvas.width,canvas.height);
        return {image:await pngFile(canvas,file.name),note:'SVG als Bild – Vektoren nicht separat bearbeitbar'};
      } finally {URL.revokeObjectURL(url);}
    } else if(type==='idml') {
      if(file.size>MAX_IDML) throw new Error('IDML ist zu groß (maximal 32 MB)');
      const members=await GNZip.readZip(new Uint8Array(await file.arrayBuffer()));
      return {sections:extractIdml(members,new DOMParser()),note:'IDML-Text – Seitenlayout und Bilder nicht übernommen'};
    }
    throw new Error('Unbekanntes Grafikformat');
  }
  return {kind,decodePsd,sanitizeSvg,extractIdml,convert};
});
