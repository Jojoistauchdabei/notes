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
  assert.doesNotMatch(html, /class="app-menu-body" role="menu"/);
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

const rgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
const lum = c => c.map(v => (v /= 255) <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4)
  .reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0);
const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + .05) / (y + .05); };
const mix = (a, b, share) => a.map((v, i) => v * share + b[i] * (1 - share));
// [hell, dunkel]: Token-Leser fuer css/themes/<datei>.css
const schemes = file => read('css/themes/' + file + '.css').split('[data-scheme="dark"] {').map(block =>
  name => rgb(block.match(new RegExp('--' + name + ': ?(#[0-9a-f]{6})'))[1]));

test('account button stays readable on hover in light and dark paper', () => {
  const epic = read('css/epic.css'), dark = read('css/dark.css');
  const hover = epic.match(/\[data-theme="papier"\] \.dash-user:hover \{([^}]*)\}/)[1];
  assert.match(hover, /background: var\(--fx-tint\)/);
  assert.match(hover, /color: var\(--fx-ink\)/);
  assert.match(epic, /\.dash-user:focus-visible \{ outline-color: var\(--fx-accent\); \}/);
  const tint = Number(epic.match(/--fx-tint: color-mix\(in srgb, var\(--fx-accent\) (\d+)%/)[1]) / 100;
  // dark.css setzt die Schrift dort mit hoeherem Gewicht auf sein eigenes --accent.
  assert.match(dark, /:is\(\.dash-user,[^{]*\{\s*color:var\(--accent\)/);
  const [light, night] = schemes('papier');
  const darkText = rgb(dark.match(/--accent: (#[0-9a-f]{6})/)[1]);
  for (const [token, text] of [[light, light('ink')], [night, darkText]]) {
    assert.ok(contrast(text, mix(token('accent'), token('app-bg'), tint)) >= 4.5);
    assert.ok(contrast(token('accent'), token('app-bg')) >= 3);
  }
});

// Farbe des Kontos aus den Regeln in css/epic.css, sonst aus dem Hover des Designs selbst.
test('account button stays readable on hover and focus in every other affected theme', () => {
  const css = read('css/epic.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [...css.matchAll(/([^{}]*\.dash-user[^{}]*)\{([^{}]*)\}/g)]
    .flatMap(([, selectors, body]) => selectors.trim().split(/,\s*(?=:root)/).map(selector => ({ selector, body })));
  const declared = (id, scheme, state, name) => rules
    .filter(({ selector }) => selector.includes(`"${id}"`) && selector.includes(':' + state) &&
      (!selector.includes('data-scheme') || selector.includes(`[data-scheme="${scheme}"]`)))
    .map(({ body }) => body.match(new RegExp('(?:^|[ ;])' + name + ': ([^;]+);'))?.[1]).filter(Boolean).at(-1);
  // Design, Schema, Zustand, Flaeche ohne eigene Regel
  const cases = [
    ...['01-crayon', '12-herbarium', '15-werkstattpapier'].map(id => [id, 'light', 'hover', 'accent']),
    ...['01-crayon', '04-neobrutalism', '07-blueprint', '12-herbarium', '13-feldlabor', '15-werkstattpapier'].map(id => [id, 'dark', 'hover', 'accent']),
    ...['02-terminal', '10-swiss'].map(id => [id, 'dark', 'hover', 'text']),
    ...['06-neonglass', '08-botanical', '11-feldnotiz', '14-werkbank'].flatMap(id => ['light', 'dark'].map(scheme => [id, scheme, 'hover'])),
    ['03-zen', 'light', 'focus-visible', 'bg'], ['14-werkbank', 'light', 'focus-visible', 'bg'], ['13-feldlabor', 'light', 'focus-visible']
  ];
  for (const [id, scheme, state, own] of cases) {
    const name = [id, scheme, state].join(' '), token = schemes(id)[scheme === 'light' ? 0 : 1];
    const surface = declared(id, scheme, state, 'background') || `var(--${own})`;
    const share = surface.match(/var\(--accent\) (\d+)%, #000/)?.[1];
    const area = share ? mix(token('accent'), [0, 0, 0], share / 100)
      : surface === 'var(--fx-tint)' ? mix(token('accent'), token('bg'), .11) : token(surface.match(/^var\(--([\w-]+)\)$/)[1]);
    const color = declared(id, scheme, state, 'color') || (scheme === 'light' && 'var(--accent-contrast)');
    assert.ok(color, name + ': dunkel braucht das Konto eine eigene Schriftfarbe');
    assert.ok(contrast(token(color.match(/^var\(--([\w-]+)\)$/)[1]), area) >= 4.5, name);
    // Ohne ID-Gewicht gewinnt in dark.css color:var(--accent).
    if (scheme === 'dark') assert.ok(rules.some(rule => rule.selector.includes(`"${id}"`) && rule.selector.includes('#viewLibrary')), name);
  }
  // Glas ist durchscheinend: Werte dafuer stammen aus der Messung im Browser, hier nur die Regeln.
  assert.equal(declared('16-liquidglass', 'light', 'hover', 'color'), 'var(--text)');
  assert.equal(declared('16-liquidglass', 'dark', 'hover', 'color'), 'var(--accent-contrast)');
  assert.equal(declared('16-liquidglass', 'dark', 'focus-visible', 'color'), 'var(--accent-contrast)');
});
