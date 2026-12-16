import { extractNoteBody, isSuperJson, normalizeWhitespace, superJsonToText } from './ExtractText'

const superState = JSON.stringify({
  root: {
    type: 'root',
    children: [
      { type: 'heading', tag: 'h1', children: [{ type: 'text', text: 'Hive check', format: 1 }] },
      {
        type: 'paragraph',
        children: [
          { type: 'text', text: 'Queen seen in ' },
          { type: 'text', text: 'hive two', format: 2 },
          { type: 'linebreak' },
          { type: 'text', text: 'Added a super.' },
        ],
      },
      {
        type: 'list',
        listType: 'bullet',
        children: [
          { type: 'listitem', children: [{ type: 'text', text: 'feed syrup' }] },
          { type: 'listitem', children: [{ type: 'text', text: 'check mites' }] },
        ],
      },
      { type: 'snfile', fileUuid: 'abc' },
      {
        type: 'paragraph',
        children: [
          { type: 'snbubble', itemUuid: 'x' },
          { type: 'text', text: 'end' },
        ],
      },
    ],
  },
})

describe('ExtractText', () => {
  it('reads the visible text of a Super note', () => {
    expect(superJsonToText(superState)).toBe(
      'Hive check\nQueen seen in hive two\nAdded a super.\nfeed syrup\ncheck mites\nend',
    )
  })

  it('recognises Super JSON by noteType or by shape', () => {
    expect(isSuperJson(superState)).toBe(true)
    expect(isSuperJson('{"a":1}')).toBe(false)
    expect(isSuperJson('plain {')).toBe(false)
    expect(extractNoteBody({ text: superState })).toContain('Queen seen')
    expect(extractNoteBody({ text: superState, noteType: 'super' })).toContain('Queen seen')
  })

  it('keeps plain and Markdown text, with whitespace tidied', () => {
    expect(extractNoteBody({ text: '  a  b \r\n\r\n\r\n\r\nc  ', noteType: 'plain-text' })).toBe('a b\n\nc')
    expect(extractNoteBody({ text: '{"root":1}', noteType: 'markdown' })).toBe('{"root":1}')
  })

  it('falls back to the raw text when a Super note is not valid JSON', () => {
    expect(extractNoteBody({ text: 'not json', noteType: 'super' })).toBe('not json')
    expect(superJsonToText('{')).toBeUndefined()
    expect(superJsonToText('{"root":{}}')).toBeUndefined()
  })

  it('normalises whitespace', () => {
    expect(normalizeWhitespace('a\u00a0\tb\n \n \n\nc')).toBe('a b\n\nc')
  })
})
