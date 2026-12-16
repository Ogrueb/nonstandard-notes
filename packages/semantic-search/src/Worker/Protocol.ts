import { ModelProfile } from '../Embedder/Embedder'

/**
 * Messages between the page and the embedding worker.
 *
 * On Android the worker can't read file:///android_asset/ (fetch and XHR both fail in a worker, measured on the
 * phone), but the page can. So the page sends ONNX Runtime's wasm bytes with `init`, and the worker asks the page
 * for every model file with `readFile`.
 */

export interface WorkerInitConfig {
  profile: ModelProfile
  localModelPath: string
  wasmUrl?: string
  wasmBinary?: ArrayBuffer
  /** When true the worker reads model files through the page (readFile messages) instead of by itself */
  proxyFileReads: boolean
  numThreads?: number
}

export type PageToWorker =
  | { type: 'init'; id: number; config: WorkerInitConfig }
  | { type: 'embed'; id: number; texts: string[]; kind: 'query' | 'passage' }
  | { type: 'fileData'; requestId: number; ok: true; data: ArrayBuffer }
  | { type: 'fileData'; requestId: number; ok: false; error: string }

export type WorkerToPage =
  | { type: 'ready'; id: number }
  | { type: 'vectors'; id: number; vectors: Float32Array[] }
  | { type: 'error'; id: number; message: string }
  | { type: 'readFile'; requestId: number; url: string }

/** The subset of a Worker (page side) or worker global scope (worker side) the library uses */
export interface MessagePortLike {
  postMessage(message: unknown, transfer?: Transferable[]): void
  addEventListener(type: 'message', listener: (event: MessageEvent) => void): void
  removeEventListener?(type: 'message', listener: (event: MessageEvent) => void): void
}
