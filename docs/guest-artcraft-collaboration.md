# Gast-Zusammenarbeit und ArtCraft – Iststand und nächste Schritte

## Iststand (Main a35a0c3)

- WordCraft / GridCraft / DeckCraft: DOCX, XLSX und PPTX werden durch die vorhandenen Office-Bridges importiert, im Buchfeld `office` gespeichert und über das Sync-Envelope v3 übertragen. HTTP-Regressionen testen vollständige Übertragung unter zwei unabhängigen Sitzungen desselben Nutzers und Isolation gegenüber einem anderen Nutzer. Das ist Gerätesync, noch keine gleichzeitige Mehrbenutzerbearbeitung.
- PhotoCraft / VectorCraft / DesignCraft: vorhandene PSD-, SVG- bzw. IDML-Bridge bedeutet Formatimport, nicht eine vollständige eingebettete ArtCraft-App. Für jedes Format müssen Roundtrip, Medien und Bearbeitung separat geprüft werden.
- Native ArtCraft-Programme für Video, Audio, CAD und weitere Formate laufen nicht einfach in einem Browser. Einbau über geprüften WASM/Web-Port bzw. abgesicherten serverseitigen Renderer mit eigener Dateiadapter-Schicht, nicht durch automatische Ausführung beliebigen Programmcodes.
- Liveshare erlaubt Nutzern mit einem Account und Freigabe-Code die Teilnahme an einer Notizbuchseite. Die Ereignisarten sind Cursor, Anwesenheit, Stifte, Text und Seitensnapshots. Office-/ArtCraft-Zellen, Folien und Objekte sind keine unterstützten Live-Operationen. Keine anonyme Gastberechtigung vorhanden.
- Server muss Leserechte verbindlich durchsetzen; die Client-Filter allein reichen nicht. Der Share-Guard lehnt unberechtigte Mutationen und gefälschte Eigentümer-Snapshots jetzt ab.

## Implementierter Stand: kontolose Gastlinks (Notizbuchseiten)

- Opt-in im Liveshare-Hosten, wählbare Lese-/Bearbeitungsrechte und zwingender Ablauf innerhalb von sieben Tagen. Zwei 256-Bit-Geheimnisse (Einladung und separate vierstündige Sitzung), ausschließlich SHA-256-Hashes in SQLite. Einladung ist wiederverwendbar für mehrere ausdrücklich eingeladene Gäste; der Link-Besitz gewährt die gewählte Berechtigung. Maximal 100 aktive Sitzungen je Einladung sowie begrenzte Austausch- und Session-Anfrageraten.
- Link im URL-Fragment; beim Öffnen entfernt der Client ihn aus der Adresszeile, Beitreten tauscht ihn per POST aus. Session-Bearer ausschließlich im Speicher und nur an die gleichartige Origin gesendet, keine Konto-Anmeldung, kein Cookie, kein localStorage-Token.
- `/api/guest/share` und `/api/guest/events` sind auf exakt eine Seite/Freigabe beschränkt. Keine Gastberechtigung an Dokumente, Dateien, MCP, KI, Konto oder SSE. Polling alle vier Sekunden (keine unbefristet offene SSE-Sitzung). Jeder Gastaufruf prüft Ablauf, Widerruf, Rolle und Freigabe. Ein Leselink wird niemals durch den späteren Moduswechsel auf Edit hochgestuft; Downgrade greift sofort. Eigentümer kann aktive Gastlinks auch nach Neuladen widerrufen.
- Private Seiten/Projektinhalte werden nicht automatisch freigegeben. Gastbuch bleibt flüchtig (vom Store und Cloudsync ausgeschlossen), endet/verschwindet nach Ablauf oder Widerruf beim nächsten Poll. Bereits übertragene Inhalte kann kein Server beim Gast nachträglich „zurückholen“. Eingeladene dürfen nicht mit anderen privaten Dokumenten interagieren.
- Aktuell nur Stifte und Texte in einer freigegebenen Notizbuchseite; nicht Bilder/Anhänge, nicht ganze Notizbücher, keine Office-/ArtCraft-Live-Bearbeitung. Für diese Funktionen gelten die folgenden nächsten Phasen.

