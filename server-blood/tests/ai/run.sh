#!/bin/sh
# Alle Teile gleichzeitig; jeder hat eigene Ports und Verzeichnisse.
cd "$(dirname "$0")" || exit 2
bin=${1:-/tmp/ai-server}; rc=0
for part in aiChat chatgpt workos betrieb; do timeout 75 node compare.mjs "$bin" "$part" > "/tmp/fwai-$part.log" 2>&1 & eval "p_$part=$!"; done
for part in aiChat chatgpt workos betrieb; do eval "wait \$p_$part" || rc=1; echo "--- $part"; cut -c1-"${CUT:-1500}" "/tmp/fwai-$part.log" | tail -"${LINES_MAX:-45}"; done
exit $rc
