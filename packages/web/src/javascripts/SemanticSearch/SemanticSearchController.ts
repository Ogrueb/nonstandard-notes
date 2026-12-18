import {
  ApplicationEvent,
  ContentType,
  InternalEventBusInterface,
  InternalEventHandlerInterface,
  InternalEventInterface,
  ItemManagerInterface,
  SNNote,
  StorageServiceInterface,
  StorageValueModes,
} from '@standardnotes/snjs'
import {
  Embedder,
  generateIndexKey,
  importIndexKey,
  IndexableNote,
  IndexedDbIndexStore,
  IndexStore,
  SearchResult,
  SemanticIndex,
  SemanticSearchService,
} from '@standardnotes/semantic-search'
import { action, computed, makeObservable, observable, runInAction } from 'mobx'
import { AbstractViewController } from '@/Controllers/Abstract/AbstractViewController'
import { LazyWorkerEmbedder } from './LazyWorkerEmbedder'
import { loadSemanticAssets, SemanticAssets } from './SemanticAssets'

const EnabledStorageKey = 'nsn_semantic_search_enabled'
const OrderByListStorageKey = 'nsn_semantic_search_list_order'
const IndexKeyStorageKey = 'nsn_semantic_search_index_key'
const DatabasePrefix = 'nsn-semantic-search-'

/** Results taken from the index for one query, before the plain text matches are appended */
const ResultLimit = 30

/**
 * The note open in the editor is not indexed while it is open: the editor saves about every 0.7 s while typing, and
 * indexing each save would re-tokenise the whole note (tens of ms for a 100 KB note on a phone, on the main thread)
 * and restart its embedding again and again. Its last version is indexed when it is closed (on a phone, when the
 * editor pane is left) or another note is opened. Changes to other notes (sync, for example) are indexed at most
 * this long after they arrive, or sooner when a search runs or the app goes to the background.
 */
const EditDelayMs = 30_000

export type SemanticSearchPhase = 'off' | 'starting' | 'indexing' | 'paused' | 'ready' | 'error'

export interface SemanticSearchDependencies {
  items: ItemManagerInterface
  storage: StorageServiceInterface
  /** The workspace's persistent identifier: each workspace has its own index database */
  identifier: string
  isLaunched: () => boolean
  isDatabaseLoaded: () => boolean
  /** For tests: where the semantic/ files are. Default: next to app.js. */
  loadAssets?: () => Promise<SemanticAssets | undefined>
  /** For tests: the embedder. Default: the model in a worker, started on demand. */
  createEmbedder?: (assets: SemanticAssets) => StoppableEmbedder
  /** For tests: the index storage. Default: IndexedDB, one database per workspace. */
  createStore?: (databaseName: string) => DestroyableIndexStore
  /** The note shown in the editor, if any */
  openNoteUuid?: () => string | undefined
  /** Calls back when the note shown in the editor changes or closes. Returns a function that stops it. */
  observeOpenNote?: (callback: () => void) => () => void
  /** For tests: the edit delay in ms */
  editDelayMs?: number
}

export type StoppableEmbedder = Embedder & { stop(): void }
export type DestroyableIndexStore = IndexStore & { destroy(): Promise<void> }

/**
 * Offline semantic search for the notes list (Nonstandard Notes).
 *
 * Keeps an index of the workspace's notes in step with the item stream (save, delete, sync, import all arrive
 * there), embeds changed notes in the background in short slices, and stores the index encrypted (AES-256-GCM) in
 * this workspace's own IndexedDB database. The key is kept in the app's encrypted storage, so the index can't be
 * read without unlocking the app, and signing out (which clears that storage) makes any leftover copy unreadable.
 *
 * Protected notes are never indexed: the index would show what they are about without the protection prompt.
 * Indexing stops while the app is in the background and resumes from the last save after the app is paused or
 * killed: notes whose content hash is unchanged are not embedded again.
 */
export class SemanticSearchController extends AbstractViewController implements InternalEventHandlerInterface {
  /** Whether this build has the model files */
  available = false
  /** The user's choice, kept per workspace on this device */
  enabled = false
  phase: SemanticSearchPhase = 'off'
  notes = 0
  embedded = 0
  /** Notes whose embedding failed: found by their words only */
  failed = 0
  /** Show the found notes in the list's own order (for example by date) instead of best match first */
  keepListOrder = false
  error: string | undefined = undefined

