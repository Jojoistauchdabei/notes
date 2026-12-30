# Federwerk-Server in Blood

Nativer Port von `../server` (Node). Produktiv auf dem Services-LXC mit dem separaten Web-Build. Als Referenz dient
der Node-Server. Beide benutzen dieselben Datenbanken und Dateien, aber nie gleichzeitig.

Braucht Blood 0.0.26, Clang 16+, `libsqlite3`, `libcrypto` (OpenSSL 3+) und `libcurl`.

```sh
blood check && blood test
blood build -o fwserver                       # Server
blood build federwerk.gc.main -o fw-gc        # ebenso federwerk.backup.main, federwerk.restore.main
node tests/tools/live.cjs <ordner mit fw-*> fwserver   # Werkzeuge neben dem laufenden Dienst
```

Die Vergleichstests unter `tests/` schicken dieselben Anfragen an beide Server. Sie erwarten die
Node-Vorlage unter `.ref/` (nicht eingecheckt):

```sh
mkdir .ref && cp -r ../server ../mcpserver ../js .ref/ && ln -s ../../node_modules .ref/node_modules
node tests/limits.mjs ./fwserver              # ein Client darf den Dienst nicht lahmlegen
node tests/compare-docs.mjs ./fwserver        # ebenso -shares, -webuntis, hang, bomb, echo
node tests/iserv/compare.mjs ./fwserver routes  # und data; tests/iserv/smtp.sh, tests/ai/run.sh
node tests/mcp/compare.mjs ./fwserver
node tests/admin.mjs ./fwserver               # Verwaltungsansicht und Verbrauchszählung, ohne Node-Vorlage
sh tests/drift.sh                             # hat sich der Node-Server seitdem geändert?
```

## Verwaltung

`/admin` zeigt Konten, Speicher, Bandbreite, Antwortzeit und geteilte Dokumente. Zugang haben nur
Konten aus `FW_ADMIN_EMAILS` (mit Komma getrennt), deren Adresse WorkOS bestätigt hat. Ohne die
Variable ist die Seite für alle gesperrt. Alle anderen Konten sehen eine normale 404.

Gezählt werden Anfrage- und Antwortkörper, ohne HTTP-Kopfzeilen, Live-Meldungen und App-Dateien.
Die Tageswerte liegen 90 Tage lang in `social.db` (`usage_daily`). Der
Node-Server kennt die Tabelle nicht und lässt sie unberührt. Den Ping misst der Client an kleinen
Anfragen und schickt ihn mit der nächsten als `X-Federwerk-Ping`.

## Betrieb auf dem Services-LXC

Die aktive Version steht in `/srv/federwerk/deployed.json`. Die Systemd-Ergänzungen in
`deploy/lxc/blood/` starten Server und Sicherung aus `/opt/federwerk/current`. Die Web-App
liegt separat in `/srv/federwerk/app/dist`. Der native Server startet nur für die MCP-Seitenansicht
kurz Bun über die bestehende Variable `FW_NODE`. Node wird auf dem LXC nicht benötigt.
Die alten Node-Deployskripte sind für diese Installation ungeeignet.

Auf dem Build-Rechner mit OpenSSL 3, glibc bis 2.39 und Blood 0.0.26 ein Paket vorbereiten.
Unter CachyOS mit LLD linken (`BLOOD_CC` auf ein Skript mit `clang -fuse-ld=lld` setzen), sonst verlangt
das Programm wegen der Startdateien der Distribution x86-64-v4 und startet auf dem LXC nicht.
Bei mehreren OpenSSL-Versionen die direkte Abhängigkeit mit `readelf -d fwserver` prüfen.
Das Paket enthält die vier Programme oben, das Web-Verzeichnis `dist` aus `npm run build`,
Bun 1.5.0 als `bun`, `helpers/page-render-cli.js`, die Dateien `server/{db,files,page-render,user-store}.js`,
`server/schema.sql`, `js/{pencil,inkdraw,paper-templates,contact-sheet}.js` und unter
`node_modules/@napi-rs/` die Pakete canvas und canvas-linux-x64-gnu aus dem Lockfile.
Auf dem LXC als root mit `bash deploy/lxc/blood/activate.sh /absoluter/paketpfad GitSHA` aktivieren.
Die Aktivierung verbraucht das enthaltene dist-Verzeichnis. Sie sichert SQLite, prüft die
Versionskennung und vergleicht die ausgelieferte Startseite. Bei Fehlern während der Umschaltung
startet der vorherige Stand. Für eine spätere Rückkehr zum alten Node-Stand zuerst dessen
Laufzeit wieder installieren. Die beiden Server dürfen nie gleichzeitig dieselben Daten öffnen.
