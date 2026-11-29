/**
 * In-document find for PDF notes: one result list over the PDF text layer, OCR text of scanned pages, the
 * handwriting transcript, text boxes and study annotations. Pure functions; PdfNoteView / usePdfFind do the painting.
 */

export type PdfFindQuery = {
  search: string
  replace: string
  caseSensitive: boolean
  wholeWord: boolean
  regexp: boolean
}

export const EMPTY_PDF_FIND_QUERY: PdfFindQuery = { search: '', replace: '', caseSensitive: false, wholeWord: false, regexp: false }

export type PdfFindSource = 'text' | 'ocr' | 'ink' | 'field' | 'annotation'

export type PdfFindHit = {
  page: number
  source: PdfFindSource
  /** Order of this hit among the hits of the same source on the same page (text layer: the n-th match on the page). */
  ordinal: number
  /** Character range in the searched string (text boxes: in the box text). */
  start: number
  end: number
  /** Text box id (source 'field'). */
  fieldId?: string
  /** Page position, 0..1 of the displayed page, when the source knows one (annotations, estimated for handwriting). */
  x?: number
  y?: number
}

export const PDF_FIND_LIMIT = 999

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')

/** A global matcher for the query, or null when the field is empty or the pattern is invalid. */
export const compilePdfFind = (query: PdfFindQuery): RegExp | null | 'invalid' => {
  if (!query.search) return null
  try {
    const source = query.regexp ? query.search : escapeRegExp(query.search)
    // The whole-word wrapper must not repair a broken pattern (`a)(b` is valid once wrapped in a group).
    if (query.regexp) new RegExp(source, 'u')
    const body = query.wholeWord ? `(?<![\\p{L}\\p{N}_])(?:${source})(?![\\p{L}\\p{N}_])` : source
    const pattern = new RegExp(body, `gu${query.caseSensitive ? '' : 'i'}`)
    // A pattern that matches the empty string would never advance; treat it as no match.
    return pattern
  } catch {
    return 'invalid'
  }
}

/** All non-empty matches of `pattern` in `text`, up to `limit`. */
export const pdfFindRanges = (text: string, pattern: RegExp, limit: number): Array<{ start: number; end: number }> => {
  const found: Array<{ start: number; end: number }> = []
  if (!text || limit < 1) return found
  pattern.lastIndex = 0
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    if (match[0].length === 0) {
      pattern.lastIndex += 1
      continue
    }
    found.push({ start: match.index, end: match.index + match[0].length })
    if (found.length >= limit) break
  }
  pattern.lastIndex = 0
  return found
}

/** The text a page's items add up to. It is the same join the DOM text layer gets (see `pdfLeafText`). */
export const pdfItemsFindText = (items: readonly unknown[]): string => items
  .map((item) => (item && typeof item === 'object' && 'str' in item && typeof item.str === 'string' ? item.str : ''))
  .filter((value) => value !== '')
  .join(' ')

/** Text layer runs joined as `pdfItemsFindText` joins items, with the offset where every run starts. */
export const pdfLeafText = (runs: readonly string[]): { text: string; starts: number[] } => {
  const starts: number[] = []
  let text = ''
  runs.forEach((run, index) => {
    if (index > 0) text += ' '
    starts.push(text.length)
    text += run
  })
  return { text, starts }
}

/** Index of the run that holds `offset` (an offset on the joining space belongs to the run before it). */
export const pdfLeafIndexAt = (starts: readonly number[], offset: number): number => {
  let low = 0
  let high = starts.length - 1
  while (low < high) {
    const mid = (low + high + 1) >> 1
    if (starts[mid] <= offset) low = mid
    else high = mid - 1
  }
  return low
}

export type PdfFindAnnotationText = { page: number; text: string; x: number; y: number }

export type PdfFindFieldText = { id: string; page: number; text: string; x: number; y: number }

/** Page of a handwriting transcript line: the position in the document when the line has one, else its place in the list. */
export const transcriptLinePosition = (lineIndex: number, lineCount: number, y: number | null) => {
  if (y !== null) return Math.min(1, Math.max(0, y))
  if (lineCount <= 1) return 0
  return Math.min(1, Math.max(0, lineIndex / (lineCount - 1)))
}

