import { startEmbeddingWorker } from './WorkerHost'
import { WorkerEmbedder } from './WorkerEmbedder'
import { MessagePortLike } from './Protocol'
import { MODEL_PROFILES } from '../Embedder/Embedder'
import { TransformersModule, TransformersEnv, FeatureExtractor } from '../Embedder/TransformersEmbedder'

/** Two connected in-memory ports, delivering asynchronously like postMessage */
function pair(): [MessagePortLike, MessagePortLike] {
  const make = () => ({
    listeners: [] as Array<(e: MessageEvent) => void>,
    other: undefined as unknown as { listeners: Array<(e: MessageEvent) => void> },
  })
  const a = make()
  const b = make()
  a.other = b
  b.other = a
  const port = (side: typeof a): MessagePortLike => ({
    postMessage: (message) =>
      setTimeout(() => side.other.listeners.forEach((l) => l({ data: message } as MessageEvent)), 0),
    addEventListener: (_t, l) => side.listeners.push(l),
    removeEventListener: (_t, l) => (side.listeners = side.listeners.filter((x) => x !== l)),
  })
  return [port(a), port(b)]
}

/** A fake Transformers.js that reads its "model" through env.fetch, like the real one */
function fakeTransformers(): TransformersModule & { loads: string[] } {
  const env: TransformersEnv = {
    allowRemoteModels: true,
    allowLocalModels: false,
    localModelPath: '',
    backends: { onnx: { wasm: {} } },
  }
  const loads: string[] = []
  return {
    env,
    loads,
    pipeline: async (_task, model) => {
      const url = env.localModelPath + model + '/config.json'
      const res = await (env.fetch as (u: string) => Promise<Response>)(url)
      if (!res.ok) throw new Error('model missing: ' + url)
      loads.push(await res.text())
      const extractor: FeatureExtractor = async (text) => {
        const v = new Float32Array(384)
        v[String(text).length % 384] = 1
        return { data: v, dims: [1, 384] }
      }
      return extractor
    },
  }
}

describe('embedding worker', () => {
  it('loads the model through page file reads and embeds', async () => {
    const [page, worker] = pair()
    const transformers = fakeTransformers()
    startEmbeddingWorker(transformers, worker)
    const reads: string[] = []
    const embedder = new WorkerEmbedder(page, {
      profile: MODEL_PROFILES.bgeSmallEnV15,
      localModelPath: 'file:///android_asset/models/',
      wasmUrl: 'file:///android_asset/ort/ort-wasm-simd-threaded.wasm',
      readFile: async (url) => {
        reads.push(url)
        if (url.endsWith('.wasm')) return new Uint8Array([0, 97, 115, 109]).buffer
        if (url.endsWith('config.json')) return new TextEncoder().encode('{"ok":true}').buffer
        throw new Error('no such file')
      },
    })
    const [q] = await embedder.embed(['hello'], 'query')
    expect(q.length).toBe(384)
    // bge's query prefix was added before embedding
    expect(q[(MODEL_PROFILES.bgeSmallEnV15.queryPrefix + 'hello').length % 384]).toBe(1)
    const [p] = await embedder.embed(['hello'], 'passage')
    expect(p['hello'.length]).toBe(1)
    expect(reads).toEqual([
      'file:///android_asset/ort/ort-wasm-simd-threaded.wasm',
      'file:///android_asset/models/bge-small-en-v1.5/config.json',
    ])
    expect(transformers.loads).toEqual(['{"ok":true}'])
    const wasm = transformers.env.backends.onnx.wasm as Record<string, unknown>
    expect(wasm.wasmPaths).toEqual({ wasm: 'file:///android_asset/ort/ort-wasm-simd-threaded.wasm' })
    expect((wasm.wasmBinary as ArrayBuffer).byteLength).toBe(4)
    expect(wasm.numThreads).toBe(1)
    expect(transformers.env.allowRemoteModels).toBe(false)
    expect(embedder.modelId).toBe('bge-small-en-v1.5/q8/cls')
    embedder.dispose()
  })

  it('reports a model that fails to load', async () => {
    const [page, worker] = pair()
    startEmbeddingWorker(fakeTransformers(), worker)
    const embedder = new WorkerEmbedder(page, {
      profile: MODEL_PROFILES.miniLmL6V2,
      localModelPath: 'models/',
      wasmUrl: 'ort.wasm',
      readFile: async (url) => {
        if (url.endsWith('.wasm')) return new ArrayBuffer(4)
        throw new Error('missing')
      },
    })
    await expect(embedder.embed(['x'], 'passage')).rejects.toThrow('model missing')
  })

  it('refuses to embed before init', async () => {
    const [page, worker] = pair()
    startEmbeddingWorker(fakeTransformers(), worker)
    const got = new Promise((r) => page.addEventListener('message', (e) => r(e.data)))
    page.postMessage({ type: 'embed', id: 7, texts: ['x'], kind: 'query' })
    expect(await got).toEqual({ type: 'error', id: 7, message: 'embedding worker not initialised' })
  })

  it('fails an embed call that the worker never answers', async () => {
    const listeners: Array<(e: MessageEvent) => void> = []
    const silentWorker = {
      postMessage: (msg: { type: string; id: number }) => {
        // Answers init, then goes quiet, like a worker that crashed
        if (msg.type === 'init')
          setTimeout(() => listeners.forEach((l) => l({ data: { type: 'ready', id: msg.id } } as MessageEvent)), 0)
      },
      addEventListener: (_t: string, l: (e: MessageEvent) => void) => listeners.push(l),
    }
    const embedder = new WorkerEmbedder(silentWorker as never, {
      profile: MODEL_PROFILES.miniLmL6V2,
      localModelPath: 'models/',
      wasmUrl: 'ort.wasm',
      readFile: async () => new ArrayBuffer(4),
      embedTimeoutMs: 30,
    })
    await expect(embedder.embed(['x'], 'passage')).rejects.toThrow('longer than')
  })
})
