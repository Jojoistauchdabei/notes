# Port der Federwerk-App nach Blood (WebAssembly)

Fachlogik wandert nach `src/*.blood`, übersetzt zu `build/federapp.wasm`. Je Modul bleibt eine
dünne Hülle `host/<modul>.js` mit **exakt derselben Schnittstelle** wie `js/<modul>.js`.
Vorbild: `js/ink-index.js` → `src/html.blood`, `src/index.blood`, `src/text.blood`, `host/ink-index.js`.

## Regeln

- Nur in deiner eigenen Kopie arbeiten. Das Repo (der Hauptordner) ist für dich
  schreibgeschützt (andere Sitzungen arbeiten dort). `.repo` zeigt darauf: Originale unter
  `.repo/js`, Tests unter `.repo/tests`. Kein git, kein Push.
- In der Hülle bleibt nur, was ohne Browser nicht geht: DOM, Canvas-Aufrufe, `localStorage`, `fetch`,
  Objektidentität, Callbacks. Rechnen, Zerlegen, Entscheiden und Formatieren gehören nach Blood.
- Grenze klein halten: keine Bilder, keine ganzen Notizbücher als JSON hinüberreichen. Punktlisten als
  `Float64Array`/`Float32Array`-Bytes (`B.callBytes`), nicht als JSON. Alles, was je `pointermove` läuft,
  muss unter 1 ms bleiben; sonst Zustand in Blood halten (`std.hot`-Box hinter einem Handle).
- Ist ein Teil über die Grenze nachweislich deutlich langsamer als das Original, lass ihn in der
  Hülle und schreib Messwerte in den Bericht. Nicht verschweigen, nicht schönrechnen.
- Operationsnummern nur aus deinem Bereich vergeben (steht im Auftrag), Eintrag in `src/app.blood`.
- Keine `std.sys`-Dienste: `wasm32-unknown-unknown` ohne Importe. Uhr und Zufall als Argument übergeben.
- Traps töten die Instanz: bei fremden Daten kein `v[i]` ohne Prüfung, keine ungeprüfte Arithmetik,
  kein `s[a..b]` mitten in ein Zeichen. JS zählt UTF-16-Einheiten, Blood Bytes: `federapp.text` benutzen.

## Schleife

```sh
blood test
blood build federapp --target wasm32-unknown-unknown --emit cdylib -o build/federapp.wasm
# vorhandene Tests unverändert gegen Blood (FW_ORIGINAL=1 = Original):
node --require ./tests/hook.cjs --test .repo/tests/<modul>.test.js
```

Zusätzlich je Modul ein Zufallsvergleich gegen das Original in `tests/fuzz-<modul>.cjs` (Muster:
`tests/smoke.cjs`, mindestens 10 000 Fälle inkl. kaputter Eingaben, Umlaute, Emoji) und eine Zeitmessung
mit realistischer Größe. Am Ende `blood check` und `blood lint`.

Blood-Skill: `~/.blood/toolchains/v0.0.26/share/skill/SKILL.md` mit `references/`, `blood guide <thema>`,
`blood map --sig 'std.text.*'`, Quelltext in `~/.local/share/blood/{std,pkg}`. Prüfe vor Eigenbau, ob ein
`pkg` passt (z. B. `md`, `zip`, `graph`, `fuzzy`), aber das Verhalten des Originals geht vor.
Fallen: Closures mit Fehlern innen `?`; bei `Mutex.with` außen keins, bei eigenen Funktionen schon.
`catch` in derselben Zeile. Zeichenliterale brauchen einen Typ. Slices lokaler `str` mit `.clone()` lösen.

RAM ist knapp: immer nur ein Build gleichzeitig.

## Bericht (kurz)

1. Dateien zum Übernehmen, neue Zeilen für `src/app.blood`.
2. Tests: vorhandene (bestanden/gesamt, gleiche Zahl wie mit `FW_ORIGINAL=1`), Zufallsvergleich, Messwerte.
3. Was in JS geblieben ist und warum; bekannte Abweichungen.

## Oberflächen-Module

Laufzeit: `src/ui.blood` (Zustand, Ereignisse, Aufträge), `src/dom.blood` (Ansicht und Vergleich),
`host/dom.js` (wendet Änderungen an). Vorbild: `src/sync_status.blood` mit `tests/dom.test.cjs`.

- Ein Bauteil ist ein `struct State` mit `impl federapp.ui.Component`: `update` ändert den Zustand,
  `view` beschreibt den Baum. In `federapp.ui.Any` und `create` eintragen.
- Gleiche Klassen, IDs, ARIA-Attribute, Texte und Tastenkürzel wie das Original, damit CSS,
  Tests und andere Module weiter passen. Listen mit `.key(id)`.
- Alles, was nur der Browser kann (fetch, `localStorage`, Uhr, Dateiauswahl, Canvas, Audio, WebRTC), ist ein
  Auftrag `Fx { run, args, reply }`; Handler in der Hülle `host/<modul>.js`. Das Ergebnis kommt als Ereignis.
- Fremder Inhalt nur als Text. Braucht ein Modul echtes HTML (Markdown-Vorschau), geht es durch den
  vorhandenen `sanitize.js` über einen eigenen Auftrag, nie über die Ansicht.
- `contenteditable`, Canvas und iframes besitzt weiter der Browser: `host/dom.js` fasst deren
  Kinder nicht an, wenn die Ansicht dort keine beschreibt. Der Rest des Moduls wandert nach Blood.
- Die Hülle stellt nach außen dieselben globalen Namen und Ereignisse bereit wie das Original.
