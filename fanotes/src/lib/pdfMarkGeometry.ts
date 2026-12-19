/**
 * Where a page's marks lie along its text items, for painters that have no text layer to paint into (the exported PDF,
 * preview.pdf, the web viewer and the shared-note page). The same marks the app paints, character exact: per text item
 * the marked piece as a fraction of the item's width, in the colour of the mark that is on top.
 */

import { markSegmentsForQuotes, type PdfTextMark } from './pdfTextMarks'

export type PdfMarkPiece = {
  /** Index of the text item. */
  item: number
  /** The marked piece along the item's width, 0..1. */
  start: number
  end: number
  kind: 'highlight' | 'underline'
  /** `#rrggbb`; absent: the default yellow. */
  color?: string
}

/** Advance widths of printable ASCII in Helvetica, per 1000 em (from the standard AFM), starting at the space. */
const ASCII_ADVANCE = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556,
  556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
]

const advance = (char: string) => {
  const code = char.charCodeAt(0)
  return code >= 32 && code <= 126 ? ASCII_ADVANCE[code - 32] : 556
}

/** Share of the run's width that lies before character offset `at`. The glyphs of a run are scaled to the run's width, so shares are what is known. */
const shareBefore = (text: string, at: number) => {
  let total = 0
  let before = 0
  for (let index = 0; index < text.length; index += 1) {
    const width = advance(text[index])
    total += width
    if (index < at) before += width
  }
  return total > 0 ? before / total : 0
}

/** The marked pieces of a page's text items, in item order. Marks later in the list are on top where they overlap. */
export const pdfMarkPieces = (items: ReadonlyArray<{ str: string }>, marks: readonly PdfTextMark[]): PdfMarkPiece[] => {
  const pieces: PdfMarkPiece[] = []
  const segments = markSegmentsForQuotes(items.map((item) => item.str), marks)
  for (const [item, list] of [...segments].sort((left, right) => left[0] - right[0])) {
    const text = items[item]?.str ?? ''
    if (!text.trim()) continue
    for (const segment of list) {
      const whole = !text.slice(0, segment.from).trim() && !text.slice(segment.to).trim()
      pieces.push({
        item,
        start: whole ? 0 : shareBefore(text, segment.from),
        end: whole ? 1 : shareBefore(text, segment.to),
        kind: segment.kind,
        ...(segment.color ? { color: segment.color } : {}),
      })
    }
  }
  return pieces
}
