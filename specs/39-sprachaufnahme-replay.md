# SPEC-39: Sprachaufnahme mit Stroke-Zeitachse + Replay

- Quelle: eigene Anforderung (Ausbau von SPEC-35 §2 „Audio-Recording", ohne
  Cloud-Sync/CRDT und ohne Transkript-Box-Suche – das ist jetzt erledigt)
- Kategorie: Feature
- Status: umgesetzt

## 1. Beschreibung

Du dikkierst deine Gedanken, schreibst dabei, und danach lässt du beides
wiederlaufen: **🎙 Aufnehmen** nimmt die Stimme auf und merkt sich für jeden
Strich, in welcher Millisekunde der Aufnahme er entstanden ist. **↺ Replay**
spielt die Aufnahme ab und zeichnet die Striche im Takt mit – der aktuelle
Strich wächst sichtbar nach. Klick auf einen Strich springt im Audio zu seinem
Anfangszeitpunkt (die Umkehrung aus SPEC-35 §4).

Erfasst wird **clientseitig**, in zwei Stufen:

1. **Web Speech API** (`SpeechRecognition`, Chrome/Edge/Safari 14.1+): läuft live
   während der Aufnahme, 0 Download, 0 Modell. Ehrlich benannt: in Chrome
   rechnet die Erkennung auf Googles Servern – das ist trotz Browser-API nicht
   wirklich lokal, und die Erkennung liefert **keine** Zeitstempel. Die
   Transkript-Segmente sind deshalb Satz-Anker (`from` = Ende des vorigen
   Satzes), meist ±1 s.
2. **Whisper im Browser** (`transformers.js`, WebGPU oder WASM): echtes Offline,
   echte Segmentzeiten (±0,2 s). Wird nur auf ausdrücklichen Klick im Replay
   geladen (Modell ca. 40–80 MB, einmalig, dann aus dem HTTP-Cache) und ersetzt
   dann das Web-Speech-Transkript. Kein Tracking, kein Konto, kein Server.

## 2. UI / Verhalten / Aufbau

- **Werkzeugleiste**: `🎙 Aufnehmen` (Toggle, `aria-pressed`, rot hinterlegt
  solange aufgenommen wird) und `↺ Replay` (deaktiviert, solange die Seite keine
  Aufnahme hat). Beide Knöpfe hängen an `FederwerkVoice.syncChrome()`.
- **Fußzeile**: während der Aufnahme ein roter Chip mit Laufzeit, laufendem
  Zwischen-Transkript und Pegelbalken.
- **Replay-Overlay** (eigenes, wie Graph/Karten/Liveshare, in `index.html`):
  eigene Zeichenfläche (nicht die Bühne – im Continuous-Scroll-Modus tauscht
  der Seitenschalter `#drawCanvas` aus), Transportleiste (⏮ ▶/⏸ ⏪ ⏩ ⏭ Tempo
  0,5–2×, Positionsregler, Uhr), Zeitleisten-Canvas mit Pegelbalken + blauen
  Strich-Marken + rotem Abspielkopf (klickbar), Transkriptspalte (aktueller Satz
  hervorgehoben, Klick springt), Whisper-Zeile, Fuß mit Neu aufnehmen /
  Transkript als Textbox / Audio als Datei / Aufnahme löschen.
- **Tastatur**: `Leertaste` Play/Pause, `←`/`→` ±5 s (`Shift` ±15 s), `Pos1`
  Anfang, `Esc` schließen. Solange das Overlay offen ist, sind die
  Werkzeug-Kürzel der App gesperrt (`overlayOpen` in `app.js`) – sonst schriebe
  man während des Replays in die Seite hinein.
- **Uhr**: das `<audio>`-Element selbst (`audio.currentTime`). Dadurch sind
  Scrubbing, Pause und Tempo automatisch synchron. Fehlt das Blob (verwaist),
  läuft dieselbe Zeitleiste im **Stummbetrieb** aus der Wanduhr (nicht aus
  Frame-Deltas: `requestAnimationFrame` ist in verborgenen Tabs ausgesetzt).
- **Module** (`index.html`: alle drei vor `app.js`, im `sw.js`-Precache):
  - `js/voice.js` – reiner Kern, **kein DOM, kein Audio**: Take-Form,
    Marken (`rec`/`recT`), Zeitleiste, `renderPlan` (was ist bei t sichtbar),
    Transkript-Normalisierung, Pegelbalken, Treffer-Tests, Zeitformat.
    Testbar mit `node --test` ohne Browser.
  - `js/voice-rec.js` – MediaRecorder + Pegel (AudioContext/Analyser),
    Web Speech live, Whisper lazy, Transkript→Textbox, Audio-Export, Anbindung
    an `app.js`.
  - `js/voice-view.js` – das Overlay (Malen, Transport, Transkript, Aktionen).

## 3. Datenmodell

Eine Aufnahme pro Seite. Der Strich traegt seinen Zeitbezug selbst – dadurch
überstehen die Marken Undo/Redo, Seiten-Duplizieren, Optimieren
(`js/optimize.js`), GoodNotes-Import und Liveshare-Merge ohne Sondercode.

