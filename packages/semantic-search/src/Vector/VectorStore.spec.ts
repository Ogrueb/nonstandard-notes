import { VectorStore } from './VectorStore'
import { reciprocalRankFusion } from '../Search/Fusion'
import { normalize } from '../Embedder/Embedder'

const v = (...xs: number[]) => normalize(Float32Array.from(xs))

describe('VectorStore', () => {
  const make = () => {
    const s = new VectorStore(3)
    s.set('a', [v(1, 0, 0), v(0, 1, 0)])
    s.set('b', [v(0, 0, 1)])
    s.set('c', [v(1, 1, 0)])
    return s
  }

  it('scores a note by its best chunk', () => {
    const r = make().search(v(0, 1, 0))
    expect(r[0]).toEqual({ id: 'a', score: expect.closeTo(1, 5), chunk: 1 })
    expect(r.map((x) => x.id)).toEqual(['a', 'c', 'b'])
  })

  it('supports allow, limit, replace and remove', () => {
    const s = make()
    expect(s.search(v(0, 1, 0), 10, (id) => id !== 'a')[0].id).toBe('c')
    expect(s.search(v(0, 1, 0), 1)).toHaveLength(1)
    s.set('b', [v(0, 1, 0)])
    expect(s.search(v(0, 1, 0))[0].score).toBeCloseTo(1)
    s.remove('a')
    expect(s.size).toBe(2)
    expect(s.chunkCount).toBe(2)
    expect([...s.ids()]).toEqual(['b', 'c'])
  })

  it('rejects vectors of the wrong size', () => {
    const s = new VectorStore(3)
    expect(() => s.set('x', [new Float32Array(2)])).toThrow()
    expect(() => s.search(new Float32Array(2))).toThrow()
  })

  it('round-trips its state', () => {
    const s = make()
    const st = s.toState()
    const copy = new VectorStore(3)
    copy.loadState(st)
    expect(copy.search(v(1, 0, 0))).toEqual(s.search(v(1, 0, 0)))
    expect(() => copy.loadState({ notes: [['a', 5]], vectors: new Float32Array(3) })).toThrow()
  })
})

describe('reciprocalRankFusion', () => {
  it('rewards ids that rank well in both lists', () => {
    const r = reciprocalRankFusion([{ ids: ['a', 'b', 'c'] }, { ids: ['b', 'd'] }])
    expect(r[0].id).toBe('b')
    expect(r.map((x) => x.id).sort()).toEqual(['a', 'b', 'c', 'd'])
  })

  it('applies weights', () => {
    const r = reciprocalRankFusion([
      { ids: ['a'], weight: 1 },
      { ids: ['b'], weight: 2 },
    ])
    expect(r[0].id).toBe('b')
  })
})
