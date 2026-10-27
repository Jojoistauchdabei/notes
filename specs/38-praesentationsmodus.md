# SPEC-38: Präsentationsmodus für den zweiten Bildschirm

- Kategorie: UI / Navigation
- Status: Umgesetzt

## 1. Beschreibung

Das Dokument lässt sich auf einen zweiten Bildschirm spiegeln: Monitor, TV,
Apple TV. **Die Hauptansicht bleibt dabei unangetastet** — kein Overlay, kein
Vollbild, kein Ausblenden von Header, Werkzeugleiste oder Rail. Wer präsentiert,
bedient das Notizbuch wie immer und blättert ganz normal; der zweite Schirm
folgt. Das ist der Unterschied zu einer Präsentationsansicht im üblichen Sinn:
GoodNotes und PowerPoint nehmen dem Vortragenden die eigene Ansicht weg und
ersetzen sie durch eine Notizen-Sicht. Hier ist der Schirm das Beiwerk und das
Notizbuch die Arbeitsoberfläche.

Die zweite Seite ist ein eigenes Dokument (`present.html`) mit eigener
Präsentations-UI: eine Seite, groß eingepasst, dunkler Rand, Bedienleiste, die
sich nach Ruhe ausblendet. Es ist kein zweiter Renderer – dieselbe Tinte, dieselbe
Papier-Optik, dieselben Text- und Bildebenen.

### Zwei Transportwege

| Weg | Wann | Wie |
|---|---|---|
| **Presentation API** | Chrome/Edge (externer Monitor, Chromecast) | Der Browser zeigt seinen Bildschirmdialog. `PresentationRequest` |
| **Fenster + BroadcastChannel** | Safari, Firefox – der Weg zum Apple TV | Ein zweites Fenster, das der Nutzer auf den zweiten Monitor zieht und über AirPlay spiegelt |

Safari kann die Presentation API nicht (WebKit-Bug 149168, `version_added:
false`). Für „zweiter Monitor **oder Apple TV**“ heißt das: Es muss zwei Wege
geben. Beide sprechen dasselbe Protokoll, die Empfängerseite kann den Unterschied
nicht erkennen.

Ohne sicheren Kontext (HTTPS/localhost) geht beides nicht – die Presentation API
ist Secure-Context-only, `BroadcastChannel` braucht einen eigenen Ursprung. Die
App läuft aus `file://` also nicht präsentierbar; das steht dann im Statusfeld.

## 2. Aufbau

### Richtung

```
js/app.js  ──onPage/onCanvas/onLaser──▶  js/present.js  ──deck/slide/laser/black──▶  present.html
   (Hauptfenster, unverändert)              (Controller)            BroadcastChannel      (Schirm)
                                           ◀──nav/goto/black/bye──                js/present-view.js
```

Drei Haken in `js/app.js`, alle gekapselt (`try`, `typeof`-Prüfung) und
wegoptimierbar, wenn `js/present.js` nicht geladen ist:

- `notifyPresentPageChange(pageId)` – aus **beiden** Seitenwechsel-Pfaden
  (`setActivePageId` für Programm/Undo/Import, `activatePanePage` für Blättern,
  Scrollen, Rail-Klick)
- `FederwerkPresent.onCanvas()` – aus `renderCanvas()`, dem Sammelpunkt für
  inhaltliche Änderungen (Strich, Radierer, Undo, Import, Live-Übernahme).
  Bewusst **nicht** aus `renderPageCanvas()`: das läuft bei jedem Resize für
  Nachbarseiten, sonst sendete ein Fenstermaluslösen die ganze Show neu.
- `FederwerkPresent.onLaser(idx, pos)` – aus `laserPushFor()`
- `FederwerkPresent.syncDeck()` – aus `touchBook()`, wenn sich die **Seitenliste**
  ändert (Import, Löschen, Undo). Ohne das bliebe die Show auf einem Deck, das
  die neue Seite nicht kennt, und stünde auf einer gelöschten.

### Was über die Leitung geht

Die Empfängerseite kennt das Dokument nicht und darf es nicht: auf dem Apple TV
gibt es weder IndexedDB noch die Seiten. Jede Folie kommt vollständig an.

`deck` (IDs, Start, Titel) · `slide` (Maße, Papier-Klassen, Hintergrund, Striche,
Textfelder, Bilder) · `prefetch` (nächste Seite, nur vorgecacht) · `laser` ·
`black` · `bye` – und zurück: `hello`, `nav`, `goto`, `black`, `bye`.

**Bilder werden immer zu dataURLs aufgelöst.** `blob:`-URLs sind an das Dokument
gebunden, das sie erzeugt hat – im Schirmfenster wären sie tot. Das kostet
Base64-Ballast, ist aber der einzige Weg, der über beide Transporte trägt.

### Ein Renderer, eine Wahrheit

