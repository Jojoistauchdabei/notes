/* Local, bounded ArtCraft document conversions into Federwerk notebook pages.
 * These are deliberately flattened previews / text extracts, not the native
 * PhotoCraft, VectorCraft or DesignCraft document editors. */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined') module.exports = api;
  if (root) root.CraftNotebookImport = api;
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';
  const MAX_PSD = 32 * 1024 * 1024, MAX_PIXELS = 12000000;
  const MAX_SVG = 2 * 1024 * 1024, MAX_IDML = 32 * 1024 * 1024;
  function kind(name) {
    const m = /\.(psd|svg|idml)$/i.exec(String(name || ''));
    return m ? m[1].toLowerCase() : null;
  }
  function decodePsd(input) {
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    if (bytes.length > MAX_PSD || bytes.length < 28) throw new Error('PSD ist zu groß oder abgeschnitten');
    const d = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (d.getUint32(0) !== 0x38425053 || d.getUint16(4) !== 1) throw new Error('Nur gültige PSD-Dateien, kein PSB');
    const channels = d.getUint16(12), height = d.getUint32(14), width = d.getUint32(18);
    const depth = d.getUint16(22), mode = d.getUint16(24), pixels = width * height;
    if (!width || !height || width > 16384 || height > 16384 || !Number.isSafeInteger(pixels) || pixels > MAX_PIXELS || channels < 1 || channels > 8)
      throw new Error('PSD-Abmessungen oder Kanalzahl nicht unterstützt');
    if (depth !== 8 || ![1,3].includes(mode) || (mode === 3 && channels < 3))
      throw new Error('PSD: Vorschau unterstützt 8-Bit-Graustufen und RGB');
    let pos = 26;
    // Color mode data, image resources, layer and mask data. Skip their
    // length-delimited sections without decoding layers.
    for (let i=0;i<3;i++) {
      if (pos + 4 > bytes.length) throw new Error('PSD-Abschnitt abgeschnitten');
      const len = d.getUint32(pos); pos += 4;
      if (len > bytes.length - pos) throw new Error('PSD-Abschnitt ungültig');
      pos += len;
    }
    if (pos + 2 > bytes.length) throw new Error('PSD-Bilddaten fehlen');
    const compression = d.getUint16(pos); pos += 2;
    const colorChannels = mode === 3 ? 3 : 1;
    const rgba = new Uint8ClampedArray(pixels*4);
    for (let i=3;i<rgba.length;i+=4) rgba[i]=255;
    function write(c, i, v) {
      if (c >= colorChannels) return;
      if (mode === 1) rgba[i*4] = rgba[i*4+1] = rgba[i*4+2] = v;
      else rgba[i*4+c] = v;
    }
    if (compression === 0) {
      if (pixels*channels > bytes.length-pos) throw new Error('PSD-Pixeldaten abgeschnitten');
      for (let c=0;c<colorChannels;c++) for (let i=0;i<pixels;i++) write(c,i,bytes[pos+c*pixels+i]);
    } else if (compression === 1) {
      const rowCount = channels*height, table = pos;
      if (rowCount*2 > bytes.length-pos) throw new Error('PSD-RLE-Tabelle abgeschnitten');
      pos += rowCount*2;
      for(let c=0;c<channels;c++) for(let y=0;y<height;y++) {
        const len=d.getUint16(table+2*(c*height+y)), end=pos+len;
        if(end>bytes.length) throw new Error('PSD-RLE-Zeile abgeschnitten');
        if(c>=colorChannels) {pos=end; continue;}
        let x=0;
        while(pos<end) {
          const n=bytes[pos++];
          if(n===128) continue;
          if(n<128) {
            const count=n+1;
            if(pos+count>end || x+count>width) throw new Error('PSD-RLE-Zeile ungültig');
            for(let k=0;k<count;k++) write(c,y*width+x++,bytes[pos++]);
          } else {
            const count=257-n;
            if(pos>=end || x+count>width) throw new Error('PSD-RLE-Zeile ungültig');
            const val=bytes[pos++];
            for(let k=0;k<count;k++) write(c,y*width+x++,val);
          }
        }
        if(x!==width) throw new Error('PSD-RLE-Zeile unvollständig');
      }
    } else throw new Error('PSD: ZIP-Kompression wird nicht unterstützt; bitte als PNG exportieren');
    return { width, height, rgba };
  }

  const allowedSvg = new Set(('svg g defs symbol use path rect circle ellipse line polyline polygon text tspan title desc ' +
    'linearGradient radialGradient stop clipPath mask pattern').split(' '));
  function sanitizeSvg(text, parser, serializer) {
    if (typeof text !== 'string' || text.length > MAX_SVG || /<!DOCTYPE|<!ENTITY/i.test(text))
      throw new Error('SVG ist zu groß oder enthält nicht unterstützte XML-Deklarationen');
    const doc = parser.parseFromString(text, 'image/svg+xml'), svg = doc.documentElement;
    if (!svg || svg.localName !== 'svg' || svg.namespaceURI !== 'http://www.w3.org/2000/svg' || doc.querySelector('parsererror'))
      throw new Error('Ungültige SVG-Datei');
    const nodes = [svg, ...svg.querySelectorAll('*')];
    if (nodes.length > 10000) throw new Error('SVG enthält zu viele Elemente');
    for (const el of nodes) {
      if (el.namespaceURI !== svg.namespaceURI || !allowedSvg.has(el.localName))
        throw new Error('SVG-Element nicht unterstützt: '+el.localName);
      for (const attr of Array.from(el.attributes)) {
        const name = attr.localName.toLowerCase(), value = attr.value.trim();
        if (name.startsWith('on') || name === 'base' || name === 'style' || name === 'src')
          throw new Error('SVG enthält nicht unterstützte aktive Attribute oder CSS');
        if (name === 'href' && !/^#[A-Za-z0-9_.:-]+$/.test(value))
          throw new Error('SVG enthält einen externen Verweis');
        if (/url\s*\(/i.test(value) && !/^url\(\s*#[A-Za-z0-9_.:-]+\s*\)$/i.test(value))
          throw new Error('SVG enthält eine externe oder komplexe Ressource');
      }
    }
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