## Architektur für weitere Gast-Capabilities (Anforderungen)

1. Besitzer lädt explizit über einen einzelnen Link ein und wählt Lesen oder Bearbeiten sowie Ablaufzeit (begrenzt; keine unbegrenzte Gastfreigabe). Link enthält ein separates kryptografisch zufälliges 256-Bit-Secret; nicht den vorhandenen kurzen Share-Code als Gast-Token verwenden.
2. Server speichert ausschließlich Token-Hash, Freigabe-ID, Besitzer, Dokument-/Seiten-ID, Rolle, Ablauf und Widerruf. Exchange tauscht Secret einmalig gegen kurzlebige, isolierte Gast-Sitzung aus. Secret nicht in Logs oder Referrer; URL-Fragment plus POST-Exchange. Rate-Limits, Origin/CSRF-Prüfung, sichere Cookies und feste Größenlimits.
3. Gast erhält nur Zugang zu explizit freigegebenen Inhalten und Event-Endpunkten. Keine allgemeinen Nutzer-, Konto-, Such-, Dateien-, MCP-, KI- oder Projekt-API-Rechte. Identität und Name serverseitig kontrollieren; jede Aktion prüft Sitzung, Einladung, Freigabe, Ablauf und Rolle erneut. SSE nur für exakt eine Freigabe, bei Widerruf/Verfall schließen; keine breiteren Nutzerkanäle.
4. Bearbeitung nur in explizit freigegebenen Dokumenten; Schreib-/Snapshot-Regeln serverseitig, Besitzer bleibt Herr über Freigaben. Tokenrotation und Widerruf müssen laufende Sitzungen invalidieren. Tests: fremde Dokumente und Anhänge 403/404, Leseversuch zu schreiben 403, Edit-Operationen im erlaubten Dokument erfolgreich, abgelaufene/revoked Links und SSE abgewiesen, Rate-Limits und keine Konto-Hochstufung.

## Phase 2 – ArtCraft-Projekte und Live-Bearbeitung

- Gemeinsames, versioniertes Projekt-/Dokumentmodell mit Asset-Referenzen, Editor-Adapter nach Format und Capability-Liste (Anzeigen, Import, Editieren, Export, Live-Zusammenarbeit). Bestehende persönliche SQLite-Datenbanken dürfen dabei nicht für Gäste geöffnet werden.
- Word: blockbasierte Text-Operationen mit Revisionen; Grid: Zellen/Formeln/Blätter; Deck: Folien/Elemente; PSD/SVG/IDML: konkrete Objekte/Layer nur nach verifiziertem Editoradapter.
- Konfliktlösung und atomare Revisionen (optimistische CAS-Prüfung oder getestetes CRDT). Server validiert Operationstyp, Dokument/Seite, Revision, Rolle und Nutzlast; niemals Gast-Snapshot über Eigentümerversion schreiben lassen. Offline-Wiederaufnahme, Medien-ACL, Undo und Konfliktkopien testen.
- Projektfreigaben explizit an gewählte Projekte und Dokumente binden; keine automatische Freigabe sämtlicher vorhandener oder zukünftiger Inhalte. Einladungen verschachtelter Ordner/Projekte als eigene Berechtigungsprüfung.
- Jede integrierte ArtCraft-App erst als „eingebaut“ kennzeichnen, wenn tatsächlicher Browser-Import/Edit/Export und Sync getestet sind. Weitere native Apps nur mit realen Web/WASM-Adaptern anbieten.

## Abnahmekriterien

Zwei isolierte Browserprofile ohne gemeinsamen Account öffnen dieselbe autorisiert freigegebene Seite, der Leser kann ausschließlich lesen, der Edit-Gast kann eine erlaubte Operation senden, Widerruf sperrt sofort auch vorhandene Sitzungen. Für jedes Office-/Grafikformat: je zwei Nutzer-/Gerätesitzungen, Versionen, Datei-/Medienhashes, sichere Offline-Konflikte und nachgewiesene Roundtrips. Keine produktiven Testdaten oder extern freigegebenen Links erforderlich.
