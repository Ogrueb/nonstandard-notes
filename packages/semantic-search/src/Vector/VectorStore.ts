import { ScoredId, topK } from '../Keyword/Bm25Index'

/**
 * Chunk vectors per note, searched by brute force. At a few thousand chunks a full scan takes a few milliseconds
 * (3.3 ms for 5,000 x 384 on the test phone), so no approximate index is needed.
 *
 * Vectors must be L2-normalised, so the dot product is the cosine similarity. A note's score is its best chunk's.
 */
export class VectorStore {
  private readonly notes = new Map<string, Float32Array>()
  private packed?: { ids: string[]; chunkOf: Int32Array; matrix: Float32Array }

  constructor(readonly dimensions: number) {}

  get size(): number {
    return this.notes.size
  }

  get chunkCount(): number {
    let n = 0
    for (const v of this.notes.values()) n += v.length / this.dimensions
    return n
  }

  has(id: string): boolean {
    return this.notes.has(id)
  }

  /** Sets a note's chunk vectors, replacing any it had */
  set(id: string, vectors: Float32Array[]): void {
    const all = new Float32Array(vectors.length * this.dimensions)
    vectors.forEach((v, i) => {
      if (v.length !== this.dimensions) throw new Error(`vector has ${v.length} values, expected ${this.dimensions}`)
      all.set(v, i * this.dimensions)
    })
    this.notes.set(id, all)
    this.packed = undefined
  }

  remove(id: string): void {
    if (this.notes.delete(id)) this.packed = undefined
  }

  clear(): void {
    this.notes.clear()
    this.packed = undefined
  }

  ids(): IterableIterator<string> {
    return this.notes.keys()
  }

  private pack() {
    if (this.packed) return this.packed
    const d = this.dimensions
    const total = this.chunkCount
    const matrix = new Float32Array(total * d)
    const chunkOf = new Int32Array(total)
    const ids: string[] = []
    let row = 0
    for (const [id, vecs] of this.notes) {
      const noteIndex = ids.push(id) - 1
      matrix.set(vecs, row * d)
      const rows = vecs.length / d
      chunkOf.fill(noteIndex, row, row + rows)
      row += rows
    }
    this.packed = { ids, chunkOf, matrix }
    return this.packed
  }

  /** Notes ranked by their best chunk's cosine similarity to `query`, best first */
  search(query: Float32Array, limit = 50, allow?: (id: string) => boolean): Array<ScoredId & { chunk: number }> {
    const d = this.dimensions
    if (query.length !== d) throw new Error(`query has ${query.length} values, expected ${d}`)
    const { ids, chunkOf, matrix } = this.pack()
    const best = new Map<string, number>()
    const bestChunk = new Map<string, number>()
    const rows = chunkOf.length
    let firstRowOfNote = 0
    for (let r = 0; r < rows; r++) {
      const id = ids[chunkOf[r]]
      if (r === 0 || chunkOf[r] !== chunkOf[r - 1]) firstRowOfNote = r
      if (allow && !allow(id)) continue
      let s = 0
      const o = r * d
      for (let k = 0; k < d; k++) s += matrix[o + k] * query[k]
      const prev = best.get(id)
      if (prev === undefined || s > prev) {
        best.set(id, s)
        bestChunk.set(id, r - firstRowOfNote)
      }
    }
    return topK(best, limit).map((x) => ({ ...x, chunk: bestChunk.get(x.id) as number }))
  }

  /** Note ids with their chunk counts, and all vectors in one buffer, in the same order */
  toState(): { notes: Array<[id: string, chunks: number]>; vectors: Float32Array } {
    const { ids, matrix } = this.pack()
    return {
      notes: ids.map((id) => [id, (this.notes.get(id) as Float32Array).length / this.dimensions]),
      vectors: matrix,
    }
  }

  loadState(state: { notes: Array<[id: string, chunks: number]>; vectors: Float32Array }): void {
    this.clear()
    const d = this.dimensions
    let row = 0
    for (const [id, chunks] of state.notes) {
      this.notes.set(id, state.vectors.slice(row * d, (row + chunks) * d))
      row += chunks
    }
    if (row * d !== state.vectors.length) throw new Error('vector data does not match the note list')
  }
}
