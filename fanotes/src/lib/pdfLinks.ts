/**
 * Hyperlinks stored inside a PDF: web addresses, and jumps to another page
 * such as the entries of a table of contents.
 */
import { parseHyperlink } from './hyperlinks'

export type PdfLinkTarget = { page: number } | { url: string }

export type PdfLinkBox = {
  /** Percent of the shown page. */
  left: number
  top: number
  width: number
  height: number
  target: PdfLinkTarget
}

export type PdfLinkDocument = {
  numPages: number
  getDestination: (name: string) => Promise<unknown[] | null>
  getPageIndex: (ref: never) => Promise<number>
}

export type PdfLinkAnnotation = {
  subtype?: string
  rect?: number[]
  url?: string
  dest?: unknown
  action?: string
}

export const MAX_PDF_PAGE_LINKS = 400

/** 1-based page a PDF destination (named or explicit) points at. */
export const resolvePdfDestinationPage = async (pdf: PdfLinkDocument, dest: unknown): Promise<number | null> => {
  try {
    const explicit = typeof dest === 'string' ? await pdf.getDestination(dest) : dest
    if (!Array.isArray(explicit) || explicit[0] == null) return null
    if (typeof explicit[0] === 'number' && Number.isInteger(explicit[0])) {
      return Math.min(pdf.numPages, Math.max(1, explicit[0] + 1))
    }
    return (await pdf.getPageIndex(explicit[0] as never)) + 1
  } catch {
    return null
  }
}

const namedActionPage = (action: string | undefined, current: number, count: number) => {
  if (action === 'FirstPage') return 1
  if (action === 'LastPage') return count
  if (action === 'NextPage') return Math.min(count, current + 1)
  if (action === 'PrevPage') return Math.max(1, current - 1)
  return null
}

/** Where one annotation leads; null for anything else (scripts, files, attachments). */
export const pdfLinkTarget = async (pdf: PdfLinkDocument, annotation: PdfLinkAnnotation, page: number): Promise<PdfLinkTarget | null> => {
  if (annotation.subtype !== 'Link') return null
  if (typeof annotation.url === 'string') {
    const link = parseHyperlink(annotation.url)
    return link?.kind === 'external' ? { url: link.url } : null
  }
  const target = annotation.dest
    ? await resolvePdfDestinationPage(pdf, annotation.dest)
    : namedActionPage(annotation.action, page, pdf.numPages)
  return target ? { page: target } : null
}

/** A rectangle in viewport pixels (two opposite corners, any order) as percent of the page, clipped to it. */
export const pdfLinkBox = (corners: readonly number[], width: number, height: number): Omit<PdfLinkBox, 'target'> | null => {
  const [x1, y1, x2, y2] = corners
  if (![x1, y1, x2, y2, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return null
  const percent = (value: number, size: number) => Math.min(100, Math.max(0, (value / size) * 100))
  const left = percent(Math.min(x1, x2), width)
  const top = percent(Math.min(y1, y2), height)
  const boxWidth = percent(Math.max(x1, x2), width) - left
  const boxHeight = percent(Math.max(y1, y2), height) - top
  return boxWidth > 0 && boxHeight > 0 ? { left, top, width: boxWidth, height: boxHeight } : null
}
