# Retrieval evaluation

`evaluate.mjs` scores the library's search modes on the mock notes corpus (1,080 notes, 371 answerable questions and
5 with no answer). The corpus and its answer key are not in this repository; see "Running it" below.

## Results (16 December 2026)

Chunks of 800 characters (the default), all 371 answerable questions. The last six columns are hit@10 per question group.

| Method | recall@5 | hit@10 | MRR@10 | fact | current | history | multi | cross | paraphrase |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Keyword (BM25) | 0.680 | 0.841 | 0.642 | 0.85 | 0.60 | 1.00 | 0.88 | 1.00 | 0.75 |
| Vector, MiniLM | 0.696 | 0.857 | 0.674 | 0.87 | 0.60 | 1.00 | 0.88 | 0.75 | 0.75 |
| Hybrid, MiniLM | 0.750 | 0.903 | 0.688 | 0.91 | 0.60 | 1.00 | 1.00 | 1.00 | 0.88 |
| Hybrid + rerank top 10, MiniLM | 0.780 | 0.903 | 0.792 | 0.91 | 0.60 | 1.00 | 1.00 | 1.00 | 0.88 |
| Hybrid + rerank top 20, MiniLM | 0.792 | 0.914 | 0.790 | 0.92 | 0.67 | 1.00 | 1.00 | 1.00 | 0.88 |
| Vector, bge-small | 0.735 | 0.906 | 0.716 | 0.91 | 0.73 | 1.00 | 0.88 | 1.00 | 1.00 |
| Hybrid, bge-small | 0.754 | 0.898 | 0.724 | 0.90 | 0.60 | 1.00 | 1.00 | 1.00 | 0.88 |
| Hybrid + rerank top 10, bge-small | 0.774 | 0.898 | 0.778 | 0.90 | 0.60 | 1.00 | 1.00 | 1.00 | 0.88 |
| Hybrid + rerank top 20, bge-small | 0.797 | 0.914 | 0.787 | 0.92 | 0.67 | 1.00 | 0.88 | 1.00 | 1.00 |

Groups: fact = 326 generated one-fact questions; current 15, history 10, multi 8, cross 4, paraphrase 8 are the
hand-drafted ones. The small groups move by a whole question at a time (one current question is 0.07).

- **recall@5**: relevant notes in the top 5, divided by min(5, number of relevant notes), averaged.
- **hit@10**: share of questions with at least one relevant note in the top 10.
- **MRR@10**: mean of 1 / rank of the first relevant note (0 if none is in the top 10).

With 371 questions the standard error of hit@10 is about 0.015, so differences under about 0.03 are noise.

### Chunk size

| Model | Chunk size (chars) | Chunks | Vector R@5 | Vector hit@10 | Vector MRR | Hybrid R@5 | Hybrid hit@10 | Hybrid MRR |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| MiniLM | 400 | 2167 | 0.690 | 0.857 | 0.671 | 0.750 | 0.900 | 0.688 |
| MiniLM | 800 | 1563 | 0.696 | 0.857 | 0.674 | 0.750 | 0.903 | 0.688 |
| MiniLM | 1200 | 1365 | 0.697 | 0.857 | 0.676 | 0.749 | 0.906 | 0.687 |
| MiniLM | 1600 | 1261 | 0.698 | 0.860 | 0.677 | 0.749 | 0.906 | 0.689 |
| bge-small | 400 | 2167 | 0.725 | 0.906 | 0.710 | 0.749 | 0.895 | 0.724 |
| bge-small | 800 | 1563 | 0.735 | 0.906 | 0.716 | 0.754 | 0.898 | 0.724 |
| bge-small | 1200 | 1365 | 0.735 | 0.906 | 0.716 | 0.755 | 0.898 | 0.724 |
| bge-small | 1600 | 1261 | 0.735 | 0.906 | 0.717 | 0.755 | 0.898 | 0.724 |

Chunk size makes no difference here, and this corpus can't show one: only 3 of the 393 notes that hold an answer are
longer than 400 characters, and none is longer than 800. Overlap is 15 percent of the chunk size (120 at 800).

## What it shows

- **Hybrid beats either list alone with MiniLM** (hit@10 0.903 against 0.841 keyword and 0.857 vector).
- **bge-small is the better embedder.** Its vector search alone (0.906) matches MiniLM's hybrid. Fusing it with BM25
  raises MRR and recall@5 a little and leaves hit@10 the same. Weighting the vector list 1.5x to 3x in the fusion
  changed hit@10 by at most 0.016, which is noise, so the default weights stay.
- **Reranking mostly reorders the top.** It raises MRR by 0.06 to 0.10 (the right note moves to the top), and
  hit@10 by about 0.01. Reranking the top 20 scores about 26 query-chunk pairs per query. In Node on 4 cores that is
  about 0.2 s; on the test phone, where the embedder takes 170 ms per chunk on one thread, it would be about 5
  seconds per query (scaling by the Node-to-phone ratio of embedding speed, 6 ms against 170 ms per chunk), and the reranker adds 23 MB (int8) to the APK. The int8 reranker scores the same as fp32
  (MRR 0.790 against 0.796).
