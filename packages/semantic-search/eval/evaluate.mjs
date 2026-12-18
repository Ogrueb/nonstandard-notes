// Retrieval evaluation of @standardnotes/semantic-search on the mock notes corpus.
//
// node eval/evaluate.mjs --lib <built dist> --runtime <dir> --corpus <dir> [--out results.json]
//   [--models all-MiniLM-L6-v2,bge-small-en-v1.5] [--chunks 400,800,1200,1600] [--reranker ms-marco-MiniLM-L-6-v2]
//   [--rerank-depth 20] [--vector-weight 1] [--recency 0.3,0.5] [--recency-when always|time-words] [--cache <dir>]
//
// <runtime> holds node_modules/@huggingface/transformers (4.3.2) and models/<name>/ for every model named
// (config.json, tokenizer.json, tokenizer_config.json, onnx/model_quantized.onnx, or onnx/model.onnx for an fp32
// reranker). <corpus> holds corpus-backup.json and questions.json. Model files are not in the repo.
//
// Metrics, over the questions that have relevant notes (negative questions are reported separately):
//   recall@5  relevant notes in the top 5, divided by min(5, number of relevant notes), averaged
//   hit@10    share of questions with at least one relevant note in the top 10
//   MRR@10    mean of 1 / rank of the first relevant note (0 if none in the top 10)

import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]]] : acc), []),
)
const need = (k) => {
  if (!args[k]) throw new Error(`--${k} is required`)
  return path.resolve(args[k])
}
const require = createRequire(import.meta.url)
const S = require(path.join(need('lib'), 'index.js'))
const runtime = need('runtime')
const corpus = need('corpus')
const cacheDir = path.resolve(args.cache || path.join(runtime, 'eval-cache'))
fs.mkdirSync(cacheDir, { recursive: true })
const T = await import(path.join(runtime, 'node_modules/@huggingface/transformers/dist/transformers.node.mjs'))
const modelPath = path.join(runtime, 'models') + '/'

const PROFILES = Object.fromEntries(Object.values(S.MODEL_PROFILES).map((p) => [p.name, p]))
const models = (args.models || 'all-MiniLM-L6-v2').split(',')
const chunkSizes = (args.chunks || '800').split(',').map(Number)
const rerankDepth = Number(args['rerank-depth'] || 20)
const DEFAULT_CHUNK = 800
const searchOpts = args['vector-weight'] ? { vectorWeight: Number(args['vector-weight']) } : {}
// --recency 0.3[,0.5,...] adds hybrid runs with a recency list of that weight; --recency-when always|time-words
const recencyWeights = args.recency ? args.recency.split(',').map(Number) : []
const recencyWhen = args['recency-when'] || 'always'

// ---------- corpus ----------
const backup = JSON.parse(fs.readFileSync(path.join(corpus, 'corpus-backup.json'), 'utf8'))
const notes = backup.items
  .filter((i) => i.content_type === 'Note')
  .map((i) => ({ uuid: i.uuid, title: i.content.title, text: i.content.text, noteType: i.content.noteType }))
const noteTime = new Map(
  backup.items
    .filter((i) => i.content_type === 'Note')
    .map((i) => [i.uuid, Date.parse(i.content.appData?.['org.standardnotes.sn']?.client_updated_at || i.updated_at)]),
)
const noteById = new Map(notes.map((n) => [n.uuid, n]))
const allQuestions = JSON.parse(fs.readFileSync(path.join(corpus, 'questions.json'), 'utf8')).questions
const questions = allQuestions.filter((q) => q.relevant_notes.length)
const negatives = allQuestions.filter((q) => !q.relevant_notes.length)
const groupOf = (q) => (q.source === 'fact' ? 'fact' : q.type)
const GROUPS = ['fact', 'current', 'history', 'multi', 'cross', 'paraphrase']
console.log(`notes ${notes.length}, answerable questions ${questions.length}, negative ${negatives.length}`)

