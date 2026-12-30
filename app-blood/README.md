# Federwerk-App in Blood

Die Logik der App als WebAssembly. DOM, Canvas, Stift und Speicher spricht eine dünne JavaScript-Schicht
in `host/` an. Module mit Hülle in `host/` ersetzen `../js/<modul>.js`, alle anderen bleiben Original.
`host/app.js` besteht aus mehreren Dateien; Reihenfolge und Liste stehen in `host/PARTS.json`. Sie teilen sich
einen Gültigkeitsbereich und werden beim Bau zu einem Skript, Tests lesen sie über `tests/app-source.cjs`.
**Noch nicht produktiv:** ausgeliefert wird weiter `../dist`.

```sh
blood check && blood test
sh build.sh                 # build/federapp.wasm
node assemble.cjs           # build/app, für die Browser-Tests
node assemble.cjs dist      # build/dist, auslieferbar
```

Prüfen (vom Hauptordner aus):

```sh
node --require ./app-blood/tests/hook.cjs --test tests/*.test.js      # vorhandene Tests gegen Blood
ln -s .. app-blood/.repo; node app-blood/tests/fuzz-search.cjs        # Zufallsvergleiche mit dem Original
FW_TEST_APP_DIR=$PWD/app-blood/build/app node --test tests/move-browser-smoke.cjs   # braucht Playwright
node app-blood/tests/e2e.cjs <blood-server>                           # App und Server zusammen
```