- **"Current" questions are the weak spot for every method** (0.60 to 0.73). The search has no idea of time, so a
  note with an older salary, mortgage or deadlift record ranks above the newest one. A recency tie-break among
  near-equal results is worth trying during integration.
- **No-answer detection by score is not reliable.** The 5 negative questions' best vector similarity (MiniLM 0.30 to
  0.37, bge-small 0.51 to 0.57) is below that of 98 percent (MiniLM) or 95 percent (bge-small) of answerable questions,
  but a cut-off there would still hide some real answers. Better to always show results than to say "nothing found".
- **Cost of bge-small**: 12 layers against MiniLM's 6, so about 2.5x the indexing time (23 s against 10 s for the
  corpus in Node; roughly 11 minutes instead of 4.5 on the phone for 1,563 chunks), and a 34 MB model against 23 MB.
  Queries take 7 ms against 4 ms in Node.

### Recency tie-break (17 December 2026)

`SearchOptions.recency` adds a third list to the fusion that ranks the candidates newest first, with a small weight.
MiniLM, hybrid, 800-character chunks; hit@10 and MRR@10, overall and for the 15 "current" questions:

| Recency | Applied to | hit@10 | MRR@10 | current hit@10 | current MRR |
|---|---|---:|---:|---:|---:|
| none | | 0.903 | 0.688 | 0.60 | 0.43 |
| 0.1 | every query | 0.895 | 0.686 | 0.60 | 0.42 |
| 0.3 | every query | 0.898 | 0.664 | 0.60 | 0.43 |
| 0.5 | every query | 0.892 | 0.626 | 0.60 | 0.47 |
| 1 | every query | 0.879 | 0.527 | 0.60 | 0.46 |
| 0.3 | queries with time words ("now", "current", "latest", ...) | 0.906 | 0.688 | 0.60 | 0.42 |
| 1 | queries with time words | 0.903 | 0.688 | 0.60 | 0.41 |

It doesn't help. Most "current" misses are retrieval misses, not ordering: the note with the newest value often
doesn't share words or meaning with the question (for example "What is Ines training for now?" against a note titled
"2027 race"), so it is not among the candidates at all. Applied to every query it pushes old but right notes down. The
app leaves it off. Run with `--recency 0.3,1 --recency-when time-words`.

## Models used

Hugging Face is not reachable from the workspace where this was run, so the files came from npm repackagings:

| Model | Source | Notes |
|---|---|---|
| all-MiniLM-L6-v2 (int8) | `kontexta-reranker-model@1.1.0`, `models/Xenova/all-MiniLM-L6-v2` | sha256 `afdb6f1a…48bdb1`, identical to the file downloaded from Hugging Face on the user's machine for the phone spike |
| ms-marco-MiniLM-L-6-v2 (reranker) | same package, `models/Xenova/ms-marco-MiniLM-L-6-v2` (fp32) | quantised to int8 here with `onnxruntime.quantization.quantize_dynamic` (QInt8) |
| bge-small-en-v1.5 (int8) | `impro-plugin-semantic-mute-model@1.0.1` | Xenova's fp32 export quantised to int8 by that package with onnxruntime 1.29. Not the same file as Xenova's own `model_quantized.onnx`, so expect small differences. config.json written by hand (BERT, 12 layers, 384 wide) |

## Running it

```sh
# 1. Build the library
yarn workspace @standardnotes/semantic-search build   # or: npx tsc -p packages/semantic-search/tsconfig.json --outDir /tmp/libdist

# 2. A runtime folder with Transformers.js 4.3.2 and the models
mkdir rt && cd rt && npm init -y && npm i @huggingface/transformers@4.3.2
# models/all-MiniLM-L6-v2/{config.json,tokenizer.json,tokenizer_config.json,onnx/model_quantized.onnx}
# models/bge-small-en-v1.5/... (same files)
# models/ms-marco-MiniLM-L-6-v2-q8/... (onnx/model_quantized.onnx; or onnx/model.onnx for fp32)

# 3. Run (corpus folder: corpus-backup.json and questions.json)
node packages/semantic-search/eval/evaluate.mjs --lib packages/semantic-search/dist --runtime rt --corpus <corpus> \
  --models all-MiniLM-L6-v2,bge-small-en-v1.5 --chunks 400,800,1200,1600 \
  --reranker ms-marco-MiniLM-L-6-v2-q8 --rerank-depth 20 --out results.json
```

Indexes are cached in `<runtime>/eval-cache/` by model and chunk size; delete a file there after changing the
chunker. The reranker runs only on the 800-character configuration. `--vector-weight` sets the vector list's weight
in the fusion. `results.json` has every question's rank; `results.summary.json` has the aggregates
(`results/2026-12-16.summary.json` here is the run above).