  private assets?: Promise<SemanticAssets | undefined>
  private embedder?: StoppableEmbedder
  private index?: SemanticIndex
  private service?: SemanticSearchService
  private store?: DestroyableIndexStore
  private starting?: Promise<void>
  private stopStream?: () => void
  private backgrounded = false
  private reconciled = false
  /** Changed since the last save by something other than indexing (which saves by itself) */
  private unsaved = false
  /** Changed notes waiting: the open note until it closes, others for EditDelayMs. Newest version of each. */
  private deferred = new Map<string, SNNote>()
  private deferTimer?: ReturnType<typeof setTimeout>
  private stopEditorObserver?: () => void

  constructor(
    private deps: SemanticSearchDependencies,
    eventBus: InternalEventBusInterface,
  ) {
    super(eventBus)

    makeObservable(this, {
      available: observable,
      enabled: observable,
      phase: observable,
      notes: observable,
      embedded: observable,
      failed: observable,
      keepListOrder: observable,
      setKeepListOrder: action,
      error: observable,
      active: computed,
      setEnabled: action,
    })

    eventBus.addEventHandler(this, ApplicationEvent.Launched)
    eventBus.addEventHandler(this, ApplicationEvent.LocalDataLoaded)

    document.addEventListener('visibilitychange', this.onVisibilityChange)
    this.disposers.push(() => document.removeEventListener('visibilitychange', this.onVisibilityChange))

    if (deps.isLaunched()) {
      void this.onLaunched()
    }
  }

  /** Semantic ranking is on and can be used */
  get active(): boolean {
    return this.available && this.enabled && this.phase !== 'error'
  }

  async handleEvent(event: InternalEventInterface): Promise<void> {
    if (event.type === ApplicationEvent.Launched) {
      await this.onLaunched()
    } else if (event.type === ApplicationEvent.LocalDataLoaded) {
      this.reconcileWithAllNotes()
    }
  }

  setEnabled = (enabled: boolean): void => {
    this.enabled = enabled
    this.deps.storage.setValue(EnabledStorageKey, enabled, StorageValueModes.Default)
    if (enabled) {
      void this.start()
    } else {
      void this.shutdown()
    }
  }

  setKeepListOrder = (value: boolean): void => {
    this.keepListOrder = value
    this.deps.storage.setValue(OrderByListStorageKey, value, StorageValueModes.Default)
  }

  toggle = (): void => {
    this.setEnabled(!this.enabled)
  }

  /**
   * Ranks the notes for a query: hybrid (keyword and meaning) results among the allowed notes, best first.
   * Returns an empty list while the index is not open.
   */
  async search(query: string, allow: (uuid: string) => boolean): Promise<SearchResult[]> {
    if (!this.active) {
      return []
    }
    await this.starting
    if (!this.index) {
      return []
    }
    this.flushDeferred()
    return this.index.search(query, { mode: 'hybrid', limit: ResultLimit, allow })
  }

  /** The app went to the background (mobile): stop indexing and save */
  pause = async (): Promise<void> => {
    this.backgrounded = true
    this.flushDeferred()
    const service = this.service
    if (service?.isIndexing) {
      this.unsaved = false
      await service.stop()
      this.updateStatus()
    } else if (service && this.unsaved) {
      this.unsaved = false
      await service.save().catch(console.error)
    }
    this.embedder?.stop()
  }

  /** The app came back to the foreground */
  resume = (): void => {
    this.backgrounded = false
    this.kick()
  }

  /**
   * Sign-out: stops indexing and deletes this workspace's index database. Also safe to call when semantic search
   * was never turned on.
   */
  async destroyIndex(): Promise<void> {
    const store = this.store || this.createStore()
    this.store = undefined
    await this.shutdown().catch(console.error)
    // The same store object, so its open connection is closed first (an open one would block the delete)
    await store.destroy().catch(console.error)
  }

  override deinit(): void {
    this.clearDeferred()
    this.stopEditorObserver?.()
    this.stopStream?.()
    this.embedder?.stop()
    void this.service?.stop()
    ;(this.index as unknown) = undefined
    ;(this.service as unknown) = undefined
    super.deinit()
  }

  private createStore(): DestroyableIndexStore {
    const name = DatabasePrefix + this.deps.identifier
    return this.deps.createStore ? this.deps.createStore(name) : new IndexedDbIndexStore(name)
  }

