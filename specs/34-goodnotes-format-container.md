# SPEC-34: GoodNotes .goodnotes Container-Format

- Quelle: GoodNotes 6 (2025/2026)
- Kategorie: Dokumentformat
- Status: Referenz

## 1. Beschreibung

Referenz-Spec für den `.goodnotes`-Container, den `js/goodnotes.js` (mit `js/gnzip.js`) importiert: ZIP-Layout, Protobuf-Wire + delimited Records, Apple-LZ4-Blöcke, TPL-Strokes, Stroke-/Eraser-/Shape-/Text-/Bild-/PDF-/Metadata-Felder und deren Grimoire-Mapping.

## 2. UI / Verhalten / Aufbau

- Container: ZIP (`PK` Magic `0x50 0x4B`), Einträge u. a. `schema.pb` (1:24), `index.notes.pb`, `index.attachments.pb`, `index.search.pb`, `index.events.pb`, `document.info.pb` (leer), flach `notes/<uuid>`, `attachments/<uuid>`, `search/<uuid>` (Bilder/PDFs). Beispiel-Pfade: `notes/70595252-5538-4AC1-8911-87EF87F9B26D`, `attachments/708BD533-C2A6-43B5-B3C1-83FE9D097266`. Alte Federwerk-Exporte mit `notes/<uuid>/pageN.pb` bleiben importierbar.
- Protobuf: Wire-Types varint/fixed32/fixed64/len-delimited, `decodeMessage`/`decodeDelimited` (varint-Längenpräfix pro Record) wie in `js/goodnotes.js`.
- Apple-LZ4: Blöcke mit Magic `bv41` (`62 76 34 31`), Varianten `bv4-`/`bv4$`, dekomprimiert seitenweise; Trailer `f4` + RGBA-Vorschau (kleines RGBA-Bild am Block-Ende).
- TPL: Troy-Hanson-TPL-Strokes, Header `tpl` + Format-String (z. B. Punkt-Layout x/y/pressure), danach Punkt-Arrays.
- Stroke: Felder x/y (Float-Arrays), pressure (0–1), color (RGBA), width (pt); Mapping → Grimoire-Canvas-Stroke (Punkte + Breite + Farbe).
- Eraser-Cuts: Radier-Segmente als Cut-Records (Stroke-ID + Bereich), beim Import Strokes splitten/kürzen.
- Shapes: Typ-Marker `f21`/`f22`/`f9` (Rechteck/Ellipse/Linie o. ä.) + Parameter (Bounds, Rotation); werden importiert.
- Typ35-Text-Runs: getippte Textboxen (Runs mit Font/Size/String); werden als Textboxen importiert (vgl. SPEC-28).
- Bilder: Attachments mit Crop-Rect + Rotation; Mapping auf Canvas-Bild-Objekt (Crop anwenden).
- PDF: Hintergrund-Referenz + MediaBox, z. B. `[0 0 612 792]` (US-Letter, pt); wird beim Import gerastert.
- Metadata: Titel, Seiten-Order, Delete-Flag, Template-Name pro Seite.
