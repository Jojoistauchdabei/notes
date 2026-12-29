#!/bin/bash
# Vorhandene Tests der Import-Module; FW_ORIGINAL=1 = Originale. Nur lesend im Repo.
cd "$(dirname "$0")/.."
names="archive-import codec doc ex1 format-doc gnexport gn-folder gnzip-limits notizen document-import page-size sanitize sha256 optimize image-upload-hash pdf-new-pages pdf-offline ink-smoothing app-history office-doc office-new-doc office-writer office-bridge office-sheet-slides artcraft-host excalidraw-entry web-editor appwrite-guest-sync appwrite-sync-metadata chatgpt chatgpt-vm-import native-account sync-devices sync-local-change sync-missing-images"
files=(); for n in $names; do files+=(".repo/tests/$n.test.js"); done
exec node --require ./tests/hook.cjs --test --test-concurrency=8 --test-reporter=tap "${files[@]}"
