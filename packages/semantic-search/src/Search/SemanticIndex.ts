import { Bm25Index, Bm25Options, Bm25State } from '../Keyword/Bm25Index'
import { Chunk, ChunkOptions, chunkNote } from '../Text/Chunk'
import { extractNoteBody, NoteTextInput } from '../Text/ExtractText'
import { Embedder } from '../Embedder/Embedder'
import { VectorStore } from '../Vector/VectorStore'
import { reciprocalRankFusion } from './Fusion'
import { decodeSnapshot, encodeSnapshot } from '../Storage/Snapshot'

/**
 * The search index: BM25 over whole notes plus embedding vectors per chunk, combined with reciprocal rank fusion.
 *
 * Keyword indexing is immediate and synchronous. Embedding is slow (about 170 ms per chunk on the test phone, one
 * thread), so changed notes wait in a queue that indexPending() works through in small steps. The queue holds note
 * text in memory only; after a restart, reconcile() with all notes (the app's item stream replays them) refills it
 * for notes whose vectors are missing or out of date. That is what makes indexing resumable.
 *
 * Leave protected notes out unless the user has unlocked them: the index holds what the notes are about.
 */

export interface IndexableNote extends NoteTextInput {
  uuid: string
}

export type SearchMode = 'keyword' | 'vector' | 'hybrid'

export interface SearchOptions {
  mode?: SearchMode
  /** Results to return. Default 20. */
  limit?: number
  /** Candidates taken from each list before fusion. Default 50. */
  candidates?: number
  /** Only notes for which this returns true (trash, archive, tag filters) */
  allow?: (uuid: string) => boolean
  /** Vector results below this cosine similarity are dropped. Default: none. */
  minSimilarity?: number
  keywordWeight?: number
  vectorWeight?: number
  /** RRF constant. Default 60. */
  rrfK?: number
  /**
   * Hybrid mode only: a third, light list in the fusion that ranks the candidates newest first, so that among
   * near-equal results the newer note wins (an older salary or address note no longer beats the current one).
   */
  recency?: RecencyOptions
}

export interface RecencyOptions {
  /** The note's time in ms (for example its modified date), or undefined if unknown */
  timeOf: (uuid: string) => number | undefined
  /** Weight of the recency list against 1 for the keyword and vector lists. Default 0.3. */
  weight?: number
  /**
   * When to apply it: 'always', or 'time-words' to apply it only to queries that ask about the present ("now",
   * "current", "latest", ...). Default 'always'.
   */
  when?: 'always' | 'time-words'
}

const TIME_WORDS =
  /\b(now|nowadays|current|currently|latest|newest|recent|recently|today|these days|at the moment|still|present|presently|anymore|any more)\b/i

/** Whether a query asks about the present, for RecencyOptions.when = 'time-words' */
export function asksAboutPresent(query: string): boolean {
  return TIME_WORDS.test(query)
}

export interface SearchResult {
  uuid: string
  score: number
  /** 1-based rank in the keyword list, if the note was in it */
  keywordRank?: number
  /** 1-based rank in the vector list, if the note was in it */
  vectorRank?: number
  /** Cosine similarity of the note's best chunk */
  similarity?: number
  /** Index of the note's best chunk */
  chunk?: number
}

export interface IndexStatus {
  notes: number
  /** Notes whose vectors are up to date */
  embedded: number
  /** Notes waiting for embedding whose text is in memory */
  pending: number
  /** Notes whose vectors are stale but whose text has not been supplied since the last load */
  awaitingText: number
  /** Notes whose embedding failed repeatedly: they are found by keyword only until their text changes */
  failed: number
  chunks: number
}

export interface SemanticIndexOptions {
  chunk?: ChunkOptions
  bm25?: Bm25Options
}

interface NoteRecord {
  /** Hash of the indexed text (title and body) */
  hash: string
  /** Hash the stored vectors were made from, if any */
  vectorHash?: string
}

