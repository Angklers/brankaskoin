#!/usr/bin/env bash
# BrankasKoin local demo — MOCK data only, no TEE, no T3N, no real keys.
# Runs the unit tests, then the end-to-end demo, and saves the transcript.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p out

echo "== npm test =="
npm test 2>&1 | tee out/local-test.log

echo ""
echo "== node src/demo.mjs =="
node src/demo.mjs 2>&1 | tee out/local-demo.log

echo ""
echo "Demo selesai. Transkrip: out/local-demo.log, hasil tes: out/local-test.log"
