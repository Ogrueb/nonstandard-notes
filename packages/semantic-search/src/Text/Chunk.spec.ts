import { chunkNote } from './Chunk'

const sentence = (i: number) => `Sentence number ${i} talks about the garden and the bees in some detail.`

describe('chunkNote', () => {
  it('gives one chunk for a short note, prefixed with the title', () => {
    expect(chunkNote('Title', 'Short body.')).toEqual([{ index: 0, text: 'Title\nShort body.' }])
  })

  it('handles empty bodies and titles', () => {
    expect(chunkNote('Only title', '')).toEqual([{ index: 0, text: 'Only title' }])
    expect(chunkNote('', '')).toEqual([])
    expect(chunkNote('', 'body')).toEqual([{ index: 0, text: 'body' }])
  })

  it('splits long text into chunks under the limit, each with the title', () => {
    const body = Array.from({ length: 60 }, (_, i) => sentence(i)).join(' ')
    const chunks = chunkNote('Bees', body, { maxChars: 400, overlapChars: 80 })
    expect(chunks.length).toBeGreaterThan(5)
    chunks.forEach((c, i) => {
      expect(c.index).toBe(i)
      expect(c.text.startsWith('Bees\n')).toBe(true)
      expect(c.text.length).toBeLessThanOrEqual(400 + 'Bees\n'.length)
    })
    // every sentence appears somewhere
    for (let i = 0; i < 60; i++) expect(chunks.some((c) => c.text.includes(`number ${i} `))).toBe(true)
  })

  it('overlaps consecutive chunks', () => {
    const body = Array.from({ length: 20 }, (_, i) => sentence(i)).join(' ')
    const chunks = chunkNote('', body, { maxChars: 300, overlapChars: 60 })
    const endOfFirst = chunks[0].text.slice(-20)
    expect(chunks[1].text).toContain(endOfFirst.trim().split(' ').pop() as string)
  })

  it('keeps paragraphs together when they fit', () => {
    const chunks = chunkNote('T', 'Para one.\n\nPara two.', { maxChars: 200 })
    expect(chunks).toHaveLength(1)
    expect(chunks[0].text).toBe('T\nPara one.\n\nPara two.')
  })

  it('splits a single huge word', () => {
    const chunks = chunkNote('', 'x'.repeat(250), { maxChars: 100, overlapChars: 0 })
    expect(chunks.map((c) => c.text.length)).toEqual([100, 100, 50])
  })
})
