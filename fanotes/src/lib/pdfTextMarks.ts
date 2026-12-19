/** Highlights anchored to a PDF text quote and page, stored in the note. */

import { locateEmbeddedJsonComment, stringifyForComment } from './embeddedJsonComment'

export const PDF_MARKS_START = '<!-- fanotes-pdf-marks-v1'
export const PDF_MARKS_END = '-->'

export type PdfTextMark = {
  id: string
  page: number
  quote: string
  kind: 'highlight' | 'underline'
  /**
   * Only this occurrence of the quote on the page (0-based, counted at every
   * start). Absent: every occurrence, as marks were stored before. Erasing
   * part of a highlight writes the remaining parts with it, so a remnant does
   * not light up the same words elsewhere on the page.
   */
  nth?: number
  /**
   * Highlight colour as `#rrggbb`. Absent: the default yellow, as marks were stored before. Older apps ignore it
   * and paint their yellow.
   */
  color?: string
  /**
   * Exact anchor, read next to `nth`: up to CONTEXT_LENGTH non-space characters of page text just before and after the
   * quote. Readers that split or order a page's text differently still land on the chosen occurrence by matching
   * them; `nth` stays for apps that do not know them and as the fallback when neither matches.
   */
  pre?: string
  post?: string
}

/** A quote as the text layer paints it. */
export type PdfQuoteRef = Pick<PdfTextMark, 'quote' | 'nth' | 'color' | 'pre' | 'post'> & { id?: string; kind?: PdfTextMark['kind'] }

/** Characters of context stored on each side of a quote. */
export const CONTEXT_LENGTH = 16
/** The colour that is stored as "no colour" (the first swatch is the original yellow). */
export const PDF_MARK_COLORS = ['#facc15', '#f97316', '#22c55e', '#38bdf8', '#e879f9'] as const
export const PDF_MARK_DEFAULT_COLOR = PDF_MARK_COLORS[0]
const HEX_COLOR = /^#[0-9a-f]{6}$/iu
export const cleanMarkColor = (value: unknown): string | undefined => (
  typeof value === 'string' && HEX_COLOR.test(value.trim()) ? value.trim().toLowerCase() : undefined
)
const cleanContext = (value: unknown, side: 'pre' | 'post'): string | undefined => {
  if (typeof value !== 'string') return undefined
  const text = value.replace(/\s+/gu, '')
  if (!text) return undefined
  return side === 'pre' ? text.slice(-CONTEXT_LENGTH * 2) : text.slice(0, CONTEXT_LENGTH * 2)
}
/** Colour a stored mark is painted with (the default yellow when none is stored, or the first swatch). */
export const effectiveMarkColor = (color: string | undefined) => cleanMarkColor(color) ?? PDF_MARK_DEFAULT_COLOR

const QUOTE_MAX = 400
/**
 * Safety cap against a damaged or hostile file, far above anything a person marks: reading and writing never drop a
 * mark below it, so a note with many marks (older apps, other devices, erased pieces) keeps all of them when saved.
 */
export const PDF_MARKS_STORED_MAX = 20_000
/**
 * Marks a person can add to one note. Older apps read at most 400 marks of a file and write back only those, so the
 * limit leaves room below that for the pieces erasing makes. A new mark beyond it is refused, never a mark deleted.
 */
export const PDF_MARKS_ADD_MAX = 300

/** A new id; the serial keeps marks added in the same millisecond apart (the AI highlighter adds many at once). */
let pieceSerial = 0
const pieceId = () => {
  pieceSerial = (pieceSerial + 1) % 1_000_000
  return `mark-${Date.now().toString(36)}-${pieceSerial.toString(36)}`
}

const cleanQuote = (value: string) => value.replace(/\s+/gu, ' ').trim().slice(0, QUOTE_MAX)

