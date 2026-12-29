#!/bin/sh
cd "$(dirname "$0")" && blood build federapp --target wasm32-unknown-unknown --emit cdylib -o build/federapp.wasm