interface SnapshotHeader {
  vectorConfig: string
  dimensions: number
  records: Array<[uuid: string, hash: string, vectorHash: string | null]>
  bm25: Bm25State
  vectorNotes: Array<[uuid: string, chunks: number]>
}

export interface IndexStepOptions {
  /** Stop after this many notes. Default: no limit. */
  maxNotes?: number
  /** Stop once Date.now() passes this. Checked between notes, after at least one. */
  deadline?: number
  /** Stops between chunks; the note being embedded stays queued */
  signal?: { aborted: boolean }
  /** Called after each note */
  onProgress?: (done: number, remaining: number) => void
  /** Called when embedding a note fails. Default: nothing (the note is retried, then skipped). */
  onNoteError?: (uuid: string, error: unknown, willRetry: boolean) => void
}

/** Attempts at embedding one version of a note before it is skipped */
const MaxAttempts = 2
/** Consecutive notes that fail for good before indexPending gives up and throws: the embedder itself is broken */
const MaxConsecutiveFailures = 3

export class SemanticIndex {
  private readonly keyword: Bm25Index
  private readonly vectors: VectorStore
  private readonly records = new Map<string, NoteRecord>()
  /** Text waiting to be embedded, newest call last */
  private readonly pending = new Map<string, { hash: string; title: string; body: string }>()
  private readonly vectorConfig: string
  /** Failed attempts per note, for the hash that failed. Not stored: a restart tries again. */
  private readonly failures = new Map<string, { hash: string; attempts: number }>()
  private consecutiveFailures = 0

  constructor(
    private readonly embedder: Embedder,
    private readonly options: SemanticIndexOptions = {},
  ) {
    this.keyword = new Bm25Index(options.bm25)
    this.vectors = new VectorStore(embedder.dimensions)
    const c = options.chunk || {}
    this.vectorConfig = `${embedder.modelId}|chunk:${c.maxChars ?? 'd'}:${c.overlapChars ?? 'd'}|v1`
  }

  /**
   * Adds or updates a note. The keyword index changes now; the vectors are queued if the text changed or the
   * stored vectors are missing. Returns true if anything changed.
   */
  upsert(note: IndexableNote): boolean {
    const title = (note.title || '').trim()
    const body = extractNoteBody(note)
    const hash = contentHash(title + '\n' + body)
    const rec = this.records.get(note.uuid)
    let changed = false
    if (!rec || rec.hash !== hash || !this.keyword.has(note.uuid)) {
      this.keyword.upsert(note.uuid, title, body)
      this.records.set(note.uuid, { hash, vectorHash: rec?.vectorHash })
      changed = true
    }
    const r = this.records.get(note.uuid) as NoteRecord
    const failure = this.failures.get(note.uuid)
    if (failure && failure.hash !== hash) {
      // New text: give it fresh attempts
      this.failures.delete(note.uuid)
    } else if (failure && failure.attempts >= MaxAttempts && r.vectorHash !== hash) {
      // The same text failed for good: keyword search only
      this.pending.delete(note.uuid)
      return changed
    }
    if (r.vectorHash !== hash) {
      // Same text already queued (perhaps being embedded right now): keep that job, or its work would be thrown away
      if (this.pending.get(note.uuid)?.hash !== hash) {
        this.pending.set(note.uuid, { hash, title, body })
      }
    } else {
      this.pending.delete(note.uuid)
    }
    return changed
  }

  remove(uuid: string): void {
    this.records.delete(uuid)
    this.pending.delete(uuid)
    this.failures.delete(uuid)
    this.keyword.remove(uuid)
    this.vectors.remove(uuid)
  }