export const readPdfMarks = (markdown: string): PdfTextMark[] => {
  const block = locateEmbeddedJsonComment(markdown, PDF_MARKS_START)
  if (!block) return []
  try {
    const parsed = JSON.parse(markdown.slice(block.jsonStart, block.jsonEnd)) as { marks?: unknown }
    if (!Array.isArray(parsed.marks)) return []
    return parsed.marks.flatMap((entry) => {
      if (!entry || typeof entry !== 'object') return []
      const mark = entry as Partial<PdfTextMark>
      const quote = typeof mark.quote === 'string' ? cleanQuote(mark.quote) : ''
      const page = Number(mark.page)
      if (!quote || !Number.isInteger(page) || page < 1 || page > 5_000) return []
      const nth = Number(mark.nth)
      const color = cleanMarkColor(mark.color)
      const pre = cleanContext(mark.pre, 'pre')
      const post = cleanContext(mark.post, 'post')
      return [{
        id: typeof mark.id === 'string' && mark.id.length < 80 ? mark.id : `mark-${page}-${quote.slice(0, 12)}`,
        page,
        quote,
        kind: mark.kind === 'underline' ? 'underline' as const : 'highlight' as const,
        ...(mark.nth !== undefined && Number.isInteger(nth) && nth >= 0 && nth < 100_000 ? { nth } : {}),
        ...(color ? { color } : {}),
        ...(pre ? { pre } : {}),
        ...(post ? { post } : {}),
      }]
    }).slice(0, PDF_MARKS_STORED_MAX)
  } catch {
    return []
  }
}

/** Limits the run of line breaks around `index` to one blank line. */
const collapseBlankLinesAt = (text: string, index: number) => {
  let from = index
  while (from > 0 && text[from - 1] === '\n') from -= 1
  let to = index
  while (to < text.length && text[to] === '\n') to += 1
  return to - from > 2 ? `${text.slice(0, from)}\n\n${text.slice(to)}` : text
}

export const writePdfMarks = (markdown: string, marks: readonly PdfTextMark[]) => {
  const existing = locateEmbeddedJsonComment(markdown, PDF_MARKS_START)
  const without = existing
    ? `${markdown.slice(0, existing.start)}${markdown.slice(existing.end)}`
    : markdown
  // Only the seam where the old block sat is tidied. A blanket collapse of every run of blank lines
  // used to rewrite the user's text (code blocks included) whenever the last mark was removed.
  const seam = existing ? existing.start : -1
  const payload = {
    marks: marks.slice(0, PDF_MARKS_STORED_MAX).map((mark) => ({
      id: mark.id,
      page: mark.page,
      quote: cleanQuote(mark.quote),
      kind: mark.kind,
      ...(mark.nth !== undefined ? { nth: mark.nth } : {}),
      ...(cleanMarkColor(mark.color) ? { color: cleanMarkColor(mark.color) } : {}),
      ...(cleanContext(mark.pre, 'pre') ? { pre: cleanContext(mark.pre, 'pre') } : {}),
      ...(cleanContext(mark.post, 'post') ? { post: cleanContext(mark.post, 'post') } : {}),
    })).filter((mark) => mark.quote),
  }
  if (!payload.marks.length) return seam < 0 ? without : collapseBlankLinesAt(without, seam)
  const block = `\n${PDF_MARKS_START}\n${stringifyForComment(payload)}\n${PDF_MARKS_END}\n`
  return `${without.replace(/\s*$/u, '')}${block}`
}

/** What `addPdfMark` needs: the quote, and the exact occurrence when the user selected one. */
export type PdfMarkInput = {
  page: number
  quote: string
  kind?: PdfTextMark['kind']
  nth?: number
  color?: string
  pre?: string
  post?: string
}

export const addPdfMark = (
  marks: readonly PdfTextMark[],
  input: PdfMarkInput,
): PdfTextMark[] => {
  const quote = cleanQuote(input.quote)
  if (!quote || input.page < 1) return [...marks]
  const kind = input.kind ?? 'highlight'
  // The default yellow is stored as "no colour", so such a mark is the one older apps wrote.
  const picked = cleanMarkColor(input.color)
  const color = picked && picked !== PDF_MARK_DEFAULT_COLOR ? picked : undefined
  const nth = input.nth !== undefined && Number.isInteger(input.nth) && input.nth >= 0 ? input.nth : undefined
  const pre = cleanContext(input.pre, 'pre')
  const post = cleanContext(input.post, 'post')
  const same = (mark: PdfTextMark) => mark.page === input.page && mark.quote === quote && mark.nth === nth
  const known = marks.find(same)
  if (known) {
    // The same passage again: only its colour (and anchor) can differ.
    if (known.color === color && known.kind === kind) return [...marks]
    return marks.map((mark) => (mark === known ? { ...mark, kind, ...(pre ? { pre } : {}), ...(post ? { post } : {}), color } : mark)).map(dropUndefinedColor)
  }
  // Never drop an existing mark to make room: the new one is refused.
  if (marks.length >= PDF_MARKS_ADD_MAX) return [...marks]
  return [...marks, {
    id: pieceId(),
    page: input.page,
    quote,
    kind,
    ...(nth !== undefined ? { nth } : {}),
    ...(color ? { color } : {}),
    ...(pre ? { pre } : {}),
    ...(post ? { post } : {}),
  }]
}

