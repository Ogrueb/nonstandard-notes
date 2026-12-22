/* The demo page. The library (semantic-search.js) does the indexing and ranking; this file is the interface. */
'use strict'

const $ = (id) => document.getElementById(id)
const base = new URL('.', location.href).href
const RESULTS = 10

const EXAMPLES = [
  "What's wrong with Pickle's health?",
  'What stopped the billing system from sending people two bills?',
  "What eye operations has Ines's mother had?",
  'What does Ines use to heat her home?',
  'swarm',
  'What is Ines training for now?',
]

/** hit@10 from eval/results/2026-12-22.summary.json */
const SCORES = [
  ['Meaning and words', 0.906, true],
  ['Meaning only', 0.86],
  ['Words only', 0.844],
  ['Original app search', 0],
]

/** @type {Map<string, {uuid: string, title: string, text: string, date: string, tag: string | null}>} */
const notes = new Map()
let questions = []
let index
let embedder
let modelReady = false
let modelError = ''
let searchCount = 0
let openUuid = null

// ---------- helpers ----------
/** Makes an element. Text always goes in as text, never as markup. */
function el(tag, props = {}, ...children) {
  const e = Object.assign(document.createElement(tag), props)
  e.append(...children.filter((c) => c !== null && c !== undefined && c !== ''))
  return e
}

const megabytes = (bytes) => (bytes / 1e6).toFixed(0)
const formatDate = (date) =>
  new Date(date + 'T12:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })

async function readFile(url, onBytes = () => {}) {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`could not read ${url} (status ${response.status})`)
  const parts = []
  let size = 0
  const reader = response.body.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    parts.push(value)
    size += value.length
    onBytes(value.length)
  }
  const bytes = new Uint8Array(size)
  let at = 0
  for (const p of parts) {
    bytes.set(p, at)
    at += p.length
  }
  return bytes.buffer
}

const readJson = async (url) => JSON.parse(new TextDecoder().decode(await readFile(url)))

