'use strict';
// iPad-UI: Die Oberfläche wird auf Touch-Geräten vereinfacht (Werkzeug-Rail
// rechts, Sheet statt langer Leisten, Seitenübersicht als Overlay).
//
// Geprüft wird, was beim nächsten Umbau stillschweigend verloren gehen würde:
//   1. das Rail-/Sheet-Markup in index.html und die Einbindung von ipad.js,
//   2. dass ipad.js die vorhandenen Gruppen VERSCHIEBT (move) und nicht
//      nachbaut – sonst brechen IDs, onclick-Handler und syncToolbar(),
//   3. dass alle Regeln unter .ipad-ui hängen – der Desktop bleibt unberührt,
//   4. dass die Kopfzeile weiterhin ohne Blur auskommt (iPad-Lesbarkeit).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const html = read('index.html');
const js = read('js/ipad.js');
const styles = read('css/styles.css');
const sw = read('sw.js');

test('iPad-UI: Rail, Sheet und Skript sind eingebunden', () => {
  assert.match(html, /id="ipadRail"/, 'Werkzeug-Rail fehlt');
  assert.match(html, /id="ipadRailTools"/, 'Rail-Slot für Werkzeuge fehlt');
  assert.match(html, /id="ipadSheet"/, 'Sheet fehlt');
  assert.match(html, /id="ipadSheetBody"/, 'Sheet-Body fehlt');
  assert.match(html, /id="ipadPagesBackdrop"/, 'Hintergrund der Seitenübersicht fehlt');
  assert.match(html, /<script src="js\/ipad\.js"><\/script>/, 'ipad.js ist nicht geladen');
  assert.ok(sw.includes("'js/ipad.js'"), 'sw.js precacht ipad.js nicht');
});

test('iPad-UI: vorhandene Gruppen werden verschoben, nicht nachgebaut', () => {
  assert.match(js, /move\(\$\('toolButtons'\), railTools\)/, 'Werkzeuge werden nicht ins Rail verschoben');
  assert.match(js, /move\(doc\.querySelector\('\.tool-group--colors'\), railTools\)/, 'Farben werden nicht ins Rail verschoben');
  assert.match(js, /move\(actionsGroup, section\('Aktionen'\)\)/, 'Aktionen landen nicht im Sheet');
  assert.match(js, /move\(doc\.querySelector\('\.app-header \.header-buttons'\), section\('App'\)\)/, 'Kopfzeilen-Aktionen landen nicht im Sheet');
  for (const title of ['Dokument', 'Seite', 'Werkzeuge', 'Aktionen', 'App']) {
    assert.ok(js.includes(`section('${title}')`), `Sheet-Abschnitt "${title}" fehlt`);
  }
});

test('iPad-UI: nur Touch-Geräte bis 1366px, Desktop bleibt unberührt', () => {
  assert.match(js, /matchMedia\('\(pointer: coarse\)'\)/);
  assert.match(js, /window\.innerWidth > 1366/);
  assert.match(js, /classList\.add\('ipad-ui'\)/);
  // Jede iPad-Regel hängt unter .ipad-ui – keine globale Umgestaltung.
  const ipadRules = styles.match(/\.ipad-ui[^{]*\{/g) || [];
  assert.ok(ipadRules.length >= 10, `zu wenige .ipad-ui-Regeln (${ipadRules.length})`);
});

test('iPad-UI: Kopfzeile bleibt ohne backdrop-filter', () => {
  const css = styles.replace(/\/\*[\s\S]*?\*\//g, ' ');
  const re = /(?:-\w+-)?backdrop-filter\s*:\s*([^;}]+)/g;
  let m;
  while ((m = re.exec(css))) {
    if (m[1].trim() === 'none') continue;
    const open = css.lastIndexOf('{', m.index);
    const sel = css.slice(css.lastIndexOf('}', open - 1) + 1, open);
    assert.ok(!/\.header/.test(sel), `"${sel.trim()}" blurrt die Kopfzeile`);
  }
});
