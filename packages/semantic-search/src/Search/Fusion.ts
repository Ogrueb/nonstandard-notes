/**
 * Reciprocal rank fusion: combines ranked lists by rank, not by score, so BM25 scores and cosine similarities need
 * no calibration against each other. Each list adds weight / (k + rank) for every id it contains (rank from 1).
 */
export interface RankedList {
  ids: string[]
  weight?: number
}

export function reciprocalRankFusion(lists: RankedList[], k = 60): Array<{ id: string; score: number }> {
  const scores = new Map<string, number>()
  for (const list of lists) {
    const w = list.weight ?? 1
    list.ids.forEach((id, i) => scores.set(id, (scores.get(id) || 0) + w / (k + i + 1)))
  }
  return [...scores].map(([id, score]) => ({ id, score })).sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1))
}
