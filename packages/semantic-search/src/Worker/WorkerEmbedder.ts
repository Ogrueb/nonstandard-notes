import { Embedder, ModelProfile, modelIdOf } from '../Embedder/Embedder'
import { MessagePortLike, PageToWorker, WorkerToPage } from './Protocol'

/**
 * Page side of the embedding worker: an Embedder whose work runs in the worker. It answers the worker's file reads
 * with bytes the page reads itself, which is the only way the bundled files reach a worker in the Android WebView.
 */

export type ReadFile = (url: string) => Promise<ArrayBuffer>

export interface WorkerEmbedderOptions {
  profile: ModelProfile
  /** Absolute URL of the folder with one sub-folder per model, e.g. new URL('semantic/models/', location.href).href */
  localModelPath: string
  /** Absolute URL of ort-wasm-simd-threaded.wasm */
  wasmUrl: string
  /** Reads a bundled file. Default: XHR, which works on file:// pages (status 0 counts as success). */
  readFile?: ReadFile
  /** Have the page read every model file for the worker. Default true (required on Android). */
  proxyFileReads?: boolean
  /** How long init may take before it fails. Default 120 s. */
  initTimeoutMs?: number
  /**
   * How long one embed call may take before it fails. Default 60 s (a chunk takes well under a second). A worker
   * that crashed (out of memory, for example) never answers, so without this the caller would wait forever.
   */
  embedTimeoutMs?: number
}

export class WorkerEmbedder implements Embedder {
  readonly modelId: string
  readonly dimensions: number
  private nextId = 0
  private readonly calls = new Map<
    number,
    { resolve: (v: Float32Array[] | void) => void; reject: (e: Error) => void }
  >()
  private ready?: Promise<void>
  private readonly readFile: ReadFile
  private readonly listener = (event: MessageEvent) => this.onMessage(event.data as WorkerToPage)

  constructor(
    private readonly worker: MessagePortLike,
    private readonly options: WorkerEmbedderOptions,
  ) {
    this.modelId = modelIdOf(options.profile)
    this.dimensions = options.profile.dimensions
    this.readFile = options.readFile || xhrReadFile
    worker.addEventListener('message', this.listener)
    // A crashed worker reports an error event, not a message: fail everything waiting on it
    const withErrors = worker as unknown as {
      addEventListener?: (type: 'error' | 'messageerror', listener: (event: Event) => void) => void
    }
    if ('onerror' in worker) {
      withErrors.addEventListener?.('error', this.errorListener)
      withErrors.addEventListener?.('messageerror', this.errorListener)
    }
  }

  private readonly errorListener = (event: Event) => {
    const message = (event as ErrorEvent).message || event.type
    this.failAll(new Error('embedding worker failed: ' + message))
  }

  private failAll(error: Error): void {
    const calls = [...this.calls.values()]
    this.calls.clear()
    for (const call of calls) call.reject(error)
  }

  /** Starts the model load. Called by the first embed() if not called before. */
  init(): Promise<void> {
    if (!this.ready) {
      this.ready = this.start()
      this.ready.catch(() => (this.ready = undefined))
    }
    return this.ready
  }

  private async start(): Promise<void> {
    const wasmBinary = await this.readFile(this.options.wasmUrl)
    const id = ++this.nextId
    const done = new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.calls.delete(id)
        reject(new Error('embedding worker did not load in time'))
      }, this.options.initTimeoutMs ?? 120000)
      this.calls.set(id, {
        resolve: () => {
          clearTimeout(timeout)
          resolve()
        },
        reject: (e) => {
          clearTimeout(timeout)
          reject(e)
        },
      })
    })
    this.send(
      {
        type: 'init',
        id,
        config: {
          profile: this.options.profile,
          localModelPath: this.options.localModelPath,
          wasmUrl: this.options.wasmUrl,
          wasmBinary,
          proxyFileReads: this.options.proxyFileReads ?? true,
        },
      },
      [wasmBinary],
    )
    return done
  }

  async embed(texts: string[], kind: 'query' | 'passage'): Promise<Float32Array[]> {
    await this.init()
    const id = ++this.nextId
    const timeoutMs = this.options.embedTimeoutMs ?? 60000
    return new Promise<Float32Array[]>((resolve, reject) => {
      const timeout = setTimeout(() => {
        if (this.calls.delete(id)) {
          reject(new Error(`embedding took longer than ${Math.round(timeoutMs / 1000)} s`))
        }
      }, timeoutMs)
      this.calls.set(id, {
        resolve: (v) => {
          clearTimeout(timeout)
          resolve(v as Float32Array[])
        },
        reject: (e) => {
          clearTimeout(timeout)
          reject(e)
        },
      })
      this.send({ type: 'embed', id, texts, kind })
    })
  }

  /** Stops listening. The caller terminates the worker. Pending calls fail. */
  dispose(): void {
    this.worker.removeEventListener?.('message', this.listener)
    const withErrors = this.worker as unknown as {
      removeEventListener?: (type: 'error' | 'messageerror', listener: (event: Event) => void) => void
    }
    withErrors.removeEventListener?.('error', this.errorListener)
    withErrors.removeEventListener?.('messageerror', this.errorListener)
    this.failAll(new Error('embedder disposed'))
  }

  private send(msg: PageToWorker, transfer: Transferable[] = []): void {
    this.worker.postMessage(msg, transfer)
  }

  private onMessage(msg: WorkerToPage): void {
    if (msg.type === 'readFile') {
      this.readFile(msg.url).then(
        (data) => this.send({ type: 'fileData', requestId: msg.requestId, ok: true, data }, [data]),
        (e) => this.send({ type: 'fileData', requestId: msg.requestId, ok: false, error: String(e) }),
      )
      return
    }
    const call = this.calls.get(msg.id)
    if (!call) return
    this.calls.delete(msg.id)
    if (msg.type === 'error') call.reject(new Error(msg.message))
    else if (msg.type === 'vectors') call.resolve(msg.vectors)
    else call.resolve()
  }
}

/** Reads a file with XHR. On file:// a successful read reports status 0. */
export function xhrReadFile(url: string): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest()
    x.open('GET', url)
    x.responseType = 'arraybuffer'
    x.onload = () => {
      const buf = x.response as ArrayBuffer | null
      if (buf && (x.status === 200 || (x.status === 0 && buf.byteLength > 0))) resolve(buf)
      else reject(new Error(`could not read ${url} (status ${x.status})`))
    }
    x.onerror = () => reject(new Error(`could not read ${url}`))
    x.send()
  })
}

/**
 * Starts a worker from a script URL. On Android a worker can't start from a file:// URL, so the script is read by
 * the page and started from a Blob. Pass `preferBlob: false` to try the URL first (desktop, http).
 */
export async function createEmbeddingWorker(
  scriptUrl: string,
  options: { preferBlob?: boolean; readFile?: ReadFile } = {},
): Promise<Worker> {
  if (options.preferBlob === false) {
    try {
      return new Worker(scriptUrl)
    } catch {
      // fall through to the Blob route
    }
  }
  const source = await (options.readFile || xhrReadFile)(scriptUrl)
  const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript;charset=utf-8' }))
  return new Worker(url)
}
