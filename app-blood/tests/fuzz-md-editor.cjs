/* md-editor: zufaellige Tasten, Werkzeuge, Einfuegen, Ansichtswechsel und Export gegen das Original. */
const fs = require('fs'), path = require('path'), vm = require('vm');
const js = path.join(__dirname, '../.repo/js/'), B = require('../host/bridge.js'), Dom = require('../host/dom.js');
const { document: base } = require('./fake-dom.cjs'); require('./fake-page.cjs');
let rnd = +process.argv[2] || 9; const r = (n) => (rnd = (rnd * 48271) % 2147483647) % n, pick = (a) => a[r(a.length)];
let bad = 0, n = 0;
const callText = B.callText, opened = [];
B.callText = (op, x) => { const y = callText(op, x); if (op === 500) opened.push(y); return y; };
const same = (what, a, b, input) => { n++; if (a === b) return; if (bad++ < 6) { const x = a.split('\n'), y = b.split('\n'), at = x.findIndex((v, i) => v !== y[i]); console.log(what, JSON.stringify(input).slice(0, 500), '\n  JS   ', x.slice(Math.max(0, at - 2), at + 3), '\n  Blood', y.slice(Math.max(0, at - 2), at + 3)); } };

async function run(file, plan) {
  const trace = [], docs = {}, nodes = {}, timers = [], win = {};
  const node = (id) => {
    const real = id === 'mdDocList' || id === 'mdOutline' ? base.createElement(id === 'mdDocList' ? 'ul' : 'nav') : null;
    const e = real || { classList: { add() {}, remove() {}, toggle(c, on) { trace.push(id + '.' + c + ' ' + on); } }, setAttribute(k, v) { trace.push(id + ' ' + k + '=' + v); }, focus() {}, children: [], textContent: '' };
    const html = { v: '' };
    if (!real) Object.defineProperty(e, 'innerHTML', { get: () => html.v, set(v) { html.v = v; if (id !== 'mdLive') trace.push(id + ' = ' + v); } });
    else Object.defineProperty(e, 'innerHTML', { set(v) { trace.push(id + ' = ' + v); } });
    if (id === 'mdLive') Object.assign(e, { contains: () => plan.selected, querySelectorAll: () => [] });
    if (id === 'mdPreview') e.querySelectorAll = () => [];
    e.on = {}; const add = e.addEventListener?.bind(e); e.addEventListener = (t, f) => { e.on[t] = f; add?.(t, f); };
    return e;
  };
  const el = (id) => (nodes[id] ||= node(id));
  const range = { startContainer: {}, startOffset: 0, toString: () => 'Auswahl', deleteContents() {}, insertNode: (x) => trace.push('knoten ' + x.tag + ' ' + x.textContent) };
  const listeners = {};
  const document = { readyState: 'complete', body: Object.assign(node('body'), { appendChild: (a) => trace.push('export ' + a.download) }), getElementById: el, addEventListener: (t, f) => { listeners[t] = f; }, execCommand: (...a) => { trace.push('exec ' + a.join(' ')); return true; }, createRange: () => { throw new Error('kein Range'); }, createElement: (t) => ({ tag: t, click() {}, remove() {}, setAttribute() {} }) };
  const store = { list: async () => plan.docs.map((d) => ({ ...d })), put: async (d) => { trace.push('put ' + JSON.stringify([d.id, d.title, d.source])); if (plan.full) throw new Error('voll'); }, create: async (title, source) => { trace.push('neu ' + title); return { id: 'neu', title, source, updatedAt: 1 }; }, currentId: () => plan.docs[0].id, setCurrentId() {}, remove: async () => {} };
  const window = { addEventListener: (t, f) => { win[t] = f; }, getSelection: () => (plan.selected ? { rangeCount: 1, getRangeAt: () => range, removeAllRanges() {}, addRange() {} } : null), FederwerkMarkdownStore: store,
    FederwerkMarkdown: { ready: async () => {}, render: (s, o) => '<r ' + o.editable + '>' + s, serialize: () => plan.typed.shift() || 'x', outline: (s) => (s.match(/#+ \w*/g) || []).map((h, i) => ({ id: 'h' + i, level: h.indexOf(' '), text: h.replace(/#+ /, '') })), stats: (s) => ({ words: 1, chars: s.length, minutes: 1 }), titleFromSource: () => '' },
    FederwerkDialog: { confirm: async () => true, prompt: async (...a) => { trace.push('frage ' + a[0]); return plan.answer; } } };
  vm.runInNewContext(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''), { window, document, FederBlood: B, FederDom: Dom, location: { hash: '' }, history: { replaceState() {} }, setTimeout: (f) => timers.push(f), clearTimeout() {}, requestAnimationFrame() {}, Blob: function () {}, URL: { createObjectURL: () => 'u', revokeObjectURL() {} }, Date: Object.assign(function (x) { return new Date(x); }, { now: () => 1.8e12 }) });
  const tick = async () => { for (let i = 0; i < 5; i++) await new Promise((f) => setImmediate(f)); };
  await tick();
  // Listen als Text festhalten: im Original aus innerHTML, in Blood aus dem DOM.
  const plain = (h) => h.replace(/<[^>]*>/g, '|').replace(/\|+/g, '|').replace(/&quot;/g, '"').replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&amp;/g, '&');
  const shot = () => { for (const id of ['mdDocList', 'mdOutline']) if (nodes[id]?.childNodes?.length) trace.push('B' + id + ' ' + plain(nodes[id].html())); };
  shot();
  for (const [what, a, b] of plan.script) {
    trace.push('* ' + what);
    if (what === 'key') listeners.keydown({ key: a, ctrlKey: b, preventDefault: () => trace.push('verhindert') });
    else if (what === 'tool') el('mdToolbar').on.click({ target: { closest: () => ({ getAttribute: () => a }) }, preventDefault() {} });
    else if (what === 'paste') el('mdLive').on.paste({ preventDefault() {}, clipboardData: { getData: () => a } });
    else if (what === 'mode') el('mdMode' + a).on.click();
    else if (what === 'source') { el('mdSource').value = a; el('mdSource').on.input(); }
    else if (what === 'title') { el('mdTitle').value = a; el('mdTitle').on.input(); }
    else if (what === 'filter') { el('mdFilter').value = a; el('mdFilter').on.input(); }
    else if (what === 'export') el('mdExportBtn').on.click();
    else if (what === 'import') { el('mdImportFile').files = [{ name: a, text: async () => 'T' }]; el('mdImportFile').on.change(); }
    else if (what === 'unload') win.beforeunload({ preventDefault: () => trace.push('warnt') });
    else if (what === 'timer') timers.splice(0).forEach((f) => f());
    else if (what === 'check') { const s = { half: a, on: b }; const li = { querySelector: () => (s.half ? { parentNode: { removeChild() { s.half = false; } } } : null) }; el('mdLive').on.change({ target: { type: 'checkbox', closest: () => li, hasAttribute: () => s.on, setAttribute: () => { s.on = true; }, removeAttribute: () => { s.on = false; }, parentNode: { insertBefore() { s.half = true; } } } }); trace.push('kasten ' + s.half + s.on); }
    await tick();
    shot();
  }
  // Nur der letzte Listenstand je Schritt zaehlt.
  const out = []; let last = {};
  const flush = () => { for (const k in last) out.push(k + ' ' + last[k]); };
  for (const t of trace) { const m = /^(?:B(mdDocList|mdOutline) |(mdDocList|mdOutline) = )([\s\S]*)$/.exec(t); if (m) last[m[1] || m[2]] = m[2] ? plain(m[3]) : m[3]; else { if (t[0] === '*') flush(); out.push(t); } }
  flush();
  return out.join('\n');
}
const bits = ['\n', '\n', ' ', '\t', '#', '##', '######', '-', '*', '+', '**', '[', '[[', 'a', 'ä', '<b>', '\r', '\u2028', '\u00a0', '😀'];
const text = () => { let s = ''; for (let k = r(7); k >= 0; k--) s += pick(bits); return s; };
(async () => {
  for (let i = 0; i < 1500; i++) {
    const now = 1.8e12, doc = (id) => ({ id, title: pick(['A', '', '<x>&"', 'Ä/ö:?*1', '😀 b', 'x'.repeat(70)]), source: pick(['', '# T\n## U', 'text']), updatedAt: pick([0, now, now - 44400, now - 44600, now - 89500, now - 90500, now - 151000, now - 3599400, now - 3599600, now - 7.3e6, now - 9e6, now - 8.6e7, now - 9e7, now + 9e9]) });
    const plan = () => ({ docs: ['a', 'b', 'c'].slice(0, 1 + k).map((id, j) => ds[j]), full: full, selected: sel, answer: ans, typed: [...typed], script });
    const k = r(3), ds = ['a', 'b', 'c'].map(doc), full = r(6) === 0, sel = r(4) > 0, ans = pick([null, '', 'ziel"<', 'https://x']), typed = Array.from({ length: 4 }, text);
    const script = Array.from({ length: 6 + r(12) }, () => pick([['key', pick(['Escape', 'Tab', 's', 'S', 'e', 'b', 'B', 'i', 'k', '1', '3', '4', 'x', undefined]), r(4) > 0], ['tool', pick(['bold', 'italic', 'strike', 'code', 'highlight', 'h1', 'h3', 'quote', 'ul', 'ol', 'task', 'table', 'hr', 'link', 'wikilink', 'rerender', 'x'])], ['paste', text()], ['paste', text()], ['mode', pick(['Live', 'Source', 'Preview'])], ['source', text()], ['title', text()], ['filter', pick(['', 'a', 'Ä', 'text', 'zzz'])], ['export'], ['import', pick(['x.md', 'a/b.MARKDOWN', '.txt', 'ä?*.mdx', 'n.md.md', ''])], ['unload'], ['timer'], ['check', r(2) > 0, r(2) > 0]]));
    same('Seite', await run(js + 'md-editor.js', plan()), await run(path.join(__dirname, '../host/md-editor.js'), plan()), [ds, script]);
    opened.splice(0).forEach((h) => callText(502, h));
  }
  console.log(bad ? 'ABWEICHUNGEN ' + bad : 'identisch: ' + n + ' Ablaeufe');
  process.exit(bad ? 1 : 0);
})();
