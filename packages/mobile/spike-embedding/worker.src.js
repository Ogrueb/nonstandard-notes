/**
 * Embedding spike worker (throwaway). Loads all-MiniLM-L6-v2 (q8 ONNX) with Transformers.js + ONNX Runtime Web
 * from files bundled next to this worker, with no network, and reports timings and memory.
 * Built into html/Web.bundle/src/spike/worker.js by build.sh.
 */
import { pipeline, env } from '@huggingface/transformers'

/** Capture the wasm memory ORT creates, to report its size */
const wasmMemories = []
function noteMemories(obj) {
  if (!obj || typeof obj !== 'object') return
  for (const v of Object.values(obj)) {
    if (v instanceof WebAssembly.Memory) wasmMemories.push(v)
    else if (v && typeof v === 'object' && !(v instanceof WebAssembly.Module)) {
      for (const w of Object.values(v)) if (w instanceof WebAssembly.Memory) wasmMemories.push(w)
    }
  }
}
const origInstantiate = WebAssembly.instantiate
WebAssembly.instantiate = async function (src, imports) {
  noteMemories(imports)
  const r = await origInstantiate.apply(this, arguments)
  noteMemories((r.instance || r).exports)
  return r
}
const origStreaming = WebAssembly.instantiateStreaming
if (origStreaming) {
  WebAssembly.instantiateStreaming = async function (src, imports) {
    noteMemories(imports)
    const r = await origStreaming.apply(this, arguments)
    noteMemories(r.instance.exports)
    return r
  }
}
const mb = (n) => +(n / 1048576).toFixed(1)
const wasmHeapMb = () => mb(Math.max(0, ...[...new Set(wasmMemories)].map((m) => m.buffer.byteLength)))

function xhrFetch(url) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest()
    x.open('GET', String(url))
    x.responseType = 'arraybuffer'
    x.onload = () => {
      if (x.status === 200 || (x.status === 0 && x.response && x.response.byteLength)) {
        const u = String(url)
        resolve(
          new Response(x.response, {
            status: 200,
            headers: {
              'content-length': String(x.response.byteLength),
              'content-type': u.endsWith('.wasm') ? 'application/wasm' : u.endsWith('.json') ? 'application/json' : 'application/octet-stream',
            },
          }),
        )
      } else resolve(new Response(null, { status: 404 }))
    }
    x.onerror = () => reject(new TypeError('xhr failed ' + url))
    x.send()
  })
}

const nativeFetch = self.fetch.bind(self)

/**
 * Android WebView: a worker can't read file:///android_asset/ (fetch and XHR both fail), but the page can.
 * proxyFetch asks the page to read the file and send the bytes back.
 */
let nextId = 0
const pending = new Map()
function proxyFetch(url) {
  return new Promise((resolve, reject) => {
    const id = ++nextId
    pending.set(id, { resolve, reject, url: String(url) })
    self.postMessage({ type: 'fetch', id, url: String(url) })
  })
}
function onFetchReply(d) {
  const p = pending.get(d.id)
  if (!p) return
  pending.delete(d.id)
  if (!d.ok) return p.resolve(new Response(null, { status: 404 }))
  const u = p.url
  p.resolve(
    new Response(d.buf, {
      status: 200,
      headers: {
        'content-length': String(d.buf.byteLength),
        'content-type': u.endsWith('.wasm') ? 'application/wasm' : u.endsWith('.json') ? 'application/json' : 'application/octet-stream',
      },
    }),
  )
}

async function probe(base) {
  const url = base + 'models/minilm/config.json'
  const out = {}
  try {
    const r = await nativeFetch(url)
    out.fetch = r.ok ? 'ok (' + (await r.text()).length + ' bytes)' : 'status ' + r.status
  } catch (e) {
    out.fetch = 'fail: ' + e
  }
  try {
    const r = await xhrFetch(url)
    out.xhr = r.ok ? 'ok (' + (await r.text()).length + ' bytes)' : 'status ' + r.status
  } catch (e) {
    out.xhr = 'fail: ' + e
  }
  return out
}

const median = (a) => {
  const s = [...a].sort((x, y) => x - y)
  return s[Math.floor(s.length / 2)]
}

