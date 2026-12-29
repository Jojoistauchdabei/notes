/* Zufallsvergleich des Smart-Ink-Dialogs im echten Browser, samt Speicher und Bildpunkten.
 * Beide Fassungen benutzen dasselbe js/smart-ink-core.js. */
const F = require('./firefox.cjs'), { r, pick } = F;
const setup = (round) => {
  window.log = []; window.world = {};
  let n = 0; crypto.randomUUID = () => 'id-' + ++n;
  window.FederwerkScope = { prefix: 'x:' };
  // Jede zweite Runde beginnt mit einem geuebten Profil, a schon voll.
  if (round % 2) {
    const one = (k) => ({ strokes: [{ points: [{ x: 0, y: -0.5, p: 0.5 }, { x: 0.4 + k / 50, y: 0, p: 0.6 }] }], advance: 0.6, entry: { x: 0, y: -0.5 }, exit: { x: 0.4, y: 0 } });
    localStorage.setItem('x:federwerk.smartInk.v1', JSON.stringify([{ version: 1, id: 'alt', name: 'Alt', createdAt: 1, updatedAt: 1, glyphs: { a: Array.from({ length: 8 }, (_, k) => one(k)), b: [one(1)] }, words: { und: [one(2)] } }]));
  }
  window.dims = { width: 1000, height: 1414 };
  window.FederwerkSmartInkHost = { context: () => (world.host === 'null' ? null : { book: { id: 'b', office: world.host === 'office' }, page: { id: world.page }, dimensions: dims, readonly: world.host === 'readonly', color: '#aa0000' }), insert: (s) => log.push('insert ' + JSON.stringify(s).slice(0, 3000)) };
  window.FederwerkInk = { drawStroke: (g, s) => { g.strokeStyle = s.color; g.lineWidth = s.size; g.beginPath(); s.points.forEach((p) => g.lineTo(p.x, p.y)); g.stroke(); } };
  window.FederwerkChat = { latestAnswer: () => world.answer };
  window.FederwerkDialog = { confirm: async (m, o) => { log.push(m + JSON.stringify(o)); return world.yes; } };
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { readText: async () => { if (world.clip === null) throw new Error('verboten'); return world.clip; } } });
  const set = Storage.prototype.setItem; Storage.prototype.setItem = function (k, v) { if (world.full) throw new Error('voll'); set.call(this, k, v); };
  Element.prototype.scrollIntoView = function () { log.push('zeigen ' + this.localName); };
};
const names = ['data-mode=guide', 'data-mode=glyph', 'data-mode=word', 'data-try', 'data-tab=insert', 'data-tab=profiles', 'data-delete-profile', 'data-cancel-delete', 'data-remove', 'data-go-training', 'data-paste', 'data-chat', 'data-commit', 'data-clear-sample', 'data-rename-profile'];
const steps = () => [{ op: 'open' }, { op: 'create', name: 'Ich', consent: true }].concat(Array.from({ length: 70 }, () => ({
  op: pick(['open', 'openInsert', 'create', 'click', 'click', 'click', 'click', 'draw', 'draw', 'draw', 'draw', 'draw', 'draw', 'char', 'char', 'word', 'profile', 'type', 'range', 'preview', 'insertAll', 'insertAll', 'insertAll', 'full', 'full', 'wipe', 'close', 'storage', 'rename', 'suggest', 'step', 'insertProfile', 'cancel']),
  name: pick(['Anna', ' Bo <b> ', '', 'x'.repeat(61)]), consent: r(4) > 0, sel: pick(names), n: r(99), shift: r(3) === 0, text: pick(['Mia', 'a b a', 'aaa\naa', '', 'zählt?', 'Mia zählt zwölf süße Äpfel: 7 + 5 = 12.', 'und', 'zwei Worte', 'toString', 'w'.repeat(40)]),
  pts: Array.from({ length: pick([0, 1, 2]) }, () => Array.from({ length: pick([1, 3, 8]) }, () => [r(300), r(180), r(10) / 10])),
}))).map((s) => Object.assign(s, { world: { host: r(12) ? '' : pick(['null', 'office', 'readonly']), page: r(9) ? 'p' : 'q', full: r(20) === 0, yes: r(2) === 0, answer: pick(['', 'Antwort a', 'aba']), clip: pick([null, 'aus der Ablage', '']) } }));
const act = async (s) => {
  window.world = s.world; log.length = 0;
  // Anlegen bei vollem Speicher laesst die Vorlage ein anderes Profil aktiv als angezeigt.
  if (s.op === 'create' && JSON.parse(localStorage.getItem('x:federwerk.smartInk.v1')?.replace(/^{$/, '[]') || '[]').length) world.full = false;
  const D = document.getElementById('smartInkDialog'), $ = (q) => D.querySelector(q), click = (q) => { const b = $('[' + q.replace('=', '="') + (q.includes('=') ? '"' : '') + ']'); if (b && !b.closest('[hidden]')) b.click(); };
  const put = (e, v, type) => { if (!e || e.closest('[hidden]')) return; e.value = v; e.dispatchEvent(new Event(type, { bubbles: true })); };
  const canvas = $('[data-training-canvas]');
  const ptr = (type, p) => { const b = canvas.getBoundingClientRect(); canvas.dispatchEvent(new PointerEvent(type, { pointerId: 1, button: 0, clientX: b.left + p[0] / canvas.width * b.width, clientY: b.top + p[1], pressure: p[2], cancelable: true })); };
  if (s.op === 'open' || s.op === 'openInsert') { if (!D.open) window[s.op === 'open' ? 'openSmartInkSettings' : 'openSmartInkInsert'](); }
  else if (!D.open) return 'zu';
  else if (s.op === 'create') { if (!$('[data-panel=profiles]').hidden) { $('[data-profile-name]').value = s.name; $('[data-consent]').checked = s.consent; click('data-create-profile'); } }
  else if (s.op === 'click') click(s.sel);
  else if (s.op === 'draw' && !canvas.closest('[hidden]')) {
    for (const st of s.pts) { ptr('pointerdown', st[0]); st.slice(1).forEach((p) => ptr('pointermove', p)); ptr('pointerup', st[0]); }
    $('[data-replace-sample]').checked = s.shift; click('data-save-sample');
  } else if (s.op === 'cancel' && !canvas.closest('[hidden]')) { ptr('pointerdown', [5, 5, 0]); ptr('pointercancel', [5, 5, 0]); }
  else if (s.op === 'char') { const e = $('[data-glyph-select]'); put(e, e.options[s.n % 5]?.value, 'change'); }
  else if (s.op === 'word') put($('[data-word-input]'), s.text, 'input');
  else if (s.op === 'suggest') { const b = $('[data-word-suggestions]'); if (!b.closest('[hidden]')) b.children[s.n % 8].click(); }
  else if (s.op === 'step') { const b = $('[data-steps]'); if (!b.closest('[hidden]')) b.children[s.n % b.children.length].click(); }
  else if (s.op === 'profile' || s.op === 'insertProfile') { const e = $(s.op === 'profile' ? '[data-profile-select]' : '[data-insert-profile]'); put(e, e.options[s.n % e.options.length].value, 'change'); }
  else if (s.op === 'type') put($('[data-insert-text]'), s.text, 'input');
  else if (s.op === 'range') put($(['[data-size]', '[data-line-gap]', '[data-x]', '[data-y]'][s.n % 4]), [40, 1.4, 300, 1300][s.n % 4], 'input');
  else if (s.op === 'preview') click('data-preview');
  else if (s.op === 'insertAll') {
    click('data-tab=insert');
    put($('[data-insert-text]'), ['a b und', 'aab ba\nab', 'b'][s.n % 3], 'input');
    if (s.shift) { $('[data-x]').value = 60; $('[data-y]').value = 200; } else $('[data-y]').value = [1410, 5, 200][s.n % 3];
    click('data-preview'); await settle(); click('data-commit');
  } else if (s.op === 'wipe') { click('data-tab=profiles'); click('data-delete-profile'); click(s.shift ? 'data-cancel-delete' : 'data-remove'); }
  else if (s.op === 'full') {
    click('data-tab=profiles'); click('data-mode=glyph'); put($('[data-glyph-select]'), 'a', 'change');
    if (!canvas.closest('[hidden]')) { ptr('pointerdown', [9, 9, 1]); ptr('pointermove', [40, 90, 1]); ptr('pointerup', [40, 90, 1]); $('[data-replace-sample]').checked = s.shift; click('data-save-sample'); }
  }
  else if (s.op === 'close') click('data-close');
  else if (s.op === 'rename') { if (!$('[data-rename]').closest('[hidden]')) { $('[data-rename]').value = s.name; click('data-rename-profile'); } }
  else if (s.op === 'storage') { if (s.shift) { localStorage.setItem('x:federwerk.smartInk.v1', s.n % 2 ? '{' : '[]'); } window.dispatchEvent(new StorageEvent('storage', { key: null })); }
  await settle(); await new Promise((d) => requestAnimationFrame ? queueMicrotask(d) : d()); await settle();
  // Sichtbares: Verstecktes ohne Inhalt, Leerraum zwischen Elementen zaehlt nicht.
  const show = (n) => {
    if (n.nodeType === 3) return n.nodeValue.replace(/\s+/g, ' ').replace(/^ $/, '');
    if (n.nodeType !== 1) return '';
    if (n.hidden) return '<' + n.localName + ' versteckt>';
    const a = [...n.attributes].filter((x) => !['value', 'checked', 'disabled'].includes(x.name)).map((x) => x.name + '=' + x.value).sort();
    for (const p of ['value', 'checked', 'disabled']) if (p in n && n[p]) a.push(p + ':' + n[p]);
    if (n.localName === 'canvas') { let h = 5381; for (const v of n.getContext('2d').getImageData(0, 0, n.width, n.height).data) h = (h * 33 + v) >>> 0; a.push(h); }
    return '<' + n.localName + ' ' + a.join('|') + '>' + [...n.childNodes].map(show).join('') + '</>';
  };
  return D.open + JSON.stringify(log) + localStorage.getItem('x:federwerk.smartInk.v1') + (D.open ? show(D) : '');
};
module.exports = F.compare({ expect: ['insert [', 'editierbare Striche', 'gespeichert (', 'umbenannt', 'proben gelöscht', 'KI-Antwort übernommen', 'Zwischenablage übernommen', 'nicht überschrieben', 'passt nicht', '8 Varianten'], name: 'smart-ink', body: '<button id="vorher">x</button>', setup, steps, act: act.toString(), before: F.read(F.repo, 'js/smart-ink-core.js'), rounds: Number(process.env.ROUNDS) || 60, original: ['smart-ink'], blood: ['smart-ink'] });
