/* A Federwerk PDF annotation workspace: flattened JPEG pages in a PDF.
 * Original PDF text/forms/layers/signatures are not preserved. No upstream
 * PdfCraft code or assets are included; the existing PDF.js import renders
 * locally into ordinary Federwerk pages. */
(function(root,factory){
  const api=factory();
  if(typeof module!=='undefined') module.exports=api;
  if(root) root.FederwerkPdfWorkspace=api;
})(typeof window!=='undefined'?window:null,function(){
  'use strict';
  function buildPdf(pages){
    if(!Array.isArray(pages)||!pages.length||pages.length>200) throw new Error('PDF unterstützt 1–200 Seiten');
    const enc=new TextEncoder(), chunks=[], offsets=[0];let length=0;
    const add=v=>{const b=typeof v==='string'?enc.encode(v):v;chunks.push(b);length+=b.length;};
    const obj=(n,body)=>{offsets[n]=length;add(n+' 0 obj\n');for(const v of body) add(v);add('\nendobj\n');};
    add('%PDF-1.4\n');add(Uint8Array.from([37,226,227,207,211,10]));
    obj(1,['<< /Type /Catalog /Pages 2 0 R >>']);
    obj(2,['<< /Type /Pages /Count '+pages.length+' /Kids ['+pages.map((_,i)=>(3+3*i)+' 0 R').join(' ')+'] >>']);
    let size=0;
    pages.forEach(({width,height,jpeg},i)=>{
      if(!Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1||width>2400||height>2400||
        !(jpeg instanceof Uint8Array)||jpeg.length<4||jpeg[0]!==255||jpeg[1]!==216)
        throw new Error('Ungültiges PDF-Seitenbild');
      size+=jpeg.length;
      if(size>64*1024*1024) throw new Error('PDF-Export über 64 MB; bitte Seitenbereich reduzieren');
      const p=3+3*i, im=p+1, stream=p+2;
      const w=(width*.6).toFixed(2), h=(height*.6).toFixed(2);
      obj(p,['<< /Type /Page /Parent 2 0 R /MediaBox [0 0 '+w+' '+h+
        '] /Resources << /XObject << /Im0 '+im+' 0 R >> >> /Contents '+stream+' 0 R >>']);
      obj(im,['<< /Type /XObject /Subtype /Image /Width '+width+' /Height '+height+
        ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length '+jpeg.length+' >>\nstream\n',jpeg,'\nendstream']);
      const ops='q\n'+w+' 0 0 '+h+' 0 0 cm\n/Im0 Do\nQ\n';
      obj(stream,['<< /Length '+enc.encode(ops).length+' >>\nstream\n'+ops+'endstream']);
    });
    const xref=length,count=3+3*pages.length;
    add('xref\n0 '+count+'\n0000000000 65535 f \n');
    for(let i=1;i<count;i++) add(String(offsets[i]).padStart(10,'0')+' 00000 n \n');
    add('trailer\n<< /Size '+count+' /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF\n');
    const bytes=new Uint8Array(length);let pos=0;for(const c of chunks){bytes.set(c,pos);pos+=c.length;}
    return bytes;
  }
  return {buildPdf};
});
