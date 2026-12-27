# Federwerk · Funktionsprüfung vom 27. Dezember 2026

Ausgangspunkt war der lokale Hauptzweig bei 6aff747. Die 49 zugänglichen
Projektchats einschließlich Teilaufgaben dienten zur Auswahl der Prüffelder.
Mehrere Verlaufsstände beschreiben Zwischenlösungen oder getrennte Arbeitskopien.
Für die Bewertung zählt der aktuelle Code mit lokal reproduzierbaren Tests.

| Bereich | Lokal bestätigt | Für die Freigabe offen |
| --- | --- | --- |
| Bibliothek | Ordner, Suche, Verlauf, leere Ansichten, Filter zurücksetzen | Layout, VoiceOver und Tastatur auf Geräten |
| Schreiben | Stiftlogik, Marker, Radierer, Smart Ink, Autokorrektur und Seitenfluss | Pencil-Latenz und Erkennung mit realen Schreibproben |
| Import und Export | PDF-Arbeitsbereich, GoodNotes-Testdaten, ZIP-Grenzen, Seitenimport | Zwei Tests mit fehlender ex1.goodnotes sowie große Originaldateien auf iPad |
| Office und Zeichnen | WordCraft, GridCraft, DeckCraft, Excalidraw-Einstieg, WASM-Paketierung | Originaldateien öffnen, bearbeiten und in der Zielanwendung gegenprüfen |
| Schule | IServ-Cache, Matrix-Anhänge, Stundenplan, Karteikarten und Lernlogik | Reale Schulzugänge, Versand, Kalenderwechsel und Netzabbrüche |
| Zusammenarbeit | Lokale HTTP-Sitzungen, Sync, Konflikte, Freigaben, P2P und MCP | WorkOS-Rückkehr in die App und Mehrgerätebetrieb mit instabilem Netz |
| KI und Code | Chat-Anmeldung, Suchindex, Code-Editor und Entwurfstrennung | Live-Anbieter, Einwilligung zur Datenweitergabe, Python und Java unter iOS |
| Darstellung | Dashboard, Timer, Tablet-Regeln, Werkzeugleiste und Präsentationsfallback | Dark Mode, große Schrift, Rotation, AirPlay und externer Bildschirm |

## Reproduzierbare Ergebnisse

- `npm test` ergab 1.005 erfolgreiche und zwei übersprungene Tests.
- `npm run test:server` bestand mit 50 Tests. HTTP, MCP und Speicherbereinigung
  bestanden zusätzlich. Die Serverprüfungen liefen auch mit Node 24.
- `REQUIRE_OFFICE_WASM=1 REQUIRE_CRAFT_WASM=1 npm run release-web` baute beide
  Engines ein. Der Versionsstempel erkennt jetzt den Cache-Namen mit Icon-Suffix.
- Die iOS-Iconerzeugung aus dem SVG lieferte lokal auch die Größe 1024 × 1024.
  Der macOS-Job und das tatsächliche Archiv wurden hier nicht ausgeführt.

## Freigabestatus

Die Store-Freigabe bleibt offen. Der GitHub-Job erzeugt unsignierte Builds.
Der WorkOS-Link in der Kontoansicht verwendet einen relativen Pfad. Der API-Client
verwendet Cookies mit `same-origin`. Bei lokal gebündelten Assets fehlt der
Nachweis, dass Login und Backend dieselbe Sitzung verwenden. Ein Wechsel der
API-Adresse allein löst diese Frage nicht.

[Datenschutzerklärung](../datenschutz.html) und [Support](../support.html) sind
in den Einstellungen und im Anmeldedialog verlinkt. Die Datenschutzerklärung ist
ein Entwurf. Vor der Einreichung die Angaben zum Betrieb vervollständigen und
beide Seiten ohne Anmeldung unter der Produktionsdomain prüfen.
Das Konto-UI zeigt WorkOS, während der Server zusätzlich eine Registrierungsroute
anbietet. Vor der Abgabe klären, ob der Anmeldeprozess neue Konten anlegt,
und in diesem Fall die Löschung in der App ermöglichen.
Weitere Schritte stehen in der [iOS-Abnahme](ios-release-builds.md).
