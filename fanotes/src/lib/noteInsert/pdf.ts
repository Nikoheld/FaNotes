import { openPdfDocument } from '../pdfDocument'
import { pdfHasOwnRotation, pdfViewRotation } from '../pdfViewRotation'
import { spanRangesForQuotes, type PdfTextMark } from '../pdfTextMarks'
import { NoteInsertProblem } from './messages'
import type { NoteMarkRect } from './api'

const MARK_COLOR = '#ffe45c'

export type PdfFacts = { ratios: number[]; turned: boolean; markRects: NoteMarkRect[] }

type TextItem = { str: string; transform: number[]; width: number; height: number }

/**
 * Height over width of every page as the note shows it, whether pages carry a rotation, and where the note's text marks
 * lie (for a PDF that becomes a block of a typed note, whose marks are rectangles). Read by pdf.js like the view does.
 */
export const readPdfFacts = async (bytes: Uint8Array, { legacy = false, marks = [], cancelled }: { legacy?: boolean; marks?: readonly PdfTextMark[]; cancelled?: () => boolean } = {}): Promise<PdfFacts> => {
  let opened: Awaited<ReturnType<typeof openPdfDocument>>
  try {
    // pdf.js takes the buffer it is given: the caller keeps its own.
    opened = await openPdfDocument(bytes.slice())
  } catch (error) {
    throw new NoteInsertProblem((error as { name?: string } | null)?.name === 'PasswordException' ? 'protected-pdf' : 'damaged')
  }
  const { pdf, task } = opened
  try {
    const ratios: number[] = []
    const markRects: NoteMarkRect[] = []
    let turned = false
    for (let number = 1; number <= pdf.numPages; number += 1) {
      if (cancelled?.()) throw new NoteInsertProblem('cancelled')
      const page = await pdf.getPage(number)
      if (pdfHasOwnRotation([page])) turned = true
      const view = page.getViewport({ scale: 1, rotation: pdfViewRotation(page, 0, legacy) })
      ratios.push(view.height / Math.max(1, view.width))
      const own = marks.filter((mark) => mark.page === number)
      if (own.length) {
        const content = await page.getTextContent({ includeMarkedContent: true, disableNormalization: true })
        const items = content.items.filter((item): item is (typeof item & TextItem) => 'str' in item)
        for (const [index, range] of spanRangesForQuotes(items.map((item) => item.str), own)) {
          const item = items[index]
          const length = Math.max(1, item.str.length)
          const [a, b, c, d, e, f] = item.transform
          const along = Math.hypot(a, b) || 1
          const up = Math.hypot(c, d) || 1
          const height = item.height || up
          const corner = (advance: number, rise: number) => view.convertToViewportPoint(e + (a / along) * advance + (c / up) * rise, f + (b / along) * advance + (d / up) * rise) as [number, number]
          const points = [corner(item.width * range.from / length, -height * 0.22), corner(item.width * range.to / length, height * 0.92)]
          const left = Math.max(0, Math.min(points[0][0], points[1][0]) / view.width)
          const top = Math.max(0, Math.min(points[0][1], points[1][1]) / view.height)
          const right = Math.min(1, Math.max(points[0][0], points[1][0]) / view.width)
          const bottom = Math.min(1, Math.max(points[0][1], points[1][1]) / view.height)
          // Smaller ones are not stored (worksheet-document.cjs).
          if (right > left && bottom > top) markRects.push({ page: number, x: left, y: top, width: Math.max(0.004, right - left), height: Math.max(0.004, bottom - top), color: MARK_COLOR })
        }
      }
      page.cleanup()
    }
    return { ratios, turned, markRects }
  } finally {
    await task.destroy().catch(() => undefined)
  }
}
