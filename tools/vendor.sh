#!/usr/bin/env bash
# Kopiert die Texterkennung (Tesseract) lokal in die App – kein CDN nötig.
set -euo pipefail
cd "$(dirname "$0")/.."
cp node_modules/tesseract.js/dist/{tesseract.esm.min.js,worker.min.js} app/vendor/
cp node_modules/tesseract.js-core/tesseract-core{,-simd,-relaxedsimd}-lstm.wasm.js app/vendor/
for l in eng deu; do cp node_modules/@tesseract.js-data/$l/4.0.0_best_int/$l.traineddata.gz app/vendor/lang/; done