// ---------- metrics ----------
function score(q, ranked) {
  const rel = new Set(q.relevant_notes.map((n) => n.uuid))
  const top5 = ranked.slice(0, 5).filter((u) => rel.has(u)).length
  const first = ranked.slice(0, 10).findIndex((u) => rel.has(u)) + 1
  return { recall5: top5 / Math.min(5, rel.size), hit10: first > 0 ? 1 : 0, rr: first > 0 ? 1 / first : 0, first }
}
function summarise(perQuestion) {
  const agg = (list) => {
    const n = list.length || 1
    return {
      n: list.length,
      recall5: list.reduce((s, x) => s + x.recall5, 0) / n,
      hit10: list.reduce((s, x) => s + x.hit10, 0) / n,
      mrr: list.reduce((s, x) => s + x.rr, 0) / n,
    }
  }
  const byGroup = {}
  for (const g of GROUPS) byGroup[g] = agg(perQuestion.filter((x) => x.group === g))
  return { all: agg(perQuestion), byGroup }
}

// ---------- reranker ----------
let reranker
async function loadReranker(name) {
  const cfgDir = path.join(modelPath, name, 'onnx')
  const dtype = fs.existsSync(path.join(cfgDir, 'model_quantized.onnx')) && args['reranker-dtype'] !== 'fp32' ? 'q8' : 'fp32'
  T.env.allowRemoteModels = false
  T.env.localModelPath = modelPath
  const tokenizer = await T.AutoTokenizer.from_pretrained(name)
  const model = await T.AutoModelForSequenceClassification.from_pretrained(name, { dtype })
  console.log(`reranker ${name} (${dtype})`)
  return { name, dtype, tokenizer, model }
}
const ceCache = new Map()
let pairsScored = 0
async function crossScores(query, passages) {
  const out = new Array(passages.length)
  const todo = []
  passages.forEach((p, i) => {
    const k = query + '\u0000' + p
    if (ceCache.has(k)) out[i] = ceCache.get(k)
    else todo.push(i)
  })
  for (let b = 0; b < todo.length; b += 16) {
    const idx = todo.slice(b, b + 16)
    const inputs = reranker.tokenizer(
      idx.map(() => query),
      { text_pair: idx.map((i) => passages[i]), padding: true, truncation: true },
    )
    const { logits } = await reranker.model(inputs)
    idx.forEach((i, j) => {
      out[i] = logits.data[j]
      ceCache.set(query + '\u0000' + passages[i], logits.data[j])
    })
  }
  return out
}
/** Reorders the first `depth` candidates by the cross-encoder score of each note's best chunk */
async function rerank(index, query, results, depth) {
  const head = results.slice(0, depth)
  const passages = []
  const owner = []
  for (const r of head) {
    const chunks = index.chunksOf(noteById.get(r.uuid))
    // Long notes: the first 6 chunks plus the chunk the vector search liked best
    const pick = chunks.slice(0, 6)
    if (r.chunk !== undefined && r.chunk >= 6 && chunks[r.chunk]) pick.push(chunks[r.chunk])
    for (const c of pick) {
      passages.push(c.text)
      owner.push(r.uuid)
    }
  }
  pairsScored += passages.length
  const s = await crossScores(query, passages)
  const best = new Map()
  s.forEach((v, i) => best.set(owner[i], Math.max(best.get(owner[i]) ?? -Infinity, v)))
  const reordered = head.map((r) => ({ ...r, ce: best.get(r.uuid) })).sort((a, b) => b.ce - a.ce)
  return [...reordered, ...results.slice(depth)]
}

// ---------- runs ----------
const report = { generated: new Date().toISOString(), notes: notes.length, questions: questions.length, configs: [] }

async function buildIndex(profile, maxChars) {
  const embedder = new S.TransformersEmbedder(T, { profile, localModelPath: modelPath })
  const chunk = maxChars === DEFAULT_CHUNK ? {} : { maxChars, overlapChars: Math.round(maxChars * 0.15) }
  const index = new S.SemanticIndex(embedder, { chunk })
  index.reconcile(notes)
  const file = path.join(cacheDir, `${profile.name}-${maxChars}.idx`)
  let indexSeconds = null
  if (fs.existsSync(file)) {
    const kept = index.load(new Uint8Array(fs.readFileSync(file))).vectorsKept
    index.reconcile(notes)
    if (!kept || index.hasPending) throw new Error(`stale cache ${file}: delete it`)
  } else {
    const t = Date.now()
    await index.indexPending()
    indexSeconds = (Date.now() - t) / 1000
    fs.writeFileSync(file, index.serialize())
  }
  await embedder.embed(['warm up'], 'query')
  return { index, chunks: index.status().chunks, indexSeconds }
}

