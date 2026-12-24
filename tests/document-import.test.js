const {test} = require('node:test');
const assert = require('node:assert/strict');
const I = require('../js/pages-import.js');
const bytes = s => new TextEncoder().encode(s);
test('classifies document filenames, MIME fallback, and known archive roots', () => {
  for (const ext of ['goodnotes','zip','docx','xlsx','pptx','pdf','html','txt','csv','md']) assert.equal(I.documentKind('a.'+ext.toUpperCase()),ext);
  assert.equal(I.documentKind('a.svg'),null);
  assert.equal(I.documentKind('a.exe'),null);
  assert.equal(I.documentKind('x','image/jpeg'),'image');
  assert.equal(I.archiveKind({'index.notes.pb':bytes('x')}),'goodnotes');
  assert.equal(I.archiveKind({'notes/readme.txt':bytes('x')}),'zip');
});
test('extracts Word paragraphs and escapes text/filename on new page', () => {
  const members={'word/document.xml':bytes('<w:document><w:p><w:r><w:t>Hallo &amp; Welt</w:t></w:r></w:p><w:p><w:r><w:t>&lt;img src=x onerror=alert(1)&gt;</w:t></w:r></w:p></w:document>')};
  const sections=I.officeSections('docx',members);
  assert.equal(sections[0].text,'Hallo & Welt\n<img src=x onerror=alert(1)>');
  const pages=I.documentTextPages(sections,'<script>.docx');
  assert.equal(pages.length,1);
  assert.match(pages[0].texts[0].html,/Hallo &amp; Welt/);
  assert.doesNotMatch(pages[0].texts[0].html,/<(?:img|script)\b/);
  assert.equal(pages[0].strokes.length,0);
});
test('spreadsheets resolve cached/shared/inline values without evaluating formulas', () => {
  const members={'xl/workbook.xml':bytes('<workbook/>'),'xl/sharedStrings.xml':bytes('<sst><si><t>Apfel</t></si></sst>'),'xl/worksheets/sheet1.xml':bytes('<worksheet><row><c r="A1" t="s"><v>0</v></c><c r="B1"><f>WEBSERVICE("http://x")</f><v>42</v></c><c r="C1" t="inlineStr"><is><t>Birne</t></is></c></row></worksheet>')};
  assert.equal(I.officeSections('xlsx',members)[0].text,'A1: Apfel | B1: 42 | C1: Birne');
});
test('slides ordered numerically and safe HTML strips active content', () => {
  const members={'ppt/presentation.xml':bytes('<x/>'),'ppt/slides/slide10.xml':bytes('<a:p><a:r><a:t>Zehn</a:t></a:r></a:p>'),'ppt/slides/slide2.xml':bytes('<a:p><a:r><a:t>Zwei</a:t></a:r></a:p>')};
  assert.deepEqual(I.officeSections('pptx',members).map(s=>s.text),['Zwei','Zehn']);
  const t=I.htmlToText('<h1>Hi</h1><script>alert(1)</script><style>body{}</style><img src="https://example.invalid/x"><p>Text &amp; More</p>');
  assert.match(t,/Text & More/); assert.doesNotMatch(t,/alert|body|example/);
});
test('rejects empty or invalid Office documents, external declarations, and oversized text', () => {
  assert.throws(()=>I.officeSections('docx',{}),/kein gültiges/);
  assert.throws(()=>I.officeSections('docx',{'word/document.xml':bytes('<!DOCTYPE a><w:p/>')}),/XML-Entitäten/);
  assert.throws(()=>I.documentTextPages([{title:'x',text:''}],'empty'),/Kein importierbarer/);
  assert.throws(()=>I.documentTextPages([{title:'x',text:'a'.repeat(1000001)}],'large'),/zu viel Text/);
  const pages=I.documentTextPages([{title:'x',text:'hello\n'.repeat(70)}],'many');
  assert.equal(pages.length,3);
  assert.equal(new Set(pages.map(p=>p.id)).size,3);
});