/** True when `inputs` fit in the note: the passages that are marked already take no room. */
export const pdfMarksHaveRoom = (marks: readonly PdfTextMark[], inputs: ReadonlyArray<Pick<PdfMarkInput, 'page' | 'quote' | 'nth'>>) => {
  const fresh = new Set<string>()
  for (const input of inputs) {
    const quote = cleanQuote(input.quote)
    if (!quote || marks.some((mark) => mark.page === input.page && mark.quote === quote && mark.nth === input.nth)) continue
    fresh.add(`${input.page}\u0000${input.nth ?? ''}\u0000${quote}`)
  }
  return marks.length + fresh.size <= PDF_MARKS_ADD_MAX
}

const dropUndefinedColor = (mark: PdfTextMark): PdfTextMark => {
  if (mark.color !== undefined) return mark
  const { color: _color, ...rest } = mark
  return rest
}

/** Sets the colour of one mark (null or the default yellow: back to "no colour"). */
export const recolorPdfMark = (marks: readonly PdfTextMark[], id: string, color: string | null): PdfTextMark[] => {
  const picked = color ? cleanMarkColor(color) : undefined
  const stored = picked && picked !== PDF_MARK_DEFAULT_COLOR ? picked : undefined
  return marks.map((mark) => (mark.id === id ? dropUndefinedColor({ ...mark, color: stored }) : mark))
}

export const removePdfMark = (marks: readonly PdfTextMark[], id: string): PdfTextMark[] => marks.filter((mark) => mark.id !== id)

/** Page text as the text layer joins it, and the leaf span of every character (-1: the joining space). */
export const pageTextIndex = (spanTexts: readonly string[]) => {
  const spanAt: number[] = []
  /** UTF-16 offset of every character inside its span's raw text (-1: the joining space). */
  const rawAt: number[] = []
  let norm = ''
  spanTexts.forEach((raw, index) => {
    const text = raw.replace(/\s+/gu, ' ').trim()
    if (!text) return
    if (norm && !norm.endsWith(' ')) {
      norm += ' '
      spanAt.push(-1)
      rawAt.push(-1)
    }
    // Walk the raw text along the collapsed text to find each character's offset.
    let offset = raw.search(/\S/u)
    let previousSpace = false
    for (const char of text) {
      if (char === ' ' && !previousSpace && /\s/u.test(raw[offset] ?? '')) {
        // A collapsed whitespace run counts as one character.
        norm += char
        spanAt.push(index)
        rawAt.push(offset)
        while (offset < raw.length && /\s/u.test(raw[offset])) offset += 1
        previousSpace = true
        continue
      }
      previousSpace = false
      norm += char
      // One entry per UTF-16 unit, so an index into `norm` is an index here too.
      for (let unit = 0; unit < char.length; unit += 1) {
        spanAt.push(index)
        rawAt.push(offset + unit)
      }
      offset += char.length
    }
  })
  return { norm, spanAt, rawAt }
}

type PageIndex = ReturnType<typeof pageTextIndex>

const quoteRef = (quote: string | PdfQuoteRef): PdfQuoteRef => (typeof quote === 'string' ? { quote } : quote)

/** Every start of `needle` in `norm`, overlapping ones included. */
export const quoteStarts = (norm: string, needle: string) => {
  const starts: number[] = []
  let at = norm.indexOf(needle)
  while (at >= 0) {
    starts.push(at)
    at = norm.indexOf(needle, at + 1)
  }
  return starts
}

type StrippedCache = { value?: ReturnType<typeof strippedText> }

