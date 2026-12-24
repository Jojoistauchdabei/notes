'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {kind,decodePsd} = require('../js/craft-notebook-import');
function psd(compression,data,w=2,h=1) {
 const b=Buffer.alloc(40);b.write('8BPS');b.writeUInt16BE(1,4);b.writeUInt16BE(3,12);b.writeUInt32BE(h,14);b.writeUInt32BE(w,18);b.writeUInt16BE(8,22);b.writeUInt16BE(3,24);b.writeUInt16BE(compression,38);
 return Buffer.concat([b,Buffer.from(data)]);
}
test('real PSD raw composite reconstructs RGB pixels, without layer parsing',()=>{
 const {rgba,width,height}=decodePsd(psd(0,[255,0,0,255,0,0]));
 assert.equal(width,2);assert.equal(height,1);
 assert.deepEqual([...rgba],[255,0,0,255,0,255,0,255]);
});
test('PackBits rows support literal and repeated bytes, reject forged lengths',()=>{
 const data=[0,3,0,3,0,2,1,255,0,1,0,255,255,0];
 assert.deepEqual([...decodePsd(psd(1,data)).rgba],[255,0,0,255,0,255,0,255]);
 const corrupt=data.slice();corrupt[1]=80;
 assert.throws(()=>decodePsd(psd(1,corrupt)),/abgeschnitten|ungültig/);
});
test('bad PSD dimensions and unsupported ZIP compression rejected',()=>{
 assert.throws(()=>decodePsd(psd(0,[],20000,20000)),/Abmessungen/);
 assert.throws(()=>decodePsd(psd(2,[])),/ZIP/);
 assert.throws(()=>decodePsd(psd(0,[1])),/abgeschnitten/);
 assert.equal(kind('document.PSD'),'psd');assert.equal(kind('document.svg'),'svg');
 assert.equal(kind('document.idml'),'idml');assert.equal(kind('document.html'),null);
});