  private loadAssets(): Promise<SemanticAssets | undefined> {
    if (!this.assets) {
      this.assets = this.deps.loadAssets ? this.deps.loadAssets() : loadSemanticAssets()
    }
    return this.assets
  }

  private onVisibilityChange = (): void => {
    if (document.visibilityState === 'hidden') {
      void this.pause()
    } else {
      this.resume()
    }
  }

  private async onLaunched(): Promise<void> {
    const assets = await this.loadAssets()
    const enabled = this.deps.storage.getValue<boolean>(EnabledStorageKey, StorageValueModes.Default, false) === true
    const keepListOrder =
      this.deps.storage.getValue<boolean>(OrderByListStorageKey, StorageValueModes.Default, false) === true
    runInAction(() => {
      this.available = !!assets
      this.enabled = enabled
      this.keepListOrder = keepListOrder
    })
    if (assets && enabled) {
      await this.start()
    }
  }

  private start(): Promise<void> {
    if (!this.starting) {
      this.starting = this.open().catch((error) => {
        console.error('Semantic search could not start', error)
        this.starting = undefined
        runInAction(() => {
          this.phase = 'error'
          this.error = String(error?.message || error)
        })
      })
    }
    return this.starting
  }

  private async open(): Promise<void> {
    runInAction(() => {
      this.phase = 'starting'
      this.error = undefined
    })
    const assets = await this.loadAssets()
    if (!assets) {
      throw new Error('This build has no semantic search files')
    }
    this.embedder = this.deps.createEmbedder ? this.deps.createEmbedder(assets) : new LazyWorkerEmbedder(assets)
    this.index = new SemanticIndex(this.embedder)
    this.store = this.store || this.createStore()
    this.service = new SemanticSearchService(this.index, this.store, await this.key(), {
      onProgress: () => this.updateStatus(),
      onNoteError: (uuid, error, willRetry) => {
        const note = this.deps.items.findItem<SNNote>(uuid)
        console.error(
          `Semantic search: could not embed note ${uuid} (${note ? note.text.length : '?'} characters), ` +
            `${willRetry ? 'retrying with a fresh worker' : 'skipped: it is found by its words only'}: ${String(
              (error as Error)?.message || error,
            )}`,
        )
      },
    })
    await this.service.open()

    this.stopStream = this.deps.items.streamItems<SNNote>(ContentType.TYPES.Note, ({ changed, inserted, removed }) => {
      const index = this.index
      if (!index) {
        return
      }
      let applied = false
      for (const note of inserted) {
        this.deferred.delete(note.uuid)
        applied = this.apply(note) || applied
      }
      for (const note of changed) {
        if (note.protected) {
          // Leaves the index at once
          this.deferred.delete(note.uuid)
          applied = this.apply(note) || applied
        } else {
          this.defer(note)
        }
      }
      for (const item of removed) {
        this.deferred.delete(item.uuid)
        index.remove(item.uuid)
        applied = true
      }
      if (!applied) {
        return
      }
      this.service?.markDirty()
      this.unsaved = true
      this.updateStatus()
      this.kick()
    })

    this.stopEditorObserver = this.deps.observeOpenNote?.(() => this.flushDeferred())

    this.reconciled = false
    if (this.deps.isDatabaseLoaded()) {
      this.reconcileWithAllNotes()
    }
    this.updateStatus()
    this.kick()
  }

  private defer(note: SNNote): void {
    this.deferred.set(note.uuid, note)
    if (note.uuid !== this.deps.openNoteUuid?.() && !this.deferTimer) {
      this.deferTimer = setTimeout(() => this.flushDeferred(), this.deps.editDelayMs ?? EditDelayMs)
    }
  }

  /** Indexes the waiting changes now, except those to the note that is still open */
  flushDeferred = (): void => {
    if (this.deferTimer) {
      clearTimeout(this.deferTimer)
      this.deferTimer = undefined
    }
    if (!this.index || this.deferred.size === 0) {
      return
    }
    const open = this.deps.openNoteUuid?.()
    const notes = [...this.deferred.values()].filter((note) => note.uuid !== open)
    for (const note of notes) {
      this.deferred.delete(note.uuid)
    }
    let changed = false
    for (const note of notes) {
      changed = this.apply(note) || changed
    }
    if (changed) {
      this.service?.markDirty()
      this.unsaved = true
    }
    this.updateStatus()
    this.kick()
  }

