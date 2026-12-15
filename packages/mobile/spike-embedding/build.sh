#!/usr/bin/env bash
# Rebuilds html/Web.bundle/src/spike/worker.js. Only needed after changing worker.src.js
# (the built file is committed). ORT's WebGPU build is swapped for its plain wasm build,
# so only ort-wasm-simd-threaded.wasm (about 14 MB) needs bundling instead of the 28 MB jsep one.
set -euo pipefail
cd "$(dirname "$0")"
npm install --no-package-lock --no-save
npx esbuild worker.src.js --bundle --format=iife --platform=browser --minify \
  --alias:onnxruntime-web/webgpu=onnxruntime-web/wasm \
  --outfile=../html/Web.bundle/src/spike/worker.js
node -e "console.log('onnxruntime-web', require('./node_modules/onnxruntime-web/package.json').version)"
