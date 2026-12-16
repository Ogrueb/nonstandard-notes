/**
 * Splits a note body into chunks small enough for the embedding model.
 *
 * Sizes are in characters, not tokens, so chunking gives the same result in Node and in the app without asking the
 * model's tokenizer. English prose averages about 4 characters per token: 800 characters is roughly 200 tokens,
 * which leaves room under MiniLM's 256-token limit. Text past the limit would be cut off by the model, not lost
 * from the keyword index.
 */

export interface ChunkOptions {
  /** Target maximum characters per chunk. Default 800 (about 200 tokens). */
  maxChars?: number
  /** Characters of the previous chunk repeated at the start of the next one. Default 120. */
  overlapChars?: number
}

export interface Chunk {
  /** 0-based position of the chunk in the note */
  index: number
  /** The text to embed: title on the first line, then the chunk's body text */
  text: string
}

const DEFAULT_MAX = 800
const DEFAULT_OVERLAP = 120

/** Splits text at sentence ends, keeping the punctuation with the sentence */
function splitSentences(text: string): string[] {
  const parts = text.match(/[^.!?\n]+(?:[.!?]+["')\]]*|\n|$)\s*/g)
  return parts ? parts.filter((p) => p.trim().length > 0) : [text]
}

/** Splits a piece longer than max at word boundaries (or hard, for a single huge word) */
function splitWords(text: string, max: number): string[] {
  const out: string[] = []
  let rest = text
  while (rest.length > max) {
    let cut = rest.lastIndexOf(' ', max)
    if (cut < max / 2) cut = max
    out.push(rest.slice(0, cut))
    rest = rest.slice(cut).trimStart()
  }
  if (rest.trim()) out.push(rest)
  return out
}

/** Pieces no longer than max: paragraphs, else sentences, else word runs */
function pieces(body: string, max: number): string[] {
  const out: string[] = []
  for (const para of body.split(/\n\s*\n/)) {
    const p = para.trim()
    if (!p) continue
    if (p.length <= max) {
      out.push(p)
      continue
    }
    for (const s of splitSentences(p)) {
      const st = s.trim()
      if (st.length <= max) out.push(st)
      else out.push(...splitWords(st, max))
    }
  }
  return out
}

/** The tail of `text`, at most `n` characters, starting at a word boundary */
function tail(text: string, n: number): string {
  if (n <= 0 || !text) return ''
  if (text.length <= n) return text
  const t = text.slice(text.length - n)
  const sp = t.indexOf(' ')
  return sp >= 0 && sp < t.length - 1 ? t.slice(sp + 1) : t
}

/**
 * Chunks a note. Every chunk starts with the title, so a chunk deep in a long note still carries what the note is
 * about. A note with an empty body gives one chunk with the title only; a note with neither gives none.
 */
export function chunkNote(title: string, body: string, options: ChunkOptions = {}): Chunk[] {
  const max = Math.max(50, options.maxChars ?? DEFAULT_MAX)
  const overlap = Math.min(Math.max(0, options.overlapChars ?? DEFAULT_OVERLAP), Math.floor(max / 3))
  const head = title.trim()
  const prefix = head ? head + '\n' : ''
  const b = body.trim()
  if (!b) return head ? [{ index: 0, text: head }] : []

  const bodies: string[] = []
  let current = ''
  for (const piece of pieces(b, max)) {
    if (!current) {
      current = piece
    } else if (current.length + 2 + piece.length <= max) {
      current += '\n\n' + piece
    } else {
      bodies.push(current)
      const carry = tail(current, overlap)
      current = carry && carry.length + 1 + piece.length <= max ? carry + ' ' + piece : piece
    }
  }
  if (current) bodies.push(current)
  return bodies.map((text, index) => ({ index, text: prefix + text }))
}
