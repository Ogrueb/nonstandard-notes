import { Embedder, normalize } from './Embedder'
import { tokenize } from '../Keyword/Tokenize'

/**
 * A stand-in embedder with no model: hashes word stems and character trigrams into a fixed-size vector.
 * Texts that share words come out similar. For tests and wiring checks only; it knows no synonyms.
 */
export class HashingEmbedder implements Embedder {
  readonly modelId: string
  calls = 0

  constructor(readonly dimensions = 64) {
    this.modelId = `hashing-${dimensions}`
  }

  async embed(texts: string[]): Promise<Float32Array[]> {
    this.calls += texts.length
    return texts.map((t) => this.embedOne(t))
  }

  private embedOne(text: string): Float32Array {
    const v = new Float32Array(this.dimensions)
    for (const word of tokenize(text)) {
      v[hash(word) % this.dimensions] += 1
      const padded = ` ${word} `
      for (let i = 0; i + 3 <= padded.length; i++) v[hash(padded.slice(i, i + 3)) % this.dimensions] += 0.3
    }
    return normalize(v)
  }
}

function hash(s: string): number {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}