  /** Makes the index match exactly these notes: upserts each and removes any other. */
  reconcile(notes: Iterable<IndexableNote>): { upserted: number; removed: number } {
    const seen = new Set<string>()
    let upserted = 0
    for (const n of notes) {
      seen.add(n.uuid)
      if (this.upsert(n)) upserted++
    }
    let removed = 0
    for (const uuid of [...this.records.keys()]) {
      if (!seen.has(uuid)) {
        this.remove(uuid)
        removed++
      }
    }
    return { upserted, removed }
  }

  clear(): void {
    this.records.clear()
    this.pending.clear()
    this.failures.clear()
    this.keyword.clear()
    this.vectors.clear()
  }

  status(): IndexStatus {
    let embedded = 0
    let stale = 0
    let failed = 0
    for (const [uuid, r] of this.records) {
      if (r.vectorHash === r.hash && this.vectors.has(uuid)) {
        embedded++
      } else if (!this.pending.has(uuid)) {
        const f = this.failures.get(uuid)
        if (f && f.hash === r.hash && f.attempts >= MaxAttempts) {
          failed++
        } else {
          stale++
        }
      }
    }
    return {
      notes: this.records.size,
      embedded,
      pending: this.pending.size,
      awaitingText: stale,
      failed,
      chunks: this.vectors.chunkCount,
    }
  }

  get hasPending(): boolean {
    return this.pending.size > 0
  }

  /** The chunks a note would be embedded as (for tests and evaluation) */
  chunksOf(note: NoteTextInput): Chunk[] {
    return chunkNote((note.title || '').trim(), extractNoteBody(note), this.options.chunk)
  }

  /**
   * Embeds queued notes, newest-queued last, until the queue is empty or a limit is hit. A note whose text changes
   * while it is being embedded is left queued with its new text. Returns how many notes were embedded.
   */
  async indexPending(step: IndexStepOptions = {}): Promise<{ indexed: number; remaining: number }> {
    let indexed = 0
    const stop = () =>
      step.signal?.aborted ||
      (step.maxNotes !== undefined && indexed >= step.maxNotes) ||
      // At least one note per call, so a short deadline still makes progress
      (step.deadline !== undefined && indexed > 0 && Date.now() >= step.deadline)
    while (this.pending.size > 0 && !stop()) {
      const [uuid, job] = this.pending.entries().next().value as [string, { hash: string; title: string; body: string }]
      const chunks = chunkNote(job.title, job.body, this.options.chunk)
      // A deadline is only checked between notes, so a long note is never thrown away half done
      const vectors: Float32Array[] = []
      try {
        for (const c of chunks) {
          if (step.signal?.aborted) break
          vectors.push(...(await this.embedder.embed([c.text], 'passage')))
        }
      } catch (error) {
        const prior = this.failures.get(uuid)
        const attempts = (prior && prior.hash === job.hash ? prior.attempts : 0) + 1
        this.failures.set(uuid, { hash: job.hash, attempts })
        const willRetry = attempts < MaxAttempts
        step.onNoteError?.(uuid, error, willRetry)
        if (willRetry) {
          // Leave it queued; the caller's next step tries again (a worker that failed is restarted)
          break
        }
        if (this.pending.get(uuid) === job) {
          this.pending.delete(uuid)
        }
        this.consecutiveFailures++
        if (this.consecutiveFailures >= MaxConsecutiveFailures) {
          this.consecutiveFailures = 0
          throw error
        }
        step.onProgress?.(indexed, this.pending.size)
        continue
      }
      if (vectors.length < chunks.length) break
      this.consecutiveFailures = 0
      this.failures.delete(uuid)
      const current = this.pending.get(uuid)
      const rec = this.records.get(uuid)
      if (current === job && rec && rec.hash === job.hash) {
        this.vectors.set(uuid, vectors)
        rec.vectorHash = job.hash
        this.pending.delete(uuid)
        indexed++
      } else if (current === job) {
        this.pending.delete(uuid)
      }
      step.onProgress?.(indexed, this.pending.size)
    }
    return { indexed, remaining: this.pending.size }
  }

