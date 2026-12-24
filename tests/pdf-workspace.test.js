'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {buildPdf}=require('../js/pdf-workspace');
const {encodeContent,decodeContent}=require('../mcpserver/content');
test('PDF workspace exporter writes binary bytes and correct xref/stream offsets',()=>{
 const jpeg=Uint8Array.of(255,216,255,224,255,217);
 const pdf=Buffer.from(buildPdf([{width:1000,height:1414,jpeg},{width:800,height:600,jpeg}]));
 const latin=pdf.toString('latin1');
 assert.match(latin,/\/Count 2/);assert.match(latin,/\/Width 800 \/Height 600/);
 assert.equal(pdf.indexOf(Buffer.from(jpeg))>=0,true);
 const start=Number(/startxref\n(\d+)/.exec(latin)[1]);
 assert.equal(pdf.subarray(start,start+4).toString(),'xref');
 const entries=latin.slice(start).split('\n').slice(3,3+8);
 entries.forEach((entry,i)=>{
   const at=Number(entry.slice(0,10));assert.match(latin.slice(at,at+16),new RegExp('^'+(i+1)+' 0 obj'));
 });
});
test('bad images and page count do not produce a corrupt PDF',()=>{
 assert.throws(()=>buildPdf([]));
 assert.throws(()=>buildPdf([{width:1,height:1,jpeg:Uint8Array.of(0,1,2,3)}]));
});
test('MCP edits preserve PDF workspace marker as an ordinary annotated notebook',()=>{
 const payload=encodeContent({kind:'pdf',pages:[{texts:[],strokes:[]}]});
 assert.equal(decodeContent(payload).kind,'pdf');
});
