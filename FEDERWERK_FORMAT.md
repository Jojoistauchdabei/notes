# Federwerk-Notizformat (`federwerk-1`)

Menschenlesbare Doku zum JSON-Export der Federwerk-Handschrift-App.
Maschinenlesbar: `federwerk.schema.json` (JSON Schema), Einstieg für LLMs: `llms.txt`.
Format-Metadaten setzt `js/format-doc.js` (`GrimoireFormat.attachFormatMeta`).

## Überblick

- **Gesamt-Export** (`exportAllJSON`, Datei `grimoire-export.json`):
  `{ books, folders, openBookId, openPageId, $schema, formatVersion, formatDoc, _ai }`
- **Einzelbuch-Export** (`exportBookJSON`, Datei `grimoire-<Titel>.json`):
  `{ id, title, paper, updatedAt, folderId, lang, pages, $schema, formatVersion, formatDoc, _ai }`
- **Metadaten**: `$schema` → `./federwerk.schema.json`, `formatVersion` → `"federwerk-1"`,
  `formatDoc` → `./FEDERWERK_FORMAT.md`, `_ai` → Inline-Lesehinweis für KI-Chats
  (`{format, version, schema, fields, promptHint}`).
- **Import** (`importAllJSON`) ignoriert die Meta-Felder; alte Exporte ohne Meta bleiben lesbar.

## Koordinaten

- Zeichenfläche (Canvas) pro Seite: **1000 × 1414 px** (A4-Verhältnis, Default).
- Strokes: absolute Canvas-Pixel der jeweiligen Seite (`x`: 0–Seitenbreite, `y`: 0–Seitenhöhe).
- Texte/Bilder: **normiert 0–1** relativ zu Seitenbreite/-höhe.

## Datenmodell

### Buch

| Feld | Typ | Bedeutung |
|---|---|---|
| `id` | string | Eindeutige Buch-ID |
| `title` | string | Buchtitel |
| `paper` | string | Papiervorlage, Buch-weit (Design + Maße, Katalog `js/paper-templates.js`: `blank-a4`, `blank-a5`, `blank-square`, `blank-letter`, `lined-a4`, `lined-margin-a4`, `grid-a4`, `grid-large-a4`, `dots-a4`, `cornell-a4`, `todo-a4`, `music-a4`). Legacy `""` → `blank-a4`, `"lined"` → `lined-a4`, `"grid"` → `grid-a4` |
| `updatedAt` | number | Änderungszeit (ms seit Epoch) |
| `folderId` | string \| null | Ordner-ID oder `null` (= Unsortiert) |
| `lang` | string | Suchsprache des Buchs (z. B. `"de"`) |
| `kind` | string (optional) | Dokumenttyp: `"notebook"` (Default, Feld darf fehlen) oder `"flashcards"` (Karteikarten-Deck, Logik `js/flashcards.js`, UI `js/flash-ui.js`) |
| `cards` | Card[] (optional) | Karteikarten – nur bei `kind: "flashcards"` (s. unten) |
| `deckOptions` | `{newPerDay, maxReviewsPerDay}` (optional) | Tages-Limits des Decks (Defaults 20 / 100) |
| `reviewLog` | `{t, g, id}[]` (optional) | Bewertungs-Verlauf (max. 1000, älteste fallen raus; `g` = `again`/`hard`/`good`/`easy`). Fehlt bei Alt-Decks. Basis für Aktivität, Streak, Tagesquote. |
| `pages` | Page[] | Seiten in Reihenfolge (Decks behalten min. 1 Notizseite) |

### Seite

