import { Embedder, ModelProfile, modelIdOf, withPrefix } from './Embedder'

/**
 * Embedder over Transformers.js (tested with @huggingface/transformers 4.3.2), set up to load only local files.
 *
 * The library is passed in rather than imported, so this package has no dependency on it and the app decides how
 * to bundle it (in the app: a worker bundle with onnxruntime-web/webgpu aliased to onnxruntime-web/wasm).
 */

/** The part of the Transformers.js module this file uses */
export interface TransformersModule {
  env: TransformersEnv
  pipeline: (task: 'feature-extraction', model: string, options?: Record<string, unknown>) => Promise<FeatureExtractor>
}

export interface TransformersEnv {
  allowRemoteModels: boolean
  allowLocalModels: boolean
  localModelPath: string
  useBrowserCache?: boolean
  useWasmCache?: boolean
  useFSCache?: boolean
  fetch?: (url: string | URL, init?: unknown) => Promise<Response>
  backends: { onnx: { wasm?: Record<string, unknown> } & Record<string, unknown> }
}

export type FeatureExtractor = (
  texts: string | string[],
  options: { pooling: 'mean' | 'cls'; normalize: boolean },
) => Promise<{ data: Float32Array | number[]; dims: number[] }>

export interface TransformersEmbedderOptions {
  profile: ModelProfile
  /**
   * Folder holding one sub-folder per model (config.json, tokenizer.json, tokenizer_config.json, onnx/*.onnx).
   * In 4.3.2 this must be a relative path, a file:// URL or a file system path: an absolute http(s) URL is
   * silently treated as missing.
   */
  localModelPath: string
  /** Browser only: where ONNX Runtime's plain wasm build is (ort-wasm-simd-threaded.wasm) */
  wasmUrl?: string
  /** Browser only: the wasm file's bytes, so the runtime never reads the file itself (needed on Android) */
  wasmBinary?: ArrayBuffer
  /** Replaces the fetch the library uses to read model files (on Android: ask the page to read them) */
  fetch?: (url: string) => Promise<Response>
  /** 'wasm' in the browser. Leave unset in Node (native runtime). */
  device?: string
  /** ONNX Runtime threads. On file:// pages there is no SharedArrayBuffer, so only 1 works. */
  numThreads?: number
}

export class TransformersEmbedder implements Embedder {
  readonly modelId: string
  readonly dimensions: number
  private extractor?: Promise<FeatureExtractor>

  constructor(
    private readonly transformers: TransformersModule,
    private readonly options: TransformersEmbedderOptions,
  ) {
    this.modelId = modelIdOf(options.profile)
    this.dimensions = options.profile.dimensions
  }

  /** Loads the model. Called by the first embed() if not called before. */
  load(): Promise<FeatureExtractor> {
    if (!this.extractor) {
      this.extractor = this.createExtractor()
      this.extractor.catch(() => (this.extractor = undefined))
    }
    return this.extractor
  }

  private async createExtractor(): Promise<FeatureExtractor> {
    const { env } = this.transformers
    const o = this.options
    env.allowRemoteModels = false
    env.allowLocalModels = true
    env.localModelPath = o.localModelPath
    env.useBrowserCache = false
    if ('useWasmCache' in env) env.useWasmCache = false
    if (o.fetch) env.fetch = o.fetch as TransformersEnv['fetch']
    const wasm = env.backends.onnx.wasm
    if (wasm) {
      // Object form: only the .wasm is loaded and the JS glue bundled with the worker is used. A string prefix
      // makes ONNX Runtime import a separate .mjs, which a file:// page can't do.
      if (o.wasmUrl) wasm.wasmPaths = { wasm: o.wasmUrl }
      if (o.wasmBinary) wasm.wasmBinary = o.wasmBinary
      wasm.numThreads = o.numThreads ?? 1
      wasm.proxy = false
    }
    const pipelineOptions: Record<string, unknown> = { dtype: o.profile.dtype || 'q8' }
    if (o.device) pipelineOptions.device = o.device
    return this.transformers.pipeline('feature-extraction', o.profile.name, pipelineOptions)
  }

  async embed(texts: string[], kind: 'query' | 'passage'): Promise<Float32Array[]> {
    const extractor = await this.load()
    const out: Float32Array[] = []
    // One text at a time: batching gave no speed-up on the phone, and padding wastes work on mixed lengths
    for (const text of withPrefix(this.options.profile, texts, kind)) {
      const t = await extractor(text, { pooling: this.options.profile.pooling || 'mean', normalize: true })
      const data = t.data instanceof Float32Array ? t.data : Float32Array.from(t.data)
      if (data.length !== this.dimensions) {
        throw new Error(`model returned ${data.length} values, expected ${this.dimensions}`)
      }
      out.push(new Float32Array(data))
    }
    return out
  }
}
