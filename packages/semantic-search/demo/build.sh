#!/usr/bin/env bash
# Builds the web demo into dist/ (git-ignored): a static folder that any web server can host.
#
#   build.sh <corpus folder>      the folder holds corpus-backup.json and questions.json
#
# Environment:
#   MODEL_DIR   a local folder with the all-MiniLM-L6-v2 files, instead of downloading them from Hugging Face
#
# Needs bash, node, npm and curl.
set -euo pipefail
[ $# -eq 1 ] || { echo "usage: build.sh <corpus folder>" >&2; exit 1; }
CORPUS=$(cd "$1" && pwd)
MODEL_DIR=${MODEL_DIR:+$(cd "$MODEL_DIR" && pwd)}
cd "$(dirname "$0")"

FILES="config.json tokenizer.json tokenizer_config.json onnx/model_quantized.onnx"
# Xenova's 8-bit export: the file the app bundles and the evaluation used
ONNX_SHA256=afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1

npm install --no-package-lock --no-save --no-audit --no-fund

MODEL=cache/models/all-MiniLM-L6-v2
mkdir -p "$MODEL/onnx"
for f in $FILES; do
  if [ -n "$MODEL_DIR" ]; then
    cp "$MODEL_DIR/$f" "$MODEL/$f"
  elif [ ! -s "$MODEL/$f" ]; then
    curl -fL --retry 3 -o "$MODEL/$f.part" "https://huggingface.co/Xenova/all-MiniLM-L6-v2/resolve/main/$f"
    mv "$MODEL/$f.part" "$MODEL/$f"
  fi
done
echo "$ONNX_SHA256  $MODEL/onnx/model_quantized.onnx" | sha256sum -c -

node build.mjs "$CORPUS"
