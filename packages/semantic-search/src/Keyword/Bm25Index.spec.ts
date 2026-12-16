import { Bm25Index } from './Bm25Index'
import { stem, tokenize } from './Tokenize'

describe('tokenize', () => {
  it('lowercases, folds accents, drops stop words and stems', () => {
    expect(tokenize('The Hives were painted in São Miguel')).toEqual(['hiv', 'paint', 'sao', 'miguel'])
  })

  it('stems inflections to the same term', () => {
    expect(stem('hives')).toBe(stem('hive'))
    expect(stem('baking')).toBe(stem('baked'))
    expect(stem('baked')).toBe(stem('bake'))
    expect(stem('running')).toBe(stem('runs'))
    expect(stem('stopped')).toBe('stop')
    expect(stem('berries')).toBe('berry')
    expect(stem('boxes')).toBe('box')
    expect(stem('glass')).toBe('glass')
    expect(stem('tree')).toBe('tree')
    expect(stem('2024')).toBe('2024')
  })

  it('keeps numbers and drops single letters', () => {
    expect(tokenize('5k in 21:30, a b c')).toEqual(['5k', '21', '30'])
  })
})

describe('Bm25Index', () => {
  const make = () => {
    const idx = new Bm25Index()
    idx.upsert('a', 'Router setup', 'Changed the wifi password on the router.')
    idx.upsert('b', 'Banana bread', 'Recipe with walnuts and bananas.')
    idx.upsert('c', 'Notes', 'The router in the attic needs a reboot sometimes. Router router.')
    return idx
  }

  it('ranks matching notes and ignores non-matching ones', () => {
    const r = make().search('router password')
    expect(r.map((x) => x.id)).toEqual(['a', 'c'])
  })

  it('weights the title', () => {
    const idx = new Bm25Index({ titleWeight: 3 })
    idx.upsert('t', 'Bees', 'notes')
    idx.upsert('b', 'Misc', 'some bees here and lots of other words to make it longer')
    expect(idx.search('bees')[0].id).toBe('t')
  })

  it('updates and removes notes', () => {
    const idx = make()
    idx.upsert('b', 'Banana bread', 'now about the router too')
    expect(idx.search('router').map((x) => x.id)).toContain('b')
    idx.remove('b')
    idx.remove('missing')
    expect(idx.search('banana')).toEqual([])
    expect(idx.size).toBe(2)
  })

  it('filters with allow and limits', () => {
    const idx = make()
    expect(idx.search('router', 10, (id) => id !== 'a').map((x) => x.id)).toEqual(['c'])
    expect(idx.search('router', 1)).toHaveLength(1)
    expect(new Bm25Index().search('x')).toEqual([])
  })

  it('round-trips its state', () => {
    const idx = make()
    const copy = new Bm25Index()
    copy.loadState(JSON.parse(JSON.stringify(idx.toState())))
    expect(copy.search('router password')).toEqual(idx.search('router password'))
  })
})