self.onmessage = async (e) => {
  const c = e.data
  if (c.type === 'fetchReply') return onFetchReply(c)
  if (c.type === 'probe') {
    self.postMessage({ type: 'probe', ...(await probe(c.base)) })
    return
  }
  const out = {
    type: 'result',
    cfg: c.label,
    crossOriginIsolated: self.crossOriginIsolated,
    sharedArrayBuffer: typeof SharedArrayBuffer !== 'undefined',
    cores: navigator.hardwareConcurrency,
  }
  const step = (s) => self.postMessage({ type: 'step', text: c.label + ': ' + s })
  try {
    env.allowRemoteModels = false
    env.allowLocalModels = true
    env.localModelPath = c.base + 'models/'
    env.useBrowserCache = false
    if ('useWasmCache' in env) env.useWasmCache = false
    // Object form: only the .wasm is fetched; the JS glue built into worker.js is used (no dynamic import of an .mjs)
    env.backends.onnx.wasm.wasmPaths = { wasm: c.base + 'ort/ort-wasm-simd-threaded.wasm' }
    // The page can pass the wasm bytes in, so the worker never has to read the file itself
    if (c.wasmBinary) env.backends.onnx.wasm.wasmBinary = c.wasmBinary
    env.backends.onnx.wasm.numThreads = c.threads || 1
    env.backends.onnx.wasm.proxy = false
    if (c.fetchMode === 'proxy') {
      env.fetch = proxyFetch
      self.fetch = proxyFetch
    }
    if (c.fetchMode === 'xhr') {
      env.fetch = xhrFetch
      self.fetch = xhrFetch
    }

    step('loading model')
    let t = performance.now()
    const ext = await pipeline('feature-extraction', 'minilm', { dtype: 'q8', device: 'wasm' })
    out.loadMs = Math.round(performance.now() - t)
    out.wasmHeapAfterLoadMb = wasmHeapMb()

    const opts = { pooling: 'mean', normalize: true }
    t = performance.now()
    await ext('warm up', opts)
    out.firstEmbedMs = Math.round(performance.now() - t)

    // Sanity check that the vectors mean something
    step('similarity check')
    const s = ['How do I reset the router password?', 'Steps to change the wifi admin credentials', 'Banana bread recipe with walnuts']
    const v = (await ext(s, opts)).tolist()
    const dot = (a, b) => a.reduce((x, y, i) => x + y * b[i], 0)
    out.similarRelated = +dot(v[0], v[1]).toFixed(3)
    out.similarUnrelated = +dot(v[0], v[2]).toFixed(3)

    step('query timing')
    const qs = []
    let q
    for (let i = 0; i < 5; i++) {
      t = performance.now()
      q = await ext('how did we fix the watering system ' + i, opts)
      qs.push(performance.now() - t)
    }
    out.queryMsMedian = Math.round(median(qs))
    out.dims = q.dims

    // ~200-token chunk, measured with the model's own tokenizer
    const base =
      'The quarterly review of the garden irrigation project found that the drip lines along the north fence were clogged with mineral deposits, so we replaced the emitters and flushed the manifold before the summer planting schedule began. '
    let chunk = base.repeat(6)
    const ntok = (txt) => ext.tokenizer(txt).input_ids.dims.at(-1)
    while (ntok(chunk) > 200) chunk = chunk.slice(0, chunk.length - 20)
    out.chunkTokens = ntok(chunk)

    const N = c.n || 16
    step('chunks one at a time (' + N + ')')
    t = performance.now()
    for (let i = 0; i < N; i++) await ext(chunk + ' ' + i, opts)
    out.msPerChunkBatch1 = Math.round((performance.now() - t) / N)
    step('chunks in batches of 8 (' + N + ')')
    t = performance.now()
    for (let i = 0; i < N; i += 8) await ext(Array.from({ length: 8 }, (_, j) => chunk + ' ' + (i + j)), opts)
    out.msPerChunkBatch8 = Math.round((performance.now() - t) / N)
    out.wasmHeapPeakMb = wasmHeapMb()

    step('brute-force search timing')
    const M = 5000,
      D = 384,
      mat = new Float32Array(M * D)
    for (let i = 0; i < mat.length; i++) mat[i] = Math.random() - 0.5
    const qv = q.data
    t = performance.now()
    let best = -1
    for (let r = 0; r < 10; r++)
      for (let i = 0; i < M; i++) {
        let sc = 0
        const o = i * D
        for (let k = 0; k < D; k++) sc += mat[o + k] * qv[k]
        if (sc > best) best = sc
      }
    out.bruteForceMsPer5000 = +((performance.now() - t) / 10).toFixed(2)
    out.ok = true
  } catch (err) {
    out.ok = false
    out.error = String((err && err.stack) || err).slice(0, 800)
    out.wasmHeapMb = wasmHeapMb()
  }
  self.postMessage(out)
}
