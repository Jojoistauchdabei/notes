'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
test('home has only header AI and initially hidden movable timer, no toolbox', () => {
  const html = read('index.html');
  assert.doesNotMatch(html,/<aside class="dashboard-tools"/);
  assert.doesNotMatch(html,/id="showTools"/);
  const timer = html.match(/<aside class="dashboard-timer"[^>]*hidden[\s\S]*?<\/aside>/)[0];
  for (const id of ['focusTime','focusToggle','focusReset']) {
    assert.match(timer,new RegExp('id="'+id+'"'));
    assert.equal(html.split('id="'+id+'"').length,2);
  }
  assert.match(html,/class="dash-ai" aria-label="KI-Chat öffnen"/);
  assert.match(read('css/dashboard.css'), /dashboard-timer \{position:fixed/);
  assert.match(read('js/app.js'), /panel\.hidden = !state\.running/);
});
test('editor uses one share disclosure for original actions and supports Escape', () => {
  const js = read('js/ink-editor.js');
  assert.match(js,/Teilen und Präsentieren/);
  assert.match(js,/get\('presentBtn'\)/);
  assert.match(js,/shareBody\.append\(action\)/);
  assert.match(js,/e\.key === 'Escape' && share\.open/);
  assert.match(js,/shareToggle\.focus\(\)/);
  assert.match(read('js/app.js'), /e\.key === 'Escape' && menu\.open/);
  assert.doesNotMatch(read('index.html'), /class="app-menu-body" role="menu"/);
});

test('empty library offers creation, filtered views offer recovery in place', () => {
  const js = read('js/app.js');
  const source = js.slice(js.indexOf('function clearLibraryQuery()'), js.indexOf('function renderLibrary()'));
  const input = {value:'Mathe', focus() { this.focused = true; }};
  let renders = 0;
  const ui = { $: id => id === 'librarySearch' && input, renderLibrary: () => renders++,
    clearTimeout, librarySearchTimer: 0 };
  require('node:vm').runInNewContext(source, ui);
  const empty = ui.libraryEmptyState(false, false, false);
  assert.match(empty, /createNotebook\(\)/);
  assert.match(empty, /libraryImport/);
  assert.match(ui.libraryEmptyState(false, false, true), /Dieser Ordner ist leer/);
  assert.match(ui.libraryEmptyState(false, true, true), /toggleConflictsOnly/);
  const search = ui.libraryEmptyState(true, true, true);
  assert.doesNotMatch(search, /createNotebook|libraryImport/);
  assert.match(search, /clearLibraryQuery/);
  ui.clearLibraryQuery();
  assert.equal(input.value, '');
  assert.equal(input.focused, true);
  assert.equal(renders, 1);
});

test('actual app timer binding restores home state, maintains one interval and refreshes controls', () => {
  const vm = require('node:vm');
  const source = read('js/app.js').slice(read('js/app.js').indexOf('(function bindFocusTimer()'));
  const api = require('../js/focus-timer.js');
  const map = new Map(), storage = {
    getItem:key=>map.get(key) ?? null,
    setItem:(key,value)=>map.set(key,value),
    removeItem:key=>map.delete(key)
  };
  let now=1000;
  let active=true;
  const controller = new AbortController();
  const scope={prefix:'account-a',active:()=>active,signal:controller.signal};
  const timer = api.create(()=>now,{storage,scope:scope.prefix});
  timer.configure('countdown',180);
  timer.toggle();
  now+=2000;
  function boot(hash='') {
    const listeners = {};
    const documentListeners = {};
    const events=[];
    const periods=new Map();
    let next=0;
    function element() {
      const attributes=new Map();
      return {style:{},hidden:false,textContent:'',value:'',
        setAttribute:(key,value)=>attributes.set(key,value),
        getAttribute:key=>attributes.get(key),
        addEventListener(){},focus(){},contains:()=>false};
    }
    const handle=element(), panel=element(), toggle=element(), reset=element(), clock=element();
    const library=element(), search=element(), dialog=element(), form=element();
    const cancel=element(), group=element(), message=element();
    panel.querySelector=()=>handle;
    clock.closest=()=>element();
    form.elements={mode:element(),minutes:element(),seconds:element()};
    dialog.querySelector=which=>({'form':form,'.focus-duration':group,'[role=status]':message,'[data-cancel]':cancel}[which]);
    dialog.showModal=()=>{dialog.open=true;};
    dialog.close=()=>{dialog.open=false;};
    const window={FederwerkScope:scope,addEventListener:(key,handler)=>listeners[key]=handler};
    const document={querySelector:()=>panel,activeElement:null,createElement:()=>dialog,
      body:{append(){}},addEventListener:(key,handler)=>documentListeners[key]=handler,
      getElementById:()=>library,dispatchEvent:event=>events.push(event.detail)};
    const $=id=>({focusTime:clock,focusToggle:toggle,focusReset:reset,librarySearch:search}[id]);
    const env={window,document,$,location:{hash},sessionStorage:storage,FederwerkFocusTimer:api,
      Date:{now:()=>now},CustomEvent:class {constructor(name,opts){this.detail=opts.detail;}},
      setInterval(fn){const id=++next;periods.set(id,fn);return id;},
      clearInterval:id=>periods.delete(id)};
    vm.runInNewContext(source,env);
    return {window,document,panel,toggle,reset,clock,form,events,periods,listeners,documentListeners};
  }
  const ownerRecord=map.get('fw-focus-timer-v1');
  const guest=boot('#guest=' + 'A'.repeat(43));
  assert.equal(guest.panel.hidden,true);
  assert.equal(guest.clock.textContent,'25:00');
  guest.toggle.onclick();
  assert.equal(map.get('fw-focus-timer-v1'),ownerRecord,'guest link must not restore or mutate the account timer');
  guest.reset.onclick();
  const first=boot();
  assert.equal(first.panel.hidden,false);
  assert.equal(first.clock.textContent,'02:58');
  assert.equal(first.toggle.getAttribute('aria-label'),'Timer pausieren');
  assert.equal(first.periods.size,1);
  first.listeners.pageshow();
  first.documentListeners.visibilitychange();
  assert.equal(first.periods.size,1,'restore and visibility must not create duplicate update loops');
  first.toggle.onclick();
  assert.equal(first.panel.hidden,true);
  assert.equal(first.periods.size,0);
  now+=10000;
  const second=boot();
  assert.equal(second.clock.textContent,'02:58');
  assert.equal(second.panel.hidden,true);
  assert.equal(second.periods.size,0);
  second.window.openFocusTimerSettings();
  assert.equal(second.form.elements.minutes.value,3);
  assert.equal(second.form.elements.seconds.value,0);
  second.toggle.onclick();
  assert.equal(second.periods.size,1);
  active=false;
  controller.abort();
  assert.equal(second.panel.hidden,true);
  assert.equal(second.periods.size,0);
  assert.equal(first.panel.hidden,true);
});

test('ink timer mirrors initial state before relying on update events', () => {
  const source=read('js/ink-editor.js');
  assert.match(source,/nav\.append\(mobileTimer\);[\s\S]*function syncTimer\(\)[\s\S]*addEventListener\('federwerk:timer-update',syncTimer\);[\s\S]*syncTimer\(\);/);
});
