/**
 * "Insert PDF" into an existing note: the parts that need no PDF library (page ranges, the marker line, file sniffing),
 * so the app's main bundle can use them. The page cutting is in pdfInsert.ts.
 *
 * Background:
 *
 * - Markdown and handwriting (.famd) notes keep the pages as a PDF worksheet: the chosen pages are cut into their own
 *   PDF, stored as `.fanotes/worksheets/<id>.pdf` (+ `<id>.json`, the same files a worksheet has always had) and
 *   linked by a `<!-- fanotes-worksheet:<id> -->` line at the cursor. Older builds and the Android app already draw
 *   such a worksheet, so they show exactly the inserted pages.
 * - A PDF note takes the pages at the end of its own PDF (`appendPdfPages`): the old pages keep their numbers, so the
 *   ink, text boxes and marks stay where they are.
 */

/** Pages one insert may add: the worksheet viewer lays out at most this many page boxes. */
export const PDF_INSERT_MAX_PAGES = 500

/** "Als Bilder" turns each page into a picture; that many pages at most (memory and note size). */
export const PDF_INSERT_MAX_IMAGE_PAGES = 40

export const ENCRYPTED_INSERT_MESSAGE = 'Passwortgeschützte PDFs lassen sich nicht einfügen. Entferne zuerst den Passwortschutz.'

export type PageRangeResult =
  | { ok: true; pages: number[] }
  | { ok: false; reason: 'empty' | 'syntax' | 'range' | 'too-many' }

/**
 * Reads "all", "3", "1-4, 7" or "5-" (to the last page) into sorted, unique, 1-based page numbers. A range written
 * backwards ("5-3") counts as 3-5. Anything outside 1..pageCount is an error, not silently cut.
 */
export const parsePageRange = (text: string, pageCount: number, maxPages = PDF_INSERT_MAX_PAGES): PageRangeResult => {
  const count = Math.max(0, Math.floor(pageCount))
  const source = text.trim().toLocaleLowerCase('en-US')
  const every = () => Array.from({ length: count }, (_, index) => index + 1)
  if (count < 1) return { ok: false, reason: 'empty' }
  if (!source || source === 'all' || source === 'alle' || source === '*') {
    return count > maxPages ? { ok: false, reason: 'too-many' } : { ok: true, pages: every() }
  }
  const wanted = new Set<number>()
  for (const token of source.split(/[\s,;]+/u).filter(Boolean)) {
    const match = /^(\d{1,6})?(?:\s*[-–—]\s*(\d{1,6})?)?$/u.exec(token)
    if (!match || (match[1] === undefined && match[2] === undefined)) return { ok: false, reason: 'syntax' }
    const hasDash = /[-–—]/u.test(token)
    let from = match[1] === undefined ? 1 : Number(match[1])
    let to = hasDash ? (match[2] === undefined ? count : Number(match[2])) : from
    if (from > to) [from, to] = [to, from]
    if (from < 1 || to > count) return { ok: false, reason: 'range' }
    for (let page = from; page <= to; page += 1) {
      wanted.add(page)
      if (wanted.size > maxPages) return { ok: false, reason: 'too-many' }
    }
  }
  if (!wanted.size) return { ok: false, reason: 'empty' }
  return { ok: true, pages: [...wanted].sort((a, b) => a - b) }
}

/** The pages as a short range text: [1,2,3,5] -> "1-3, 5". */
export const formatPageRange = (pages: readonly number[]): string => {
  const sorted = [...new Set(pages)].sort((a, b) => a - b)
  const parts: string[] = []
  for (let index = 0; index < sorted.length;) {
    let end = index
    while (end + 1 < sorted.length && sorted[end + 1] === sorted[end] + 1) end += 1
    parts.push(end > index ? `${sorted[index]}-${sorted[end]}` : String(sorted[index]))
    index = end + 1
  }
  return parts.join(', ')
}

export const isAllPages = (pages: readonly number[], pageCount: number) => pages.length === pageCount && pages.every((page, index) => page === index + 1)

const FAMD_BLOCK = /(?:^|\n)<!--\s*fanotes-famd:v1/u
const FENCE = /^\s{0,3}(`{3,}|~{3,})/u

const isTableRow = (line: string) => /^\s*\|.*\|\s*$/u.test(line)

/**
 * Where a marker line for `id` goes when the caret (or drop) is at `offset` of `content`: on its own line after the
 * line (and after the code fence or table) the caret is in, never inside the trailing .famd metadata. A note that
 * already has the marker is returned unchanged (`insertText` empty).
 */
export const placeWorksheetMarker = (content: string, id: string, offset: number): { content: string; insertAt: number; insertText: string } => {
  if (!/^[a-zA-Z0-9_-]{1,96}$/u.test(id)) throw new Error('Ungültige Arbeitsblatt-Kennung.')
  const marker = `<!-- fanotes-worksheet:${id} -->`
  if (content.includes(marker)) return { content, insertAt: content.length, insertText: '' }
  const famdAt = content.search(FAMD_BLOCK)
  const limit = famdAt < 0 ? content.length : famdAt + (content[famdAt] === '\n' ? 1 : 0)
  const lines: Array<{ from: number; to: number }> = []
  for (let from = 0; from <= limit;) {
    const next = content.indexOf('\n', from)
    const to = next < 0 || next > limit ? limit : next
    lines.push({ from, to })
    if (to >= limit) break
    from = to + 1
  }
  const at = Math.min(Math.max(0, Math.floor(Number.isFinite(offset) ? offset : limit)), limit)
  let row = Math.max(0, lines.findIndex((line) => at >= line.from && at <= line.to))
  // Inside a fenced code block: after its closing fence (or the end of the note when it never closes).
  let open: { fence: string; row: number } | null = null
  for (let index = 0; index < lines.length; index += 1) {
    const text = content.slice(lines[index].from, lines[index].to)
    const match = FENCE.exec(text)
    if (!match) continue
    if (open === null) open = { fence: match[1], row: index }
    else if (match[1][0] === open.fence[0] && match[1].length >= open.fence.length && !text.replace(FENCE, '').trim()) {
      if (row >= open.row && row <= index) { row = index; open = null; break }
      open = null
    }
  }
  if (open !== null && row >= open.row) row = lines.length - 1
  // A table: after its last row.
  if (isTableRow(content.slice(lines[row].from, lines[row].to))) {
    while (row + 1 < lines.length && isTableRow(content.slice(lines[row + 1].from, lines[row + 1].to))) row += 1
  }
  const insertAt = lines[row].to
  const before = content.slice(0, insertAt)
  const after = content.slice(insertAt)
  const lead = before === '' ? '' : before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n'
  const insertText = `${lead}${marker}${after === '' || after.startsWith('<!--') ? '\n' : ''}`
  return { content: `${before}${insertText}${after}`, insertAt, insertText }
}

/** True for a file the user can insert: a PDF by type or, when the type is empty, by name. */
export const isPdfFileLike = (file: { name: string; type: string }) => file.type === 'application/pdf' || (!file.type && /\.pdf$/iu.test(file.name))

/** Lower-case hex SHA-256 of the bytes (Web Crypto; also in Node 20). */
export const sha256Hex = async (bytes: Uint8Array): Promise<string> => {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  const digest = await crypto.subtle.digest('SHA-256', copy)
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}
