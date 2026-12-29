#!/bin/bash
# Vorhandene Tests einmal gegen das Original, einmal gegen Blood: tests/compare.sh liveshare p2p-sync …
cd "$(dirname "$0")/.."
sum() { grep -E '^ℹ (tests|pass|fail) ' | cut -c3- | tr '\n' ' '; }
for t in "$@"; do
  echo "$t: Original $(FW_ORIGINAL=1 node --require ./tests/hook.cjs --test .repo/tests/$t.test.js | sum)| Blood $(node --require ./tests/hook.cjs --test .repo/tests/$t.test.js | sum)"
done
