'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { preview, source, MAX_HTML_BYTES } = require('../js/web-document');
test('untrusted lesson HTML is isolated with scripts but not host privileges', () => {
  const attrs = new Map(), frame = {setAttribute:(k,v)=>attrs.set(k,v)};
  const document = { createElement: tag => { assert.equal(tag,'iframe'); return frame; } };
  const input = '<!doctype html><h1>Quiz</h1><script>window.score = 1</script>';
  assert.equal(preview(document,input,'<b>Quiz</b>'),frame);
  assert.equal(attrs.get('sandbox'),'allow-scripts');
  assert.equal(attrs.get('referrerpolicy'),'no-referrer');
  assert.equal(attrs.get('title'),'<b>Quiz</b>');
  assert.match(frame.srcdoc, /<iframe sandbox="allow-scripts"/);
  assert.ok(frame.srcdoc.includes('&lt;h1&gt;Quiz&lt;/h1&gt;'));
  assert.ok(!frame.srcdoc.includes(input));
  assert.ok(frame.srcdoc.indexOf('Content-Security-Policy') < frame.srcdoc.indexOf('<iframe'));
  assert.match(frame.srcdoc,/connect-src 'none'/);
  assert.match(frame.srcdoc,/form-action 'none'/);
  assert.match(frame.srcdoc,/base-uri 'none'/);
  assert.match(frame.srcdoc,/default-src 'none'/);
});
test('bounds preview size by actual UTF-8 bytes', () => {
  assert.throws(()=>source({}),/ungültig/);
  assert.throws(()=>source('ä'.repeat(MAX_HTML_BYTES / 2 + 1)),/zu groß/);
  assert.ok(source('a'.repeat(MAX_HTML_BYTES)).endsWith('a'));
});
