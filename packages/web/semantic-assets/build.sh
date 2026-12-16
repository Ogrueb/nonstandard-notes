#!/usr/bin/env bash
# Builds the files offline semantic search needs into dist/ (git-ignored). The web build (webpack) copies dist/ to
# packages/web/dist/semantic/, so the Android and desktop apps bundle it. Run once before `yarn build:web`, and again
# after changing worker.src.js, the library's Worker/ or Embedder/ code, or the model.
#
#   dist/embedding.worker.js                  the worker: Transformers.js 4.3.2 + the library's worker side
#   dist/ort/ort-wasm-simd-threaded.wasm      ONNX Runtime Web's plain wasm build, the version built into the worker
#   dist/models/<model>/                      config.json, tokenizer.json, tokenizer_config.json, onnx/model_quantized.onnx
#   dist/manifest.json                        names the model; the app hides semantic search when it is missing
#
# Environment:
#   MODEL       all-MiniLM-L6-v2 (default) or bge-small-en-v1.5
#   MODEL_DIR   a local folder with the model files, instead of downloading them from Hugging Face
#
# Needs bash, node, npm and curl. Downloads go to cache/ and are reused.
set -euo pipefail
cd "$(dirname "$0")"

MODEL=${MODEL:-all-MiniLM-L6-v2}
FILES="config.json tokenizer.json tokenizer_config.json onnx/model_quantized.onnx"
case "$MODEL" in
  all-MiniLM-L6-v2)
    REPO=Xenova/all-MiniLM-L6-v2
    # Xenova's 8-bit export, as tested on the phone and in the evaluation
    ONNX_SHA256=afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1
    ;;
  bge-small-en-v1.5)
    REPO=Xenova/bge-small-en-v1.5
    ONNX_SHA256=
    ;;
  *)
    echo "Unknown MODEL $MODEL (use all-MiniLM-L6-v2 or bge-small-en-v1.5)" >&2
    exit 1
    ;;
esac

echo "== Installing Transformers.js and esbuild (npm, not part of the yarn workspace)"
npm install --no-package-lock --no-save --ignore-scripts --no-audit --no-fund

echo "== Model $MODEL"
SRC=cache/$MODEL
if [ -n "${MODEL_DIR:-}" ]; then
  SRC=$MODEL_DIR
else
  mkdir -p "$SRC/onnx"
  for f in $FILES; do
    if [ ! -s "$SRC/$f" ]; then
      echo "downloading $f"
      curl -fL --retry 3 -o "$SRC/$f.part" "https://huggingface.co/$REPO/resolve/main/$f"
      mv "$SRC/$f.part" "$SRC/$f"
    fi
  done
fi
for f in $FILES; do
  [ -s "$SRC/$f" ] || { echo "Missing $SRC/$f" >&2; exit 1; }
done
if [ -n "$ONNX_SHA256" ]; then
  echo "$ONNX_SHA256  $SRC/onnx/model_quantized.onnx" | sha256sum -c -
fi

rm -rf dist
mkdir -p "dist/models/$MODEL/onnx" dist/ort
for f in $FILES; do
  cp "$SRC/$f" "dist/models/$MODEL/$f"
done

echo "== Worker"
mkdir -p cache
npx esbuild worker.src.js --bundle --format=iife --platform=browser --minify --charset=ascii \
  --alias:onnxruntime-web/webgpu=onnxruntime-web/wasm \
  --log-level=warning --metafile=cache/meta.json --outfile=dist/embedding.worker.js

# The wasm must be the exact ONNX Runtime version that esbuild bundled: read its folder from the build's metafile
ORT_DIR=$(node -e "
  const m = require('./cache/meta.json')
  const input = Object.keys(m.inputs).find((p) => /(^|\/)onnxruntime-web\/dist\//.test(p))
  if (!input) throw new Error('onnxruntime-web not found in the worker bundle')
  console.log(input.replace(/\/dist\/.*$/, ''))
")
cp "$ORT_DIR/dist/ort-wasm-simd-threaded.wasm" dist/ort/
ORT_VERSION=$(node -p "require('./$ORT_DIR/package.json').version")
TRANSFORMERS_VERSION=$(node -p "require('./node_modules/@huggingface/transformers/package.json').version")

cat > dist/manifest.json <<JSON
{
  "model": "$MODEL",
  "worker": "embedding.worker.js",
  "wasm": "ort/ort-wasm-simd-threaded.wasm",
  "transformers": "$TRANSFORMERS_VERSION",
  "onnxruntime": "$ORT_VERSION"
}
JSON

echo
echo "== Done: dist/ (copied to packages/web/dist/semantic/ by the web build)"
find dist -type f -exec ls -l {} \; | awk '{printf "%10d  %s\n", $5, $9}'
du -sh dist
