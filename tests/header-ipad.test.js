'use strict';
// Kopfzeile am iPad: die Leiste oben trug `backdrop-filter: blur(10px)` und
// klebte per `top: max(8px, var(--sat))` exakt an der Oberkante. Am Gerät war
// sie damit unlesbar – WebKit rendert den Blur einer stickigen Leiste
// fehlerhaft, der Blur greift auf den Inhalt der Leiste selbst über und die
// Schrift verwischt beim Scrollen.
//
// Geprüft wird, was stillschweigend zurückkommen könnte:
//   1. ein wieder eingeschalteter Blur – in styles.css ODER in einem Theme
//      (Neon-Glas blurrt .header sonst über die Signatur mit),
//   2. ein fehlender --edge-gap-Zuschlag (die Leiste würde wieder auf der
//      Kante kleben),
//   3. die Lücke zwischen Kopfzeile und Werkzeugleiste: sie bleibt nur gleich,
//      wenn beide denselben Zuschlag tragen und js/app.js ihn in
//      --toolbar-bottom mitrechnet.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const styles = read('css/styles.css');
const appJs = read('js/app.js');

const themeFiles = fs
  .readdirSync(path.join(root, 'css', 'themes'))
  .filter((f) => f.endsWith('.css'))
  .map((f) => `css/themes/${f}`);
const allCss = ['css/styles.css', ...themeFiles];

/* Kopfzeilen-Klasse (".header" frueher, ".app-header" nach GoodNotes-Rework)
 * als eigene Klasse – nicht ".editor-header", nicht ".header-buttons". */
const mentionsHeader = /(^|[^-\w.])\.(?:app-)?header(?![-\w])/;

/** Selektor des Blocks, in dem `index` steht (CSS-Nesting der Themes inklusive). */
function selectorAt(css, index) {
  const open = css.lastIndexOf('{', index);
  if (open < 0) return '';
  const from = Math.max(css.lastIndexOf('{', open - 1), css.lastIndexOf('}', open - 1)) + 1;
  return css.slice(from, open).trim();
}

/** Alle aktiven (nicht `none`) Blurs einer CSS-Datei mit ihrem Selektor. */
function blurs(file) {
  // Kommentare zuerst entfernen: sie erwähnen backdrop-filter und wären sonst
  // Fundstellen ohne Wirkung.
  const css = read(file).replace(/\/\*[\s\S]*?\*\//g, ' ');
  const out = [];
  const re = /(?:-\w+-)?backdrop-filter\s*:\s*([^;}]+)/g;
  let m;
  while ((m = re.exec(css))) {
    if (m[1].trim() !== 'none') out.push({ sel: selectorAt(css, m.index), value: m[1].trim() });
  }
  return out;
}

/** Textinhalt einer Regel der Form `.selektor { ... }` (Zeilenstil in styles.css). */
function rule(css, selector) {
  const m = css.match(new RegExp(`(^|\\n)${selector.replace(/[.]/g, '\\.')} \\{([\\s\\S]*?)\\n\\}`));
  assert.ok(m, `${selector}-Regel nicht gefunden`);
  return m[2];
}

test('Kopfzeile: nirgends ein Blur (macht sie am iPad unlesbar)', () => {
  for (const file of allCss) {
    for (const b of blurs(file)) {
      assert.ok(
        !mentionsHeader.test(b.sel),
        `${file}: "${b.sel}" blurrt .header wieder (${b.value}) – am iPad verwischt die Schrift`
      );
    }
  }
});

test('Kopfzeile: deckend statt glasig, aber weiter aus den Theme-Tokens', () => {
  // Nach GoodNotes-Rework heisst die Kopfzeile `.app-header`.
  const header = rule(styles, '.app-header');
  assert.ok(
    !/backdrop-filter/.test(header),
    '.app-header hat wieder einen backdrop-filter – auf dem iPad unlesbar'
  );
  // Deckende Flaeche aus den Theme-Tokens (kein halbtransparentes Glas).
  assert.match(
    header,
    /background(-color)?:\s*var\(--header-bg\)/,
    'keine deckende Theme-Flaeche (--header-bg)'
  );
});

test('Kopfzeile: --edge-gap-Zuschlag vorhanden + in --toolbar-bottom eingerechnet', () => {
  // Nach GoodNotes-Rework ist --edge-gap bewusst 0px; der Mechanismus bleibt.
  assert.match(styles, /--edge-gap:\s*\d+px/, '--edge-gap fehlt in :root');
  // Der Zuschlag muss in --toolbar-bottom landen, sonst klebt die Pane-Bar
  // (Buchtitel-Zeile) zu hoch unter der Werkzeugleiste.
  assert.match(
    appJs,
    /getComputedStyle\(root\)\.getPropertyValue\('--edge-gap'\)/,
    'js/app.js rechnet --edge-gap nicht in --toolbar-bottom ein'
  );
});
