#!/bin/bash
# Vorhandene Tests zweimal: Original und Port, parallel. Zahlen muessen gleich sein.
cd "$(dirname "$0")/.." || exit 1
mapfile -t T < <( { grep -lE "app\.js" .repo/tests/*.test.js; ls .repo/tests/{folders,folders-os,split,erase,pageflow,page-size,graph-view}.test.js; } 2>/dev/null | sort -u)
out=$(mktemp -d)
FW_ORIGINAL=1 node --require ./tests/hook.cjs --test --test-reporter=tap "${T[@]}" > "$out/orig" 2>&1 &
node --require ./tests/hook.cjs --test --test-reporter=tap "${T[@]}" > "$out/port" 2>&1 &
wait
for k in orig port; do echo "$k: $(grep -E '^# (tests|pass|fail) ' "$out/$k" | tr '\n' ' ')"; done
diff <(grep -E '^ *not ok' "$out/orig" | sed 's/^ *//') <(grep -E '^ *not ok' "$out/port" | sed 's/^ *//') && echo "gleiche Fehlschlaege wie im Original"
echo "Protokolle: $out"
