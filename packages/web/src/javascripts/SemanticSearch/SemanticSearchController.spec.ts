/**
 * @jest-environment jsdom
 */
import { webcrypto } from 'crypto'
import { TextDecoder, TextEncoder } from 'util'
import {
  ApplicationEvent,
  InternalEventBus,
  InternalEventPublishStrategy,
  SNNote,
  StorageServiceInterface,
} from '@standardnotes/snjs'
import { HashingEmbedder, MemoryIndexStore, MODEL_PROFILES } from '@standardnotes/semantic-search'
import { SemanticSearchController, SemanticSearchDependencies } from './SemanticSearchController'

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true })
Object.assign(globalThis, { TextEncoder, TextDecoder })

type FakeNote = { uuid: string; title: string; text: string; noteType?: string; protected?: boolean }
type Stream = (data: { changed: FakeNote[]; inserted: FakeNote[]; removed: { uuid: string }[] }) => void

class FakeItems {
  notes = new Map<string, FakeNote>()
  streams: Stream[] = []
  streamItems(_type: string, stream: Stream) {
    this.streams.push(stream)
    stream({ inserted: [...this.notes.values()], changed: [], removed: [] })
    return () => (this.streams = this.streams.filter((s) => s !== stream))
  }
  getItems() {
    return [...this.notes.values()]
  }
  findItem(uuid: string) {
    return this.notes.get(uuid)
  }
  save(note: FakeNote) {
    const existed = this.notes.has(note.uuid)
    this.notes.set(note.uuid, note)
    this.streams.forEach((s) => s({ inserted: existed ? [] : [note], changed: existed ? [note] : [], removed: [] }))
  }
  delete(uuid: string) {
    this.notes.delete(uuid)
    this.streams.forEach((s) => s({ inserted: [], changed: [], removed: [{ uuid }] }))
  }
}

class FakeStorage {
  values = new Map<string, unknown>()
  getValue(key: string, _mode?: unknown, defaultValue?: unknown) {
    return this.values.has(key) ? this.values.get(key) : defaultValue
  }
  setValue(key: string, value: unknown) {
    this.values.set(key, value)
  }
}

class TestStore extends MemoryIndexStore {
  destroyed = false
  async destroy() {
    this.destroyed = true
    this.data = undefined
  }
}

const assets = {
  baseUrl: 'semantic/',
  workerUrl: 'semantic/embedding.worker.js',
  wasmUrl: 'semantic/ort/ort-wasm-simd-threaded.wasm',
  localModelPath: 'semantic/models/',
  profile: MODEL_PROFILES.miniLmL6V2,
}

function setup(shared?: { items: FakeItems; storage: FakeStorage; store: TestStore }) {
  const items = shared?.items || new FakeItems()
  const storage = shared?.storage || new FakeStorage()
  const store = shared?.store || new TestStore()
  const embedder = Object.assign(new HashingEmbedder(384), { stop: jest.fn(), modelId: 'all-MiniLM-L6-v2/q8/mean' })
  const bus = new InternalEventBus()
  const editorObservers: Array<() => void> = []
  const openNote: { uuid?: string } = {}
  const deps: SemanticSearchDependencies = {
    items: items as unknown as SemanticSearchDependencies['items'],
    storage: storage as unknown as StorageServiceInterface,
    identifier: 'workspace-1',
    isLaunched: () => false,
    isDatabaseLoaded: () => true,
    loadAssets: async () => assets,
    createEmbedder: () => embedder,
    createStore: () => store,
    editDelayMs: 20,
    openNoteUuid: () => openNote.uuid,
    observeOpenNote: (callback) => {
      editorObservers.push(callback)
      return () => undefined
    },
  }
  const controller = new SemanticSearchController(deps, bus)
  const launch = () => bus.publishSync({ type: ApplicationEvent.Launched, payload: undefined }, InternalEventPublishStrategy.SEQUENCE)
  const openEditor = (uuid?: string) => {
    openNote.uuid = uuid
    editorObservers.forEach((c) => c())
  }
  return { controller, items, storage, store, embedder, launch, openEditor }
}

async function settle(controller: SemanticSearchController) {
  for (let i = 0; i < 200 && controller.phase !== 'ready' && controller.phase !== 'error'; i++) {
    await new Promise((r) => setTimeout(r, 5))
  }
}

const bees: FakeNote = { uuid: 'bees', title: 'Hive inspection', text: 'Queen seen in hive two, added a honey super.' }
const bread: FakeNote = { uuid: 'bread', title: 'Banana bread', text: 'Three ripe bananas and walnuts.' }
const secret: FakeNote = { uuid: 'secret', title: 'Bank', text: 'Hive of passwords', protected: true }

