'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../js/ink-editor.js'),'utf8');
const css = fs.readFileSync(path.join(__dirname, '../css/ink-editor.css'),'utf8');
// Evaluate the actual panel controller in a DOM-free environment: init exits
// when there is no editor view. Exercise state and focus, not isolated regexes.
class NoopObserver {observe(){} disconnect(){}}
const context = vm.createContext({
  document:{getElementById:()=>null,querySelectorAll:()=>[],querySelector:()=>null},
  window:{visualViewport:null,addEventListener(){}},
  ResizeObserver:NoopObserver,MutationObserver:NoopObserver,
  innerWidth:1024,innerHeight:768
});
vm.runInContext(source,context);
const create = context.createInkPanelController;
function fakeTrigger() {
  return {isConnected:true, focusCount:0, state:null,
    setAttribute(key,value) { assert.equal(key,'aria-expanded'); this.state=value; },
    focus() {this.focusCount++;}};
}
function fakePanel() {
  const first = fakeTrigger();
  return {hidden:false,first,querySelector:()=>first,contains:(element)=>element===first};
}
test('tool and document disclosures are mutually exclusive with synchronized trigger state', () => {
  const options = fakePanel(), docs = fakePanel();
  const toolbar = fakeTrigger(), palette = fakeTrigger(), color = fakeTrigger(), config = fakeTrigger();
  const controller = create([[options,[toolbar,palette,color]],[docs,[config]]]);
  assert.ok(options.hidden && docs.hidden);
  controller.toggle(options,palette);
  assert.equal(options.hidden,false);
  assert.ok([toolbar,palette,color].every(t=>t.state==='true'));
  controller.toggle(docs,config);
  assert.equal(options.hidden,true);
  assert.equal(docs.hidden,false);
  assert.ok([toolbar,palette,color].every(t=>t.state==='false'));
  assert.equal(config.state,'true');
  controller.toggle(options,toolbar);
  assert.ok(!options.hidden && docs.hidden);
  assert.equal(config.state,'false');
  controller.close();
  assert.ok(options.hidden && docs.hidden);
});
test('keyboard opens focus first control and closing returns focus to original trigger', () => {
  const options = fakePanel(), toolbar = fakeTrigger(), palette = fakeTrigger();
  const controller = create([[options,[toolbar,palette]]]);
  controller.toggle(options,palette,true);
  assert.equal(options.first.focusCount,1);
  assert.ok(controller.contains(options.first));
  assert.equal(controller.close(true),true);
  assert.equal(palette.focusCount,1);
  assert.equal(toolbar.focusCount,0);
  assert.equal(controller.close(true),false);
  controller.toggle(options,toolbar,true);
  controller.close(false);
  assert.equal(toolbar.focusCount,0,'outside click must not steal focus');
});
test('narrow editor offers same timer via an accessible control and fits compact header', () => {
  assert.match(source,/mobileTimer\.setAttribute\('aria-controls',timer\.id\)/);
  assert.match(source,/side\.classList\.add\('timer-open'\)/);
  assert.match(source,/closeMobileTimer\(true\)/);
  assert.match(css,/\.ink-side\.timer-open\s*\{display:flex/);
  assert.match(css,/\.ink-nav \.ink-mobile-timer\s*\{display:none/);
  assert.match(css,/\.app-header \.ink-tab input\s*\{width:0;min-width:0;flex:1 1 0/);
});
