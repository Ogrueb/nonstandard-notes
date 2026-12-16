/**
 * Keyword tokenizer for the BM25 index: lower case, accents folded, split on anything that is not a letter or digit,
 * common English stop words dropped, and a light suffix stemmer so "hives" matches "hive" and "painted" matches "paint".
 */

const STOP_WORDS = new Set(
  (
    'a an and are as at be been but by for from had has have he her his i if in into is it its me my no not of on ' +
    'or our she so than that the their them then there these they this to was we were what when where which who ' +
    'why will with you your do does did am can could would should about how'
  ).split(' '),
)

/** Light English stemmer: strips common inflections only, so it rarely merges unrelated words */
export function stem(word: string): string {
  if (word.length <= 3 || /\d/.test(word)) return word
  const w = stripSuffix(word)
  // "bake", "baked", "baking" -> "bak"; keeps "tree", "free"
  return w.length > 3 && w.endsWith('e') && !w.endsWith('ee') ? w.slice(0, -1) : w
}

function stripSuffix(word: string): string {
  let w = word
  if (w.endsWith("'s")) w = w.slice(0, -2)
  if (w.endsWith('ies') && w.length > 4) return w.slice(0, -3) + 'y'
  if (w.endsWith('sses')) return w.slice(0, -2)
  if (w.endsWith('ing') && w.length > 5) {
    w = w.slice(0, -3)
    return undouble(w)
  }
  if (w.endsWith('ied') && w.length > 4) return w.slice(0, -3) + 'y'
  if (w.endsWith('ed') && w.length > 4) {
    w = w.slice(0, -2)
    return undouble(w)
  }
  if (w.endsWith('es') && /(?:ch|sh|x|z|ss)es$/.test(w)) return w.slice(0, -2)
  if (w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us') && !w.endsWith('is')) return w.slice(0, -1)
  return w
}

/** "stopp" -> "stop", "runn" -> "run"; keeps "ll", "ss", "zz" ("fill", "pass") */
function undouble(w: string): string {
  const n = w.length
  if (n >= 3 && w[n - 1] === w[n - 2] && !'lsz'.includes(w[n - 1]) && !/[aeiou]/.test(w[n - 1])) return w.slice(0, -1)
  return w
}

/** Splits text into normalised keyword terms (stop words removed, stemmed) */
export function tokenize(text: string): string[] {
  const folded = text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
  const words = folded.match(/[\p{L}\p{N}]+(?:['\u2019][\p{L}]+)?/gu) || []
  const out: string[] = []
  for (const raw of words) {
    const word = raw.replace(/\u2019/g, "'")
    if (STOP_WORDS.has(word)) continue
    if (word.length === 1 && !/\d/.test(word)) continue
    out.push(stem(word))
  }
  return out
}
