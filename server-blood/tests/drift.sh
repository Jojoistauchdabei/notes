#!/bin/sh
# Meldet Aenderungen am Node-Server, die hier noch nicht nachgezogen sind.
# Nach dem Nachziehen: sh tests/drift.sh --accept
cd "$(dirname "$0")/.." || exit 2
now=$(cd .. && find server mcpserver -type f -name '*.js' -not -path '*/test/*' -o -path server/schema.sql | LC_ALL=C sort | xargs sha256sum)
if [ "${1:-}" = --accept ]; then printf '%s\n' "$now" > ORIGINS.sha256; exit 0; fi
if [ "$now" = "$(cat ORIGINS.sha256)" ]; then echo "Server auf dem Stand des Originals"; exit 0; fi
echo "Noch nicht nachgezogen:"; printf '%s\n' "$now" | diff ORIGINS.sha256 - | sed -n 's/^> [0-9a-f]*  /  /p'; exit 1
