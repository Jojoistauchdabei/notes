/* KI-Chat: zufaellig zerteilte Datenstroeme gegen die Leseschleife des Originals.
 * Home-Chat: gespeicherte Verlaeufe laden und sichern wie JSON.stringify im Original. */
const { r, pick, text, same, end, js } = require('./rnd.cjs');
const fs = require('fs'), Dom = require('../host/dom.js'), { document } = require('./fake-dom.cjs');
const src = fs.readFileSync(js + 'ai-chat.js', 'utf8');
const loop = src.slice(src.indexOf('const reader = res.body.getReader();'), src.indexOf('if (!acc && reasoning)'));
const read = new (Object.getPrototypeOf(async () => {}).constructor)('res', `let acc = '', reasoning = ''; const render = () => {};\n${loop}\nreturn acc || reasoning || '(keine Antwort)';`);
const txt = (n) => (n.nodeValue !== undefined ? n.nodeValue : n.childNodes.map(txt).join(''));
const find = (n, cls) => [n, ...(n.childNodes || [])].flatMap((c) => (c === n ? (n.attrs?.get('class')?.split(' ').includes(cls) ? [n] : []) : find(c, cls)));
(async () => {
  for (let i = 0; i < 11000; i++) {
    const lines = Array.from({ length: r(7) }, () => {
      const delta = pick([{ content: text(4) }, { content: text(3) }, { reasoning_content: text(3) }, { content: null, reasoning_content: text(2) }, {}, null]);
      const d = JSON.stringify(pick([{ choices: [{ delta }] }, { choices: [{ delta }] }, { choices: [{ delta }] }, { choices: [] }, { choices: null }, {}, 5]));
      return pick(['data: ' + d, 'data:' + d, '  data: ' + d + ' ', 'data: [DONE]', 'data: ' + d.slice(0, r(d.length)), ': ping', '', 'event: x', d]) + pick(['\n', '\n', '\r\n', '\n\n', '']);
    });
    const bytes = new TextEncoder().encode(lines.join('')), parts = [];
    for (let at = 0; at < bytes.length;) { const n = 1 + r(60); parts.push(bytes.slice(at, at + n)); at += n; }
    const el = document.createElement('div'); let c, k = 0;
    const res = { body: { getReader: () => ({ read: async () => (k < parts.length ? { value: parts[k++], done: false } : { done: true }) }) } };
    c = Dom.mount(el, 'ai-chat', null, {
      'ai-value': () => ({ value: 'x' }), 'ai-take': () => ({ files: [] }), 'ai-input'() {}, 'ai-end'() {}, 'ai-latest'() {}, 'ai-gather': () => ({}),
      'ai-send'() { const d = new TextDecoder(); for (const p of parts) void c.send('chunk', { text: d.decode(p, { stream: true }) }); return {}; },
    });
    await c.send('send');
    let want; try { want = await read(res); } catch (e) { want = null; } // {"choices":…} von null: das Original bricht ab
    if (want !== null) same('Datenstrom', txt(find(el, 'ai-chat-bubble')[1]), want, lines);
    c.close();
  }
  for (let i = 0; i < 3000; i++) {
    const chats = Array.from({ length: r(4) }, (_, n) => ({ id: 'c' + n, title: text(), updated: r(1e6) * 1e6, messages: Array.from({ length: r(5) }, () => {
      const m = { role: pick(['user', 'assistant']), text: text(8), at: r(1e6) * 1e6 }; if (r(2)) m.connection = text(2) + 'c'; if (!r(4)) m.files = [text(2) + '.pdf']; return m;
    }) }));
    let out = '';
    const c = Dom.start('home-chat', { saved: JSON.stringify({ chats, activeId: 'c0', draft: text() }) }, { 'chat-save': ({ chats: a, rest }) => { out = a + rest; return { ok: true }; }, 'chat-input'() {} });
    c.send('new');
    same('Verlauf', JSON.parse(out), { chats, activeId: null, draft: '' }, chats);
    c.close();
  }
  end('chats');
})();
