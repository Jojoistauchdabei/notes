# Geteilte Textkopie (WordCraft)

Ein erster sicherer Mehrbenutzer-Editor. Im WordCraft-Textdokument über
**Weitere Dokumentaktionen → Geteilte Textkopie (WordCraft)** sichtbaren Klartext
prüfen und ausdrücklich eine neue gemeinsame Kopie und einen Gastlink erzeugen.
Das ursprüngliche WordCraft-Dokument bleibt unverändert; Formatierung, Bilder,
Dateianhänge, ausgeblendete Metadaten und andere Bücher werden nicht übertragen.

Der Besitzer öffnet die gemeinsame Kopie über die dortige Liste. Weitere
unabhängige Lese- oder Bearbeitungseinladungen können für dieselbe Kopie erstellt
werden; die Gäste benötigen kein Konto und teilen trotzdem exakt eine Version.
Links laufen nach 1 Stunde, 24 Stunden oder 7 Tagen ab und sind unabhängig
widerrufbar. Die verwaltende Besitzeransicht nutzt die normale Anmeldung.
Gastberechtigungen benutzen die bestehenden gehashten 256-Bit-Einladungs- und
kurzlebigen Sitzungs-Token; keine Kontorechte, keine anderen Dokumente,
Notebook-/HTML-, Dateien-, KI- oder SSE-Endpunkte. Ein Link ist ein
Zugriffsschlüssel und darf nur an gewollte Teilnehmer weitergegeben werden.

Jeder Textzugriff prüft den Besitzer oder eine gültige scoped Einladung.
Speichern verwendet atomare SQL-Bedingungen auf Kopie, Basisrevision und für
Gäste zusätzlich Berechtigung und Ablauf. Konkurrenz auf derselben Revision
führt zu genau einer erfolgreichen Änderung und HTTP 409 für die andere.
Der Editor erhält den unsaved Entwurf, zeigt den neueren Servertext separat
und erlaubt bewusstes Laden der neuen Basisrevision mit separatem Entwurf zur
manuellen Zusammenführung. Nur **Revision speichern** teilt eine Änderung.
Polling alle vier Sekunden aktualisiert den sichtbaren Stand, ohne fremde
Ergebnisse über einen noch nicht gespeicherten Entwurf zu schreiben. Widerruf
oder Ablauf beendet die Gastansicht; bereits gelesene Inhalte können nicht
nachträglich zurückgeholt werden.

Die geteilte Kopie ist unabhängig vom Original, lässt sich als TXT
herunterladen und kann manuell übernommen werden. Keine automatische Rückführung,
kein CRDT, keine gleichzeitige Zeichen-für-Zeichen-Bearbeitung, keine Rich-Text-
Formatierungen oder vollständige Office-/ArtCraft-Projektbearbeitung. Bis zu
100 gemeinsame Kopien pro Konto; weitere Projekt-/Datei-ACLs und Revisionen
für GridCraft/DeckCraft und grafikbasierte ArtCraft-Dokumente sind die nächsten
Ausbaustufen.

Tests: `npm run test:server`, `npm run test:http`, `npm test`.
Browser-Abnahme nach `npm run build` optional mit Python Playwright:
`CHROMIUM_PATH=/path/to/chromium python server/test/shared-office-browser-smoke.py`.
Alle Server- und Browser-Testdaten laufen ausschließlich in temporären lokalen
Verzeichnissen, keine Live-Daten.
