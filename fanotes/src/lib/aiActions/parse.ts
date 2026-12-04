/**
 * Reading what a model sends back, and guarding what goes into a note.
 * Models differ: some wrap the answer in code fences, some chat before it, some think aloud.
 * The prompts ask for <result>…</result>; everything here also copes with answers that ignore that.
 */

const RESULT_OPEN = /<result>\s*/iu
const RESULT_CLOSE = /\s*<\/result>/iu

/** Removes reasoning blocks (closed, or still open while streaming). */
export const stripThinking = (raw: string): string => raw
  .replace(/<(think|thinking|reasoning)>[\s\S]*?<\/\1>\s*/giu, '')
  .replace(/^\s*<(think|thinking|reasoning)>[\s\S]*$/iu, '')

const unfence = (text: string): string => {
  const fenced = /^```[\w-]*[ \t]*\r?\n([\s\S]*?)\r?\n```[ \t]*$/u.exec(text.trim())
  return fenced ? fenced[1] : text
}

const PREAMBLE = /^(?:(?:sure|certainly|of course|okay|ok|here(?:'s| is| are)|gerne|klar|natürlich|selbstverständlich|hier (?:ist|sind)|bitte sehr)\b[^\n]{0,120}:\s*\n+)/iu

/**
 * The text between <result> tags. While streaming, `final` is false and an unclosed tag is fine.
 * Without tags the whole answer is used, minus reasoning, outer code fences and a one-line "Here is the text:" opener.
 */
export const extractResult = (raw: string, final = true): { text: string; tagged: boolean } => {
  const cleaned = stripThinking(raw)
  const open = RESULT_OPEN.exec(cleaned)
  if (open) {
    const rest = cleaned.slice(open.index + open[0].length)
    const close = RESULT_CLOSE.exec(rest)
    const body = close ? rest.slice(0, close.index) : final ? rest : rest.replace(/<\/?r?e?s?u?l?t?>?$/iu, '')
    return { text: unfence(body).replace(/^\n+|\s+$/gu, ''), tagged: true }
  }
  if (!final) return { text: cleaned.trimStart(), tagged: false }
  return { text: unfence(cleaned.trim()).replace(PREAMBLE, '').trim(), tagged: false }
}

// ---- protected spans -------------------------------------------------------

export type MaskedText = { text: string; spans: string[] }

const PROTECTED = [
  /^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/u, // frontmatter at the very start
  /<!--[\s\S]*?-->/gu, // ink, worksheet, famd and study markers and any other comment
]

const token = (index: number) => `⟦P${index + 1}⟧`

/**
 * Swaps frontmatter and HTML comments (ink marker, worksheet marker, study schedule, famd block)
 * for short tokens. The model must hand every token back; `restoreProtected` puts the originals in.
 * Handwriting and annotation markers can therefore never be rewritten or dropped by a model.
 */
export const maskProtected = (text: string): MaskedText => {
  const spans: string[] = []
  const keep = (match: string) => { spans.push(match); return token(spans.length - 1) }
  let masked = text.replace(PROTECTED[0], keep)
  masked = masked.replace(PROTECTED[1], keep)
  return { text: masked, spans }
}

/** Returns null when a token is missing, duplicated or invented: the result must not be used then. */
export const restoreProtected = (result: string, spans: readonly string[]): string | null => {
  for (let index = 0; index < spans.length; index += 1) {
    const count = result.split(token(index)).length - 1
    if (count !== 1) return null
  }
  if ((result.match(/⟦P\d+⟧/gu) ?? []).length !== spans.length) return null
  return result.replace(/⟦P(\d+)⟧/gu, (_all, n: string) => spans[Number(n) - 1] ?? '')
}

// ---- checks ----------------------------------------------------------------

const count = (text: string, pattern: RegExp) => (text.match(pattern) ?? []).length

export type EditCheck = { ok: boolean; error?: 'empty' | 'protected' | 'fence' | 'math'; warnings: Array<'much-shorter' | 'much-longer' | 'unchanged'> }

/** Structural checks for a rewritten text against the original. `ok: false` results are never offered for acceptance. */
export const checkEdit = (original: string, result: string, options: { allowShrink?: boolean; allowGrow?: boolean } = {}): EditCheck => {
  const warnings: EditCheck['warnings'] = []
  if (!result.trim()) return { ok: false, error: 'empty', warnings }
  // A code fence the model opened but did not close (or the reverse) breaks everything below it.
  const fences = (text: string) => count(text, /^[ \t]*(?:```|~~~)/gmu)
  if (fences(original) % 2 === 0 && fences(result) % 2 !== 0) return { ok: false, error: 'fence', warnings }
  const display = (text: string) => count(text, /\$\$/gu)
  if (display(original) % 2 === 0 && display(result) % 2 !== 0) return { ok: false, error: 'math', warnings }
  const ratio = result.length / Math.max(1, original.length)
  if (!options.allowShrink && original.length > 200 && ratio < 0.6) warnings.push('much-shorter')
  if (!options.allowGrow && original.length > 200 && ratio > 1.8) warnings.push('much-longer')
  if (result === original) warnings.push('unchanged')
  return { ok: true, warnings }
}

/** Share of the original's words that the result still contains (0–1). Used for "structure", which must not drop content. */
export const wordRetention = (original: string, result: string): number => {
  const words = (text: string) => (text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [])
  const have = new Map<string, number>()
  for (const word of words(result)) have.set(word, (have.get(word) ?? 0) + 1)
  const before = words(original)
  if (!before.length) return 1
  let kept = 0
  for (const word of before) {
    const left = have.get(word) ?? 0
    if (left > 0) { kept += 1; have.set(word, left - 1) }
  }
  return kept / before.length
}

// ---- links -----------------------------------------------------------------

/** Wikilinks in the result that do not point at a known note, or that the original did not have and name nothing real. */
export const unknownWikilinks = (text: string, known: ReadonlySet<string>): string[] => {
  const bad: string[] = []
  for (const match of text.matchAll(/\[\[([^\]|#\n]+)(?:#[^\]|\n]*)?(?:\|[^\]\n]*)?\]\]/gu)) {
    const target = match[1].trim().replace(/\.md$/iu, '').toLowerCase()
    if (!known.has(target) && !known.has(target.split('/').pop() ?? target)) bad.push(match[0])
  }
  return bad
}

/** Turns wikilinks to unknown notes back into their plain display text. */
export const dropUnknownWikilinks = (text: string, known: ReadonlySet<string>): string => text.replace(/\[\[([^\]|#\n]+)(#[^\]|\n]*)?(?:\|([^\]\n]*))?\]\]/gu, (all, target: string, _heading: string | undefined, label: string | undefined) => {
  const key = target.trim().replace(/\.md$/iu, '').toLowerCase()
  return known.has(key) || known.has(key.split('/').pop() ?? key) ? all : (label ?? target).trim()
})

// ---- flashcards and quiz ---------------------------------------------------

export type ParsedCard = { front: string; back: string }

/** JSON.parse that also accepts what models do with LaTeX: single backslashes inside strings (\\frac, \\mid). */
const parseJsonLoose = (text: string): unknown => {
  try { return JSON.parse(text) } catch { return JSON.parse(text.replace(/\\(?![\\"/])/gu, '\\\\')) }
}

const clean = (value: string) => value.replace(/\s+/gu, ' ').trim()

/**
 * Cards as JSON ({"cards":[{"q":"…","a":"…"}]}), or as "Q: … / A: …" lines when a model ignores the JSON request.
 * Duplicates and empty sides are dropped.
 */
export const parseCards = (raw: string): ParsedCard[] => {
  const body = extractResult(raw).text
  const cards: ParsedCard[] = []
  const push = (front: unknown, back: unknown) => {
    if (typeof front !== 'string' || typeof back !== 'string') return
    const q = clean(front).slice(0, 400)
    const a = clean(back).slice(0, 1200)
    if (q.length >= 3 && a.length >= 1 && !cards.some((card) => card.front.toLowerCase() === q.toLowerCase())) cards.push({ front: q, back: a })
  }
  const start = body.search(/[{[]/u)
  const end = Math.max(body.lastIndexOf('}'), body.lastIndexOf(']'))
  if (start >= 0 && end > start) {
    try {
      const parsed = parseJsonLoose(body.slice(start, end + 1))
      const list = Array.isArray(parsed) ? parsed : parsed && typeof parsed === 'object' && Array.isArray((parsed as { cards?: unknown }).cards) ? (parsed as { cards: unknown[] }).cards : []
      for (const entry of list) {
        if (entry && typeof entry === 'object') {
          const item = entry as Record<string, unknown>
          push(item.q ?? item.question ?? item.front, item.a ?? item.answer ?? item.back)
        }
      }
      if (cards.length) return cards.slice(0, 40)
    } catch { /* fall through to the line format */ }
  }
  const lines = body.split(/\r?\n/u)
  let question = ''
  let answer = ''
  const flush = () => { if (question && answer) push(question, answer); question = ''; answer = '' }
  for (const line of lines) {
    const q = /^\s*(?:[-*\d.)]+\s*)?(?:\*\*)?(?:Q|F|Frage|Question)(?:\*\*)?\s*[:.)]\s*(?:\*\*)?\s*(.+)$/iu.exec(line)
    const a = /^\s*(?:[-*]+\s*)?(?:\*\*)?(?:A|Antwort|Answer)(?:\*\*)?\s*[:.)]\s*(?:\*\*)?\s*(.+)$/iu.exec(line)
    if (q) { flush(); question = q[1] }
    else if (a) answer = a[1]
    else if (answer && line.trim()) answer += ` ${line.trim()}`
  }
  flush()
  return cards.slice(0, 40)
}

export type ParsedQuizQuestion = { question: string; options: string[]; answer: number; explanation: string }

/** Multiple-choice questions as JSON. Questions with fewer than two options or a bad answer index are dropped. */
export const parseQuiz = (raw: string): ParsedQuizQuestion[] => {
  const body = extractResult(raw).text
  const start = body.search(/[{[]/u)
  const end = Math.max(body.lastIndexOf('}'), body.lastIndexOf(']'))
  if (start < 0 || end <= start) return []
  let parsed: unknown
  try { parsed = parseJsonLoose(body.slice(start, end + 1)) } catch { return [] }
  const list = Array.isArray(parsed) ? parsed : parsed && typeof parsed === 'object' && Array.isArray((parsed as { questions?: unknown }).questions) ? (parsed as { questions: unknown[] }).questions : []
  const out: ParsedQuizQuestion[] = []
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue
    const item = entry as Record<string, unknown>
    const question = typeof item.question === 'string' ? clean(item.question) : typeof item.q === 'string' ? clean(item.q) : ''
    const options = Array.isArray(item.options) ? item.options.filter((value): value is string => typeof value === 'string').map(clean).filter(Boolean).slice(0, 6) : []
    const answer = Number(item.answer ?? item.correct)
    if (!question || options.length < 2 || !Number.isInteger(answer) || answer < 0 || answer >= options.length) continue
    out.push({ question, options, answer, explanation: typeof item.explanation === 'string' ? clean(item.explanation) : '' })
  }
  return out.slice(0, 15)
}

const escapeHtml = (value: string) => value.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;')

/** Quiz as Markdown: each question with its options, and the answer folded away. */
export const quizToMarkdown = (questions: readonly ParsedQuizQuestion[], heading: string, answerLabel: string): string => {
  const blocks = questions.map((item, index) => {
    const options = item.options.map((option, optionIndex) => `${String.fromCharCode(65 + optionIndex)}) ${option}`).join('  \n')
    const answer = `${String.fromCharCode(65 + item.answer)}) ${item.options[item.answer]}${item.explanation ? ` — ${item.explanation}` : ''}`
    return `${index + 1}. ${item.question}  \n${options}\n\n<details><summary>${escapeHtml(answerLabel)}</summary>${escapeHtml(answer)}</details>`
  })
  return `## ${heading}\n\n${blocks.join('\n\n')}\n`
}

// ---- marks (important passages) -------------------------------------------

export type ParsedMark = { quote: string }

/** Verbatim quotes from the text. A quote that is not found exactly once is dropped, so nothing is invented. */
export const parseMarks = (raw: string, source: string): Array<{ from: number; to: number; quote: string }> => {
  const body = extractResult(raw).text
  const start = body.search(/[{[]/u)
  const end = Math.max(body.lastIndexOf('}'), body.lastIndexOf(']'))
  if (start < 0 || end <= start) return []
  let parsed: unknown
  try { parsed = parseJsonLoose(body.slice(start, end + 1)) } catch { return [] }
  const list = Array.isArray(parsed) ? parsed : parsed && typeof parsed === 'object' && Array.isArray((parsed as { marks?: unknown }).marks) ? (parsed as { marks: unknown[] }).marks : []
  const found: Array<{ from: number; to: number; quote: string }> = []
  for (const entry of list) {
    const quote = typeof entry === 'string' ? entry : entry && typeof entry === 'object' && typeof (entry as { quote?: unknown }).quote === 'string' ? (entry as { quote: string }).quote : ''
    const needle = quote.trim()
    if (needle.length < 8 || needle.length > 600 || needle.includes('\n')) continue
    const at = source.indexOf(needle)
    if (at < 0 || source.indexOf(needle, at + 1) >= 0) continue
    if (/<!--/u.test(needle) || /[⟦⟧]/u.test(needle)) continue
    // Not inside an existing mark, code span, link target or HTML tag.
    const before = source.slice(Math.max(0, at - 6), at)
    if (/<mark>$/iu.test(before) || needle.includes('`') || /\]\([^)]*$/u.test(source.slice(0, at)) ) continue
    if (!found.some((other) => at < other.to && at + needle.length > other.from)) found.push({ from: at, to: at + needle.length, quote: needle })
  }
  return found.sort((a, b) => a.from - b.from).slice(0, 20)
}
