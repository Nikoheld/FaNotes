import { EncryptedPDFError, PDFDocument, degrees, rgb } from 'pdf-lib'
import { ENCRYPTED_INSERT_MESSAGE, PDF_INSERT_MAX_PAGES } from './pdfInsertCore'

export * from './pdfInsertCore'

// Cutting pages out of a PDF and appending them to another one (pdf-lib). Run it off the main thread: pdfInsertJob.ts.
const loadForInsert = async (bytes: Uint8Array): Promise<PDFDocument> => {
  try {
    return await PDFDocument.load(bytes, { ignoreEncryption: false, updateMetadata: false })
  } catch (error) {
    if (error instanceof EncryptedPDFError || /is encrypted/iu.test(error instanceof Error ? error.message : '')) throw new Error(ENCRYPTED_INSERT_MESSAGE)
    throw error
  }
}

const checkPages = (pages: readonly number[], count: number) => {
  if (!pages.length) throw new Error('Mindestens eine Seite muss gewählt sein.')
  if (pages.length > PDF_INSERT_MAX_PAGES) throw new Error('Es lassen sich höchstens 500 Seiten auf einmal einfügen.')
  if (pages.some((page) => !Number.isInteger(page) || page < 1 || page > count)) throw new Error('Ungültige Seitenauswahl.')
}

/** A new PDF that holds only the 1-based `pages` of `source`, in that order. The source is never changed. */
export const extractPdfPages = async (source: Uint8Array, pages: readonly number[]): Promise<Uint8Array> => {
  const original = await loadForInsert(source)
  checkPages(pages, original.getPageCount())
  const result = await PDFDocument.create()
  const copied = await result.copyPages(original, pages.map((page) => page - 1))
  copied.forEach((page) => result.addPage(page))
  return result.save()
}

/**
 * `target` with the 1-based `pages` of `source` added after its last page. The target's own pages, their order and
 * numbers, its document info and outline stay; only pages are added, so everything written on the old pages stays
 * aligned.
 */
export const appendPdfPages = async (target: Uint8Array, source: Uint8Array, pages: readonly number[]): Promise<{ bytes: Uint8Array; oldCount: number; addedCount: number }> => {
  const base = await loadForInsert(target)
  const incoming = await loadForInsert(source)
  checkPages(pages, incoming.getPageCount())
  const oldCount = base.getPageCount()
  const copied = await base.copyPages(incoming, pages.map((page) => page - 1))
  copied.forEach((page) => base.addPage(page))
  const bytes = await base.save()
  // Never hand back a file that lost pages or cannot be read again.
  const check = await PDFDocument.load(bytes, { updateMetadata: false })
  if (check.getPageCount() !== oldCount + pages.length) throw new Error('Das PDF konnte nicht zusammengefügt werden.')
  return { bytes, oldCount, addedCount: pages.length }
}

/** Pages that go into a PDF note: those of another PDF, or empty ones (`blank`, in PDF points) with the paper's ruling. */
export type PdfPagesToInsert = {
  source?: Uint8Array
  /** The source note shows its pages without their own /Rotate (pdfFrame.ts): they keep that look here. */
  unturned?: boolean
  blank?: Array<{ width: number; height: number; offset: number; scale: number; left: number }>
  ruling?: string
  /** Width of a square of the squared papers, in sheet px; 0: the paper's own. */
  square?: number
}

const RULE_COLOR = rgb(0.8, 0.84, 0.89)

/** The note's lines, squares or dots at their size and phase on the sheet (styles.css .paper-ruling), so writing stays on them. */
const drawRuling = (page: ReturnType<PDFDocument['addPage']>, blank: NonNullable<PdfPagesToInsert['blank']>[number], ruling: string, square: number) => {
  const tile = ruling === 'squares' || ruling === 'grid' ? square : ruling === 'millimeter' ? 4 : ruling === 'lines' || ruling === 'dots' ? 28 : 0
  if (!(tile >= 4)) return
  const { width, height } = page.getSize()
  const first = (start: number) => ((start % tile) + tile) % tile
  const inset = ruling === 'dots' ? 14 : 0
  const rows: number[] = []
  for (let y = first(inset - blank.offset) * blank.scale; y < height; y += tile * blank.scale) rows.push(height - y)
  const columns: number[] = []
  for (let x = first(inset + blank.left) * blank.scale; x < width; x += tile * blank.scale) columns.push(x)
  const thickness = (ruling === 'millimeter' ? 0.35 : 0.8) * blank.scale
  if (ruling === 'dots') {
    for (const y of rows) for (const x of columns) page.drawCircle({ x, y, size: 0.9 * blank.scale, color: RULE_COLOR })
    return
  }
  for (const y of rows) page.drawLine({ start: { x: 0, y }, end: { x: width, y }, thickness, color: RULE_COLOR })
  if (ruling !== 'lines') for (const x of columns) page.drawLine({ start: { x, y: 0 }, end: { x, y: height }, thickness, color: RULE_COLOR })
}

/** `target` with pages put behind its page `after` (0: before the first). Nothing on the target's own pages changes. */
export const insertPdfPages = async (target: Uint8Array, insert: PdfPagesToInsert, after: number): Promise<Uint8Array> => {
  const base = await loadForInsert(target)
  const oldCount = base.getPageCount()
  if (!Number.isInteger(after) || after < 0 || after > oldCount) throw new Error('Ungültige Seitenauswahl.')
  let added = 0
  if (insert.source) {
    const incoming = await loadForInsert(insert.source)
    const copied = await base.copyPages(incoming, incoming.getPageIndices())
    for (const page of copied) {
      if (insert.unturned) page.setRotation(degrees(0))
      base.insertPage(after + added, page)
      added += 1
    }
  }
  for (const blank of insert.blank ?? []) {
    const page = base.insertPage(after + added, [blank.width, blank.height])
    drawRuling(page, blank, insert.ruling ?? 'blank', insert.square || (insert.ruling === 'squares' ? 20 : 28))
    added += 1
  }
  const bytes = await base.save()
  const check = await PDFDocument.load(bytes, { updateMetadata: false })
  if (!added || check.getPageCount() !== oldCount + added) throw new Error('Das PDF konnte nicht zusammengefügt werden.')
  return bytes
}
