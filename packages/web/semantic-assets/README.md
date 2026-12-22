# Semantic search assets

Offline semantic search (patch S, see the repository README) needs three things that are not in git: the model, ONNX
Runtime's wasm and the worker script built with Transformers.js. `build.sh` puts them in `dist/` (git-ignored), and
the web build copies `dist/` to `packages/web/dist/semantic/`, which the Android and desktop apps bundle.

```bash
packages/web/semantic-assets/build.sh     # once, before yarn build:web
```

It needs node, npm and curl, and reaches npm (Transformers.js 4.3.2, esbuild) and Hugging Face
(`Xenova/all-MiniLM-L6-v2`). Downloads are cached in `cache/`. Without network access to Hugging Face, put the four
model files in a folder and pass it: `MODEL_DIR=/path/to/all-MiniLM-L6-v2 ./build.sh`.

| File | Size | What |
|---|---:|---|
| `embedding.worker.js` | 0.5 MB | Transformers.js and the library's worker side, one classic script |
| `ort/ort-wasm-simd-threaded.wasm` | 14 MB | ONNX Runtime Web's plain wasm build, the exact version bundled in the worker |
| `models/all-MiniLM-L6-v2/` | 23 MB | Xenova's 8-bit ONNX export (`onnx/model_quantized.onnx`, sha256 checked) and its tokenizer |
| `manifest.json` | | Names the model. Without it the app hides semantic search |

A build without `dist/` works as before, with no semantic search option.

## Why this model

all-MiniLM-L6-v2. On the mock notes corpus, hybrid search (the app's mode) scores the same with it as with
bge-small-en-v1.5 (hit@10 0.903 against 0.898; MRR 0.688 against 0.724, close to the noise level), while bge-small has
twice the layers: about 2.5 times the indexing time on the phone (roughly 11 minutes instead of 4.5 for 1,500 chunks,
on one thread, only while the app is open) and an 11 MB larger APK. bge-small is better for vector-only search, which
the app does not use. `MODEL=bge-small-en-v1.5 ./build.sh` builds with it instead; an index made with another model is
rebuilt automatically. Both models are English only.

## Constraints

- The worker starts from a Blob and gets every file through the page: an Android WebView worker can't read
  `file:///android_asset/`. Do not switch to WebViewAssetLoader to get around it: the page's origin would change and the
  app would lose its IndexedDB data, notes included.
- Don't commit `dist/`: GitHub push protection flags the minified Transformers.js bundle (a false positive).
