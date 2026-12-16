/**
 * Turns text into L2-normalised vectors. The library calls an Embedder and never loads a model itself, so the same
 * index code runs with Transformers.js in a worker (the app), in Node (the evaluation) or with a fake (tests).
 */
export interface Embedder {
  /** Identifies the model and its settings. A stored index made with another id is rebuilt. */
  readonly modelId: string
  readonly dimensions: number
  /**
   * Embeds texts. `kind` tells models that use different prefixes for queries and passages (bge, e5) which to add.
   * Returns one normalised vector per text.
   */
  embed(texts: string[], kind: 'query' | 'passage'): Promise<Float32Array[]>
}

/** What a model needs beyond its files: dimensions and the prefixes it was trained with */
export interface ModelProfile {
  /** Folder name under the local model path, e.g. "all-MiniLM-L6-v2" */
  name: string
  dimensions: number
  queryPrefix?: string
  passagePrefix?: string
  /** ONNX weights variant, passed to Transformers.js as dtype. Default 'q8' (model_quantized.onnx). */
  dtype?: string
  pooling?: 'mean' | 'cls'
}

export const MODEL_PROFILES = {
  miniLmL6V2: { name: 'all-MiniLM-L6-v2', dimensions: 384, pooling: 'mean' },
  bgeSmallEnV15: {
    name: 'bge-small-en-v1.5',
    dimensions: 384,
    pooling: 'cls',
    queryPrefix: 'Represent this sentence for searching relevant passages: ',
  },
  e5SmallV2: {
    name: 'e5-small-v2',
    dimensions: 384,
    pooling: 'mean',
    queryPrefix: 'query: ',
    passagePrefix: 'passage: ',
  },
} satisfies Record<string, ModelProfile>

export function modelIdOf(profile: ModelProfile): string {
  return `${profile.name}/${profile.dtype || 'q8'}/${profile.pooling || 'mean'}`
}

export function withPrefix(profile: ModelProfile, texts: string[], kind: 'query' | 'passage'): string[] {
  const prefix = (kind === 'query' ? profile.queryPrefix : profile.passagePrefix) || ''
  return prefix ? texts.map((t) => prefix + t) : texts
}

/** Scales a vector to length 1 in place (a zero vector stays zero) */
export function normalize(v: Float32Array): Float32Array {
  let s = 0
  for (let i = 0; i < v.length; i++) s += v[i] * v[i]
  const n = Math.sqrt(s)
  if (n > 0) for (let i = 0; i < v.length; i++) v[i] /= n
  return v
}