async function evaluate(index, mode, opts = {}) {
  const per = []
  let ms = 0
  pairsScored = 0
  const tops = []
  for (const q of [...questions, ...negatives]) {
    const t = performance.now()
    let res = await index.search(q.question, { mode: mode === 'rerank' ? 'hybrid' : mode, limit: 50, ...opts })
    if (mode === 'rerank') res = await rerank(index, q.question, res, rerankDepth)
    ms += performance.now() - t
    const ranked = res.map((r) => r.uuid)
    if (!q.relevant_notes.length) {
      tops.push({ id: q.id, negative: true, top: topSignal(mode, res) })
      continue
    }
    per.push({ id: q.id, group: groupOf(q), ...score(q, ranked) })
    tops.push({ id: q.id, negative: false, top: topSignal(mode, res) })
  }
  const nq = questions.length + negatives.length
  return { ...summarise(per), msPerQuery: ms / nq, pairsPerQuery: mode === 'rerank' ? pairsScored / nq : undefined, perQuestion: per, tops }
}
/** The score a "no good match" cut-off would look at: top similarity (vector) or top cross-encoder score */
function topSignal(mode, res) {
  if (!res.length) return null
  if (mode === 'rerank') return res[0].ce ?? null
  if (mode === 'vector' || mode === 'hybrid') return Math.max(...res.slice(0, 10).map((r) => r.similarity ?? -1))
  return res[0].score
}

const strip = ({ perQuestion, tops, ...rest }) => rest
let keywordDone = false
for (const name of models) {
  const profile = PROFILES[name]
  if (!profile) throw new Error(`unknown model ${name}`)
  for (const maxChars of chunkSizes) {
    const { index, chunks, indexSeconds } = await buildIndex(profile, maxChars)
    const label = `${name} / ${maxChars} chars`
    console.log(`\n== ${label}: ${chunks} chunks${indexSeconds ? `, indexed in ${indexSeconds.toFixed(0)} s` : ' (cached)'}`)
    const modes = keywordDone ? ['vector', 'hybrid'] : ['keyword', 'vector', 'hybrid']
    keywordDone = true
    const isMain = args.reranker && maxChars === DEFAULT_CHUNK
    if (isMain) {
      reranker = reranker || (await loadReranker(args.reranker))
      modes.push('rerank')
    }
    const runs = modes.map((mode) => ({ mode, opts: searchOpts, label: mode }))
    for (const weight of recencyWeights) {
      const recency = { timeOf: (uuid) => noteTime.get(uuid), weight, when: recencyWhen }
      runs.push({ mode: 'hybrid', opts: { ...searchOpts, recency }, label: `hyb+r${weight}`, recency: { weight, when: recencyWhen } })
    }
    for (const { mode, opts, label, recency } of runs) {
      const r = await evaluate(index, mode, opts)
      report.configs.push({ model: mode === 'keyword' ? null : name, chunkChars: mode === 'keyword' ? null : maxChars, chunks, mode, vectorWeight: searchOpts.vectorWeight ?? 1, recency: recency ?? null, reranker: mode === 'rerank' ? `${reranker.name} (${reranker.dtype}), top ${rerankDepth}` : null, ...r })
      const g = r.byGroup
      console.log(
        `${label.padEnd(10)} R@5 ${r.all.recall5.toFixed(3)}  hit@10 ${r.all.hit10.toFixed(3)}  MRR ${r.all.mrr.toFixed(3)}  ${r.msPerQuery.toFixed(0)} ms/q${r.pairsPerQuery ? ` ${r.pairsPerQuery.toFixed(1)} pairs/q` : ''} | ` +
          GROUPS.map((k) => `${k} ${g[k].hit10.toFixed(2)}/${g[k].mrr.toFixed(2)}`).join(' '),
      )
    }
  }
}
if (args.out) {
  fs.writeFileSync(path.resolve(args.out), JSON.stringify(report, null, 1))
  fs.writeFileSync(path.resolve(args.out).replace(/\.json$/, '.summary.json'), JSON.stringify({ ...report, configs: report.configs.map(strip) }, null, 1))
}
