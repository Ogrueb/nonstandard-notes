import { SemanticSearchService } from './SemanticSearchService'
import { SemanticIndex } from './SemanticIndex'
import { HashingEmbedder } from '../Embedder/HashingEmbedder'
import { MemoryIndexStore } from '../Storage/IndexStore'
import { generateIndexKey, importIndexKey } from '../Storage/Encryption'

const notes = Array.from({ length: 12 }, (_, i) => ({
  uuid: `n${i}`,
  title: `Note ${i}`,
  text: `Body of note ${i} about topic ${i % 3}.`,
}))

describe('SemanticSearchService', () => {
  it('indexes in the background, saves encrypted, and reopens', async () => {
    const store = new MemoryIndexStore()
    const key = await importIndexKey(generateIndexKey())
    const progress: number[] = []
    const service = new SemanticSearchService(new SemanticIndex(new HashingEmbedder()), store, key, {
      sliceMs: 0,
      pauseMs: 0,
      saveEveryMs: 0,
      onProgress: (s) => progress.push(s.embedded),
    })
    expect(await service.open()).toBe('empty')
    service.index.reconcile(notes)
    const run = service.schedule()
    expect(service.isIndexing).toBe(true)
    expect(service.schedule()).toBe(run)
    await run
    expect(service.isIndexing).toBe(false)
    expect(progress[progress.length - 1]).toBe(12)
    expect(progress.length).toBeGreaterThan(1)
    expect(Buffer.from(store.data as Uint8Array).includes(Buffer.from('Note'))).toBe(false)

    const again = new SemanticSearchService(new SemanticIndex(new HashingEmbedder()), store, key)
    expect(await again.open()).toBe('loaded')
    expect(again.index.status()).toMatchObject({ notes: 12, embedded: 12 })

    const otherModel = new SemanticSearchService(new SemanticIndex(new HashingEmbedder(32)), store, key)
    expect(await otherModel.open()).toBe('model-changed')
  })

  it('discards an index it cannot decrypt', async () => {
    const store = new MemoryIndexStore()
    const a = new SemanticSearchService(
      new SemanticIndex(new HashingEmbedder()),
      store,
      await importIndexKey(generateIndexKey()),
    )
    a.index.reconcile(notes)
    a.markDirty()
    await a.save()
    const b = new SemanticSearchService(
      new SemanticIndex(new HashingEmbedder()),
      store,
      await importIndexKey(generateIndexKey()),
    )
    expect(await b.open()).toBe('discarded')
    expect(store.data).toBeUndefined()
  })

  it('stops and resumes, and destroy wipes everything', async () => {
    const store = new MemoryIndexStore()
    const key = await importIndexKey(generateIndexKey())
    const service = new SemanticSearchService(new SemanticIndex(new HashingEmbedder()), store, key, {
      sliceMs: 0,
      pauseMs: 5,
    })
    service.index.reconcile(notes)
    service.schedule()
    await service.stop()
    const after = service.index.status()
    expect(after.embedded).toBeLessThan(12)
    expect(store.data).toBeDefined()

    const resumed = new SemanticSearchService(new SemanticIndex(new HashingEmbedder()), store, key, {
      sliceMs: 0,
      pauseMs: 0,
    })
    await resumed.open()
    expect(resumed.index.status().embedded).toBe(after.embedded)
    resumed.index.reconcile(notes)
    await resumed.schedule()
    expect(resumed.index.status()).toMatchObject({ embedded: 12, pending: 0 })

    await resumed.destroy()
    expect(store.data).toBeUndefined()
    expect(resumed.index.status().notes).toBe(0)
  })
})
