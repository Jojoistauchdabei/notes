#!/usr/bin/env bash
# Deploy des Anwendungsstands auf den LXC.
#
#   sudo bash deploy/lxc/deploy-app.sh [QUELLE]
#
# QUELLE ist ein ausgechecktes Repo (Standard: das Verzeichnis, in dem
# server/ und dist/ liegen). Ablauf:
#
#   1. Vorbereiten in $APP_ROOT/.deploy-staging: Abhaengigkeiten (nur wenn sie
#      sich geaendert haben) und das gebaute dist/. Der laufende Stand bleibt
#      dabei unberuehrt; scheitert hier etwas, endet das Skript mit Status 3.
#   2. Austauschen: server/, mcpserver/, node_modules/ und dist/
#   3. Neustart, danach eine Health-Pruefung
#
# Einmaliger Effekt: Konten ohne email_verified_at (alle, die es vor dieser
# Spalte gab) werden beim naechsten SSO-Login auf allen anderen Geraeten
# abgemeldet. Passwort, Freigabe-Links und Kopplungscodes werden dabei
# ungueltig, Notizen bleiben. Danach reicht die normale SSO-Anmeldung.
set -euo pipefail

SRC="${1:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)}"
APP_ROOT="${APP_ROOT:-/srv/federwerk}"
APP_USER="${APP_USER:-federwerk}"
PORT="${FW_PORT:-8080}"

log() { printf '== %s\n' "$*"; }

[ -f "$SRC/server/index.js" ] || { echo "FEHLER: $SRC/server/index.js fehlt - falsche Quelle?"; exit 1; }

log "Quelle: $SRC"

APP="$APP_ROOT/app"
STAGE="$APP_ROOT/.deploy-staging"
SWAPPING=0
cleanup() {
  local status=$?
  rm -rf "$STAGE"
  if [ "$status" != 0 ] && [ "$SWAPPING" = 0 ]; then status=3; fi
  exit "$status"
}
trap cleanup EXIT

# ---- 1. Vorbereiten ----
rm -rf "$STAGE"
install -d -m 755 -o "$APP_USER" -g "$APP_USER" "$STAGE"

# Ob die installierten Abhaengigkeiten schon passen. Die eigene Version steht
# auch im Lockfile und aendert sich mit jedem Release, zaehlt hier also nicht.
# .package-lock.json schreibt npm erst am Ende einer gelungenen Installation.
deps_current() {
  [ -f "$APP/node_modules/.package-lock.json" ] && node -e '
    const { readFileSync } = require("fs");
    const [src, app] = process.argv.slice(1);
    const read = (dir) => {
      const { version, ...lock } = JSON.parse(readFileSync(dir + "/package-lock.json", "utf8"));
      if (lock.packages?.[""]) delete lock.packages[""].version;
      const pkg = JSON.parse(readFileSync(dir + "/package.json", "utf8"));
      return JSON.stringify([lock, pkg.dependencies, pkg.optionalDependencies, pkg.overrides]);
    };
    process.exit(read(src) === read(app) ? 0 : 1);
  ' "$SRC" "$APP" 2>/dev/null
}

if [ -f "$SRC/package-lock.json" ] && [ -f "$SRC/package.json" ]; then
  if deps_current; then
    log "Abhaengigkeiten unveraendert"
  else
    log "Installiere gesperrte Server-Abhaengigkeiten"
    install -m 644 "$SRC/package.json" "$SRC/package-lock.json" "$STAGE/"
    chown -R "$APP_USER:$APP_USER" "$STAGE"
    runuser -u "$APP_USER" -- npm ci --omit=dev --prefix "$STAGE" --cache "$STAGE/.npm"
  fi
fi

if [ -f "$SRC/dist/index.html" ]; then
  cp -a "$SRC/dist" "$STAGE/dist"
else
  log "WARNUNG: kein dist/ in der Quelle - es bleibt der bisherige Stand."
  log "  Bauen mit:  npm run build"
fi

# ---- 2. Austauschen ----
SWAPPING=1
log "Installiere Server nach $APP/server"
install -d -m 755 -o "$APP_USER" -g "$APP_USER" "$APP/server"
install -m 644 "$SRC"/server/*.js "$APP/server/"
install -m 644 "$SRC/server/schema.sql" "$APP/server/"
# Aeltere GC-Units rufen noch diese flache Kopie auf. Erst entfernen, wenn die
# Units auf dem Container auf app/server/gc.js umgestellt sind.
install -m 644 "$SRC/server/gc.js" "$APP/gc.js"

# Der MCP-Kern. server/mcp.js laedt ihn ueber "../mcpserver/content" -
# ohne dieses Verzeichnis startet der Dienst nicht, und das faellt erst
# beim Neustart auf, nicht beim Test.
log "Installiere MCP-Kern nach $APP/mcpserver"
install -d -m 755 -o "$APP_USER" -g "$APP_USER" "$APP/mcpserver"
install -m 644 "$SRC"/mcpserver/*.js "$APP/mcpserver/"

# Seitenansicht (MCP view_pages): server/page-render.js nutzt den Strich-
# Renderer der App. Die Schrift dazu kommt aus dist/.
install -d -m 755 -o "$APP_USER" -g "$APP_USER" "$APP/js"
install -m 644 "$SRC"/js/{pencil,inkdraw,paper-templates,contact-sheet}.js "$APP/js/"

chown -R "$APP_USER:$APP_USER" "$APP"

# dist/ wird komplett ersetzt, nicht hinuebergelegt. Sonst bleiben alte
# Bundle-Dateien liegen; sie sind zwar nur unbenutzter Speicher, aber der
# Service Worker kann sie noch aus dem Cache anbieten.
for dir in node_modules dist; do
  if [ ! -d "$STAGE/$dir" ]; then continue; fi
  log "Tausche $dir/"
  chown -R "$APP_USER:$APP_USER" "$STAGE/$dir"
  if [ -d "$APP/$dir" ]; then mv "$APP/$dir" "$STAGE/$dir.alt"; fi
  mv "$STAGE/$dir" "$APP/$dir"
done

# Erst nach dem Tausch: beide beschreiben, was in node_modules/ liegt.
for file in package.json package-lock.json; do
  if [ -f "$SRC/$file" ]; then install -m 644 -o "$APP_USER" -g "$APP_USER" "$SRC/$file" "$APP/"; fi
done

# ---- 3. Neustart + Pruefung ----
log "Neustart"
systemctl restart federwerk.service

# Warten, bis der Dienst wirklich antwortet. Ein Restart, der zurueckkommt,
# bevor der Prozess den Port belegt, wuerde als Erfolg durchgehen.
for i in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:${PORT}/api/health" >/dev/null 2>&1; then break; fi
  sleep 0.5
done

if curl -fsS "http://127.0.0.1:${PORT}/api/health" >/dev/null 2>&1; then
  log "Health ok: $(curl -fsS "http://127.0.0.1:${PORT}/api/health")"
  log "Fertig."
else
  log "FEHLER: Dienst antwortet nicht. Journal:"
  journalctl -u federwerk -n 25 --no-pager
  exit 1
fi