| Feld | Typ | Bedeutung |
|---|---|---|
| `id` | string | Seiten-ID |
| `strokes` | Stroke[] | Handschrift-Pfade |
| `texts` | TextBox[] | Getippte Textboxen |
| `images` | Image[] | Eingebettete Bilder |
| `bg` | string \| null | Seiten-Hintergrund als Bild-`dataURL` oder `null` |
| `audio` | Take \| fehlt | Sprachaufnahme der Seite (s. unten, SPEC-39). Fehlt = keine Aufnahme. |
| `size` | `{w,h}` \| fehlt | Eigenes Seitenformat in Canvas-px (Seitenformat-Wahl, Bild-/PDF-Import mit nativem Seitenverhältnis). Fehlt = Buchvorlage folgen (UI: „Buchvorlage (auto)"); Vorlage selbst defaultet auf A4 (1000×1414). `page.size` gewinnt immer gegen das Buch-Template; Bild-/PDF-Seiten bleiben vom Vorlagenwechsel unangetastet. A4-Default wird nicht persistiert. |

### Stroke (Handschrift)

`{ tool, color, size, points[{x, y, p}], ... }`

- `tool`: `"pen"` (Deckstrich) oder `"marker"` (halbtransparenter Highlighter).
- `color`: CSS-Farbe, `size`: Strichbreite in Canvas-px.
- `points`: Pfadpunkte; `x`/`y` in Canvas-px, `p` = Stift-Druck 0–1 (optional, Default 0.5).
- Optional (Shapes): `closed`, `fill` + `fillAlpha`, `dash` (Strichelung), `alpha`, `highlighter`.
- Optional (Sprachaufnahme, SPEC-39): `rec` = ID der Aufnahme dieser Seite, `recT` = Offset des Strichs **in Millisekunden seit Aufnahmebeginn**. Fehlen beide, ist der Strich „Basis": er gehört nicht zum Zeitlauf und ist im Replay sofort da. Genau ein Take pro Seite – eine zweite Aufnahme ersetzt die erste (die Marken der alten werden entfernt).

### TextBox (getippt)

`{ id, x, y, html }` – `x`/`y` normiert (0–1), `html` ist Rich-Text
(`h1`–`h3`, `b`, `i`, `u`, Listen, `style`-Attribute für Farbe/Ausrichtung/Größe).

### Image

`{ id, x, y, w, src }` – Position/Breite normiert (0–1, Höhe aus Seitenverhältnis),
`src` ist eine `dataURL` (`data:image/...;base64,...`) oder eine App-interne
`blob:`-URL (nur innerhalb der laufenden App auflösbar – beim Export via
`GrimoireStore.inlineBook` werden Blobs zu dataURLs aufgelöst).

### Take (Sprachaufnahme, optional, SPEC-39)

`page.audio` – eine Aufnahme pro Seite. `src` ist eine `dataURL`
(`data:audio/webm;base64,...` o. ä.) oder eine App-interne `blob:`-URL, gleicher
Blob-Store wie Seitenbilder. Beim Export löst `GrimoireStore.inlineBook` sie zu
dataURLs auf, beim Import legt `extractBook` sie wieder ab.

| Feld | Typ | Bedeutung |
|---|---|---|
| `v` | integer | Format-Version (aktuell `1`) |
| `id` | string | Take-ID; ein Stroke gehört dazu, wenn sein `rec` hierher zeigt |
| `src` | string \| null | Aufnahme-Bytes (`data:audio/...` oder `blob:<id>`) |
| `mime` | string | Container, z. B. `audio/webm` (Opus) oder `audio/mp4` (Safari) |
| `dur` | number | Aufnahmedauer in ms |
| `startedAt` | number | Beginn als ms-Epoch |
| `stt` | string \| null | `webspeech` (live während der Aufnahme) oder `whisper` (im Browser, offline) |
| `lang` | string | Sprache der Erkennung, z. B. `de-DE` |
| `segments` | Segment[] | `[{from, to, text, conf?}]`, `from`/`to` in ms seit Aufnahmebeginn |
| `peak` | number[] | ~96 Pegelbalken 0..1 für die Zeitleiste |
| `marks` | number | Anzahl zeitgestempelter Striche (nur Hinweis) |

Die Zeiten stammen aus zwei Quellen mit unterschiedlicher Genauigkeit: Web Speech
liefert keine Zeitstempel, dort ist `from` das Ende des vorigen Satzes
(Satz-Anker, meist ±1 s). Whisper liefert echte Segmentzeiten (Genauigkeit ca.
±0,2 s). Nach dem ersten Abspielen wird `dur` auf die tatsächliche Audiolänge
nachgezogen, damit die Zeitleiste nicht zu kurz ist.

### Ordner

`{ id, name, parentId, createdAt, updatedAt }` – flache Liste, kein Verschachteln in der UI.

### Karteikarte (nur bei `kind: "flashcards"`)

`{ id, front, back, frontImg, backImg, createdAt, updatedAt, ease, interval, reps, lapses, due, lastReview, suspended, totalReviews, correctReviews }`

- `front`/`back`: Frage/Antwort als Text (HTML-light erlaubt, Suche strippt Tags).
- `frontImg`/`backImg`: optionales Bild als `dataURL` oder App-interne `blob:`-URL (gleicher Blob-Store wie Seitenbilder; Export löst zu dataURLs auf).
- **Lernsystem (SM-2/Anki-Hybrid, `js/flashcards.js`)**: Buttons Nochmal (`again`, q=0) / Hart (`hard`, q=3) / Gut (`good`, q=4) / Leicht (`easy`, q=5). Ease-Update per SM-2-Formel (Start 2.5, clamp 1.3–2.8). Intervalle: neu → Nochmal 10 Min, Hart/Gut 1 Tag, Leicht 4 Tage; Wiederholung → Nochmal Reset (10 Min), Hart `prev×1.2`, Gut `prev×ease` (2. Wdh. fix 6 Tage), Leicht `prev×ease×1.3`. `due`/`lastReview` in ms seit Epoch, `interval` in Tagen.
- **Auswertungen (UI `js/flash-ui.js`, Tab „📊 Auswertung")**: Reife pro Karte (`new` → `learning` → `young` → `mature` ab 21 Tagen Intervall), Beherrschung 0–100 (aus Intervall), Trefferquote, schwierige Karten (≥ 3 Fehler oder Ease am Minimum), Lern-Streak, Aktivität/Quote pro Tag, Fälligkeits-Vorschau.
- CSV: `Vorderseite;Rückseite` pro Zeile (RFC-4180-Quotes), Kopfzeile optional.

## GoodNotes-Export

`.goodnotes` ist ein separates Containerformat (siehe `specs/34-goodnotes-format-container.md`).
Der Export bettet zusätzlich `federwerk.json` ein
(`{format, formatVersion, title, pages, exportedAt}`) – GoodNotes und der
Federwerk-Import (`GoodNotes.parseDocument`) ignorieren die Datei.

## Beispiel (gekürzt)

```json
{
  "$schema": "./federwerk.schema.json",
  "formatVersion": "federwerk-1",
  "formatDoc": "./FEDERWERK_FORMAT.md",
  "_ai": { "format": "federwerk-notebook", "version": "federwerk-1", "promptHint": "..." },
  "books": [
    {
      "id": "abc123", "title": "Notizen", "paper": "grid",
      "folderId": null, "pages": [
        {
          "id": "p1",
          "strokes": [{ "tool": "pen", "color": "#2a1a0e", "size": 3,
                        "points": [{ "x": 100, "y": 200, "p": 0.5 }] }],
          "texts": [{ "id": "t1", "x": 0.08, "y": 0.05, "html": "<h2>Hallo</h2>" }],
          "images": [],
          "bg": null
        }
      ]
    }
  ],
  "folders": []
}
```

## Versionen

- `federwerk-1` (aktuell): wie oben beschrieben.