/** Non-space characters of the page text, how many of them lie before each position of `norm`, and where each one is. */
const strippedText = (norm: string) => {
  const before: number[] = new Array(norm.length + 1)
  const normOf: number[] = []
  let stripped = ''
  for (let index = 0; index < norm.length; index += 1) {
    before[index] = stripped.length
    if (norm[index] !== ' ') {
      stripped += norm[index]
      normOf.push(index)
    }
  }
  before[norm.length] = stripped.length
  return { stripped, before, normOf }
}

const commonSuffix = (left: string, right: string) => {
  let length = 0
  while (length < left.length && length < right.length && left[left.length - 1 - length] === right[right.length - 1 - length]) length += 1
  return length
}

const commonPrefix = (left: string, right: string) => {
  let length = 0
  while (length < left.length && length < right.length && left[length] === right[length]) length += 1
  return length
}

/** The context stored next to a quote that starts at `start` and is `length` long in `norm`. */
export const contextAround = (norm: string, start: number, length: number) => {
  const { stripped, before } = strippedText(norm)
  const from = before[start]
  const to = before[Math.min(norm.length, start + length)]
  return {
    pre: stripped.slice(Math.max(0, from - CONTEXT_LENGTH), from),
    post: stripped.slice(to, to + CONTEXT_LENGTH),
  }
}

/**
 * The occurrence an exact anchor points at, read on the page text without its spaces (another reader may join glyph
 * runs with or without a space, or cut a line elsewhere): the one whose surroundings match the stored context best
 * (the longest shared run on both sides), the nearest to `nth` on a tie. Null when no occurrence has any context in
 * common, so the caller falls back to `nth` alone.
 */
const anchoredOccurrence = (norm: string, needle: string, ref: PdfQuoteRef, cache: StrippedCache) => {
  const pre = ref.pre ?? ''
  const post = ref.post ?? ''
  const bare = needle.replace(/ /gu, '')
  if (!bare || (!pre && !post)) return null
  cache.value ??= strippedText(norm)
  const { stripped, normOf } = cache.value
  let best = -1
  let bestRank = 0
  let bestScore = 0
  let rank = 0
  for (let at = stripped.indexOf(bare); at >= 0; at = stripped.indexOf(bare, at + 1), rank += 1) {
    const end = at + bare.length
    const score = commonSuffix(pre, stripped.slice(Math.max(0, at - pre.length), at)) + commonPrefix(post, stripped.slice(end, end + post.length))
    const nearer = best >= 0 && score === bestScore && ref.nth !== undefined && Math.abs(rank - ref.nth) < Math.abs(bestRank - ref.nth)
    if (score > bestScore || nearer) {
      best = at
      bestRank = rank
      bestScore = score
    }
  }
  if (best < 0) return null
  const start = normOf[best]
  return { start, needle: norm.slice(start, normOf[best + bare.length - 1] + 1) }
}

/** Starts a mark paints (and the text it covers there): its one occurrence, or every non-overlapping one. */
const paintedStarts = (norm: string, ref: PdfQuoteRef, cache: StrippedCache = {}) => {
  const needle = ref.quote.replace(/\s+/gu, ' ').trim()
  // One character is a mark too, but only on an exact occurrence: "e" for every e on the page is never meant.
  if (needle.length < (ref.nth !== undefined ? 1 : 2)) return { needle, starts: [] as number[] }
  if (ref.nth !== undefined || ref.pre || ref.post) {
    const anchored = anchoredOccurrence(norm, needle, ref, cache)
    if (anchored) return { needle: anchored.needle, starts: [anchored.start] }
    const at = ref.nth === undefined ? undefined : quoteStarts(norm, needle)[ref.nth]
    return { needle, starts: at === undefined ? [] : [at] }
  }
  const starts: number[] = []
  let from = 0
  while (from < norm.length) {
    const at = norm.indexOf(needle, from)
    if (at < 0) break
    starts.push(at)
    from = at + needle.length
  }
  return { needle, starts }
}

/**
 * Spans that cover a stored quote. The quote marks that passage.
 * A shorter span is not marked just because its text also occurs inside the quote.
 */
