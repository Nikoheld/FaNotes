/**
 * A text selection in the PDF text layers, read as exact marks: the characters the user selected, per page, and
 * nothing else. The selection's text is not used (it is not the page text: line breaks, hyphens and the order differ);
 * the range is walked along the layer's glyph runs instead, so one letter, a part of a word, several lines, two
 * columns and several pages all come out as the passage that was covered.
 */

import { pdfTextLeafSpans } from './pdfMarkErase'
import { contextAround, pageTextIndex, quoteStarts, type PdfMarkInput } from './pdfTextMarks'

/** Longest quote stored in one mark (see `cleanQuote`); a longer passage is stored as several marks. */
const QUOTE_LIMIT = 400

export type PageSelection = {
  page: number
  /** Text of every leaf run of the page, in text-layer order. */
  spanTexts: string[]
  /** Selected characters [from, to) of the page text (as `pageTextIndex` joins it), spaces at both ends trimmed. */
  from: number
  to: number
  /** The marks that cover them. */
  marks: PdfMarkInput[]
}

/** UTF-16 offset of the boundary point (`node`, `offset`) inside `span`'s text. */
const offsetInSpan = (span: HTMLElement, node: Node, offset: number) => {
  const probe = document.createRange()
  probe.setStart(span, 0)
  probe.setEnd(node, offset)
  return probe.toString().length
}

/** The selected raw character range [from, to) of one leaf run, or null when the selection does not reach it. */
const rangeInSpan = (range: Range, span: HTMLElement): [number, number] | null => {
  if (!range.intersectsNode(span)) return null
  const length = (span.textContent ?? '').length
  const from = span.contains(range.startContainer) ? offsetInSpan(span, range.startContainer, range.startOffset) : 0
  const to = span.contains(range.endContainer) ? offsetInSpan(span, range.endContainer, range.endOffset) : length
  return to > from ? [from, to] : null
}

/** The marks for one page's selected characters [from, to) of `norm`. */
const marksFor = (page: number, norm: string, from: number, to: number): PdfMarkInput[] => {
  const marks: PdfMarkInput[] = []
  let start = from
  while (start < to) {
    let end = Math.min(to, start + QUOTE_LIMIT)
    // Spaces at the cut or the ends are not part of a quote (it is trimmed when stored).
    while (start < end && norm[start] === ' ') start += 1
    while (end > start && norm[end - 1] === ' ') end -= 1
    if (end > start) {
      const quote = norm.slice(start, end)
      const nth = quoteStarts(norm, quote).indexOf(start)
      const context = contextAround(norm, start, quote.length)
      marks.push({ page, quote, nth: nth < 0 ? undefined : nth, pre: context.pre, post: context.post })
    }
    start = Math.max(end, start + 1)
  }
  return marks
}

/** Every PDF page the selection touches with the characters it covers there. Empty for a collapsed selection. */
export const pageSelections = (selection: Selection | null, root: ParentNode = document): PageSelection[] => {
  if (!selection || selection.isCollapsed || !selection.rangeCount) return []
  const range = selection.getRangeAt(0)
  const found: PageSelection[] = []
  for (const pageNode of root.querySelectorAll<HTMLElement>('[data-pdf-page]')) {
    const page = Number(pageNode.getAttribute('data-pdf-page'))
    const textHost = pageNode.querySelector<HTMLElement>('.pdf-note-text-layer')
    if (!Number.isInteger(page) || page < 1 || !textHost || !range.intersectsNode(textHost)) continue
    const leaves = pdfTextLeafSpans(textHost)
    const spanTexts = leaves.map((span) => span.textContent ?? '')
    const covered = new Map<number, [number, number]>()
    leaves.forEach((span, index) => {
      const part = rangeInSpan(range, span)
      if (part) covered.set(index, part)
    })
    if (!covered.size) continue
    const { norm, spanAt, rawAt } = pageTextIndex(spanTexts)
    let first = -1
    let last = -1
    for (let cursor = 0; cursor < norm.length; cursor += 1) {
      const part = covered.get(spanAt[cursor])
      if (!part || norm[cursor] === ' ' || rawAt[cursor] < part[0] || rawAt[cursor] >= part[1]) continue
      if (first < 0) first = cursor
      last = cursor
    }
    if (first < 0) continue
    const marks = marksFor(page, norm, first, last + 1)
    if (marks.length) found.push({ page, spanTexts, from: first, to: last + 1, marks })
  }
  return found
}
