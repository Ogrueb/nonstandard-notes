// Second half of build.sh: bundles the library and the worker, reduces the corpus to what the page shows, and
// computes the index so that the demo can search as soon as it opens.
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { build } from 'esbuild'
import * as transformers from '@huggingface/transformers'

const corpus = process.argv[2]
const root = import.meta.dirname
const out = path.join(root, 'dist')
const cache = path.join(root, 'cache')
const MODEL = 'all-MiniLM-L6-v2'

fs.rmSync(out, { recursive: true, force: true })
fs.mkdirSync(path.join(out, 'data'), { recursive: true })

// ---------- code ----------
const common = { bundle: true, charset: 'ascii', logLevel: 'warning' }
const library = path.join(root, '../src/index.ts')
await build({
  ...common,
  entryPoints: [library],
  format: 'iife',
  globalName: 'SemanticSearch',
  target: 'es2020',
  outfile: path.join(out, 'semantic-search.js'),
})
await build({ ...common, entryPoints: [library], format: 'cjs', platform: 'node', outfile: path.join(cache, 'library.cjs') })
const worker = await build({
  ...common,
  entryPoints: [path.join(root, 'worker.src.js')],
  absWorkingDir: root,
  format: 'iife',
  platform: 'browser',
  minify: true,
  alias: { 'onnxruntime-web/webgpu': 'onnxruntime-web/wasm' },
  metafile: true,
  outfile: path.join(out, 'embedding.worker.js'),
})
// The wasm must come from the exact ONNX Runtime version that was bundled into the worker
const ortInput = Object.keys(worker.metafile.inputs).find((p) => /(^|\/)onnxruntime-web\/dist\//.test(p))
if (!ortInput) throw new Error('onnxruntime-web not found in the worker bundle')
const ortDist = path.join(root, path.dirname(ortInput))
fs.copyFileSync(path.join(ortDist, 'ort-wasm-simd-threaded.wasm'), path.join(out, 'ort-wasm-simd-threaded.wasm'))

for (const file of ['index.html', 'style.css', 'app.js']) fs.copyFileSync(path.join(root, file), path.join(out, file))
fs.copyFileSync(
  path.join(root, 'node_modules/@fontsource-variable/libre-franklin/files/libre-franklin-latin-wght-normal.woff2'),
  path.join(out, 'libre-franklin.woff2'),
)
fs.cpSync(path.join(cache, 'models', MODEL), path.join(out, 'models', MODEL), { recursive: true })

// ---------- data ----------
const { items } = JSON.parse(fs.readFileSync(path.join(corpus, 'corpus-backup.json'), 'utf8'))
const tagOf = new Map()
for (const tag of items.filter((i) => i.content_type === 'Tag')) {
  for (const ref of tag.content.references) tagOf.set(ref.uuid, tag.content.title)
}
const notes = items
  .filter((i) => i.content_type === 'Note')
  .map((i) => ({
    uuid: i.uuid,
    title: i.content.title,
    text: i.content.text,
    date: i.created_at.slice(0, 10),
    tag: tagOf.get(i.uuid) ?? null,
  }))
const { questions } = JSON.parse(fs.readFileSync(path.join(corpus, 'questions.json'), 'utf8'))
// One record per line keeps the files readable
const writeRows = (file, rows) =>
  fs.writeFileSync(path.join(out, 'data', file), `[\n${rows.map((r) => JSON.stringify(r)).join(',\n')}\n]\n`)
writeRows('notes.json', notes)
writeRows(
  'questions.json',
  questions.map((q) => ({
    id: q.id,
    question: q.question,
    answer: q.answer,
    relevant: q.relevant_notes.map((n) => n.uuid),
  })),
)

// ---------- index ----------
const S = createRequire(import.meta.url)(path.join(cache, 'library.cjs'))
const embedder = new S.TransformersEmbedder(transformers, {
  profile: S.MODEL_PROFILES.miniLmL6V2,
  localModelPath: path.join(cache, 'models') + '/',
})
const index = new S.SemanticIndex(embedder)
index.reconcile(notes)
const started = Date.now()
await index.indexPending()
const { embedded, chunks } = index.status()
if (embedded !== notes.length) throw new Error(`only ${embedded} of ${notes.length} notes were embedded`)
fs.writeFileSync(path.join(out, 'data/index.bin'), index.serialize())

console.log(`${notes.length} notes, ${chunks} chunks, indexed in ${((Date.now() - started) / 1000).toFixed(0)} s`)
