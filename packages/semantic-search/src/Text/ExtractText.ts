/**
 * Turns a note into the plain text that gets indexed.
 *
 * Plain, Markdown and code notes are indexed as they are. A Super note's `text` is the Lexical editor's
 * serialized JSON, so it is walked and only the words a reader sees are kept: indexing the JSON would index markup.
 */

export interface NoteTextInput {
  title?: string
  text?: string
  /** The note's `noteType` ('super', 'plain-text', 'markdown', ...). Optional: Super JSON is also recognised by shape. */
  noteType?: string
}

type LexicalNode = {
  type?: string
  text?: string
  children?: LexicalNode[]
  [key: string]: unknown
}

/** Lexical node types that start a new line of text */
const BLOCK_TYPES = new Set([
  'paragraph',
  'heading',
  'quote',
  'listitem',
  'list',
  'code',
  'table',
  'tablerow',
  'collapsible-container',
  'collapsible-title',
  'collapsible-content',
  'horizontalrule',
  'root',
])

/** Lexical node types with no readable text of their own (embedded files, links to other items, media) */
const SKIPPED_TYPES = new Set([
  'snfile',
  'inline-file',
  'unencrypted-image',
  'snbubble',
  'file-export',
  'youtube',
  'tweet',
  'figma',
])

/** True if `text` looks like a serialized Lexical editor state */
export function isSuperJson(text: string): boolean {
  const t = text.trimStart()
  if (!t.startsWith('{')) return false
  try {
    const parsed = JSON.parse(t) as { root?: LexicalNode }
    return !!parsed && typeof parsed === 'object' && !!parsed.root && Array.isArray(parsed.root.children)
  } catch {
    return false
  }
}

/** Plain text of a serialized Lexical editor state. Returns undefined if `json` is not one. */
export function superJsonToText(json: string): string | undefined {
  let parsed: { root?: LexicalNode }
  try {
    parsed = JSON.parse(json)
  } catch {
    return undefined
  }
  if (!parsed || typeof parsed !== 'object' || !parsed.root || !Array.isArray(parsed.root.children)) return undefined

  const out: string[] = []
  const walk = (node: LexicalNode): void => {
    const type = node.type || ''
    if (SKIPPED_TYPES.has(type)) return
    if (type === 'linebreak') {
      out.push('\n')
      return
    }
    if (type === 'tab') {
      out.push('\t')
      return
    }
    if (typeof node.text === 'string') out.push(node.text)
    if (type === 'tablecell') out.push(' ')
    if (Array.isArray(node.children)) for (const child of node.children) walk(child)
    // One line break per block, also where blocks nest (list > listitem)
    if (BLOCK_TYPES.has(type) && out[out.length - 1] !== '\n') out.push('\n')
  }
  walk(parsed.root)
  return normalizeWhitespace(out.join(''))
}

/** Collapses runs of spaces and blank lines, keeping paragraph breaks (one blank line) */
export function normalizeWhitespace(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** The body text to index for a note (title not included) */
export function extractNoteBody(note: NoteTextInput): string {
  const text = note.text || ''
  if (note.noteType === 'super' || (note.noteType === undefined && isSuperJson(text))) {
    const plain = superJsonToText(text)
    if (plain !== undefined) return plain
  }
  return normalizeWhitespace(text)
}
