import { SemanticIndex } from './SemanticIndex'
import { IndexStore } from '../Storage/IndexStore'
import { decryptIndex, encryptIndex } from '../Storage/Encryption'

/**
 * Ties the index to encrypted storage and runs background indexing in short slices, saving as it goes, so an
 * index survives the WebView being paused or killed and picks up where it stopped.
 *
 * Typical use in the app:
 *   const service = new SemanticSearchService(index, new IndexedDbIndexStore(), await importIndexKey(rawKey))
 *   await service.open()
 *   items.streamItems(Note, ({ changed, inserted, removed }) => { ...index.upsert / index.remove...; service.schedule() })
 */

export interface IndexingOptions {
  /** Longest stretch of embedding work before yielding. Default 1000 ms. */
  sliceMs?: number
  /** Pause between slices, so the worker queue lets queries through. Default 50 ms. */
  pauseMs?: number
  /** Save at most this often while indexing. Default 15 s. Always saves when the queue empties or on stop. */
  saveEveryMs?: number
  onProgress?: (status: ReturnType<SemanticIndex['status']>) => void
  /** A note could not be embedded (see IndexStepOptions.onNoteError) */
  onNoteError?: (uuid: string, error: unknown, willRetry: boolean) => void
}

export class SemanticSearchService {
  private running?: Promise<void>
  private stopRequested = { aborted: false }
  private lastSave = 0
  private dirty = false

  constructor(
    readonly index: SemanticIndex,
    private readonly store: IndexStore,
    private readonly key: CryptoKey,
    private readonly options: IndexingOptions = {},
  ) {}

  /**
   * Loads the stored index. A stored index that can't be read (wrong key, damaged, old format) is deleted and the
   * index starts empty. Returns what happened.
   */
  async open(): Promise<'loaded' | 'empty' | 'discarded' | 'model-changed'> {
    const data = await this.store.load()
    if (!data) return 'empty'
    try {
      const { vectorsKept } = this.index.load(await decryptIndex(this.key, data))
      return vectorsKept ? 'loaded' : 'model-changed'
    } catch {
      this.index.clear()
      await this.store.clear()
      return 'discarded'
    }
  }

  async save(): Promise<void> {
    this.dirty = false
    this.lastSave = Date.now()
    await this.store.save(await encryptIndex(this.key, this.index.serialize()))
  }

  /** Marks the index as changed outside indexing (upserts, removals), so the next save writes it */
  markDirty(): void {
    this.dirty = true
  }

  /** Starts background indexing if there is work and it is not already running. Resolves when the queue is done. */
  schedule(): Promise<void> {
    if (!this.running) {
      this.stopRequested = { aborted: false }
      this.running = this.loop().finally(() => (this.running = undefined))
    }
    return this.running
  }

  /** Stops background indexing after the current chunk and saves */
  async stop(): Promise<void> {
    this.stopRequested.aborted = true
    await this.running
  }

  get isIndexing(): boolean {
    return !!this.running
  }

  /** Deletes the stored index and empties the one in memory (sign-out, cleared workspace) */
  async destroy(): Promise<void> {
    await this.stop()
    this.index.clear()
    await this.store.clear()
  }

  private async loop(): Promise<void> {
    const sliceMs = this.options.sliceMs ?? 1000
    const pauseMs = this.options.pauseMs ?? 50
    const saveEveryMs = this.options.saveEveryMs ?? 15000
    const signal = this.stopRequested
    while (this.index.hasPending && !signal.aborted) {
      const { indexed } = await this.index.indexPending({
        deadline: Date.now() + sliceMs,
        signal,
        onNoteError: this.options.onNoteError,
      })
      if (indexed > 0) this.dirty = true
      this.options.onProgress?.(this.index.status())
      if (this.dirty && Date.now() - this.lastSave >= saveEveryMs) await this.save()
      if (this.index.hasPending && !signal.aborted) await new Promise((r) => setTimeout(r, pauseMs))
    }
    if (this.dirty) await this.save()
  }
}
