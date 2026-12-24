# PDF-Notizbuch im Arbeitsbereich (PdfCraft-Workflow)

Der ArtCraft-Katalog bietet eine tatsächlich nutzbare PDF-Notizbuch-Funktion,
aber **nicht** den vollständigen nativen PdfCraft-Editor. Sie verwendet die
bereits eingebettete PDF.js-Version von Federwerk und keine externen Dienste.

1. Arbeitsbereich wählen → **+ Neu → PDF-Notizbuch importieren** oder im
   ArtCraft-Katalog die PdfCraft-Kachel öffnen.
2. PDF auswählen (vorhandene Größenbegrenzung; höchstens 200 Seiten pro
   Import), optional Seitenbereich angeben. Erst nach erfolgreichem Rendern
   wird im gewählten Arbeitsbereich ein neues Notizbuch angelegt.
3. Mit Federwerks Stift, Marker, Text und Bildern annotieren. Die einzelnen
   Seiten bleiben normale Federwerk-Notizseiten; Speicherung, Ordner und
   Synchronisation funktionieren wie zuvor. Der PDF-Marker ist im bestehenden
   Synchronisations-Envelope enthalten und wird bei MCP-Änderungen erhalten.
4. Über ArtCraft-Katalog im Arbeitsbereich wieder öffnen. Im Teilen-Menü
   **PDF exportieren** erzeugt ein neues mehrseitiges PDF mit gerasterten
   Seitenhintergründen, eingefügten Bildern, Tinte und vereinfachtem Text.
   Der Export ist auf 200 Seiten und 64 MB JPEG-Nutzdaten begrenzt.

## Begrenzungen

- Die Original-PDF-Datei wird nicht abgelegt oder verändert; die Seiten
  werden als Bilder importiert. Suchbarer Originaltext, Vektoren, Formulare,
  Links, Schriften, Metadaten und digitale Signaturen bleiben im exportierten
  Raster-PDF nicht erhalten. Auch Textbox-Formatierung wird vereinfacht.
- Passwortgeschützte oder nicht renderbare Dateien werden abgelehnt; das
  vorherige Projekt und seine Dokumente bleiben unverändert.
- Keine Exportfunktion für temporäre Gastansichten.
- Kein OCR, Redaktions-/Signaturwerkzeug oder vollständiger PdfCraft-Fork.

## Upstream

[PdfCraft](https://github.com/storytold/pdfcraft) veröffentlicht den Rust-Code
unter MIT/Apache-2.0. Der Upstream-README nennt eigene Kern-Crates
`pdfcraft-cos`, `pdfcraft-organize`, `pdfcraft-annot`, `pdfcraft-forms`,
`pdfcraft-render`, `pdfcraft-engine` und die egui-Oberfläche mit WASM-Build.
Der vollständige Web-Editor benötigt eine gepinnte, geprüfte Web-Build-
Distribution und einen Adapter für Federwerk-Projekte (Dateiobjekte,
Speicherung, Authentifizierung, Rechte, Synchronisation, Konflikte);
ein unkontrolliertes Fremd-iframe erfüllt das nicht. Die Upstream-
Markenzeichen/Logos sind separat eingeschränkt und nicht eingebunden.

## Prüfung

`npm test` (PDF-Binärdatei-Writer, Sync/MCP-Roundtrip), optional echter
Browser-Test mit `pip install playwright pymupdf`, `playwright install chromium`
und `python scripts/pdf-workspace-smoke.py`. Ein vorhandenes Chromium kann
mit `FEDERWERK_CHROMIUM=/pfad/zum/chromium` angegeben werden.
