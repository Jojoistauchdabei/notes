'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const Doc=require('../js/office-doc');
const Sync=require('../js/appwrite-sync');
const Web=require('../js/web-editor');
test('web office book roundtrips sync envelope and hashes distinguish source',()=>{
  const b=Doc.create('web','Quiz');
  const hash=JSON.stringify(Sync.hashableBook(b));
  const html='<script>window.score=1</script><button>Quiz</button>';
  assert.ok(Web.change(b,html));
  assert.equal(b.office.revision,2);
  assert.notEqual(JSON.stringify(Sync.hashableBook(b)),hash);
  const remote=Sync.parseEnvelope(JSON.stringify(Sync.bookEnvelope(b)));
  assert.equal(remote.office.source,html);
  assert.equal(remote.office.previous.includes('Meine Webseite'),true);
  assert.equal(remote.office.revision,2);
  const clone=Sync.applyEnvelopeToBook({id:b.id,pages:[]},remote);
  assert.equal(Doc.isOfficeBook(clone),true);
  assert.equal(clone.office.kind,'web');
  assert.match(Doc.stats(clone).unit,/Revision 2/);
});
test('editing group keeps original checkpoint; oversized input leaves data intact',()=>{
  const b=Doc.create('web');
  const original=b.office.source;
  Web.change(b,'<p>A</p>');
  Web.change(b,'<p>AB</p>',false);
  assert.equal(b.office.previous,original);
  assert.throws(()=>Web.change(b,'ä'.repeat(Web.MAX_DOCUMENT_BYTES/2+1)),/maximal/);
  assert.equal(b.office.source,'<p>AB</p>');
  assert.equal(Web.change(b,b.office.source),false);
  Web.change(b,b.office.previous,true);
  assert.equal(b.office.source,original);
  assert.equal(b.office.previous,'<p>AB</p>');
});

function openWebEditor(book,t){
  const element=tag=>{
    const e={tag,children:[],listeners:{},classList:{contains:()=>true},isConnected:true,selectionStart:0,selectionEnd:0,
      setAttribute(){},focus(){},remove(){this.isConnected=false;},setSelectionRange(a,b){this.selectionStart=a;this.selectionEnd=b;},
      append(...c){this.children.push(...c);},replaceChildren(...c){this.children=c;},
      addEventListener(type,fn){this.listeners[type]=fn;}};
    return e;
  };
  const nodes={},state={books:[book]},recorded=[];
  const find=(node,test)=>test(node)?node:(node.children||[]).map(c=>find(c,test)).find(Boolean);
  const area=()=>find(nodes.officeBlocks,n=>n.tag==='textarea');
  const globals={state,persistNow(){},persistSoon(){},
    document:{getElementById:id=>nodes[id]||=element(id),createElement:element},
    window:{FederwerkOfficeDoc:Doc,FederwerkSync:{makeConflictTitle:Sync.makeConflictTitle,recordConflictCopies:l=>recorded.push(...l)},
      FederwerkOfficeWriter:{openBook:id=>Web.open(state.books.find(b=>b.id===id))}}};
  const before=Object.keys(globals).map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)]);
  Object.assign(globalThis,globals);
  t.after(()=>{Web.close();for(const [k,d] of before){if(d)Object.defineProperty(globalThis,k,d);else delete globalThis[k];}});
  Web.open(book);
  return {state,recorded,area,status:()=>nodes.officeStatus.textContent,
    type(text){const a=area();a.value=text;a.selectionStart=a.selectionEnd=text.length;a.listeners.input();}};
}
test('typing after a sync pull keeps the pulled version and stores the typed text as conflict copy',t=>{
  const book=Doc.create('web','Quiz');
  const editor=openWebEditor(book,t);
  editor.type('<p>A</p>');
  assert.equal(book.office.source,'<p>A</p>');
  assert.equal(editor.state.books.length,1);
  Sync.applyEnvelopeToBook(book,{office:{...book.office,source:'<p>anderes Gerät</p>'}});
  editor.type('<p>AB</p>');
  assert.equal(book.office.source,'<p>anderes Gerät</p>');
  assert.equal(editor.state.books.length,2);
  const copy=editor.state.books.find(b=>b!==book);
  assert.equal(copy.office.source,'<p>AB</p>');
  assert.ok(Sync.isConflictTitle(copy.title));
  assert.equal(editor.recorded[0].sourceId,book.id);
  assert.match(editor.status(),/Konflikt-Kopie/);
  assert.equal(editor.area().value,'<p>AB</p>');
  assert.equal(editor.area().selectionStart,9);
  editor.type('<p>ABC</p>');
  assert.equal(copy.office.source,'<p>ABC</p>');
  assert.equal(book.office.source,'<p>anderes Gerät</p>');
  assert.equal(editor.state.books.length,2);
});
test('a pulled document reaches the open editor before later sync errors',async t=>{
  const crypto=require('node:crypto');
  const book=Doc.create('web','Quiz'), other=Doc.create('web','Andere');
  const storage=new Map(), rows=new Map(), opened=[];
  let broken=false, openedBeforeError=null;
  const state={books:[book,other],folders:[],openOfficeId:book.id};
  const globals={
    localStorage:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v)},
    document:{getElementById:()=>({classList:{contains:()=>true}})},
    window:{state,location:{origin:'https://test.invalid'},federwerkReady:Promise.resolve(),persistNow(){},renderAll(){},
      FederwerkOfficeWriter:{openBook:id=>opened.push([id,book.office.source]),closeOffice:()=>assert.fail('closed')},
      FederwerkFiles:{loadConfig:()=>({base:'https://test.invalid'}),session:async()=>({id:'owner'}),
        sha256Hex:async b=>crypto.createHash('sha256').update(b).digest('hex')},
      FederwerkApi:{listDocs:async()=>[...rows.values()].map(r=>({...r})),listFolders:async()=>[],
        putDoc:async d=>{if(broken){openedBeforeError=opened.length;throw new Error('offline');}rows.set(d.id,{...d});return {...d};}}}};
  const before=Object.keys(globals).map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)]);
  for(const [k,value] of Object.entries(globals)) Object.defineProperty(globalThis,k,{configurable:true,writable:true,value});
  t.after(()=>{for(const [k,d] of before){if(d)Object.defineProperty(globalThis,k,d);else delete globalThis[k];}});
  assert.deepEqual((await Sync.syncNow()).errors,[]);
  assert.deepEqual(opened,[]);
  const row=rows.get(book.cloudRowId), env=JSON.parse(row.content);
  env.office.source='<p>anderes Gerät</p>';
  rows.set(row.id,{...row,content:JSON.stringify(env),updatedAt:Number(new Date(row.updatedAt))+60000});
  Web.change(other,'<p>lokal</p>');
  broken=true;
  const summary=await Sync.syncNow();
  assert.equal(summary.errors.length,1);
  assert.deepEqual(opened,[[book.id,'<p>anderes Gerät</p>']]);
  assert.equal(openedBeforeError,1);
});