  private clearDeferred(): void {
    if (this.deferTimer) {
      clearTimeout(this.deferTimer)
      this.deferTimer = undefined
    }
    this.deferred.clear()
  }

  /** Adds or updates one note, or removes it if it is protected. Returns whether the index changed. */
  private apply(note: SNNote): boolean {
    if (!this.index) {
      return false
    }
    if (note.protected) {
      this.index.remove(note.uuid)
      return true
    }
    return this.index.upsert(toIndexable(note))
  }

  /**
   * Drops notes deleted while semantic search was off, and queues notes whose stored vectors are out of date.
   * Only once all local data has loaded: earlier, notes not yet loaded would be dropped and embedded again.
   */
  private reconcileWithAllNotes(): void {
    if (!this.index || this.reconciled) {
      return
    }
    this.reconciled = true
    const notes = this.deps.items.getItems<SNNote>(ContentType.TYPES.Note).filter((n) => !n.protected)
    const { removed } = this.index.reconcile(notes.map(toIndexable))
    if (removed > 0) {
      this.service?.markDirty()
      this.unsaved = true
    }
    this.updateStatus()
    this.kick()
  }

  /** Starts background indexing if there is work, unless the app is in the background */
  private kick(): void {
    const service = this.service
    if (!service || !this.enabled || this.backgrounded || service.isIndexing) {
      return
    }
    if (!this.index?.hasPending) {
      this.updateStatus()
      return
    }
    this.updateStatus()
    this.unsaved = false
    service.schedule().then(
      () => this.updateStatus(),
      (error) => {
        console.error('Semantic indexing failed', error)
        runInAction(() => {
          this.phase = 'error'
          this.error = String(error?.message || error)
        })
      },
    )
  }

  private updateStatus(): void {
    const index = this.index
    if (!index) {
      return
    }
    const status = index.status()
    runInAction(() => {
      if (this.phase === 'error') {
        return
      }
      this.notes = status.notes
      this.embedded = status.embedded
      this.failed = status.failed
      const previous = this.phase
      if (!this.enabled) {
        this.phase = 'off'
      } else if (status.pending > 0) {
        this.phase = this.backgrounded ? 'paused' : 'indexing'
      } else {
        this.phase = 'ready'
      }
      if (this.phase !== previous && (this.phase === 'indexing' || this.phase === 'ready')) {
        // eslint-disable-next-line no-console
        console.log(
          `Semantic search: ${this.phase}, ${status.embedded} of ${status.notes} notes embedded, ` +
            `${status.pending} queued, ${status.failed} failed, ${status.chunks} chunks`,
        )
      }
    })
  }

  private async key(): Promise<CryptoKey> {
    const stored = this.deps.storage.getValue<string>(IndexKeyStorageKey, StorageValueModes.Default)
    if (stored) {
      try {
        return await importIndexKey(fromBase64(stored))
      } catch (error) {
        console.error('Semantic search: stored index key is unusable, making a new one', error)
      }
    }
    const raw = generateIndexKey()
    this.deps.storage.setValue(IndexKeyStorageKey, toBase64(raw), StorageValueModes.Default)
    return importIndexKey(raw)
  }

  /** Turns semantic search off: stops indexing, saves, and lets the model go. The stored index is kept. */
  private async shutdown(): Promise<void> {
    await this.starting
    this.starting = undefined
    // Notes left waiting are picked up by the reconcile when it starts again
    this.clearDeferred()
    this.stopEditorObserver?.()
    this.stopEditorObserver = undefined
    this.stopStream?.()
    this.stopStream = undefined
    if (this.service && this.unsaved && !this.service.isIndexing) {
      await this.service.save().catch(console.error)
    }
    this.unsaved = false
    await this.service?.stop()
    this.embedder?.stop()
    this.service = undefined
    this.index = undefined
    this.embedder = undefined
    runInAction(() => {
      this.phase = 'off'
      this.error = undefined
    })
  }
}

function toIndexable(note: SNNote): IndexableNote {
  return { uuid: note.uuid, title: note.title, text: note.text, noteType: note.noteType }
}

function toBase64(bytes: Uint8Array): string {
  let s = ''
  bytes.forEach((b) => (s += String.fromCharCode(b)))
  return btoa(s)
}

function fromBase64(text: string): Uint8Array {
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0))
}