/** Text with the searched words marked. Words are compared as the keyword index compares them (stemmed). */
function marked(text, terms) {
  const out = document.createDocumentFragment()
  for (const part of text.split(/([\p{L}\p{N}]+(?:['\u2019]\p{L}+)?)/u)) {
    const hit = terms.size > 0 && SemanticSearch.tokenize(part).some((t) => terms.has(t))
    out.append(hit ? el('mark', {}, part) : part)
  }
  return out
}

// ---------- search ----------
/** The original app's rule: every word appears somewhere in the title, or every word somewhere in the text */
function stockSearch(query) {
  const words = query.toLowerCase().split(' ')
  const all = (s) => words.every((w) => s.toLowerCase().includes(w))
  return [...notes.values()]
    .filter((n) => all(n.title) || all(n.text))
    .sort((a, b) => (a.date < b.date ? 1 : -1))
    .map((n) => ({ uuid: n.uuid }))
}

/** Whether a note contains every word of the query as a whole word. The app lists such notes first. */
function wholeWordMatcher(query) {
  const words = query
    .toLowerCase()
    .split(/\s+/)
    .map((w) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''))
    .filter(Boolean)
  const patterns = words.map(
    (w) => new RegExp(`(?<![\\p{L}\\p{N}])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'u'),
  )
  return (note) => {
    const text = `${note.title}\n${note.text}`.toLowerCase()
    return patterns.length > 0 && patterns.every((p) => p.test(text))
  }
}

async function search(query, mode) {
  if (mode === 'stock') return stockSearch(query)
  const results = await index.search(query, { mode: modelReady ? mode : 'keyword', limit: 30 })
  if (mode !== 'hybrid') return results
  const isExact = wholeWordMatcher(query)
  const ranked = results.map((r) => ({ ...r, exact: isExact(notes.get(r.uuid)) }))
  const found = new Set(results.map((r) => r.uuid))
  const others = [...notes.values()].filter((n) => !found.has(n.uuid) && isExact(n))
  return [
    ...ranked.filter((r) => r.exact),
    ...others.map((n) => ({ uuid: n.uuid, exact: true })),
    ...ranked.filter((r) => !r.exact),
  ]
}

const currentMode = () => document.querySelector('[name=mode]:checked').value

async function runSearch() {
  const query = $('query').value.trim()
  const mode = currentMode()
  const count = ++searchCount
  if (!index) return
  if (!query) {
    showResults([], '', mode)
    $('status').textContent = `${notes.size.toLocaleString('en')} notes`
    return
  }
  const started = performance.now()
  let results
  try {
    results = await search(query, mode)
  } catch (error) {
    if (count === searchCount) $('status').textContent = `The search failed: ${error.message}`
    return
  }
  if (count !== searchCount) return // a newer search is running
  const ms = performance.now() - started
  showResults(results, query, mode)
  const waiting = !modelReady && (mode === 'hybrid' || mode === 'vector')
  if (waiting && modelError) $('status').textContent = `Ranked by words only: the model did not load (${modelError})`
  else if (waiting) $('status').textContent = 'Ranked by words only until the model has loaded'
  else {
    const found = mode === 'stock' ? `${results.length.toLocaleString('en')} found in` : 'Ranked in'
    $('status').textContent = `${found} ${ms < 1 ? 'under 1' : ms.toFixed(0)} ms`
  }
}

// ---------- results ----------
function showResults(results, query, mode) {
  const terms = new Set(SemanticSearch.tokenize(query))
  const question = questions.find((q) => q.question.toLowerCase() === query.toLowerCase())
  const relevant = new Set(question ? question.relevant : [])
  showAnswerKey(question, results)

  $('note').remove()
  const list = $('results')
  const shown = results.slice(0, RESULTS)
  list.replaceChildren(
    ...shown.map((r) => {
      const note = notes.get(r.uuid)
      const chunks = index.chunksOf(note)
      const chunk = chunks[r.chunk ?? 0]
      // A chunk starts with the note's title, which the row already shows
      const text = chunk ? chunk.text.slice(note.title.trim() ? note.title.trim().length + 1 : 0) : ''
      const button = el(
        'button',
        { className: 'hit', type: 'button' },
        relevant.has(r.uuid) ? el('span', { className: 'right' }, 'Answers the question') : null,
        el('b', {}, marked(note.title || 'Untitled', terms)),
        el('span', { className: 'text' }, marked(text, terms)),
        el(
          'span',
          { className: 'meta' },
          el('span', {}, formatDate(note.date)),
          note.tag ? el('span', {}, note.tag) : null,
          r.exact ? el('span', { className: 'w' }, 'Has every word') : null,
          r.vectorRank ? el('span', { className: 'm' }, `Meaning: no. ${r.vectorRank}`) : null,
          r.keywordRank ? el('span', { className: 'w' }, `Words: no. ${r.keywordRank}`) : null,
        ),
      )
      button.dataset.uuid = r.uuid
      button.setAttribute('aria-expanded', 'false')
      button.onclick = () => openNote(r.uuid, terms)
      return el('li', {}, button)
    }),
  )
  if (query && !results.length) {
    const why =
      mode === 'stock' ? 'No note contains every one of these words, so the original app shows an empty list.' : 'No results.'
    list.append(el('li', { className: 'empty' }, why))
  }
  if (!query) list.append(el('li', { className: 'empty' }, 'Type a question, or pick one of the examples above.'))
  $('note') || document.querySelector('.panes').append(el('article', { id: 'note' }))
  openUuid = null
  // On a wide screen the best result opens beside the list
  if (shown.length && !narrow.matches) openNote(shown[0].uuid, terms)
}

function showAnswerKey(question, results) {
  $('key').hidden = !question
  if (!question) return
  const rank = results.findIndex((r) => question.relevant.includes(r.uuid)) + 1
  const verdict = !question.relevant.length
    ? 'No note answers this one. The search still lists its closest matches.'
    : rank
      ? `The first note that answers it is result ${rank}${rank > RESULTS ? `, below the ${RESULTS} shown` : ''}.`
      : 'None of the results answers it.'
  $('key').replaceChildren(el('p', {}, el('b', {}, 'Expected answer: '), question.answer.replace(/\.$/, '') + '. ', verdict))
}

const narrow = matchMedia('(max-width: 760px)')
function openNote(uuid, terms) {
  const pane = $('note')
  const closing = narrow.matches && openUuid === uuid
  for (const b of document.querySelectorAll('.hit')) {
    b.setAttribute('aria-expanded', String(b.dataset.uuid === uuid && !closing))
  }
  if (closing) {
    openUuid = null
    pane.replaceChildren()
    return
  }
  openUuid = uuid
  const note = notes.get(uuid)
  pane.replaceChildren(
    el('h2', {}, note.title || 'Untitled'),
    el('div', { className: 'meta' }, el('span', {}, formatDate(note.date)), note.tag ? el('span', {}, note.tag) : null),
    el('div', { className: 'body' }, marked(note.text, terms)),
  )
  pane.scrollTop = 0
  const row = document.querySelector(`.hit[data-uuid="${CSS.escape(uuid)}"]`)
  if (narrow.matches && row) row.after(pane)
  else document.querySelector('.panes').append(pane)
}
narrow.addEventListener('change', () => runSearch())

// ---------- adding a note ----------
$('add').addEventListener('submit', async (event) => {
  event.preventDefault()
  const title = $('new-title').value.trim()
  const text = $('new-text').value.trim()
  if (!title && !text) {
    $('add-status').textContent = 'Write something first.'
    return
  }
  const now = new Date()
  const date = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, '0')).join('-')
  const note = { uuid: crypto.randomUUID(), title, text, date, tag: 'Added by you' }
  $('add-button').disabled = true
  $('add-status').textContent = 'Indexing…'
  const started = performance.now()
  try {
    notes.set(note.uuid, note)
    index.upsert(note)
    await index.indexPending()
    $('add').reset()
    $('add-status').textContent = `Indexed in ${(performance.now() - started).toFixed(0)} ms. Now search for it above.`
  } catch (error) {
    notes.delete(note.uuid)
    index.remove(note.uuid)
    $('add-status').textContent = `The note could not be indexed: ${error.message}`
  }
  $('add-button').disabled = false
})

// ---------- rebuilding the index ----------
let rebuild = null
$('rebuild').addEventListener('click', async () => {
  if (rebuild) {
    rebuild.aborted = true
    return
  }
  const signal = (rebuild = { aborted: false })
  const button = $('rebuild')
  const bar = $('rebuild-bar')
  button.textContent = 'Stop'
  bar.hidden = false
  $('add-button').disabled = true
  const started = performance.now()
  const seconds = () => ((performance.now() - started) / 1000).toFixed(0)
  try {
    const fresh = new SemanticSearch.SemanticIndex(embedder)
    fresh.reconcile(notes.values())
    await fresh.indexPending({
      signal,
      onProgress: (done, remaining) => {
        bar.value = done / (done + remaining)
        $('rebuild-status').textContent = `${done} of ${done + remaining} notes, ${seconds()} s`
      },
    })
    if (signal.aborted) {
      $('rebuild-status').textContent = 'Stopped. The page keeps using the index it came with.'
    } else {
      index = fresh
      const { notes: count, chunks } = fresh.status()
      $('rebuild-status').textContent =
        `Done: ${count.toLocaleString('en')} notes in ${chunks.toLocaleString('en')} pieces, ${seconds()} s. The search now uses this index.`
      runSearch()
    }
  } catch (error) {
    $('rebuild-status').textContent = `The index could not be rebuilt: ${error.message}`
  }
  rebuild = null
  bar.hidden = true
  button.textContent = 'Rebuild the index'
  $('add-button').disabled = false
})

// ---------- start ----------
$('scores').append(
  ...SCORES.map(([label, value, main]) =>
    el(
      'div',
      { className: main ? 'main' : '' },
      el('span', {}, label),
      el('i', { style: `width:${value * 100}%` }, `${(value * 100).toFixed(value ? 1 : 0)}%`),
    ),
  ),
)

function ask(query) {
  $('query').value = query
  runSearch()
}
$('examples').append(...EXAMPLES.map((q) => el('button', { type: 'button', onclick: () => ask(q) }, q)))

let typing
$('query').addEventListener('input', () => {
  clearTimeout(typing)
  typing = setTimeout(runSearch, 150)
})
$('search').addEventListener('submit', (event) => {
  event.preventDefault()
  clearTimeout(typing)
  runSearch()
})
$('modes').addEventListener('change', runSearch)

async function loadModel() {
  const worker = await SemanticSearch.createEmbeddingWorker(base + 'embedding.worker.js', { readFile })
  let received = 0
  const total = 37.95e6 // model, tokenizer and ONNX Runtime; only for the progress bar
  $('load').hidden = false
  embedder = new SemanticSearch.WorkerEmbedder(worker, {
    profile: SemanticSearch.MODEL_PROFILES.miniLmL6V2,
    // Relative: Transformers.js treats models at an absolute http address as missing. The page reads the files, so
    // the path resolves against the page.
    localModelPath: 'models/',
    wasmUrl: base + 'ort-wasm-simd-threaded.wasm',
    initTimeoutMs: 600000, // a slow connection downloads for a while
    readFile: (url) =>
      readFile(url, (bytes) => {
        received += bytes
        $('loadbar').value = received / total
        if (!modelReady && !$('query').value) {
          $('status').textContent = `Loading the model, ${megabytes(received)} of ${megabytes(total)} MB`
        }
      }),
  })
  return worker
}

async function start() {
  const [noteRows, questionRows, indexBytes] = await Promise.all([
    readJson(base + 'data/notes.json'),
    readJson(base + 'data/questions.json'),
    readFile(base + 'data/index.bin'),
  ])
  for (const n of noteRows) notes.set(n.uuid, n)
  questions = questionRows
  $('examples').append(
    el(
      'button',
      { type: 'button', onclick: () => ask(questions[Math.floor(Math.random() * questions.length)].question) },
      `One of the ${questions.length} test questions`,
    ),
  )
  await loadModel()
  index = new SemanticSearch.SemanticIndex(embedder)
  index.load(new Uint8Array(indexBytes))
  index.reconcile(noteRows)
  if (!$('query').value) $('query').value = EXAMPLES[0]
  runSearch() // by words, until the model is there
  try {
    await embedder.init()
    modelReady = true
    $('add-button').disabled = false
    $('rebuild').disabled = false
  } catch (error) {
    modelError = error.message
  }
  $('load').hidden = true
  runSearch()
}

start().catch((error) => {
  $('status').textContent = `The demo could not start: ${error.message}`
})