export const spanIndexesForQuotes = (spanTexts: readonly string[], quotes: ReadonlyArray<string | PdfQuoteRef>): number[] => {
  const { norm, spanAt } = pageTextIndex(spanTexts)
  const cache: StrippedCache = {}
  const hit = new Set<number>()
  for (const quote of quotes) {
    const { needle, starts } = paintedStarts(norm, quoteRef(quote), cache)
    for (const at of starts) {
      for (let cursor = at; cursor < at + needle.length; cursor += 1) {
        const span = spanAt[cursor]
        if (span >= 0) hit.add(span)
      }
    }
  }
  return [...hit].sort((left, right) => left - right)
}

/** One painted piece of a leaf span: raw characters [from, to), in the colour of the mark that owns it. */
export type PdfMarkSegment = { from: number; to: number; color?: string; kind: 'highlight' | 'underline'; id?: string }

/**
 * What is painted on each leaf span: per span index the pieces in text order. Where marks overlap, the one later in
 * the list wins every shared character (the mark added last is on top); the pieces of the others stay where they are
 * not covered. Exactly the marked characters are painted, so a mark can be one letter or end inside a word.
 */
export const markSegmentsForQuotes = (
  spanTexts: readonly string[],
  quotes: ReadonlyArray<string | PdfQuoteRef>,
): Map<number, PdfMarkSegment[]> => {
  const { norm, spanAt, rawAt } = pageTextIndex(spanTexts)
  const cache: StrippedCache = {}
  const refs = quotes.map(quoteRef)
  const owner: number[] = new Array(norm.length).fill(-1)
  refs.forEach((ref, rank) => {
    const { needle, starts } = paintedStarts(norm, ref, cache)
    for (const at of starts) {
      for (let cursor = at; cursor < at + needle.length; cursor += 1) owner[cursor] = rank
    }
  })
  const segments = new Map<number, PdfMarkSegment[]>()
  let open: { span: number; rank: number; segment: PdfMarkSegment } | null = null
  for (let cursor = 0; cursor < norm.length; cursor += 1) {
    const span = spanAt[cursor]
    const rank = owner[cursor]
    if (span < 0) continue
    if (rank < 0) {
      open = null
      continue
    }
    if (open && open.span === span && open.rank === rank) {
      open.segment.to = rawAt[cursor] + 1
      continue
    }
    const ref = refs[rank]
    const segment: PdfMarkSegment = {
      from: rawAt[cursor],
      to: rawAt[cursor] + 1,
      kind: ref.kind ?? 'highlight',
      ...(ref.color ? { color: ref.color } : {}),
      ...(ref.id ? { id: ref.id } : {}),
    }
    const list = segments.get(span) ?? []
    list.push(segment)
    segments.set(span, list)
    open = { span, rank, segment }
  }
  return segments
}

/**
 * Where a quote covers each span: raw character range [from, to) per span index (the union per span).
 * Kept for readers that only need to know which part of a run is touched; painting uses `markSegmentsForQuotes`.
 */
export const spanRangesForQuotes = (
  spanTexts: readonly string[],
  quotes: ReadonlyArray<string | PdfQuoteRef>,
): Map<number, { from: number; to: number }> => {
  const ranges = new Map<number, { from: number; to: number }>()
  for (const [span, list] of markSegmentsForQuotes(spanTexts, quotes)) {
    ranges.set(span, { from: Math.min(...list.map((item) => item.from)), to: Math.max(...list.map((item) => item.to)) })
  }
  return ranges
}

/**
 * Takes the highlight off the characters of `page` for which `erased(index)` holds (an index into the page text as
 * `pageTextIndex` joins it) and nothing else. A mark that only partly lies on them keeps the rest of its passage,
 * pinned to that occurrence. Returns `marks` itself when no mark lay on them.
 */
