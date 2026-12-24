# HTML-Lerndokumente: sichere Umsetzung

Status: Vorschau-Kern in `js/web-document.js` + Tests; noch nicht in der
Produktionsoberfläche verdrahtet. Die bestehende Notebook-Importfunktion darf
HTML weiterhin nur als Daten behandeln. Keine Aktivierung von Gastzugriff oder
Änderung produktiver Dokumente.

## Format und Oberfläche

- Neuer Dokumenttyp `web` mit Titel, HTML-Quelltext (UTF-8, max. 2 MB), Revision,
  Besitzer. Nicht als generisches HTML im Federwerk-DOM darstellen.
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
  Diff/Vorschau zeigen und Übernahme explizit bestätigen; Revision/Aktualität
  prüfen und alte Revision für Rückgängig behalten.

## Synchronisation und Freigabe

- Web-Typ separat registrieren und validieren in Speicher, Sync,
  Export/Import, Dokumentliste und Konfliktbehandlung. Payload niemals als
  `text/html` unter Federwerk-Origin ausliefern, JSON oder Download-Attachment.
- Nur explizit freigegebene, versionierte HTML-Inhalte mit vorhandener
  Eigentümerprüfung und einer revokablen, zeitbegrenzten,
  dokumentgebundenen Lese-/Bearbeitungsberechtigung an Gäste geben.
- Gastbearbeitung und AI sind getrennte Berechtigungen. Keine ChatGPT-Sitzung,
  API-Schlüssel, anderen Dokumente oder Kontodaten an Gast/Frame übermitteln.
- Vor Deployment: echte Browser-Tests mit funktionierenden lokal ausgeführten
  Quiz-Buttons und Sandbox-Versuchen (parent DOM, Cookies, fetch, Popups,
  Topnavigation); Integrationstests für Revocation, Ablauf, fremde ID,
  Versionskonflikte und serverseitige Payload-Grenzen.