```
page.audio = { v, id, src, mime, dur, startedAt, stt, lang, segments[], peak[] }
stroke.rec  = page.audio.id   // zu welcher Aufnahme der Strich gehört
stroke.recT = <ms>            // sein Offset in dieser Aufnahme
```

- `src`: `blob:<id>` im Blob-Store (`js/store.js`) – beim JSON-Export wird es zu
  einer `data:audio/...`-URL aufgelöst, beim Import wieder eingelagert. Cloud-Sync
  (Appwrite) hasht und rewritet die Ref mit (`js/appwrite-sync.js`).
- `segments[]`: `{from, to, text, conf?}` in ms seit Aufnahmebeginn.
- `peak[]`: ~96 Pegelbalken 0..1 für die Zeitleiste.
- `dur` wird beim ersten Abspielen auf die echte Audiolänge nachgezogen, sonst
  zeigt die Zeitleiste zu früh das Ende an.
- **Eine zweite Aufnahme ersetzt die erste**: die Marken des alten Takes werden
  entfernt, die Striche bleiben als „Basis" stehen. Sonst hinge ein `recT` an
  zwei widersprechenden Audios. Striche ohne Marke (vor der Aufnahme, Import,
  Gast im Liveshare) sind **Basis**: im Replay sofort sichtbar, ohne Animation.

## 4. Akzeptanzkriterien

- [x] Aufnahme pro Seite, Knopf im Tooltip mit Toggle-Zustand, Pegelanzeige.
- [x] Jeder Strich bekommt beim Commit seinen Audio-Offset (`rec`/`recT`).
- [x] Replay zeichnet die Striche zeitgleich zum Ton; der aktuelle Strich wächst
      nach, statt zu springen.
- [x] Klick auf einen Strich im Replay springt im Audio zu seinem Zeitpunkt.
- [x] Transkript: live aus der Web Speech API, optional durch Whisper im Browser
      (offline, echte Segmentzeiten) ersetzbar.
- [x] Transkript als durchsuchbare Textbox auf die Seite legbar (mit Zeitmarken).
- [x] Audio überlebt Neuladen und wandert mit: IndexedDB-Blob, JSON-Export
      (dataURL), Appwrite-Sync. Nicht materialisierbare Refs fliegen ganz raus,
      damit keine halben Takes zurückbleiben.
- [x] Aufnahme endet beim Seitenwechsel und beim Leeren der Seite mit.
- [x] Ohne Mikrofon (kein `MediaRecorder`, kein https) verständliche Meldung,
      kein Fehlerbild. Ohne Audio-Blob läuft das Replay als Stummbetrieb weiter.
- [x] Kein Tracking ohne Klick: Whisper lädt erst auf ausdrücklichen Wunsch und
      nur vom im Quelltext benannten CDN (`WHISPER_CDN` in `js/voice-rec.js`).

## 5. Verifikation

- `tests/voice.test.js` (48 Tests): Take-Form, Marken, Zeitleiste/Sortierung,
  `renderPlan` (genau ein Strich wächst), `sliceStroke` (Formfelder bleiben),
  Transkript-Normalisierung (Sortierung, Klemmung, Verschmelzung), Pegelbalken,
  BBox/Treffer, Zeitformat, Store-Roundtrip der Aufnahme, Format-Validierung,
  Verdrahtung (Skripte in `index.html` + `sw.js`, Haken in `app.js`, kein
  dynamischer `import()` im Quelltext, Schema/Doku/CSS vorhanden).
- Manuell (mit Mikrofon-Freigabe): 30 s diktieren und dabei schreiben → Replay;
  Wort timestamps im Transkript mit dem Strich vergleichen; Whisper einmal laden
  und dann im Flugmodus transkribieren; Export/Import der JSON prüfen
  (`audio.src` muss eine `data:audio/...`-URL sein).

## 6. Bekannte Grenzen

- Web Speech in Chrome ist **nicht** wirklich clientseitig (Server-Erkennung).
  Wer das nicht will, nimmt Whisper – dafür einmalig 40–80 MB.
- Eine zweite Aufnahme ersetzt die erste (kein Mehr-Take pro Seite, V1).
- Liveshare-Gäste sehen keine Aufnahme (sie ist nicht Teil des Seiten-Snapshots),
  ihre Striche haben folglich keinen Zeitbezug.
- Transcript-Zeiten der Web-Speech-API sind Satz-, keine Wort-Anker.
- Kein Schnitt/Trimmen der Aufnahme, keine Nachbearbeitung.
- `.goodnotes`-Export enthält weiterhin kein Audio (GoodNotes-Containerformat).

## 7. Offene Entscheidung

Soll eine Seite mehrere Aufnahmen (Take-Liste) bekommen? Dann wird `page.audio`
zu `page.takes[]` und jeder Strich braucht `take` statt `rec` – der Logik-Kern
in `js/voice.js` müsste `timeline(page, takeId)` werden.