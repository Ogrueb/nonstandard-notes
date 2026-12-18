import { createEmbeddingWorker, Embedder, modelIdOf, WorkerEmbedder } from '@standardnotes/semantic-search'
import { SemanticAssets } from './SemanticAssets'

/**
 * An Embedder that starts the model worker on first use and stops it after a quiet spell, so the model's memory
 * (about 90 MB of wasm heap on the test phone) is only held while indexing or searching. Starting again takes
 * about half a second.
 */
export class LazyWorkerEmbedder implements Embedder {
  readonly modelId: string
  readonly dimensions: number
  private current?: Promise<{ worker: Worker; embedder: WorkerEmbedder }>
  private idleTimer?: ReturnType<typeof setTimeout>
  private busy = 0

  constructor(
    private readonly assets: SemanticAssets,
    private readonly idleMs = 60_000,
  ) {
    this.modelId = modelIdOf(assets.profile)
    this.dimensions = assets.profile.dimensions
  }

  get isLoaded(): boolean {
    return !!this.current
  }

  async embed(texts: string[], kind: 'query' | 'passage'): Promise<Float32Array[]> {
    this.busy++
    this.clearIdleTimer()
    try {
      const { embedder } = await this.start()
      return await embedder.embed(texts, kind)
    } catch (error) {
      // A worker that failed to load is thrown away, so the next call starts a fresh one
      this.stop()
      throw error
    } finally {
      this.busy--
      if (this.busy === 0 && this.current) {
        this.idleTimer = setTimeout(() => this.stop(), this.idleMs)
      }
    }
  }

  /** Terminates the worker now. The next embed() starts a new one. */
  stop(): void {
    this.clearIdleTimer()
    const current = this.current
    this.current = undefined
    void current?.then(
      ({ worker, embedder }) => {
        embedder.dispose()
        worker.terminate()
      },
      () => undefined,
    )
  }

  private start(): Promise<{ worker: Worker; embedder: WorkerEmbedder }> {
    if (!this.current) {
      this.current = (async () => {
        const worker = await createEmbeddingWorker(this.assets.workerUrl)
        const embedder = new WorkerEmbedder(worker, {
          profile: this.assets.profile,
          localModelPath: this.assets.localModelPath,
          wasmUrl: this.assets.wasmUrl,
        })
        try {
          await embedder.init()
        } catch (error) {
          embedder.dispose()
          worker.terminate()
          throw error
        }
        return { worker, embedder }
      })()
    }
    return this.current
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer)
      this.idleTimer = undefined
    }
  }
}
