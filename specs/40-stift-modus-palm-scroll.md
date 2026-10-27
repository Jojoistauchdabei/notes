# SPEC-40: Stift-Modus mit Kontextmenü, Scrollen während des Zeichnens, Direktsprung über die Seitenvorschau

- Quelle: eigene Anforderung („wenn man auf die Vorschau-Seiten klickt und auf die
  jeweilige Seite wechseln, zusätzlich … scrollen können, während man den Stift
  benutzt … nur die Striche vom Apple Pencil … ein Kontextmenü am Stift-Knopf")
- Kategorie: Feature + Fix
- Status: umgesetzt
- Ersetzt: den Knopf „✍ Schreiben: an/aus" (bleibt als `setFingerDraw()` erhalten)

## 1. Beschreibung

Drei Dinge gehören zusammen, weil sie dieselbe Ursache haben – wer mit dem
Apple Pencil schreibt, benutzt die andere Hand zum Blättern:

1. **Vorschau-Seiten**: ein Tippen auf ein Vorschaubild springt direkt auf die
   Seite (vorher: erst das große Vorschau-Overlay, dann „Seite öffnen →").
2. **Palm-Scroll**: der Apple Pencil schreibt, der Finger scrollt – auch
   **während** eines laufenden Strichs. Ein Handballen oder das scrollende
   Finger-Wischen darf den Strich weder abbrechen noch vorzeitig beenden.
3. **Stift-Knopf mit Kontextmenü**: der Knopf in der Werkzeugleiste schaltet den
   Modus um und klappt ein kleines Menü auf; ein zweites Tippen schließt es
   wieder (ohne ein zweites Umschalten).

## 2. Palm-Scroll: was vorher kaputt war

Die Palm-Rejection war da, aber sie hat den eigenen Strich zerstört. Zwei Stellen
in `js/app.js` (`bindStageFor`):

- `pointerdown` mit `isPrimary === false` brach **jeden** laufenden Strich ab.
  Beim Scrollen mit der freien Hand ist der Finger aber genau der
  Nicht-Primär-Zeiger → der Strich wurde verworfen und der Snapshot zurückgerollt.
- `pointerup`/`pointercancel` beendeten **jeden** Strich. Das Loslassen der
  scrollenden Hand committe den Stift-Strich mitten im Lauf.

Beides ist jetzt an den Eigentümer des Strichs gebunden:

- `GrimoirePencil.shouldAbortStroke(running, incoming)` (rein, testbar) bricht
  nur ab, wenn der laufende Strich selbst vom Finger/Maus kommt. Läuft er vom
  Stift, ist der zweite Finger harmlos – er scrollt.
- `drawing.pointerId` merkt sich den Eigentümer; `finish()` ignoriert
  `pointerup`/`pointercancel` aller anderen Zeiger.
- Die SPEC-25-Regel bleibt: ein zweiter Finger bricht eine laufende
  **Finger**-Zeichnung ab (Zwei-/Drei-Finger-Tap = Undo/Redo ohne
  Leerstrich-Artefakt). Getestet in `tests/palm-scroll.test.js`.

Der Scroll selbst braucht nichts Neues: im Modus *Nur Stift* steht
`touch-action: pan-x pan-y` auf jeder gemounteten Seite, es wird nichts
`preventDefault()`t und kein Pointer-Capture für den Finger gesetzt – der Browser
scrollt nativ.

## 3. Stift-Knopf + Kontextmenü

- **Knopf** `✍ Stift` / `✍ Stift + Finger` (schmal: `✍ Stift` / `✍ +Finger`) in
  der Werkzeugleiste, `aria-haspopup="menu"`, `aria-expanded`.
- **Tippen** schaltet um (`pen` ⇄ `finger`) **und** öffnet das Menü.
  **Noch ein Tippen** schließt nur das Menü – sonst wäre der Zustand nach
  zwei Tippen wieder wie vorher. Das Menü zeigt den aktuellen Stand, damit der
  Schalter nachvollziehbar bleibt.
- **Menü** (`#inputModeMenu`, `role="menu"`, wie das Ordner-Menü positioniert):
  - *Nur Stift* (Radio) – Finger scrollt, Stift schreibt. Default.
  - *Stift + Finger* (Radio) – Finger/Maus schreibt mit; dafür ist das Scrollen
    auf der Seite absichtlich gesperrt (`touch-action: none`).
  - *Handballen-Sperre* (Checkbox, neu) – das Zeitfenster, in dem ein Touch nach
    dem Stift als Handballen gilt (1200 ms, `createPalmGuard`). Aus heißt: der
    Finger ist sofort wieder frei.
- Schließen: zweiter Tipp, Tipp daneben, `Escape`, Menüpunkt.
- Statuszeile (`#statusTool`) nennt den Modus weiterhin („Finger/Maus scrollen“ /
  „… schreiben“).

Gespeichert bleibt dasselbe Präferenz-Objekt (`grimoireInputPrefs`):
`{fingerDraw, penOnly, palmGuard}`. `pen` ⇄ `finger` ist eine Ansicht darauf
(`modeFromPrefs`/`prefsFromMode`/`nextMode`), damit alte Installationen ohne
Migration weiterlaufen; `palmGuard:false` ist das einzige neue Feld und fehlt in
alten Einträgen → Default „an“.

## 4. Direktsprung über die Seitenvorschau

- **Tippen** auf ein Vorschaubild: `gotoPageInPane()` → die Seite rückt weich an
  die Fokuslinie (Continuous Scroll, SPEC-37).
- **Halten** (520 ms): die große Seitenvorschau (`openPagePreview`) mit ←/→ und
  „Seite öffnen →“, wie bisher. Der Klick nach dem Langtipp löst keinen zweiten
  Sprung aus.
- Kein Touch-Capture, Abbruch bei >12 px Bewegung: Scrollen im Rail bleibt
  scrollen, ein Wischen ist kein Tippen. Rechtsklick mit der Maus bleibt
  unangetastet; das System-Kontextmenü beim Langtipp wird unterdrückt
  (`-webkit-touch-callout: none` zusätzlich im CSS).

## 5. Dateien

- `js/pencil.js` – `INPUT_MODES`, `sanitizeInputMode`, `modeFromPrefs`,
  `prefsFromMode`, `nextMode`, `shouldAbortStroke`, `palmGuard` im Präferenz-
  Objekt. Weiterhin DOM-frei und `node --test`-tauglich.
- `js/app.js` – `inputMode()`/`setInputMode()`/`setPalmGuard()`,
  `toggleInputMenu()`/`closeInputMenu()`/`syncInputMenu()`,
  `palmGuardBlocksTouch()`, `bindThumbTap()`, `drawing.pointerId`.
- `index.html` – Knopf + Menü, `css/styles.css` – `.input-mode-menu`,
  `.pen-input`, `.page-thumb` (kein Callout, `touch-action: pan-y`).
- `tests/palm-scroll.test.js` (neu), `tests/ink-smoothing.test.js` (angepasst).

## 6. Verifikation

- `tests/palm-scroll.test.js`: Stift-Strich + Finger (Down, Move, Up) überlebt
  den Strich; Finger-Strich + zweiter Finger bricht weiterhin ab und rollt den
  Snapshot zurück; Modi, Defaults, Roundtrip über localStorage.
- `npm test`: 864 grün. Die 10 Fehler in `tests/chatgpt.test.js` sind der
  Live-Test gegen die echte OpenAI-Discovery (`404`) und ohne Bezug zu dieser
  Änderung.
- Manuell im Browser geprüft: Knopf schaltet + öffnet, zweiter Tipp schließt
  ohne Umschalten, Menüpunkt setzt den Modus, `Escape` schließt, Tap auf ein
  Vorschaubild springt (`scrollTop` folgt), Langtipp öffnet „SEITE 4 / 4“, der
  Klick danach springt nicht. Ein Stift-`pointerdown` + Touch-`pointerdown`
  (`isPrimary:false`) + Touch-`pointerup` lässt den Strich weiterlaufen und
  commitet genau einen Strich.

## 7. Bekannte Grenzen

- Ob der Stift selbst scrollen darf, entscheidet iPadOS in den
  Systemeinstellungen („Apple Pencil Draw"), nicht die App. Die App erlaubt das
  Scrollen des Fingers während des Strichs – das ist der Teil, der hier lag.
- „Stift scrollt“ als App-Modus gibt es nicht: Ein Fingertipp am Stift soll
  Inhalt schreiben, nicht blättern; wer mit dem Stift blättern will, nimmt die
  Hand.
- Die Handballen-Sperre ist ein Zeitfenster (1200 ms), keine Geometrie. Bei sehr
  langsamem Greifen mit der Hand kann sie überziehen; im Zweifel hilft
  *Handballen-Sperre aus*.
- Im Modus *Stift + Finger* ist das Scrollen auf der Seite gesperrt (der Finger
  malt). Pinch-Zoom und Rail-Scrollen bleiben möglich.