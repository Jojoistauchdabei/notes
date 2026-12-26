'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

test('app shell declares UTF-8 before its inline frame policy within 1024 bytes', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'));
  const tag = Buffer.from('<meta charset="UTF-8">');
  const at = html.indexOf(tag);
  assert.ok(at >= 0 && at + tag.length <= 1024);
  assert.ok(at < html.indexOf(Buffer.from('<script>')));
});

test('only the exact packaged ArtCraft entry points are allowed in app shell', () => {
  const script = read('index.html').match(/<script>\s*\(\(\) => \{\s*const apps = \[[\s\S]*?<\/script>/)[0].slice(8,-9);
  let policy;
  vm.runInNewContext(script, {
    location: {protocol:'https:', origin:'https://example.test:8443'},
    document: {createElement: tag => (assert.equal(tag,'meta'), {}), head:{appendChild: el=>policy=el}}
  });
  assert.equal(policy.httpEquiv,'Content-Security-Policy');
  const sources = policy.content.split(' ').slice(1);
  assert.equal(sources.length, 18);
  for (const app of ['wordcraft','gridcraft','deckcraft','photocraft']) {
    assert.ok(sources.includes('https://example.test:8443/artcraft/'+app+'/index.html'));
  }
  for (const source of sources) assert.match(source, /^https:\/\/example\.test:8443\/artcraft\/[a-z-]+\/index\.html$/);
});

test('HTML documents open the native isolated editor, not an ArtCraft iframe', () => {
  const script = read('js/app.js').match(/function openOfficeDoc\(id\) \{[\s\S]*?\n\}/)[0];
  for (const kind of ['doc','sheet','slides','web']) {
    const calls = [];
    vm.runInNewContext(script + '\nopenOfficeDoc("book")', {
      state: {books:[{id:'book',office:{kind}}]}, window:{openArtCraft:book=>calls.push(['craft',book.id])},
      FederwerkOfficeWriter:{openBook:id=>calls.push(['writer',id])}, showLibrary:()=>assert.fail('wrong route')
    });
    assert.deepEqual(calls, [[kind==='web'?'writer':'craft','book']]);
  }
});
