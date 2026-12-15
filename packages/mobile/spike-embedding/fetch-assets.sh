#!/usr/bin/env bash
# Downloads the files the spike bundles into the APK (not committed, about 37 MB):
#   html/Web.bundle/src/spike/models/minilm/  all-MiniLM-L6-v2, official ONNX export (Xenova/all-MiniLM-L6-v2), 8-bit
#   html/Web.bundle/src/spike/ort/            ONNX Runtime Web's wasm, the exact version built into worker.js
# Then builds worker.js (build.sh). Run once in WSL before the Gradle build. Needs curl, tar and npm.
set -euo pipefail
cd "$(dirname "$0")"
DEST=../html/Web.bundle/src/spike
ORT_VERSION=1.31.0-dev.20260914-8d85527a0
HF=https://huggingface.co/Xenova/all-MiniLM-L6-v2/resolve/main

mkdir -p "$DEST/models/minilm/onnx" "$DEST/ort"
for f in config.json tokenizer.json tokenizer_config.json onnx/model_quantized.onnx; do
  echo "model: $f"
  curl -fL --retry 3 -o "$DEST/models/minilm/$f" "$HF/$f"
done

TMP=$(mktemp -d)
( cd "$TMP" && npm pack "onnxruntime-web@$ORT_VERSION" >/dev/null && tar xzf onnxruntime-web-*.tgz )
cp "$TMP/package/dist/ort-wasm-simd-threaded.wasm" "$DEST/ort/"
rm -rf "$TMP"

echo
echo "Bundled spike files:"
find "$DEST" -type f -exec ls -l {} \; | awk '{printf "%10d  %s\n", $5, $9}'
du -sh "$DEST"
sha256sum "$DEST/models/minilm/onnx/model_quantized.onnx"

echo
echo "Building worker.js"
./build.sh
ls -l "$DEST/worker.js"