/** Hits in the sources that need no page rendering: text boxes, annotations and the handwriting transcript. */
export const syncPdfFindHits = (
  pattern: RegExp,
  sources: {
    pageCount: number
    fields: readonly PdfFindFieldText[]
    annotations: readonly PdfFindAnnotationText[]
    transcriptLines: ReadonlyArray<{ text: string; y: number | null }>
  },
  limit = PDF_FIND_LIMIT,
): PdfFindHit[] => {
  const hits: PdfFindHit[] = []
  const lastPage = Math.max(1, sources.pageCount)
  const clampPage = (page: number) => Math.min(lastPage, Math.max(1, Math.round(page) || 1))
  const perPage = new Map<string, number>()
  const next = (page: number, source: PdfFindSource) => {
    const key = `${page}:${source}`
    const value = perPage.get(key) ?? 0
    perPage.set(key, value + 1)
    return value
  }
  for (const field of sources.fields) {
    const page = clampPage(field.page)
    for (const range of pdfFindRanges(field.text, pattern, limit - hits.length)) {
      hits.push({ page, source: 'field', ordinal: next(page, 'field'), ...range, fieldId: field.id, x: field.x, y: field.y })
    }
    if (hits.length >= limit) return hits
  }
  for (const note of sources.annotations) {
    const page = clampPage(note.page)
    for (const range of pdfFindRanges(note.text, pattern, limit - hits.length)) {
      hits.push({ page, source: 'annotation', ordinal: next(page, 'annotation'), ...range, x: note.x, y: note.y })
    }
    if (hits.length >= limit) return hits
  }
  const lines = sources.transcriptLines
  lines.forEach((line, index) => {
    if (hits.length >= limit) return
    const y = transcriptLinePosition(index, lines.length, line.y)
    // A transcript position runs over the whole document: it picks the page and the place on it.
    const along = y * lastPage
    const page = clampPage(Math.min(lastPage - 1, Math.floor(along)) + 1)
    const inPage = Math.min(1, Math.max(0, along - (page - 1)))
    for (const range of pdfFindRanges(line.text, pattern, limit - hits.length)) {
      hits.push({ page, source: 'ink', ordinal: next(page, 'ink'), ...range, y: inPage })
    }
  })
  return hits
}

const SOURCE_RANK: Record<PdfFindSource, number> = { text: 0, ocr: 0, field: 1, annotation: 2, ink: 3 }

/** One list in reading order: by page, then text layer / OCR, text boxes, annotations, handwriting. */
export const sortPdfFindHits = (hits: PdfFindHit[]): PdfFindHit[] => hits.sort((a, b) => (
  a.page - b.page || SOURCE_RANK[a.source] - SOURCE_RANK[b.source] || a.ordinal - b.ordinal || a.start - b.start
))

/** "3 von 12", "Keine Treffer", "12+" (list cut at the limit) or "Ungültiger Ausdruck". */
export const pdfFindStatus = (query: PdfFindQuery, pattern: RegExp | null | 'invalid', total: number, index: number, scanning: boolean): string => {
  if (!query.search) return ''
  if (pattern === 'invalid') return 'Ungültiger Ausdruck'
  if (!total) return scanning ? 'Sucht …' : 'Keine Treffer'
  const shown = total >= PDF_FIND_LIMIT ? `${PDF_FIND_LIMIT}+` : scanning ? `${total}+` : String(total)
  return `${index + 1} von ${shown}`
}

/** The text of a text box with the matches of `hits` (all in that box) replaced; later ranges first so offsets stay valid. */
export const replaceInText = (
  text: string,
  ranges: ReadonlyArray<{ start: number; end: number }>,
  replacement: (matched: string, range: { start: number; end: number }) => string,
): string => {
  let result = text
  for (const range of [...ranges].sort((a, b) => b.start - a.start)) {
    result = `${result.slice(0, range.start)}${replacement(text.slice(range.start, range.end), range)}${result.slice(range.end)}`
  }
  return result
}

/**
 * The replacement text for the match at `range` in `text`. A regular expression is evaluated again at that place of
 * the whole string (sticky), so lookbehind, lookahead and anchors behave as they did while searching and `$1`, `$&`
 * and `$<name>` expand; plain searches use `template` as it is.
 */
export const pdfReplacementAt = (text: string, range: { start: number; end: number }, pattern: RegExp, query: PdfFindQuery): string => {
  if (!query.regexp) return query.replace
  try {
    const sticky = new RegExp(pattern.source, pattern.flags.replace('g', '') + 'y')
    sticky.lastIndex = range.start
    if (!sticky.test(text)) return query.replace
    sticky.lastIndex = range.start
    const replaced = text.replace(sticky, query.replace)
    return replaced.slice(range.start, replaced.length - (text.length - range.end))
  } catch {
    return query.replace
  }
}

/** Replace-all over text boxes: every match in every box, independent of how far the page scan has come. */
export const pdfReplaceAllInFields = (pattern: RegExp, fields: readonly PdfFindFieldText[], query: PdfFindQuery): Array<{ id: string; text: string }> => {
  const changed: Array<{ id: string; text: string }> = []
  for (const field of fields) {
    const ranges = pdfFindRanges(field.text, pattern, Number.MAX_SAFE_INTEGER)
    if (!ranges.length) continue
    changed.push({ id: field.id, text: replaceInText(field.text, ranges, (_matched, range) => pdfReplacementAt(field.text, range, pattern, query)) })
  }
  return changed
}
