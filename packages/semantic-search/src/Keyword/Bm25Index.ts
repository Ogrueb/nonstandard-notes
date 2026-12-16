import { tokenize } from './Tokenize'

/**
 * BM25 keyword index over whole notes. The title counts `titleWeight` times, so a query word in the title outranks
 * the same word deep in a long body. Updates are incremental: a changed note is removed and added again.
 */

export interface Bm25Options {
  k1?: number
  b?: number
  titleWeight?: number
}

export interface ScoredId {
  id: string
  score: number
}

/** The index's serialisable state: per note, its term counts and length */
export interface Bm25State {
  docs: Array<[id: string, length: number, terms: Array<[term: string, count: number]>]>
}

export class Bm25Index {
  private readonly k1: number
  private readonly b: number
  private readonly titleWeight: number
  private readonly docs = new Map<string, { length: number; terms: Map<string, number> }>()
  /** term -> ids of the notes that contain it */
  private readonly postings = new Map<string, Set<string>>()
  private totalLength = 0

  constructor(options: Bm25Options = {}) {
    this.k1 = options.k1 ?? 1.2
    this.b = options.b ?? 0.75
    this.titleWeight = options.titleWeight ?? 2
  }

  get size(): number {
    return this.docs.size
  }

  has(id: string): boolean {
    return this.docs.has(id)
  }

  /** Adds or replaces a note */
  upsert(id: string, title: string, body: string): void {
    const terms = new Map<string, number>()
    const add = (text: string, weight: number) => {
      for (const t of tokenize(text)) terms.set(t, (terms.get(t) || 0) + weight)
    }
    add(title, this.titleWeight)
    add(body, 1)
    let length = 0
    for (const c of terms.values()) length += c
    this.setDoc(id, length, terms)
  }

  private setDoc(id: string, length: number, terms: Map<string, number>): void {
    this.remove(id)
    this.docs.set(id, { length, terms })
    this.totalLength += length
    for (const t of terms.keys()) {
      let set = this.postings.get(t)
      if (!set) this.postings.set(t, (set = new Set()))
      set.add(id)
    }
  }

  remove(id: string): void {
    const doc = this.docs.get(id)
    if (!doc) return
    this.docs.delete(id)
    this.totalLength -= doc.length
    for (const t of doc.terms.keys()) {
      const set = this.postings.get(t)
      if (!set) continue
      set.delete(id)
      if (set.size === 0) this.postings.delete(t)
    }
  }

  clear(): void {
    this.docs.clear()
    this.postings.clear()
    this.totalLength = 0
  }

  /** Notes ranked by BM25 score, best first. Only notes that match at least one query term are returned. */
  search(query: string, limit = 50, allow?: (id: string) => boolean): ScoredId[] {
    const n = this.docs.size
    if (n === 0) return []
    const avgLength = this.totalLength / n || 1
    const qTerms = [...new Set(tokenize(query))]
    const scores = new Map<string, number>()
    for (const term of qTerms) {
      const ids = this.postings.get(term)
      if (!ids) continue
      const idf = Math.log(1 + (n - ids.size + 0.5) / (ids.size + 0.5))
      for (const id of ids) {
        if (allow && !allow(id)) continue
        const doc = this.docs.get(id)
        if (!doc) continue
        const tf = doc.terms.get(term) || 0
        const norm = tf + this.k1 * (1 - this.b + (this.b * doc.length) / avgLength)
        scores.set(id, (scores.get(id) || 0) + (idf * tf * (this.k1 + 1)) / norm)
      }
    }
    return topK(scores, limit)
  }

  toState(): Bm25State {
    return { docs: [...this.docs].map(([id, d]) => [id, d.length, [...d.terms]]) }
  }

  loadState(state: Bm25State): void {
    this.clear()
    for (const [id, length, terms] of state.docs) this.setDoc(id, length, new Map(terms))
  }
}

export function topK(scores: Map<string, number>, limit: number): ScoredId[] {
  return [...scores]
    .map(([id, score]) => ({ id, score }))
    .sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1))
    .slice(0, limit)
}
