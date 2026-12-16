import { TransformersEmbedder, TransformersModule } from '../Embedder/TransformersEmbedder'
import { MessagePortLike, PageToWorker, WorkerToPage } from './Protocol'

/**
 * Worker side of the embedding worker. The app's worker entry file is:
 *
 *   import * as transformers from '@huggingface/transformers'
 *   import { startEmbeddingWorker } from '@standardnotes/semantic-search'
 *   startEmbeddingWorker(transformers, self)
 *
 * bundled as one classic script, with onnxruntime-web/webgpu aliased to onnxruntime-web/wasm.
 */
export function startEmbeddingWorker(transformers: TransformersModule, scope: MessagePortLike): void {
  let embedder: TransformersEmbedder | undefined
  let nextRequest = 0
  const fileRequests = new Map<number, { resolve: (r: Response) => void; url: string }>()

  const post = (msg: WorkerToPage, transfer: Transferable[] = []) => scope.postMessage(msg, transfer)

  /** Reads a file by asking the page for its bytes */
  const pageFetch = (url: string | URL): Promise<Response> =>
    new Promise((resolve) => {
      const requestId = ++nextRequest
      fileRequests.set(requestId, { resolve, url: String(url) })
      post({ type: 'readFile', requestId, url: String(url) })
    })

  scope.addEventListener('message', (event: MessageEvent) => {
    const msg = event.data as PageToWorker
    switch (msg.type) {
      case 'fileData': {
        const req = fileRequests.get(msg.requestId)
        if (!req) return
        fileRequests.delete(msg.requestId)
        req.resolve(
          msg.ok
            ? new Response(msg.data, {
                status: 200,
                headers: { 'content-length': String(msg.data.byteLength), 'content-type': contentType(req.url) },
              })
            : new Response(null, { status: 404, statusText: msg.error }),
        )
        return
      }
      case 'init': {
        const c = msg.config
        embedder = new TransformersEmbedder(transformers, {
          profile: c.profile,
          localModelPath: c.localModelPath,
          wasmUrl: c.wasmUrl,
          wasmBinary: c.wasmBinary,
          fetch: c.proxyFileReads ? pageFetch : undefined,
          device: 'wasm',
          numThreads: c.numThreads ?? 1,
        })
        if (c.proxyFileReads) {
          // Some code paths call the global fetch rather than env.fetch
          ;(globalThis as { fetch: typeof fetch }).fetch = pageFetch as typeof fetch
        }
        embedder.load().then(
          () => post({ type: 'ready', id: msg.id }),
          (e) => post({ type: 'error', id: msg.id, message: errorText(e) }),
        )
        return
      }
      case 'embed': {
        if (!embedder) {
          post({ type: 'error', id: msg.id, message: 'embedding worker not initialised' })
          return
        }
        embedder.embed(msg.texts, msg.kind).then(
          (vectors) =>
            post(
              { type: 'vectors', id: msg.id, vectors },
              vectors.map((v) => v.buffer as ArrayBuffer),
            ),
          (e) => post({ type: 'error', id: msg.id, message: errorText(e) }),
        )
        return
      }
    }
  })
}

function contentType(url: string): string {
  if (url.endsWith('.wasm')) return 'application/wasm'
  if (url.endsWith('.json')) return 'application/json'
  return 'application/octet-stream'
}

function errorText(e: unknown): string {
  return String((e instanceof Error && e.stack) || e).slice(0, 2000)
}