describe('SemanticSearchController', () => {
  it('stays off until turned on, then indexes every note except protected ones', async () => {
    const t = setup()
    ;[bees, bread, secret].forEach((n) => t.items.notes.set(n.uuid, n))
    await t.launch()
    expect(t.controller.available).toBe(true)
    expect(t.controller.enabled).toBe(false)
    expect(t.controller.active).toBe(false)

    t.controller.setEnabled(true)
    await settle(t.controller)
    expect(t.controller.error).toBeUndefined()
    expect(t.controller.phase).toBe('ready')
    expect(t.controller.notes).toBe(2)
    expect(t.controller.embedded).toBe(2)
    const results = await t.controller.search('hive', () => true)
    expect(results.map((r) => r.uuid)).toEqual(expect.arrayContaining(['bees']))
    expect(results.find((r) => r.uuid === 'secret')).toBeUndefined()
    for (let i = 0; i < 100 && !t.store.data; i++) {
      await new Promise((r) => setTimeout(r, 5))
    }
    expect(t.store.data).toBeDefined()
  })

  it('follows saves, protection and deletes from the item stream', async () => {
    const t = setup()
    ;[bees, bread].forEach((n) => t.items.notes.set(n.uuid, n))
    await t.launch()
    t.controller.setEnabled(true)
    await settle(t.controller)
    const before = t.embedder.calls

    t.items.save({ ...bread, text: 'Sourdough starter fed twice a day.' })
    await new Promise((r) => setTimeout(r, 40))
    await settle(t.controller)
    expect(t.embedder.calls - before).toBe(1)
    expect((await t.controller.search('sourdough', () => true))[0].uuid).toBe('bread')

    t.items.save({ ...bees, protected: true })
    t.items.delete('bread')
    await settle(t.controller)
    expect(t.controller.notes).toBe(0)
  })

  it('does not index the open note until it is closed, and indexes other changes after the delay', async () => {
    const t = setup()
    ;[bees, bread].forEach((n) => t.items.notes.set(n.uuid, n))
    await t.launch()
    t.controller.setEnabled(true)
    await settle(t.controller)
    const before = t.embedder.calls

    // Typing in the open note: many saves, nothing indexed, even after the delay and a search
    t.openEditor('bread')
    for (const text of ['S', 'So', 'Sou', 'Sourdough starter fed']) {
      t.items.save({ ...bread, text })
    }
    await new Promise((r) => setTimeout(r, 60))
    await t.controller.search('banana', () => true)
    await settle(t.controller)
    expect(t.embedder.calls - before).toBe(1) // the query only

    // A change to another note (sync) is indexed after the delay
    t.items.save({ ...bees, text: 'Swarm caught in the plum tree.' })
    await new Promise((r) => setTimeout(r, 60))
    await settle(t.controller)
    expect(t.embedder.calls - before).toBe(2)

    // Closing the note indexes its last version, once
    t.openEditor(undefined)
    await settle(t.controller)
    expect(t.embedder.calls - before).toBe(3)
    expect((await t.controller.search('sourdough', () => true))[0].uuid).toBe('bread')
  })

  it('takes a note out of the index at once when it is protected', async () => {
    const t = setup()
    t.items.notes.set(bees.uuid, bees)
    await t.launch()
    t.controller.setEnabled(true)
    await settle(t.controller)
    t.openEditor('bees')
    t.items.save({ ...bees, protected: true })
    expect(t.controller.notes).toBe(0)
  })

  it('resumes from the stored index after a restart without embedding unchanged notes again', async () => {
    const first = setup()
    ;[bees, bread].forEach((n) => first.items.notes.set(n.uuid, n))
    await first.launch()
    first.controller.setEnabled(true)
    await settle(first.controller)
    await first.controller.pause()
    first.controller.deinit()

    const second = setup({ items: first.items, storage: first.storage, store: first.store })
    await second.launch()
    expect(second.controller.enabled).toBe(true)
    await settle(second.controller)
    expect(second.controller.embedded).toBe(2)
    expect(second.embedder.calls).toBe(0)
  })

  it('a stored index that the key cannot open is discarded and rebuilt', async () => {
    const first = setup()
    first.items.notes.set(bees.uuid, bees)
    await first.launch()
    first.controller.setEnabled(true)
    await settle(first.controller)
    first.controller.deinit()

    // Sign-out clears the app's storage, and with it the index key
    first.storage.values.delete('nsn_semantic_search_index_key')
    const second = setup({ items: first.items, storage: first.storage, store: first.store })
    await second.launch()
    await settle(second.controller)
    expect(second.embedder.calls).toBe(1)
  })

  it('destroyIndex deletes the stored index', async () => {
    const t = setup()
    t.items.notes.set(bees.uuid, bees)
    await t.launch()
    t.controller.setEnabled(true)
    await settle(t.controller)
    await t.controller.destroyIndex()
    expect(t.store.destroyed).toBe(true)
    expect(t.store.data).toBeUndefined()
  })

  it('is unavailable in a build without the model files', async () => {
    const t = setup()
    const controller = new SemanticSearchController(
      { ...(t.controller as unknown as { deps: SemanticSearchDependencies }).deps, loadAssets: async () => undefined },
      new InternalEventBus(),
    )
    await (controller as unknown as { onLaunched(): Promise<void> }).onLaunched()
    expect(controller.available).toBe(false)
    expect(controller.active).toBe(false)
  })
})

export type { SNNote }
