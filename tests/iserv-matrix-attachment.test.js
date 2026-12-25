'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {encryptAttachment,decryptAttachment}=require('matrix-encrypt-attachment');
const browserCrypto=require('matrix-encrypt-attachment/lib/webcrypto.js');

test('Matrix v2 attachment round-trips bytes and rejects modified ciphertext',async()=>{
  const previousWindow=globalThis.window;globalThis.window=globalThis;
  try{
    const plain=Buffer.from('Federwerk IServ page attachment');
    const input=plain.buffer.slice(plain.byteOffset,plain.byteOffset+plain.byteLength);
    for(const crypto of [{encryptAttachment,decryptAttachment},browserCrypto]){
      const encrypted=await crypto.encryptAttachment(input);
      assert.equal(encrypted.info.v,'v2');
      assert.equal(encrypted.info.key.alg,'A256CTR');
      assert.ok(encrypted.info.hashes.sha256);
      const decrypted=await crypto.decryptAttachment(encrypted.data,encrypted.info);
      assert.deepEqual(Buffer.from(decrypted),plain);
      const corrupted=Buffer.from(encrypted.data);corrupted[0]^=1;
      const corruptedBuffer=corrupted.buffer.slice(corrupted.byteOffset,corrupted.byteOffset+corrupted.byteLength);
      await assert.rejects(()=>crypto.decryptAttachment(corruptedBuffer,encrypted.info),/sha256|digest/i);
    }
  }finally{if(previousWindow===undefined)delete globalThis.window;else globalThis.window=previousWindow}
});
