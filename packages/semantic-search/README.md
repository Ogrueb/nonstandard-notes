# @standardnotes/semantic-search

Offline semantic search for notes, for the Nonstandard Notes fork. Retrieval only: no text generation.

It has no runtime dependencies and does not load a model by itself. The app (or the evaluation in Node) passes in an
`Embedder`. This package is not yet used by the app: wiring it into the notes list is a later patch.

## What is in it

| Part | File | What it does |
|---|---|---|
| Text extraction | `Text/ExtractText.ts` | Plain text of a note. Super notes are Lexical JSON, so only the visible text is kept. |
| Chunking | `Text/Chunk.ts` | Splits a note into chunks of about 800 characters (about 200 tokens), by paragraph, then sentence, then word, with a small overlap. Every chunk starts with the title. |
| Keyword search | `Keyword/` | BM25 over whole notes, title weighted twice, light English stemming, accents folded. |
| Vector search | `Vector/VectorStore.ts` | Brute-force cosine over chunk vectors. A note scores as its best chunk. |
| Hybrid ranking | `Search/Fusion.ts` | Reciprocal rank fusion of the keyword and vector lists. |
| Index | `Search/SemanticIndex.ts` | Keeps both indexes in step with the notes. Keyword updates are immediate; embedding is queued and done in steps. Serialises to bytes with no note text. |
| Background indexing and storage | `Search/SemanticSearchService.ts` | Indexes in short slices, saves the index encrypted (AES-256-GCM), resumes after a restart. |
| Embedders | `Embedder/` | `TransformersEmbedder` (Transformers.js, local files only), `HashingEmbedder` (tests). Model profiles for all-MiniLM-L6-v2, bge-small-en-v1.5 and e5-small-v2, with their query prefixes. |
| Worker | `Worker/` | Runs the model in a web worker. The page reads the model and ONNX Runtime files and hands the bytes to the worker. |
| Storage | `Storage/` | Snapshot format, encryption, IndexedDB and in-memory stores. |

## How it fits together

```mermaid
flowchart LR
  subgraph page[Page]
    notes[Notes] --> extract[Extract text] --> bm25[BM25 index]
    extract --> chunk[Chunk, 800 characters] --> queue[Queue, resumable]
    vectors[Chunk vectors] --> cosine[Cosine search]
    query[Query] --> kw[Keyword search] --> rrf[Reciprocal rank fusion] --> results[Ranked notes]
    bm25 --> kw
    cosine --> rrf
  end
  subgraph worker[Web worker]
    model[all-MiniLM-L6-v2 on ONNX Runtime wasm]
  end
  queue --> model --> vectors
  query --> model
  model -- query vector --> cosine
  bm25 --> store[(IndexedDB, AES-256-GCM)]
  vectors --> store
```

## Android constraints it is built around

Measured on a phone in the Android WebView (`file:///android_asset/`):

- A worker can't start from a file URL, so `createEmbeddingWorker` reads the script and starts it from a Blob.
- A worker can't read the bundled files with `fetch` or XHR. `WorkerEmbedder` sends ONNX Runtime's wasm bytes with
  `init` and answers each model file request from the worker with bytes the page read.
- There is no SharedArrayBuffer, so ONNX Runtime runs on one thread (about 170 ms per chunk). Indexing is therefore
  resumable: `SemanticIndex.indexPending` works in steps and the service saves as it goes.
- ONNX Runtime must use its plain wasm build: bundle the worker with `onnxruntime-web/webgpu` aliased to
  `onnxruntime-web/wasm`, and the wasm location is passed as an object (`wasmPaths: { wasm }`).
- Do not use WebViewAssetLoader: it changes the page's origin, which would cut the app off from its IndexedDB data.

## Use

```ts
// Worker entry, bundled as one classic script with Transformers.js
import * as transformers from '@huggingface/transformers'
import { startEmbeddingWorker } from '@standardnotes/semantic-search'
startEmbeddingWorker(transformers, self)
```

```ts
// Page
const base = new URL('semantic/', location.href).href
const worker = await createEmbeddingWorker(base + 'embedding.worker.js')
const embedder = new WorkerEmbedder(worker, {
  profile: MODEL_PROFILES.miniLmL6V2,
  localModelPath: base + 'models/',
  wasmUrl: base + 'ort/ort-wasm-simd-threaded.wasm',
})
const index = new SemanticIndex(embedder)
const service = new SemanticSearchService(index, new IndexedDbIndexStore(), await importIndexKey(rawKey))
await service.open()
index.reconcile(allNotes) // leave protected notes out unless unlocked
service.schedule() // background indexing; call again after upserts
const results = await index.search('when did the hive swarm', { mode: 'hybrid', allow: (uuid) => visible.has(uuid) })
```

`rawKey` is 32 random bytes from `generateIndexKey()`, kept in the app's encrypted storage. On sign-out or when the
workspace is cleared, call `service.destroy()`.

Model files go in `models/<profile name>/`: `config.json`, `tokenizer.json`, `tokenizer_config.json` and
`onnx/model_quantized.onnx`. Don't commit built Transformers.js bundles: GitHub's push protection flags them (a false
positive).

## Evaluation

On the mock notes corpus (1,080 notes, 371 answerable questions), 800-character chunks:

| Method | recall@5 | hit@10 | MRR@10 |
|---|---:|---:|---:|
| Keyword (BM25) | 0.682 | 0.844 | 0.643 |
| Vector, all-MiniLM-L6-v2 | 0.699 | 0.860 | 0.676 |
| Hybrid, all-MiniLM-L6-v2 | 0.753 | 0.906 | 0.690 |
| Vector, bge-small-en-v1.5 | 0.736 | 0.906 | 0.716 |
| Hybrid, bge-small-en-v1.5 | 0.757 | 0.900 | 0.727 |
| Hybrid + rerank top 20 (ms-marco-MiniLM-L-6-v2, int8), bge-small | 0.804 | 0.914 | 0.791 |

Reranking mostly lifts MRR, and would cost about 5 s per query on the test phone. Chunk size (400 to 1,600
characters) made no difference, because almost every note with an answer is shorter than 400 characters. Details,
per-group scores and how to run it: [eval/README.md](eval/README.md).

## Demo

[demo/](demo/README.md) is a static web page that searches the mock corpus with this library, model included.

## Tests

`yarn workspace @standardnotes/semantic-search test` runs the unit tests with a hashing embedder, no model needed.
