#!/bin/bash
# Vorhandene Tests der Editor-Module; FW_ORIGINAL=1 = Originale.
cd "$(dirname "$0")/.."
files=(); for n in office-writer web-editor web-document editor-textbox md-editor md-editor-page office-new-doc office-sheet-slides iserv-ui sanitize appwrite-guest-sync; do files+=(".repo/tests/$n.test.js"); done
exec node --require ./tests/hook.cjs --test --test-reporter=tap "${files[@]}"
