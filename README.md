# Federwerk

[![CI – Tests](https://github.com/Jojoistauchdabei/notes/actions/workflows/ci.yml/badge.svg)](https://github.com/Jojoistauchdabei/notes/actions/workflows/ci.yml)

Handschrift-Notizbuch im Papier-Stil: Stift, Marker, Radierer, Textboxen mit Rich-Text-Editor, Bilder, Seiten mit Thumbnails. Das Dokument wird **durchgängig gescrollt** (alle Seiten in einem Stack, keine Seitenwechsel-Gesten – siehe [SPEC-37](specs/37-continuous-scroll-dokument.md)). Mehrere Dokumente, JSON-Einzel-/Gesamt-Export, **GoodNotes-Import (`.goodnotes`)**. Lokal im Browser, offline-fähig (PWA).

Einfach `index.html` öffnen oder hosten – kein Build, kein Server nötig.

## Stimme + Replay (SPEC-39)

🎙 **Aufnehmen** in der Werkzeugleiste: diktieren und dabei schreiben. Jeder
Strich bekommt beim Setzen seinen Audio-Offset (`stroke.rec` = ID der Aufnahme,
`stroke.recT` = Millisekunde im Audio) – er hängt am Strich selbst und übersteht
darum Undo, Duplizieren und Import ohne Sondercode. ↺ **Replay** spielt die
Aufnahme ab und zeichnet die Striche im Takt mit (der aktuelle wächst sichtbar
nach); ein Klick auf einen Strich springt im Audio zu seinem Zeitpunkt.

- **Transkript nur auf Wunsch:** Beim ersten Mal fragt Federwerk, ob der Browser
  live mitschreiben darf – je nach Browser geht die Stimme dafür an dessen Anbieter.
  Ohne Zustimmung bleibt der Ton bei Federwerk. **Whisper im Browser** (WebGPU/WASM)
  erkennt auf dem Gerät und lädt sein Modell (~40–80 MB) erst auf Klick von einem CDN.
- **Überlebt alles:** Audio liegt als Blob im IndexedDB, wird im JSON-Export zur
  `data:audio/...`-URL und geht über den Sync mit. „📝 Als Textbox“ legt
  das Transkript als durchsuchbare Textbox mit Zeitmarken auf die Seite.
- Aufbau: `js/voice.js` (reiner Logik-Kern, DOM-frei, `tests/voice.test.js`),
  `js/voice-rec.js` (MediaRecorder, Pegel, STT), `js/voice-view.js` (Overlay).
  Grenzen: eine Aufnahme pro Seite, kein Trimmen, Liveshare überträgt kein Audio.

## Dateien als Notizbuchseiten importieren

Im Notizbuch über „Seite hinzufügen“ Dateien auswählen (Mehrfachauswahl):
- PDF und Rasterbilder werden als Seitenhintergründe übernommen.
- GoodNotes-Dateien und entsprechende ZIP-Container übernehmen vorhandene Seiten.
- DOCX, XLSX, PPTX, HTML, TXT, CSV und Markdown werden lokal als editierbarer Text auf mehrere Seiten verteilt. Bei Excel werden Zellreferenzen und gespeicherte Werte, bei PowerPoint Folientexte übernommen. Layout, Bilder, Formatierung, Formeln und Animationen werden nicht rekonstruiert. Für visuelle Layouttreue vorab als PDF exportieren.
- ZIP mit bis zu 40 direkten unterstützten Dateien ist möglich; verschachtelte generische ZIPs, verschlüsselte Archive und alte binäre Office-Formate werden nicht unterstützt. Fehlgeschlagene Dateien werden gemeldet.

Import erfolgt im Browser ohne Hochladen an fremde Konverter. Bestehende Seiten werden nicht ersetzt.

PDF-Import und GoodNotes-PDF-Hintergründe verwenden PDF.js 4.10.38 lokal (inklusive Worker, Fonts, CMaps). Nach App-Shell-Cache kein CDN oder Internet für PDF-Import nötig.

## Excalidraw-Zeichnungen

Über **+ Neu → Excalidraw** oder das Menü **Excalidraw** öffnet Federwerk einen eingebetteten Excalidraw-Editor. Beim Öffnen aus IServ entsteht eine bearbeitbare Kopie in der Bibliothek. `.excalidraw`-Dateien lassen sich öffnen, bearbeiten und wieder als Excalidraw-Datei speichern. **Teilen** übergibt die Datei an die Teilen-Funktion des Geräts; in Browsern ohne Datei-Teilen wird sie zum Anhängen heruntergeladen. Editor, Stylesheet und Schriftdateien werden beim App-Build lokal gebündelt. Dafür läuft kein Excalidraw-Server im LXC; gemeinsames Live-Zeichnen ist nicht Teil dieses Datei-Workflows.

## Releases: Web, Desktop & Android (mit Autoupdate)

`dist/` ist nur ein lokales Build-Artefakt (`npm run build`) und wird nicht
eingecheckt. Jedes GitHub Release enthält:
- `Federwerk-vX.Y.Z-web.zip` – fertige Web-Dateien (entpacken und z. B. im
  LXC als `dist/` ablegen oder auf einem beliebigen statischen Host),
- Linux: `.deb`, `.AppImage`, `.rpm` – Windows: `-setup.exe`, `.msi`,
- Android: `.apk` je Prozessor-Architektur (GitHub-Verteilung, kein Play Store),
- `latest.json` + Signaturen fürs Desktop-Autoupdate.

Autoupdate: Desktop prüft beim Start via `latest.json` und installiert still
(Rust, `src-tauri/`); Android/Web zeigen bei neuer Version einen Banner
(`js/updater.js`, APK-Download bzw. Neuladen).

Release auslösen: Jeder Push auf `main` legt automatisch ein Release an
(Version aus `package.json`, belegter Tag → Patch wird hochgezählt; für
Minor/Major vorher `package.json` erhöhen + `npm run sync-version`),
manuell via Actions → „Auto-Release", oder Release im Web-UI anlegen.
Opt-out per Commit: `[skip release]` in der Commit-Message.

Einmalig nötige Secrets (Repo → Settings → Secrets and variables → Actions):
`TAURI_SIGNING_PRIVATE_KEY` (Inhalt von `src-tauri/updater-key`, nie committen);
optional für stabile Android-Updatekette: `ANDROID_KEYSTORE_BASE64`,
`ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`
(ohne sie: Debug-APK).

## Hosting: lokal im LXC, online über den Cloudflare-Tunnel

Die Web-App wird **nicht** mehr als Cloudflare Worker deployt. Sie läuft im
Proxmox-LXC (`deploy/lxc/`) als Node-Server (`server/`) mit SQLite und NAS-Ablage
und wird über den bestehenden Cloudflare-Tunnel veröffentlicht
(`cloudflared` im selben LXC, Ingress auf `127.0.0.1:8090` → nginx → Node).

- App: `https://federwerk.ponnet.org/`
- Deploy im LXC: `bash deploy/lxc/deploy-app.sh /pfad/zum/repo`
- Beim ersten SSO-Login nach Einführung von `email_verified_at` wird jedes
  bestehende Konto einmalig auf allen anderen Geräten abgemeldet; Passwort,
  Freigabe-Links und Kopplungscodes werden ungültig, Notizen bleiben. Das
  Gleiche gilt nach dem Einspielen einer älteren `auth.db`.
- iPad in der Web-App unter Einstellungen → Konto → iPad koppeln verbinden.
  Den einmaligen Code innerhalb von fünf Minuten in den iPad-Einstellungen eingeben.
- Unter `FW_DATA_DIR/users/<ID>/` liegen die persönliche SQLite-Datenbank
  `docs.db`, das Cache-Secret `.secret` und der lesbare Cache `IServ/Home`
  und `IServ/Wolke`. Die gemeinsame `auth.db` verwaltet Konten und Sitzungen.
  Das Secret signiert Versionskennungen und ist kein Anmeldetoken.

### Sicherungen

`federwerk-backup.timer` startet jede Nacht `backup.js`. Jeder Lauf legt einen
eigenen Satz `snapshot-<Datum>T<Uhrzeit>Z/` (UTC) unter `FW_BACKUP_DIR` und, falls
gesetzt, unter `FW_BACKUP_REMOTE` an. `FW_BACKUP_KEEP_DAYS` (Standard 14) zählt
Kalendertage einschließlich heute. Gelöscht werden nur eigene Sätze und nur nach
einem fehlerfreien Lauf. Händische Sicherungen und die früheren undatierten
Dateien bleiben liegen. Der Platzbedarf je Ort ist etwa Satzgröße × 14, während
des Laufs ein Satz mehr, dazu 256 MB Reserve.

Lässt sich eine einzelne Datenbank nicht sichern, laufen die übrigen Konten
weiter. Der Satz heißt dann `unvollstaendig-<Datum>T<Uhrzeit>Z/`, der Lauf endet
mit einem Fehler und löscht nichts. Beim Wiederherstellen wird ein solcher Satz
nur mit `--date` verwendet, wenn es zu diesem Datum keinen vollständigen gibt.

`install-units.sh` kopiert `backup.js` nach `/srv/federwerk/bin`; Auto-Update und
`deploy-app.sh` tun das nicht. Nach einer Änderung also von Hand:
`install -m 755 deploy/lxc/backup.js /srv/federwerk/bin/backup.js`.

Wiederherstellen (als root, im Repo-Checkout):

```bash
node deploy/lxc/restore.js --list
systemctl stop federwerk
node deploy/lxc/restore.js                     # neuester Satz
node deploy/lxc/restore.js --date 2026-01-31   # bestimmter Tag
node deploy/lxc/restore.js --undated           # alte Ablage ohne Datum
chown -R federwerk:federwerk /srv/federwerk/data
systemctl start federwerk
```

Der Dienst muss vorher beendet sein. Liegt neben einer Zieldatenbank noch eine
Datei `*.db-wal`, benennt das Skript sie in `*.db-wal.vor-restore` um; sonst würde
SQLite deren Änderungen über den wiederhergestellten Stand spielen. Die Sicherung
selbst wird nur gelesen.

Das Web-ZIP am Release bleibt als portables Artefakt für andere Hosts erhalten.

## Web-Build-Größe

`npm run build` erzeugt eine optimierte `dist/`:

- `altes_Papier.png` (2,5 MB) bleibt Quell-Asset, im Build kommt nur die
  Papier-Textur als WebP (95K) + JPEG-Fallback (176K) mit – `css/styles.css`
  wählt per `image-set` automatisch das Format des Browsers.
- Die Seiten-Skripte aus `index.html` werden zu **einem** gehashten, minifizierten
  Bundle (`js/app.bundle.<hash>.js`). `js/gnpdf-worker.js` bleibt separat
  (wird per `new Worker(...)` geladen).
- Gehashte Dateien (Bundle, CSS, Papierbilder) bekommen in `dist/_headers`
  `Cache-Control: public, max-age=31536000, immutable`; `index.html`, `sw.js`
  und das Manifest bleiben `must-revalidate`, damit Releases sofort ankommen.
- `dist/sw.js` precacht nur die App-Shell, nicht Screenshots/Doku.

Minifiziert wird mit dem per `npm ci` installierten esbuild.

## Design-Themes

Die App bringt 16 Designs mit. Standard ist **Papier** (unverändert: warme
Tinte, Ocker, Serifenschrift, Papier-Textur, folgt wie bisher dem System).
Darueber 15 Design-Varianten – Buntstift, Terminal, Zen, Neo-Brutalismus,
Editorial, Neon-Glas, Blueprint, Botanisch, Skeuomorph, Swiss sowie fuenf
Mischungen. Umschalten ueber das **🎨-Feld in der Kopfzeile**; Helligkeit
( Wie das System / Hell / Dunkel ) laesst sich pro Theme frei waehlen und
wird gemerkt (`localStorage`: `fw-theme`, `fw-scheme`).

Aufbau:

- `js/themes.js` – Auswahl, Nachladen, Speichern. Laeuft **synchron im
  `<head>`**, damit die Seite beim Start nicht kurz im Standard-Design
  aufblitzt. Benoetigt ein Attribut (`data-boot`), damit `build-dist.js` es
  nicht in das `defer`-Bundle zieht. Steht im `sw.js`-Precache, ist also
  offline vorhanden; ohne die Datei gaebe es gar kein Theme-System.
- `css/themes/_shared.css` – Adapter. Hebt die in `styles.css`
  **hartkodierten** Werte (Web-Fonts, `.btn-export`-Farben, `.stage`-Papier,
  `.text-box`-Tinte, Ordner-Baum-Brauntoene) auf Design-Tokens. Auf
  Nicht-Papier-Themen eingeschraenkt: `styles.css` beschreibt das
  Standard-Design bereits vollstaendig, und der Adapter darf es nicht
  veraendern.
- `css/themes/<design>.css` – je Design nur die Tokens (hell + dunkel) und
  eine kurze Signatur mit dem, was es vom Adapter abweichend will.
- `css/themes/papier.css` – **erzeugt**, nicht von Hand pflegen: spiegelt die
  `:root`-Tokens aus `styles.css`, damit auch das Standard-Design die
  Hell/Dunkel-Schaltung befolgt. Nach jeder Aenderung an den Tokens in
  `styles.css`: `npm run sync-paper-theme`. Ein Test (`--check`) verhindert,
  dass die beiden auseinanderlaufen.

Reihenfolge im Dokument: `styles.css` -> `_shared.css` -> `<design>.css`.
Geladen wird erst beim Auswaehlen; im Standard kommen nur 3 KB
(`papier.css`) extra dazu, die 15 Designs liegen ungenutzt auf der Platte
und werden vom Service Worker nach dem ersten Gebrauch gecacht.

Direktaufruf zum Ansehen/Verlinken, ohne die eigene Auswahl zu aendern:
`index.html?theme=12-herbarium&scheme=hell` (`scheme` = `hell|dunkel|auto`).
Geprueft von `tests/themes.test.js` (12 Tests).

## Speicher (IndexedDB + Bild-Blobs)

Der State (klein) liegt in IndexedDB (`grimoire-db`) plus localStorage-Backup; Bild-Bytes und PDF-Hintergründe liegen als Blobs separat in IndexedDB, im State steht nur eine kurze `blob:<id>`-Referenz. Das 5MB-localStorage-Limit greift damit nicht mehr. Beim ersten Start migriert die App bestehende Daten automatisch (Zähler in der Statuszeile). JSON-Export enthält weiter portable dataURLs (`inlineBook`/`extractBook` in `js/store.js`). Der Cloud-Sync läuft über den Federwerk-Server in `server/` (SHA-256-Dedupe für Anhänge; Client: `js/appwrite-files.js`, `js/appwrite-sync.js`). **Liveshare** (Share-Link mit Lesen/Edit + Ablauf, Live-Cursor, LWW pro Stroke) nutzt denselben Server (`server/shares.js`, `js/liveshare.js`, siehe `specs/36-liveshare.md`).

## Markdown-Editor (Live-Vorschau)

Eigene Seite **✎ Markdown** in der Kopfzeile (siehe
[SPEC-39](specs/39-markdown-editor.md)) – ein vollwertiger Markdown-Editor mit
Live-Vorschau nach dem markText-Prinzip: getippt wird das gerenderte Dokument,
die Markdown-Zeichen (`**`, `## `, `[[`, …) sind in `contenteditable="false"`-
Spans versteckt und erscheinen nur im Block, in dem der Cursor steht.

- **Parser** ist [markdown-wasm](https://github.com/rsms/markdown-wasm)
  (WebAssembly, CommonMark + GFM: Tabellen, Strikethrough, Aufgabenlisten,
  Autolinks). Liegt **vendored** unter `js/vendor/` (MIT, `markdown.js` +
  `markdown.wasm`, ~65 KB) – kein CDN, kein `node_modules`, offline, kein Build.
  Die Tests laden denselben Build per `require()`, deshalb braucht `npm test`
  weiterhin keine Installation.
- **OFM-Layer** wie in den Textboxen (SPEC-13): `[[Wikilink]]`, `[[Ziel|Alias]]`,
  `![[bild.png|300]]`, `> [!note]`-Callouts mit `-`/`+`-Faltung, `==Highlight==`,
  `%%Kommentar%%` und die halbe Aufgabe `- [/]`.
- **Drei Ansichten**: ✎ Live (WYSIWYG), ⌨ Quelle (Textarea, Strg+E), 👁 Lesen
  (Druck/PDF). Beim Tippen wird nie neu gerendert – die Quelle wird aus der DOM
  serialisiert (`serialize()` in `js/md-render.js`); neu gerendert wird nur an
  sicheren Stellen (Moduswechsel, `Esc`, Blur, Einfügen, Werkzeugleiste), und
  der Cursor kehrt über Blockindex + Textoffset zurück.
- **Dokumente** in IndexedDB `fw-md` (`js/md-store.js`), getrennt vom Notizbuch,
  damit Markdown-Dateien nicht im Buch-Export landen. Import/Export als `.md`,
  Gliederung, Wort-/Zeichen-/Lesezeit, Klick auf Aufgaben-Kästchen (offen →
  erledigt → halb), Wikilink-Klick legt fehlende Notizen an.
- `js/markdown.js` (Renderer der Textboxen im Notizbuch) bleibt unangetastet –
  Begründung in SPEC-39 § 7.

## Tests

```bash
npm test   # inkl. GoodNotes-Konformanz
```

Läuft automatisch bei jedem Push/PR auf `main` (`.github/workflows/ci.yml`, Node 22 + 24).
Live: https://notes.ponnet.org

## MCP (KI-Zugang: lesen + schreiben)

Federwerk hat einen echten MCP-Server (JSON-RPC 2.0): Notizen
anlegen/bearbeiten/löschen, Ordner verwalten, Karteikarten-Decks inkl.
SM-2-Bewertung, Query-Suche und Wikilink-Graph – für Claude Desktop, Cursor,
Opencode u. a. Der Federwerk-Server bietet ihn unter `POST /api/mcp` (mit dem
Session-Cookie einer angemeldeten Sitzung); für Appwrite-Installationen gibt es
`node mcpserver/cli.js` (stdio) und die Function in `mcp/`.

- [`agent.html`](agent.html) – Anleitungsseite für Nutzer (auch aus der App verlinkt)

Vollständige Doku: [`docs/mcp.md`](docs/mcp.md), KI-Version:
[`MCP_AI.md`](MCP_AI.md).

Dekodierlogik portiert aus [parser-for-goodnotes](https://github.com/Kaih1825/parser-for-goodnotes) von Kaih1825 (MIT License, © 2025 Document Parser for GoodNotes contributors).

### ChatGPT-Verbindung: lokal, persönliche VM oder freigegebene Website

**Standardmäßig ist ChatGPT-Plannutzung auf einem öffentlich gehosteten
Federwerk-Server deaktiviert.** Die Federwerk-/WorkOS-Anmeldung bleibt unverändert.
OpenAI unterscheidet lokale Open-Source-Nutzung und freigegebene gehostete
Partner-Integrationen: [Quickstart](https://developers.openai.com/siwc/quickstart),
[Plannutzung und Interesseformular](https://developers.openai.com/siwc/token-sharing-open-source).
Nicht über ein anderes Client-ID, kopierte Browser-Tokens oder inoffizielle
ChatGPT-Endpunkte ausweichen.

**Lokale Installation auf dem eigenen PC:** Server-Umgebung bewusst auf
`FW_CHATGPT_MODE=local`, `FW_HOST=127.0.0.1` und
`FW_CHATGPT_ORIGIN=http://127.0.0.1:8080` setzen (Port bei Bedarf anpassen).
Keine öffentliche Weiterleitung konfigurieren; bei HTTP keine Secure-Cookie-
Erzwingung per FW_PUBLIC_URL/FW_FORCE_SECURE verwenden. Im selben lokalen
Browser bei Federwerk anmelden, dann im Projektordner
`node scripts/chatgpt-login.js http://127.0.0.1:8080` ausführen und den Link
innerhalb von zehn Minuten öffnen. Bei OpenAI selbst anmelden und die
Plannutzung bestätigen. Der Helfer akzeptiert nur Loopback-Ursprünge.

**Eigene persönliche VM, nur für das eigene Konto:** OpenAI dokumentiert
[die VM-Übertragung](https://developers.openai.com/siwc/token-sharing-open-source/self-hosted-vms):
zuerst dieselbe Federwerk-Version lokal verbinden, dann die geschützte
Registrierungsdatei (lokales Datenverzeichnis `chatgpt/`, Dateiname ist
SHA-256 der lokalen Federwerk-Konto-ID in Base64url; NICHT die Datei `host`)
mit einem sicheren Kanal wie SSH auf die eigene VM übertragen. Auf der VM
`FW_CHATGPT_MODE=personal-vm`, `FW_CHATGPT_ORIGIN` und `FW_PUBLIC_URL` mit
der exakten HTTPS-Origin sowie `FW_CHATGPT_OWNER_ID` mit der ID des eigenen,
vorhandenen Federwerk-Kontos setzen. Den Dienst während des Imports stoppen,
damit keine parallele Token-Erneuerung stattfindet. Als Federwerk-Dienstbenutzer
mit derselben Umgebung `node scripts/chatgpt-import-vm.js /geschuetzter/pfad`
ausführen. Eine vorhandene Registrierung wird nicht ohne `--replace`
überschrieben; die Identität und der Client müssen dabei übereinstimmen.
Die lokale Quelle nicht weiter nutzen; nur die VM soll Tokens erneuern.
Dieser Modus ist auf das konfigurierte Besitzer-Konto begrenzt. Keine
Übertragung über Browser, Chat oder öffentliche Links.

**Öffentlich gehostete Mehrnutzer-Web-App / mobile Browser:** Zunächst den
bei OpenAI beschriebenen [Partnerzugang](https://developers.openai.com/siwc/website)
beantragen und explizite Freigabe zur Plannutzung abwarten. Erst danach
für einen von OpenAI bereitgestellten, dafür freigegebenen **öffentlichen**
OAuth-Client `FW_CHATGPT_MODE=approved`, `FW_CHATGPT_ORIGIN=https://eigene-domain`,
`FW_PUBLIC_URL=https://eigene-domain`, `FW_CHATGPT_CLIENT_ID` sowie
`FW_CHATGPT_PLAN_APPROVED=1` als ausdrückliche Bestätigung der tatsächlich
von OpenAI erteilten Plannutzungsfreigabe setzen.
Der registrierte HTTPS-Rückruf muss exakt
`https://eigene-domain/api/ai/chatgpt/callback` entsprechen.
Der Modus verwendet die konfigurierte Client-ID (kein dynamisches Registrieren),
prüft Sitzung/PKCE/Nonce und tauscht den Code auf dem Server aus. Vertrauliche
Clients oder abweichende Partnerverträge müssen nach der konkreten
Freigabedokumentation separat implementiert werden. Die Konfiguration
selbst erteilt keine OpenAI-Freigabe.

Bei verbundener KI gehen bis zu 24 Nachrichten der aktuellen Verbindung
an OpenAI. HTML-Quelltext wird nur nach der ausdrücklich beschrifteten
Sendeaktion übermittelt. Tokens werden nicht in Browser-Storage gespeichert.
„Trennen“ widerruft den Refresh-Token und entfernt die lokalen Tokens;
bei einer in ChatGPT aufgehobenen Verbindung muss erneut autorisiert
werden. Geschützte Zugangsdaten unter `FW_DATA_DIR/chatgpt` (0700/0600)
niemals in Logs, Chat, Quellcode oder unverschlüsselte Backups kopieren.
Der lokale OpenAI-kompatible KI-Backendpfad ist unabhängig; ein API-Projekt
wird separat abgerechnet, nicht stillschweigend alternativ aktiviert.

### WorkOS-Anmeldung

Der Federwerk-Login unterstützt WorkOS AuthKit. Der Server benötigt
`WORKOS_API_KEY` und `WORKOS_CLIENT_ID` als Umgebungsvariablen sowie eine
bei WorkOS registrierte Redirect URI auf
`https://<Federwerk-Domain>/api/auth/workos/callback`. Auf LXC 105 liegen
diese Werte in `/etc/federwerk/workos.env` mit Dateimodus 0600. Die WorkOS-
Identität wird einer Federwerk-Anmeldung per bestätigter E-Mail zugeordnet.
Die Federwerk-Sitzung bleibt ein HttpOnly-Cookie.

### Code im Browser

Mit Node.js ab 22.15 (Zstandard) und `npm ci && npm run build` bauen und
`dist/` über HTTP oder HTTPS ausliefern. Unter **Neu → Code** öffnet sich
Monaco, der Editor aus VS Code. Pro Sprache bleibt eine Datei im lokalen
Browserspeicher. **Download** sichert den Quelltext. Strg/Cmd + Enter
startet einen frischen Worker, **Stopp** beendet ihn.

Die zusätzlichen rund 62 MiB in `dist/code/` werden bedarfsweise geladen.
Python verwendet Pyodide mit Standardbibliothek. Java verwendet TraceJVM
(AGPL-3.0-only, Core-Profil, benötigt WebAssembly GC) und erwartet eine
Klasse Main ohne Paket mit public static void main(String[] args).
Es gibt keine interaktive Standardeingabe. Nur vertrauenswürdigen Code
ausführen, da Python über die JavaScript-Brücke auf Ressourcen derselben
Origin zugreifen kann. Lizenzhinweise liegen unter `code/java/legal/` im Build.