  async search(query: string, options: SearchOptions = {}): Promise<SearchResult[]> {
    const mode = options.mode || 'hybrid'
    const limit = options.limit ?? 20
    const candidates = Math.max(limit, options.candidates ?? 50)
    if (!query.trim()) return []

    const keyword = mode === 'vector' ? [] : this.keyword.search(query, candidates, options.allow)
    let vector: Array<{ id: string; score: number; chunk: number }> = []
    if (mode !== 'keyword' && this.vectors.size > 0) {
      const [q] = await this.embedder.embed([query], 'query')
      vector = this.vectors.search(q, candidates, options.allow)
      if (options.minSimilarity !== undefined)
        vector = vector.filter((v) => v.score >= (options.minSimilarity as number))
    }

    const keywordRank = new Map(keyword.map((k, i) => [k.id, i + 1]))
    const vectorInfo = new Map(vector.map((v, i) => [v.id, { rank: i + 1, similarity: v.score, chunk: v.chunk }]))
    const build = (uuid: string, score: number): SearchResult => {
      const v = vectorInfo.get(uuid)
      return {
        uuid,
        score,
        keywordRank: keywordRank.get(uuid),
        vectorRank: v?.rank,
        similarity: v?.similarity,
        chunk: v?.chunk,
      }
    }

    if (mode === 'keyword') return keyword.slice(0, limit).map((k) => build(k.id, k.score))
    if (mode === 'vector') return vector.slice(0, limit).map((v) => build(v.id, v.score))
    const lists = [
      { ids: keyword.map((k) => k.id), weight: options.keywordWeight },
      { ids: vector.map((v) => v.id), weight: options.vectorWeight },
    ]
    const recency = options.recency
    if (recency && (recency.when !== 'time-words' || asksAboutPresent(query))) {
      const timed: Array<[string, number]> = []
      for (const id of new Set([...lists[0].ids, ...lists[1].ids])) {
        const t = recency.timeOf(id)
        if (t !== undefined && Number.isFinite(t)) {
          timed.push([id, t])
        }
      }
      timed.sort((a, b) => b[1] - a[1])
      lists.push({ ids: timed.map(([id]) => id), weight: recency.weight ?? 0.3 })
    }
    return reciprocalRankFusion(lists, options.rrfK)
      .slice(0, limit)
      .map((f) => build(f.id, f.score))
  }

  /** The whole index as bytes (encrypt before storing) */
  serialize(): Uint8Array {
    const vs = this.vectors.toState()
    const header: SnapshotHeader = {
      vectorConfig: this.vectorConfig,
      dimensions: this.vectors.dimensions,
      records: [...this.records].map(([uuid, r]) => [uuid, r.hash, r.vectorHash ?? null]),
      bm25: this.keyword.toState(),
      vectorNotes: vs.notes,
    }
    return encodeSnapshot(header, vs.vectors)
  }

  /**
   * Replaces the index with a stored one. If it was made with another model or chunk settings, its vectors are
   * dropped and every note needs embedding again (keyword search keeps working). Returns whether vectors were kept.
   */
  load(data: Uint8Array): { vectorsKept: boolean } {
    const { header, vectors } = decodeSnapshot<SnapshotHeader>(data)
    this.clear()
    this.keyword.loadState(header.bm25)
    const keep = header.vectorConfig === this.vectorConfig && header.dimensions === this.vectors.dimensions
    if (keep) this.vectors.loadState({ notes: header.vectorNotes, vectors })
    for (const [uuid, hash, vectorHash] of header.records) {
      this.records.set(uuid, {
        hash,
        vectorHash: keep && vectorHash && this.vectors.has(uuid) ? vectorHash : undefined,
      })
    }
    return { vectorsKept: keep }
  }
}

/** A fast 53-bit string hash (cyrb53), as hex. For change detection, not security. */
export function contentHash(text: string): string {
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16)
}
