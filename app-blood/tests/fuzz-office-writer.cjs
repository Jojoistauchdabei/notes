/* Office-Writer ohne Seite: Absaetze zuruecklesen, Tasten, IServ-Links, E-Mail-Text, Beschriftungen
 * gegen das Original. Bedienung: tests/ui-office-writer.cjs. */
const K = require('./fuzzkit.cjs'), B = require('../host/bridge.js'), fs = require('fs'), path = require('path');
const [js, blood] = K.pair('office-writer'), src = fs.readFileSync(path.join(__dirname, '../.repo/js/office-writer.js'), 'utf8');
const call = (f, a) => B.callText(804, JSON.stringify({ f, ...a }));
/* Funktion des Originals samt Umgebung aus Attrappen. */
const lift = (name, env) => { const at = src.search(new RegExp('(async )?function ' + name + '\\(')), end = src.indexOf('\n  }\n', at); if (at < 0 || end < 0) throw new Error('Original geaendert: ' + name); return new Function(...Object.keys(env), 'return ' + src.slice(at, end + 4))(...Object.values(env)); };
K.check('Tabellen', [js.BLOCK_TYPES, js.INLINE], [blood.BLOCK_TYPES, blood.INLINE]);
const bits = ['a', 'ä', '😀', '<', '>', '&', '"', ' ', '\u00a0', '\n', '<b>', '&amp;', 'x'.repeat(60), "'", '\t'];
const text = (n) => Array.from({ length: K.r(n) }, () => K.pick(bits)).join('');
let inserted, act;
const el = () => ({ focus() {} }), doc = () => ({ office: { kind: 'doc', blocks: mails } });
let mails = [];
const link = lift('insertIservLink', { currentView: doc, el, restoreSelection() {}, blockOf: () => ({}), window: { getSelection: () => ({}) }, document: { execCommand: (c, u, h) => { inserted = h; } }, readBack() {}, scheduleSave() {} });
let block = null;
const key = lift('onKeydown', { currentView: doc, el, window: { getSelection: () => ({ anchorNode: {} }) }, blockOf: () => block, flushSave: () => { act = 'save'; }, execInline: (b, c) => { act = c; }, setTimeout: () => { act = 'enter'; }, focusEnd() {}, scheduleSave() {} });
let sent;
const mail = lift('emailShareOffice', { currentView: doc, el, readBack() {}, exportDatei() {}, mailto: (s, b) => { sent = b; }, document: { createElement: () => ({ set innerHTML(v) { this.textContent = v; } }) } });
const TYPES = ['p', 'h1', 'h2', 'h3', 'h4', 'quote', 'code', 'hr', 'ul', undefined, ''];
(async () => {
  for (let i = 0; i < 15000; i++) {
    const nodes = Array.from({ length: K.r(7) }, () => { const id = K.pick(['b1', 'b:2', 'ä"', undefined, '']), type = K.pick(TYPES), rows = Array.from({ length: K.r(3) ? 0 : K.r(4) }, () => ({ tagName: K.pick(['DIV', 'DIV', 'B', 'UL']), innerHTML: text(4) })); return { innerHTML: text(5), dataset: K.r(12) ? { blockId: id, blockType: type } : undefined, children: rows }; });
    // Die Ersatz-ID eines leeren Dokuments enthaelt Uhr und Zaehler: gleich weiterzaehlen.
    const read = (lib) => { const b = { office: { blocks: null } }, now = Date.now; Date.now = () => 1.8e12; try { const r = lib.readBack(b, { children: nodes }); return [r, b.office.blocks === r]; } finally { Date.now = now; } };
    K.compare('readBack', () => read(js), () => read(blood), nodes);
    const name = K.pick([text(8), '', undefined, 'x'.repeat(199) + 'ä>b', 5]), url = K.pick(['/api/iserv/content?path=', '/api/iserv/content?path=', '/API/iserv/content?path=', 'https://x/api/iserv/content?path=', '//api/iserv/content?path=', ' /api/iserv/content?path=', '/api/iserv/content', undefined, 'javascript:']) + text(5);
    // Ein bei 200 durchgeschnittenes Emoji wird in Blood zum Ersatzzeichen.
    inserted = undefined; const ok = link(name, url), got = call('iserv-link', { name: String(name || ''), url: String(url || '') });
    K.check('Link', ok ? inserted.replace(/[\ud800-\udbff](?![\udc00-\udfff])/g, '') : null, got ? got : null, [name, url]);
    const ev = { key: K.pick(['s', 'S', 'b', 'B', 'i', 'I', 'u', 'Enter', 'enter', 'x', 'İ', 'Tab', 'ſ', '😀', 'Dead']), ctrlKey: K.r(2) > 0, metaKey: K.r(5) === 0, shiftKey: K.r(3) === 0, altKey: K.r(4) === 0, preventDefault() {} };
    block = K.r(4) ? { dataset: { blockType: K.pick(['p', 'h1', 'hr', 'code']) } } : null; act = ''; key(ev);
    K.check('Taste', act, call('key', { key: ev.key, mod: ev.ctrlKey || ev.metaKey, shift: ev.shiftKey, alt: ev.altKey, block: block ? block.dataset.blockType : '' }), [ev, block]);
    mails = Array.from({ length: K.r(6) }, () => ({ type: K.pick(['p', 'p', 'hr', 'h1']), html: text(4) })); await mail();
    K.check('E-Mail', sent, call('mail', { blocks: mails.map((b) => ({ type: b.type, text: b.html })) }), mails);
  }
  if (process.env.TIME) {
    for (const n of [5, 200, 2000]) { const children = Array.from({ length: n }, (_, i) => ({ innerHTML: 'Ein Absatz mit <b>Text</b> ' + i, dataset: { blockId: 'b-' + i, blockType: 'p' }, children: [] })), run = (lib) => () => lib.readBack({ office: {} }, { children }); K.timing('readBack ' + n + ' Absaetze', run(js), run(blood), 60); }
    block = { dataset: { blockType: 'p' } }; const ev = { key: 'a', preventDefault() {} };
    K.timing('Tastendruck', () => key(ev), () => call('key', { key: 'a', mod: false, shift: false, alt: false, block: 'p' }));
  }
  K.done('office-writer');
})();