const unmarkPdfChars = (
  marks: readonly PdfTextMark[],
  page: number,
  spanTexts: readonly string[],
  erased: (cursor: number, index: PageIndex) => boolean,
): readonly PdfTextMark[] => {
  if (!marks.some((mark) => mark.page === page)) return marks
  const index = pageTextIndex(spanTexts)
  const { norm } = index
  const cache: StrippedCache = {}
  let changed = false
  const next: PdfTextMark[] = []
  for (const mark of marks) {
    if (mark.page !== page) {
      next.push(mark)
      continue
    }
    const { needle, starts } = paintedStarts(norm, mark, cache)
    const touched = (at: number) => {
      for (let cursor = at; cursor < at + needle.length; cursor += 1) {
        if (erased(cursor, index)) return true
      }
      return false
    }
    if (!starts.some(touched)) {
      next.push(mark)
      continue
    }
    changed = true
    const keep = (start: number, end: number) => {
      while (start < end && norm[start] === ' ') start += 1
      while (end > start && norm[end - 1] === ' ') end -= 1
      const quote = norm.slice(start, end)
      if (!quote) return
      const nth = quoteStarts(norm, quote).indexOf(start)
      if (nth < 0) return
      const context = contextAround(norm, start, quote.length)
      next.push({
        id: pieceId(),
        page,
        quote,
        kind: mark.kind,
        nth,
        ...(mark.color ? { color: mark.color } : {}),
        ...(context.pre ? { pre: context.pre } : {}),
        ...(context.post ? { post: context.post } : {}),
      })
    }
    for (const at of starts) {
      if (!touched(at)) {
        // Another occurrence of the same words keeps its highlight.
        keep(at, at + needle.length)
        continue
      }
      let run = -1
      for (let cursor = at; cursor <= at + needle.length; cursor += 1) {
        const gone = cursor === at + needle.length || erased(cursor, index)
        if (gone) {
          if (run >= 0) keep(run, cursor)
          run = -1
        } else if (run < 0) {
          run = cursor
        }
      }
    }
  }
  return changed ? next : marks
}

/**
 * Takes the highlight off the leaf spans `erasedSpans` of `page` and nothing
 * else. A mark that only partly lies on them keeps the rest of its passage,
 * pinned to that occurrence. Returns `marks` itself when no mark lay on them.
 */
export const unmarkPdfSpans = (
  marks: readonly PdfTextMark[],
  page: number,
  spanTexts: readonly string[],
  erasedSpans: Iterable<number>,
): readonly PdfTextMark[] => {
  const erased = new Set(erasedSpans)
  if (!erased.size) return marks
  return unmarkPdfChars(marks, page, spanTexts, (cursor, index) => erased.has(index.spanAt[cursor]))
}

/** Raw character range [from, to) of one leaf span. */
export type SpanCharRange = { span: number; from: number; to: number }

/**
 * Takes the highlight off the given pieces of leaf spans (raw character ranges, what the eraser disk touched) and
 * nothing else. Like `unmarkPdfSpans`, with the span cut to the touched piece.
 */
export const unmarkPdfSpanRanges = (
  marks: readonly PdfTextMark[],
  page: number,
  spanTexts: readonly string[],
  ranges: readonly SpanCharRange[],
): readonly PdfTextMark[] => {
  if (!ranges.length) return marks
  return unmarkPdfChars(marks, page, spanTexts, (cursor, index) => {
    const span = index.spanAt[cursor]
    const at = index.rawAt[cursor]
    return span >= 0 && ranges.some((range) => range.span === span && at >= range.from && at < range.to)
  })
}

/** Takes the highlight off exactly the page-text characters [from, to) (what a selection covers). */
export const unmarkPdfRange = (
  marks: readonly PdfTextMark[],
  page: number,
  spanTexts: readonly string[],
  from: number,
  to: number,
): readonly PdfTextMark[] => unmarkPdfChars(marks, page, spanTexts, (cursor) => cursor >= from && cursor < to)

/** Per character of a page's text [from, to): the colour of the mark on top, or null for plain text (and joining spaces). */
export const markColorsInRange = (
  spanTexts: readonly string[],
  quotes: ReadonlyArray<PdfQuoteRef>,
  from: number,
  to: number,
): Array<string | null | undefined> => {
  const { norm, spanAt } = pageTextIndex(spanTexts)
  const cache: StrippedCache = {}
  const found: Array<string | null | undefined> = []
  const top: Array<number> = new Array(norm.length).fill(-1)
  quotes.forEach((ref, rank) => {
    const { needle, starts } = paintedStarts(norm, ref, cache)
    for (const at of starts) {
      for (let cursor = at; cursor < at + needle.length; cursor += 1) top[cursor] = rank
    }
  })
  for (let cursor = from; cursor < Math.min(to, norm.length); cursor += 1) {
    if (spanAt[cursor] < 0 || norm[cursor] === ' ') continue
    found.push(top[cursor] < 0 ? null : (quotes[top[cursor]].color ?? undefined))
  }
  return found
}
