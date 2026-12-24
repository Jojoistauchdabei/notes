# HTML-Lerndokumente: sichere Umsetzung

Status: Vorschau-Kern und HTML-Editor sind über Neu → HTML-Webseite in die Bibliothek integriert (Office-Typ `web`). Lokale Speicherung und der normale Besitzer-Sync nutzen das Office-Envelope; HTML-Import/Dateiexport, eine vorherige Revision und ausdrückliche ChatGPT-Vorschläge sind umgesetzt. Gastzugriff für Webseiten ist noch nicht freigegeben; keine produktive Bereitstellung.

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

- Web-Typ verwendet das bestehende Buch-/Office-Envelope mit synchronisiertem Quelltext und Revision. Besitzer-Sync und Konfliktbehandlung folgen der vorhandenen Dokumentlogik; Gastfreigabe bleibt offen. Payload niemals als
  `text/html` unter Federwerk-Origin ausliefern, JSON oder Download-Attachment.
- Nur explizit freigegebene, versionierte HTML-Inhalte mit vorhandener
  Eigentümerprüfung und einer revokablen, zeitbegrenzten,
  dokumentgebundenen Lese-/Bearbeitungsberechtigung an Gäste geben.
- Gastbearbeitung und AI sind getrennte Berechtigungen. Keine ChatGPT-Sitzung,
  API-Schlüssel, anderen Dokumente oder Kontodaten an Gast/Frame übermitteln.
- Vor Deployment: zusätzlich zu den lokalen Browser-/Sync-Regressionen echte Server- und Gastzurechtstests mit funktionierenden lokal ausgeführten
  Quiz-Buttons und Sandbox-Versuchen (parent DOM, Cookies, fetch, Popups,
  Topnavigation); Integrationstests für Revocation, Ablauf, fremde ID,
  Versionskonflikte und serverseitige Payload-Grenzen.
