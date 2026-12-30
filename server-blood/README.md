# Federwerk-Server in Blood

Nativer Port von `../server` (Node). **Vollständig portiert, aber noch nicht produktiv eingesetzt.** Ausgeliefert wird
weiter der Node-Server. Beide benutzen dieselben Datenbanken und Dateien, aber nie gleichzeitig.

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
sh tests/drift.sh                             # hat sich der Node-Server seitdem geändert?
```
