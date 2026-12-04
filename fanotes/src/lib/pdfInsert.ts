import { EncryptedPDFError, PDFDocument } from 'pdf-lib'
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