`drawStroke` ist aus `js/app.js` nach **`js/inkdraw.js`** gewandert. Grund: die
Empfängerseite soll dieselbe Tinte zeichnen, ohne die ganze App zu laden
(228 KB, Cloud-Sync, Liveshare). `js/app.js` leitet nur noch weiter; ein Test
sichert ab, dass keine zweite Kopie zurückwandert. Wird `js/inkdraw.js`
ausgeliefert, zeichnet `app.js` notfalls eine dünne Polylinie – Tinte
verschwindet nie stumm.

Papier-Optik kommt bewusst aus `css/styles.css` (`.stage.paper-*`, `.text-box`):
Schirm und Notizbuch sehen dadurch nachweislich gleich aus, statt „ähnlich“.

## 3. Verhalten

### Die Hauptansicht steuert die Show

Scrollen, Blättern (`Bild auf/ab`, `Pos1/Ende`), Rail-Klick, Undo, Import – jeder
Seitenwechsel im Hauptfenster schiebt den Schirm mit. Der Schirm blättert
umgekehrt auch das Hauptfenster (`nav` → `stepPanePage`), damit beide Seiten
nicht auseinanderlaufen können. Eine einzige Wahrheit: das Hauptfenster.

Gibt es nichts zu blättern (kein Dokument, kein zweiter Weg), passiert nichts und
das Statusfeld sagt es.

### Einpassen: gegen BEIDE Achsen

`fitPage()` in `js/presentflow.js` bildet `min(breite, höhe)`. Das ist der
Unterschied zu `measureFlow()` im Hauptfenster, das die Breite aus der Höhe
ableitet und auf 760 px deckelt: eine Querformat-Seite schrumpfte dort auf
760×537 und ließ die halbe Fläche frei, obwohl sie vollständig passt. Auf dem
Schirm darf nichts abgeschnitten werden, deshalb wird gegen beide Achsen
gerechnet. `pad` 24 px, damit die Seite nicht am Rand klebt.

Der Canvas rechnet weiter in **Seitenkoordinaten** – CSS zieht das Element auf
die eingepasste Größe. Kein `transform: scale()`: das würde die Tinte weichzeichnen.

### Race-Freiheit

- Deck und aktuelle Seite gehen **sofort** raus und noch einmal beim `hello` des
  Schirms. Nur auf das Handshake zu warten wäre eine Race: geht es einmal
  verloren, bleibt der Schirm schwarz.
- `buildSlide()` ist asynchron (Bilder werden aufgelöst). Wer weiterblättert,
  verwirft das Ergebnis – eine überholte Folie kommt nicht mehr an.
- Wird die erste Folie schneller geliefert als `css/styles.css` die Bühne
  dimensioniert, wäre die Seite 1×1. Deshalb wird die Größe geprüft und
  nachgeholt.

### Kein `requestAnimationFrame` für Zustellung und Laser

rAF wird suspendiert, sobald das Fenster den Fokus verliert oder in den
Hintergrund geht – und beim Präsentieren hat das Hauptfenster genau dann den
Fokus nicht, weil der Nutzer auf dem Schirm-Fenster arbeitet. Laser und
Einpassung hängen deshalb an `setTimeout` bzw. laufen direkt im Ereignis; ein
Timer im Hintergrund wird nur gedehnt (min. 1 s), läuft aber. Die
Laser-Verblassung (700 ms) ist kürzer als diese Dehnung, deshalb zeichnet der
Punkt sofort beim Ereignis und lässt sich danach ausblenden.

### Bedienung auf dem Schirm

`←/→` blättern · `Pos1/Ende` springen · `Leertaste` weiter · `B` schwarz ·
`L` Laser auf dem Schirm · `F` Vollbild · `Esc` beendet. Klick rechts blättert
weiter, links zurück. Die Leiste blendet nach 3 s Ruhe aus.

Standardmäßig ist der Laser auf dem Schirm **aus**: er erscheint nur, wenn ihn
jemand dort einschaltet. Ein laserfarbener Punkt, den niemand erwartet, wäre
schlechter als keiner.

## 4. User-Story

> Ich schreibe eine Präsentation handschriftlich, sitze am Laptop und will sie am
> Fernseher zeigen. Ich klicke „Präsentieren“, der Browser fragt nach dem
> Bildschirm, und auf dem Fernseher steht die Seite groß und schwarz drumherum.
> Ich benutze den Laptop weiter wie immer – blättern mit `Bild ab`, mit dem Daumen
> scrollen, mit dem Laser zeigen. Niemand sieht meine Werkzeugleiste, nur die
> Seiten.

> Ich habe keinen zweiten Monitor, nur einen Apple TV. Ich klicke „Präsentieren“,
> ziehe das Fenster auf den Fernseher, spiegle es mit AirPlay – und arbeite
> weiter, ohne dass sich auf dem Fernseher etwas ändert, solange ich blättere.

## 5. Akzeptanzkriterien

1. Die Hauptansicht enthält **keine** Präsentations-Umleitung: kein Overlay, kein
   `requestFullscreen`, kein Umbau des Bühne-Layouts, kein Ausblenden von
   Header/Toolbar/Rail. Nur ein Knopf und ein Chip in der Statuszeile.
