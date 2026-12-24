# HTML-Lerndokumente: sichere Umsetzung

Status: Vorschau-Kern und HTML-Editor sind über Neu → HTML-Webseite in die Bibliothek integriert (Office-Typ `web`). Lokale Speicherung und der normale Besitzer-Sync nutzen das Office-Envelope; HTML-Import/Dateiexport, eine vorherige Revision und ausdrückliche ChatGPT-Vorschläge sind umgesetzt. Gastzugriff auf eine ausdrücklich freigegebene, unveränderliche HTML-Revision ist implementiert und lokal getestet; keine produktive Bereitstellung.

## Format und Oberfläche

- Office-Dokumenttyp `web` mit Titel, HTML-Quelltext (UTF-8, max. 512 KB), Revision und einer vorherigen Revision. Besitz wie bei anderen Büchern. Nicht als generisches HTML im Federwerk-DOM darstellen.
- Quelltext in einer textarea/einem Codeeditor bearbeiten. Vorschau immer als
  neu erzeugter Frame via `FWWebDocument.preview`. Entferne den alten Frame beim
  Aktualisieren. Im Frame laufen eingebettete Skripte und CSS, keine Host-Cookies,
  Host-DOM, Formübermittlung, Popups, Top-Navigation oder externes Laden von
  Ressourcen über fetch/Assets. Die Sandbox verhindert jedoch nicht unbedingt
  die Navigation des Frames selbst: keine privaten Daten an die Vorschau
  übergeben, und nicht als Netzwerk-/Tracking-Sandbox für vertrauliche Daten
  versprechen. Bei Freigabe fremder Dokumente Vorschau bewusst starten lassen.
- Bilder und Fonts eingebettet als Daten-URLs statt externer Abhängigkeiten;
  umfangreiche Medien später separat, ebenfalls ohne Zugriff auf Host-Cookies.
- AI-Änderung: nur den gewählten HTML-Quelltext und die konkrete Aufgabe nach
  transparenter Zustimmung des Nutzers an den konfigurierten Anbieter senden.
  Eine Antwort ist lediglich ein Entwurf, kein automatisch ausgeführtes Skript:
  Quelltextvorschlag anzeigen, Übernahme explizit bestätigen und Vorschau anschließend bewusst starten; Revision/Aktualität prüfen und alte Revision für Rückgängig behalten. Aktuell nutzt der Editor das erste vom verbundenen ChatGPT-Konto gelieferte Modell und höchstens 12000 Zeichen Quelltext.

## Synchronisation und Freigabe

- Web-Typ verwendet das bestehende Buch-/Office-Envelope mit synchronisiertem Quelltext und Revision. Besitzer-Sync und Konfliktbehandlung folgen der vorhandenen Dokumentlogik. Gastlinks enthalten eine unveränderliche Lesekopie der beim Teilen gewählten Revision. Payload niemals als
  `text/html` unter Federwerk-Origin ausliefern, JSON oder Download-Attachment.
- Der Eigentümer erstellt bewusst einen Gastlink (1 Stunde, 24 Stunden oder 7 Tage). Nur aktueller HTML-Quelltext, Titel, Dokument-ID und Revision werden als feste Lesekopie abgelegt. Vorherige Versionen, andere Dokumente und KI-Chats bleiben privat. Die gesonderte Webseite `guest-web.html` tauscht den Fragment-Link in eine kurzlebige Gast-Sitzung und zeigt nach ausdrücklichem Start die isolierte Vorschau. Aufrufe werden auf den einzelnen HTML-Snapshot begrenzt; kein Account, keine Dokument-/Event-API, keine Bearbeitung. Ein Widerruf bzw. Ablauf beendet die Vorschau beim nächsten Status-Poll. Bereits ausgelieferter Quelltext lässt sich nicht zurückholen.
- Erneutes Teilen nach einer Änderung erstellt einen anderen unveränderlichen Link. Gemeinsame Bearbeitung von HTML und Office ist nicht implementiert; dafür braucht es eine revisionsgesicherte Schreib-ACL.
- Gastbearbeitung und AI sind getrennte Berechtigungen. Keine ChatGPT-Sitzung,
  API-Schlüssel, anderen Dokumente oder Kontodaten an Gast/Frame übermitteln.
- Vor Deployment: zusätzlich zu den lokalen Browser-/Sync-Regressionen echte Server- und Gastzurechtstests mit funktionierenden lokal ausgeführten
  Quiz-Buttons und Sandbox-Versuchen (parent DOM, Cookies, fetch, Popups,
  Topnavigation); Integrationstests für Revocation, Ablauf, fremde ID,
  Versionskonflikte und serverseitige Payload-Grenzen.

Lokale Abnahme: HTTP-Suite und `CHROMIUM_PATH=/path/to/chromium python server/test/guest-web-browser-smoke.py` nach `npm run build` prüfen echten Gastlink, mobile Vorschau, Skript-Interaktivität, blockierten Parent-DOM-Zugriff, unveränderliche Revision und Widerruf.
