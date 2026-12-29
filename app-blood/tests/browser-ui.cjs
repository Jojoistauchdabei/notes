/* Echter Browser fuer Vergleiche Original gegen Blood. FW_PLAYWRIGHT und FW_CHROME zeigen
 * auf playwright-core und einen (Headless-)Chromium. */
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..'), repo = fs.realpathSync(fs.existsSync(path.join(root, '.repo')) ? path.join(root, '.repo') : path.join(root, '..'));
const read = (dir, f) => fs.readFileSync(path.join(dir, f), 'utf8');
const home = (p) => path.join(require('os').homedir(), p);
exports.root = root; exports.repo = repo; exports.read = read;
exports.launch = () => {
  const { chromium } = require(process.env.FW_PLAYWRIGHT || home('.npm/_npx/f0a362733743bae2/node_modules/playwright-core'));
  return chromium.launch({ executablePath: process.env.FW_CHROME || home('.t3/tools/chrome-headless-shell/linux64/159.0.8154.112/chrome-headless-shell') });
};
/** Element mit dieser ID (oder ab dieser Zeile) aus index.html ausschneiden. */
exports.cut = (html, start) => {
  const at = html.indexOf(start); if (at < 0) throw new Error('fehlt: ' + start);
  const from = html.lastIndexOf('<', at + 1), tag = /^<(\w+)/.exec(html.slice(from))[1];
  const re = new RegExp('<(/?)' + tag + '\\b', 'g'); re.lastIndex = from;
  for (let depth = 0, m; (m = re.exec(html));) { depth += m[1] ? -1 : 1; if (!depth) return html.slice(from, html.indexOf('>', m.index) + 1); }
  throw new Error('offen: ' + start);
};
/** Bruecke, dom.js und Huelle in die Seite laden. */
exports.blood = async (page, module) => {
  await page.addScriptTag({ content: read(root, 'host/bridge.js') });
  await page.evaluate((b64) => FederBlood.loadSync(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))), fs.readFileSync(path.join(root, 'build/federapp.wasm')).toString('base64'));
  await page.addScriptTag({ content: read(root, 'host/dom.js') });
  await page.addScriptTag({ content: read(root, 'host/' + module) });
};
/** Laeuft in der Seite: sichtbarer Zustand als Text (Verstecktes ohne Inhalt), ohne Reihenfolge von Attributen. */
exports.snapshot = `window.snapshot = (selectors) => {
  const show = (n) => {
    if (n.nodeType === 3) return n.nodeValue;
    if (n.nodeType !== 1) return '';
    if (window.ignoreInside && n.matches(window.ignoreInside)) return '<…>';
    const a = [];
    for (const { name, value } of n.attributes) {
      if (name.startsWith('on') || name === 'value' || name === 'checked' || name === 'disabled' || (window.ignoreAttrs || []).includes(name)) continue;
      if (name === 'class') { const c = [...n.classList].sort().join(' '); if (c) a.push('class=' + c); continue; }
      if (name === 'style') { if (n.style.cssText) a.push('style=' + n.style.cssText); continue; }
      a.push(name + '=' + value);
    }
    for (const p of ['value', 'checked', 'disabled']) if (p in n && n.localName !== 'div' && n[p] !== false && n[p] !== '') a.push(p + ':' + n[p]);
    return '<' + n.localName + ' ' + a.sort().join('|') + '>' + (n.hidden || (n.classList.contains('editor-overlay') && !n.classList.contains('active')) ? '' : [...n.childNodes].map(show).join('')) + '</' + n.localName + '>';
  };
  return selectors.map((s) => s + ' ' + [...document.querySelectorAll(s)].map(show).join('')).join('\\n');
};`;
/** Erste Abweichung zweier Texte mit Umgebung. */
exports.diff = (a, b) => { let i = 0; while (i < a.length && a[i] === b[i]) i++; return i === a.length && a.length === b.length ? null : { original: a.slice(Math.max(0, i - 90), i + 160), blood: b.slice(Math.max(0, i - 90), i + 160) }; };