2. „▶ Präsentieren“ spiegelt die aktuell gelesene Seite auf den gewählten
   Bildschirm; die Show startet **dort**, wo man gerade liest.
3. Jeder Seitenwechsel im Hauptfenster (Scrollen, Blättern, Rail, Undo, Import)
   erscheint auf dem Schirm – und umgekehrt.
4. Tinte, Marker, Textfelder (Rich-Text), Bilder und PDF-Hintergründe erscheinen
   auf dem Schirm. Die Papier-Optik entspricht der des Notizbuchs.
5. Jedes Seitenformat passt vollständig in den Schirm, Hoch- **und** Querformat, bei
   jedem Seitenverhältnis, ohne Abschneiden und ohne Verzerren.
6. Während der Show gezeichnete Tinte erscheint auf dem Schirm.
7. Der Laserpointer ist auf dem Schirm sichtbar (nach dem Einschalten dort) und
   wandert mit dem Zeiger.
8. Am Dokumentanfang/-ende bricht das Blättern ab mit Rückmeldung in der
   Statuszeile – kein Rundlauf.
9. Ohne zweiten Bildschirm und ohne Fenster-Möglichkeit startet nichts; das
   Statusfeld sagt es.
10. Wird die Seitenliste während der Show geändert, bleibt die Show bedienbar.
11. Läuft die App aus `dist/`, ist `present.html` vollständig (eigenes Bundle,
    gehashtes CSS) und offline verfügbar (im Service Worker precacht).
12. `npm test` läuft grün; die Empfängerseite hat Verhaltenstests mit Fake-DOM
    (`tests/present-view.test.js`), das Protokoll zwischen beiden Seiten ebenfalls
    (`tests/present-protocol.test.js`).

## 6. Dateien

| Datei | Rolle |
|---|---|
| `js/presentflow.js` | DOM-frei: `fitPage`, `safeDims`, `stepIndex`, `planSlides`, `detectTransport`, Kanalname |
| `js/present.js` | Controller: Transport, Folien-Serialisierung, Protokoll, Zustand |
| `js/present-view.js` | Empfänger: Einpassen, Rendern, Laser, Leiste, Tastatur |
| `js/inkdraw.js` | Geteilter Strich-Renderer (aus `app.js` herausgelöst) |
| `present.html` | Empfängerseite (eigenes, schlankes Bundle im `dist/`) |
| `index.html` | Knopf, Chip, Skripte |
| `css/styles.css` | Chip/Beenden-Knopf (Hauptfenster) + `.present-*` (Schirm) |
| `js/app.js` | Vier verkabelte Haken, alle optional |
| `sw.js` | Schirm mitprecachen; Navigationen unter eigener URL cachen |
| `scripts/build-dist.js` | `bundlePage()` für beide HTML-Seiten |
| `tests/presentflow.test.js` | Geometrie, Transport, Architektur-Guards |
| `tests/present-protocol.test.js` | Protokoll Ende-zu-Ende (Controller, `vm`) |
| `tests/present-view.test.js` | Empfänger-Verhalten (Fake-DOM) |

### Nebenbei behoben

- **`sw.js` cachete jede Navigation unter dem festen Schlüssel `index.html`.**
  Die zuletzt besuchte Seite überschrieb damit den Eintrag der Startseite – nach
  einem Besuch von `present.html` oder `/agent` hätte man offline die falsche
  Seite bekommen. Mit einer zweiten auslieferbaren Seite war das nicht mehr
  hypothetisch. Gecacht wird jetzt unter der URL der Anfrage.
- **Build-Wächter prüfte auf den Substring `css/styles.css`.** `present.html`
  nennt die Datei in einem Kommentar; der Wächter hätte den Release-Build
  abgebrochen und `present.html` unausgepackt gelassen. Er prüft jetzt das
  `<link>`-Tag.

### Bewusst nicht gemacht

- **Referentenansicht** (nächste Folie, Timer, Notizen für den Vortragenden).
  Sie widerspricht der Vorgabe, dass die Haupt-UI unverändert bleibt.
- **Auswahl von Folien** (nur Seiten 3–7 zeigen). Ergäbe sich später als
  `planSlides` mit `{from, to}`.
- **`[data-part]`-CSS für alle Ebenen.** Die Ebenen-Positionierung in
  `css/styles.css` ist per **ID** adressiert (`#bgLayer`), nicht per
  `data-part`. Auf einer gemounteten, aber nicht aktiven Seite fällt die
  Hintergrundebene dadurch auf Höhe 0 – der Seitenhintergrund ist dort
  unsichtbar. Im Präsentationsmodus unauffällig (immer nur eine Seite), deshalb
  hier bewusst nicht angefasst: es wäre eine Änderung an der Hauptansicht. Als
  eigener Schritt mit eigener Prüfung sinnvoll.
