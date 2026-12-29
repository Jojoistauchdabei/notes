/* Zeiten mit realistischer Groesse; Darstellung im Node-Ersatz-DOM. */
const Dom = require('../host/dom.js'), { document } = require('./fake-dom.cjs'), { time } = require('./rnd.cjs');
const chats = Array.from({ length: 40 }, (_, i) => ({ id: 'c' + i, title: 'Chat ' + i, updated: i, messages: Array.from({ length: 30 }, (_, k) => ({ role: k % 2 ? 'assistant' : 'user', text: 'Ein Satz über Zellen und Kerne.\n'.repeat(k % 2 ? 20 : 2), at: k })) }));
const saved = JSON.stringify({ chats, activeId: 'c3', draft: '' });
const el = document.createElement('section');
const home = Dom.mount(el, 'home-chat', { saved }, { 'chat-save': () => ({ ok: true }), 'chat-input'() {}, 'chat-forget-port'() {}, 'chat-open'() {}, 'chat-status': () => ({ provider: {} }) });
home.send('open', { action: 'status' });
console.log('Verlauf ' + (saved.length / 1024).toFixed(0) + ' KB');
time('Home-Chat Tastendruck', (i) => home.send('input', { value: 'Frage ' + i }), 100);
time('  davon Speichern im Original (JSON.stringify)', () => JSON.stringify({ chats, activeId: 'c3', draft: 'x' }), 100);
const docs = Array.from({ length: 500 }, (_, i) => ({ id: 'b' + i, title: 'Mathe Heft ' + i, fold: 'mathe heft ' + i, kind: 'notebook', updated: i }));
const pal = Dom.mount(document.createElement('dialog'), 'palette', null, { 'palette-find': (v) => ({ fold: v, hits: [] }), 'palette-scroll'() {} });
pal.send('open', { value: '', docs });
time('Palette Tastendruck, 500 Dokumente', (i) => pal.send('input', { value: i % 2 ? 'mat' : 'heft 4' }), 100);
time('Palette Mausbewegung', (i) => pal.send('hover:' + (i % 8)), 500);
const ai = Dom.mount(document.getElementById ? null : document.createElement('div'), 'ai-chat', null, { 'ai-value': () => ({ value: 'Frage' }), 'ai-take': () => ({ files: [] }), 'ai-input'() {}, 'ai-gather': () => ({ rag: '', sources: [], title: '', stage: '' }), 'ai-send': () => new Promise(() => {}), 'ai-end'() {} });
void ai.send('send');
const line = 'data: {"choices":[{"delta":{"content":"Wort "}}]}\n';
time('KI-Chat je Datenstueck (bis 12 KB Antwort)', () => ai.send('chunk', { text: line }), 2000);
