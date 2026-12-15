# Embedding spike (throwaway, not for merging)

Tests whether offline semantic search can run inside the Android app: Transformers.js 4.3.2 with
ONNX Runtime Web, all-MiniLM-L6-v2 (official 8-bit ONNX), in a web worker, from files bundled in
`Web.bundle`, with no network.

What it adds
- `html/Web.bundle/src/spike/spike.js`: a small purple **Spike** button (bottom right) that opens a
  results panel. `index.html` loads it.
- `html/Web.bundle/src/spike/worker.js`: the worker, built from `worker.src.js` by `build.sh`
  (not committed: GitHub push protection flags a false-positive "API key" in the minified bundle).
- `fetch-assets.sh`: downloads the model (Hugging Face) and ORT's wasm (npm) into
  `html/Web.bundle/src/spike/models/` and `ort/` (git-ignored, about 37 MB), then runs `build.sh`.

What Run measures
- Whether a worker starts from a `file:///android_asset/` URL, or needs the Blob fallback.
- Whether `fetch()` reads `file:///android_asset/` URLs inside the worker, or the XHR fallback is needed.
- Model load time, first embedding, query time (median of 5), ms per 200-token chunk (one at a time
  and in batches of 8), single thread; brute-force cosine search over 5,000 x 384 vectors.
- Memory: ORT's wasm heap and the page's JS heap.
- IndexedDB: writes 7.7 MB of vectors; the next run (after closing the app) reports whether they survived.
- A similarity sanity check (related pair should score well above the unrelated pair).

Steps (WSL, in the build clone) are in the project thread. After the test, delete
`packages/mobile/html/Web.bundle/src/spike/` before building anything else: the model files are
git-ignored, so they stay behind after switching branches and would be bundled into the next APK.
