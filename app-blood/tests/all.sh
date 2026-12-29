#!/bin/sh
# Alle Zufallsvergleiche und die vorhandenen Tests gleichzeitig; Zeiten danach einzeln: TIME=1 node tests/fuzz-X.cjs
cd "$(dirname "$0")/.." || exit 1
t=$(mktemp -d); rc=0; pids=
for f in tests/fuzz-*.cjs; do case $f in *-lib.cjs|*-md-render.cjs) continue;; esac; node "$f" > "$t/$(basename "$f")" 2>&1 & pids="$pids $!"; done
for q in render serialize text; do PART=$q node tests/fuzz-md-render.cjs > "$t/fuzz-md-render-$q" 2>&1 & pids="$pids $!"; done
for f in smoke deep browser; do node tests/$f.cjs > "$t/$f" 2>&1 & pids="$pids $!"; done
for f in host/*.js; do n=$(basename "$f" .js); [ -f ".repo/tests/$n.test.js" ] && set -- "$@" ".repo/tests/$n.test.js"; done
node --require ./tests/hook.cjs --test "$@" .repo/tests/search-query.test.js .repo/tests/graph-view.test.js .repo/tests/md-editor.test.js .repo/tests/md-editor-page.test.js .repo/tests/autocorrect-load.test.js .repo/tests/editor-textbox.test.js .repo/tests/contact-sheet.test.js .repo/tests/presentflow.test.js > "$t/vorhandene-tests" 2>&1 & pids="$pids $!"
for p in $pids; do wait "$p" || rc=1; done
for f in "$t"/*; do echo "== $(basename "$f")"; grep -vE '^✔|^▶|^  ✔|^ℹ (suites|cancelled|skipped|todo|duration)' "$f" | cut -c1-700 | head -30; done
rm -r "$t"; exit $rc
