# SPEC-36: Liveshare (Share-Link + Live-Cursor)

- Quelle: Federwerk (eigene Anforderung, SPEC-35 Share-Link-Teil)
- Kategorie: Feature
- Status: V1 umgesetzt (`js/liveshare.js`, Tests in `tests/liveshare.test.js`)

## 1. Beschreibung

Gemeinsam auf **einer Seite** schreiben, ohne
Drittanbieter-Tracking: Share-Link (Lesen/Edit, mit Ablauf) + Live-Session
mit farbigen Remote-Cursor + Namen. Transport: Federwerk-Server
(Polling), Merge per Last-Writer-Wins pro Stroke/Text-ID
(SPEC-35, kein Full-Overwrite).

## 2. Verhalten

- **Hosten** (🔴 Live / Bibliothek → Hosten): aktuelle Seite wird freigegeben.
  Erzeugt Code `s…` (12 Zeichen), Link `…#share=s…`, legt Row in `shares` an
  (Snapshot der Seite, Modus, Ablauf). Link wird in die Zwischenablage kopiert.
- **Beitreten** (Link öffnen → Dialog, oder Code einfügen): prüft Ablauf +
  Zurückziehung, lädt Snapshot in eine lokale Wegwerf-Kopie (`🔴 Titel`,
  ID `live-<code>`), fragt per `sync-request` den Vollstand beim Owner an.
- **Live**: Strokes/Texte reisen als `share_events`-Rows (Append-only),
  Cursor gedrosselt (~120 ms), Presence via `hello`/`heartbeat`/`bye`
  (Timeout 25 s). Polling, siehe `POLL_MS`.
- **Gast im Lesemodus**: sieht alles, kann nichts ändern (Stift/Radierer/Text
  blockiert). Im Edit-Modus schreibt er mit (Owner mergt per LWW).
- **Ende**: Verlassen (Gast-Kopie wird lokal gelöscht), Zurückziehen
  (Owner setzt `revoked`), Ablaufdatum.

## 3. Server

Freigaben und Events liegen in der Datenbank des Federwerk-Servers. `server/shares.js`
prüft bei jedem Event Session, Existenz, Ablauf, Zurückziehung und Modus.
Gastlinks ohne Konto beschreibt `docs/guest-artcraft-collaboration.md`.

## 4. V1-Grenzen (bewusst)

- Nur **Strokes + Texte** syncen live; **Bilder/Hintergründe** reisen nicht
  mit (Snapshot enthält sie nicht). Seite vorher ggf. ohne Bilder teilen.
- Snapshot > 48 KB wird gechunkt (max. 8 × 30 KB); darüber: Texte kürzen /
  Striche reduzieren, sonst Fehlermeldung statt stillem Datenverlust.
- Kein Tracking ohne Opt-in: Polling läuft nur während einer
  aktiven Session, kein Drittanbieter.

## 5. User-Story

Als Lerngruppe will ich eine Seite live teilen, damit alle gleichzeitig
mitschreiben und ich per Cursor zeige, wo wir sind – ohne Zoom-Konto,
nur mit Federwerk-Link.

## 6. Akzeptanzkriterien

- [ ] Zwei Browser (gleicher Server): Host-Link → Gast sieht Seite + Striche live (< 5 s, auch per Polling).
- [ ] Remote-Cursor beider Seiten farbig + Namen sichtbar.
- [ ] Lesemodus: Gast kann nicht schreiben/radieren; Edit-Modus: beide Striche bleiben erhalten (LWW, kein Overwrite).
- [ ] Ablauf + Zurückziehen blockieren Beitritt mit verständlicher Meldung.
- [ ] Offline/ohne Tabellen: klare Fehlermeldung, kein Datenverlust lokal.
- [ ] `npm test` grün (23 Liveshare-Tests in `tests/liveshare.test.js`, inkl. LWW-Konvergenz).

## 7. Verifikation

- Automatisiert: `npm test` (Code/Link, Ablauf/Rechte, Event-Build,
  Stroke-/Text-LWW, Snapshot/Chunks, Presence/Cursor-Drossel, Zeilen-Bodies).
- Manuell: 2 Browser, je 1 Account (oder 2 Accounts) auf demselben
  Server → hosten, beitreten, malen, radieren, Text editieren,
  Modus wechseln, zurückziehen, Ablauf abwarten.
