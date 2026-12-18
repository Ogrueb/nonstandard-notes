import { SemanticIndex, asksAboutPresent, contentHash } from './SemanticIndex'
import { HashingEmbedder } from '../Embedder/HashingEmbedder'
import { Embedder } from '../Embedder/Embedder'

const notes = [
  { uuid: 'router', title: 'Router setup', text: 'Changed the wifi password on the router in the attic.' },
  { uuid: 'bread', title: 'Banana bread', text: 'Recipe with walnuts, three ripe bananas and brown sugar.' },
  { uuid: 'bees', title: 'Hive inspection', text: 'Queen seen in hive two. Added a honey super. Mites low.' },
  { uuid: 'run', title: 'Long run', text: 'Ran 18 km along the river path, legs heavy after the hills.' },
]

async function built() {
  const embedder = new HashingEmbedder(128)
  const index = new SemanticIndex(embedder, { chunk: { maxChars: 200 } })
  index.reconcile(notes)
  await index.indexPending()
  return { index, embedder }
}

describe('SemanticIndex', () => {
  it('keyword search works before any embedding', async () => {
    const index = new SemanticIndex(new HashingEmbedder())
    index.reconcile(notes)
    expect(index.status()).toMatchObject({ notes: 4, embedded: 0, pending: 4 })
    expect((await index.search('router', { mode: 'keyword' }))[0].uuid).toBe('router')
    // hybrid with no vectors yet falls back to keyword order
    expect((await index.search('bananas'))[0].uuid).toBe('bread')
  })

  it('embeds pending notes and searches in every mode', async () => {
    const { index } = await built()
    expect(index.status()).toMatchObject({ notes: 4, embedded: 4, pending: 0, awaitingText: 0 })
    for (const mode of ['keyword', 'vector', 'hybrid'] as const) {
      const r = await index.search('honey super in the hive', { mode })
      expect(r[0].uuid).toBe('bees')
    }
    const [top] = await index.search('wifi password', { mode: 'hybrid' })
    expect(top).toMatchObject({ uuid: 'router', keywordRank: 1, vectorRank: 1, chunk: 0 })
    expect(top.similarity).toBeGreaterThan(0)
    expect(await index.search('   ')).toEqual([])
  })

  it('applies allow, limit and minSimilarity', async () => {
    const { index } = await built()
    const r = await index.search('router', { allow: (id) => id !== 'router' })
    expect(r.find((x) => x.uuid === 'router')).toBeUndefined()
    expect(await index.search('the', { mode: 'vector', limit: 2 })).toHaveLength(2)
    expect(await index.search('zzzz qqqq', { mode: 'vector', minSimilarity: 0.99 })).toEqual([])
  })

  it('re-embeds only changed notes', async () => {
    const { index, embedder } = await built()
    const before = embedder.calls
    index.reconcile(notes)
    expect(index.hasPending).toBe(false)
    expect(index.upsert({ ...notes[0], text: 'Now about sourdough starters.' })).toBe(true)
    expect(index.upsert({ ...notes[0], text: 'Now about sourdough starters.' })).toBe(false)
    await index.indexPending()
    expect(embedder.calls - before).toBe(1)
    expect((await index.search('sourdough'))[0].uuid).toBe('router')
  })

  it('removes notes that are gone', async () => {
    const { index } = await built()
    expect(index.reconcile(notes.slice(1))).toEqual({ upserted: 0, removed: 1 })
    expect((await index.search('router wifi')).find((r) => r.uuid === 'router')).toBeUndefined()
  })

  it('stops at limits and resumes', async () => {
    const index = new SemanticIndex(new HashingEmbedder())
    index.reconcile(notes)
    const progress: number[] = []
    expect(await index.indexPending({ maxNotes: 1, onProgress: (d) => progress.push(d) })).toEqual({
      indexed: 1,
      remaining: 3,
    })
    expect(progress).toEqual([1])
    expect(await index.indexPending({ deadline: Date.now() - 1 })).toEqual({ indexed: 1, remaining: 2 })
    expect(await index.indexPending({ signal: { aborted: true } })).toEqual({ indexed: 0, remaining: 2 })
    expect(await index.indexPending()).toEqual({ indexed: 2, remaining: 0 })
  })

  it('embeds the new text if a note changes while being embedded', async () => {
    let release: () => void = () => undefined
    const base = new HashingEmbedder()
    const seen: string[] = []
    const slow: Embedder = {
      modelId: base.modelId,
      dimensions: base.dimensions,
      embed: async (t) => {
        seen.push(...t)
        if (seen.length === 1) await new Promise<void>((r) => (release = r))
        return base.embed(t)
      },
    }
    const index = new SemanticIndex(slow)
    index.upsert(notes[0])
    const run = index.indexPending()
    await Promise.resolve()
    index.upsert({ ...notes[0], text: 'changed meanwhile' })
    release()
    expect(await run).toEqual({ indexed: 1, remaining: 0 })
    expect(seen).toEqual([
      'Router setup\nChanged the wifi password on the router in the attic.',
      'Router setup\nchanged meanwhile',
    ])
    expect(index.status()).toMatchObject({ embedded: 1, pending: 0 })
  })

  it('drops a note removed while being embedded', async () => {
    let release: () => void = () => undefined
    const base = new HashingEmbedder()
    const slow: Embedder = {
      modelId: base.modelId,
      dimensions: base.dimensions,
      embed: async (t) => {
        await new Promise<void>((r) => (release = r))
        return base.embed(t)
      },
    }
    const index = new SemanticIndex(slow)
    index.upsert(notes[0])
    const run = index.indexPending()
    await Promise.resolve()
    index.remove('router')
    release()
    expect(await run).toEqual({ indexed: 0, remaining: 0 })
    expect(index.status().notes).toBe(0)
  })

  it('serialises and loads, and needs text again only for stale notes', async () => {
    const { index } = await built()
    index.upsert({ ...notes[3], text: 'Changed but not embedded yet' })
    const data = index.serialize()
    expect(Buffer.from(data).includes(Buffer.from('walnuts'))).toBe(false)

    const copy = new SemanticIndex(new HashingEmbedder(128), { chunk: { maxChars: 200 } })
    expect(copy.load(data)).toEqual({ vectorsKept: true })
    expect(copy.status()).toMatchObject({ notes: 4, embedded: 3, pending: 0, awaitingText: 1 })
    expect(await copy.search('honey super', { mode: 'vector' })).toEqual(
      await index.search('honey super', { mode: 'vector' }),
    )
    // the app replays all notes at launch, which refills the queue for the stale one only
    copy.reconcile([...notes.slice(0, 3), { ...notes[3], text: 'Changed but not embedded yet' }])
    expect(copy.status()).toMatchObject({ pending: 1, awaitingText: 0 })
  })

  it('drops stored vectors made with another model or chunk size', async () => {
    const { index } = await built()
    const data = index.serialize()
    const otherModel = new SemanticIndex(new HashingEmbedder(128), { chunk: { maxChars: 300 } })
    expect(otherModel.load(data)).toEqual({ vectorsKept: false })
    expect(otherModel.status()).toMatchObject({ notes: 4, embedded: 0, awaitingText: 4 })
    expect((await otherModel.search('router', { mode: 'keyword' }))[0].uuid).toBe('router')
    const otherDims = new SemanticIndex(new HashingEmbedder(64), { chunk: { maxChars: 200 } })
    expect(otherDims.load(data)).toEqual({ vectorsKept: false })
  })

  it('chunks Super notes from their text, not their JSON', () => {
    const index = new SemanticIndex(new HashingEmbedder())
    const text = JSON.stringify({
      root: { type: 'root', children: [{ type: 'paragraph', children: [{ type: 'text', text: 'hello' }] }] },
    })
    expect(index.chunksOf({ title: 'T', text, noteType: 'super' })).toEqual([{ index: 0, text: 'T\nhello' }])
  })

  it('hashes text stably', () => {
    expect(contentHash('abc')).toBe(contentHash('abc'))
    expect(contentHash('abc')).not.toBe(contentHash('abd'))
  })

  it('recency list moves the newer of two equal notes up, and only for time words when asked', async () => {
    const index = new SemanticIndex(new HashingEmbedder(128))
    const old = { uuid: 'a-old', title: 'Salary', text: 'My salary is 90,000.' }
    const recent = { uuid: 'b-new', title: 'Salary', text: 'My salary is 95,000.' }
    index.reconcile([old, recent])
    await index.indexPending()
    const time = new Map([
      ['a-old', 1000],
      ['b-new', 2000],
    ])
    const recency = { timeOf: (id: string) => time.get(id), weight: 3 }
    const plain = await index.search('salary', { mode: 'hybrid' })
    const boosted = await index.search('salary', { mode: 'hybrid', recency })
    expect(boosted[0].uuid).toBe('b-new')
    expect(boosted[0].score).toBeGreaterThan(plain.find((r) => r.uuid === 'b-new')!.score)
    const gated = { ...recency, when: 'time-words' as const }
    expect((await index.search('salary', { mode: 'hybrid', recency: gated })).map((r) => r.score)).toEqual(
      plain.map((r) => r.score),
    )
    expect((await index.search('salary now', { mode: 'hybrid', recency: gated }))[0].uuid).toBe('b-new')
    expect(asksAboutPresent('Where does she live these days?')).toBe(true)
    expect(asksAboutPresent('Where did she live in 2020?')).toBe(false)
  })

  it('an upsert with unchanged text does not restart a note that is being embedded', async () => {
    const embedder = new HashingEmbedder(64)
    const index = new SemanticIndex(embedder)
    index.upsert(notes[0])
    const step = index.indexPending()
    index.upsert({ ...notes[0] })
    await step
    expect(index.hasPending).toBe(false)
    expect(embedder.calls).toBe(1)
  })

  it('retries a note whose embedding fails, then skips it and goes on', async () => {
    const inner = new HashingEmbedder(64)
    let failFor = 'Banana'
    const embedder: Embedder = {
      modelId: inner.modelId,
      dimensions: inner.dimensions,
      embed: async (texts) => {
        if (texts.some((t) => t.includes(failFor))) throw new Error('worker crashed')
        return inner.embed(texts)
      },
    }
    const index = new SemanticIndex(embedder)
    index.reconcile(notes)
    const errors: Array<[string, boolean]> = []
    for (let i = 0; i < 5 && index.hasPending; i++) {
      await index.indexPending({ onNoteError: (uuid, _e, retry) => errors.push([uuid, retry]) })
    }
    expect(errors).toEqual([
      ['bread', true],
      ['bread', false],
    ])
    expect(index.status()).toMatchObject({ notes: 4, embedded: 3, pending: 0, failed: 1 })
    // Still found by keyword; the same text is not queued again
    expect((await index.search('bananas', { mode: 'keyword' }))[0].uuid).toBe('bread')
    index.upsert(notes[1])
    expect(index.hasPending).toBe(false)
    // New text gets fresh attempts
    failFor = 'nothing'
    index.upsert({ ...notes[1], text: 'Plum cake.' })
    await index.indexPending()
    expect(index.status()).toMatchObject({ embedded: 4, failed: 0 })
  })

  it('throws when several notes in a row fail for good (the embedder is broken)', async () => {
    const embedder: Embedder = {
      modelId: 'broken',
      dimensions: 8,
      embed: async () => {
        throw new Error('model missing')
      },
    }
    const index = new SemanticIndex(embedder)
    index.reconcile(notes)
    let thrown: unknown
    for (let i = 0; i < 10 && index.hasPending && !thrown; i++) {
      await index.indexPending().catch((e) => (thrown = e))
    }
    expect(String(thrown)).toContain('model missing')
  })
})
