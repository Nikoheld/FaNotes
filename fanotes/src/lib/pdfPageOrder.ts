import { EncryptedPDFError, PDFDocument, degrees, rgb } from 'pdf-lib'

export const ENCRYPTED_PDF_PAGES_MESSAGE = 'Passwortgeschützte PDFs lassen sich hier nicht umsortieren. Entferne zuerst den Passwortschutz.'

/** Returns a copy of `order` with the entry at `from` moved to `to`. */
export const movePage = (order: number[], from: number, to: number): number[] => {
  if (from === to || from < 0 || to < 0 || from >= order.length || to >= order.length) return order
  const next = order.slice()
  const [moved] = next.splice(from, 1)
  next.splice(to, 0, moved)
  return next
}

/** Builds a new PDF holding the 1-based pages of `source` in the given order (repeats and gaps allowed). */
export const buildPdfWithPages = async (source: Uint8Array, pages: number[]): Promise<Uint8Array> => {
  if (!pages.length) throw new Error('Mindestens eine Seite muss bleiben.')
  let original: PDFDocument
  try {
    original = await PDFDocument.load(source, { ignoreEncryption: false })
  } catch (error) {
    // pdf-lib's own message is English and technical.
    if (error instanceof EncryptedPDFError || /is encrypted/iu.test(error instanceof Error ? error.message : '')) throw new Error(ENCRYPTED_PDF_PAGES_MESSAGE)
    throw error
  }
  const count = original.getPageCount()
  if (pages.some((page) => !Number.isInteger(page) || page < 1 || page > count)) throw new Error('Ungültige Seitenauswahl.')
  const result = await PDFDocument.create()
  const copied = await result.copyPages(original, pages.map((page) => page - 1))
  copied.forEach((page) => result.addPage(page))
  return result.save()
}

export type BlankPageStyle = 'plain' | 'lined' | 'grid'

/** One page of the organizer result: a source page (src 0 = new blank page) turned by `rot` degrees. */
export type OrganizerEntry = { id: number; src: number; rot: number; blank?: BlankPageStyle }

export const normalizeQuarterTurn = (value: number): number => ((Math.round(value / 90) * 90) % 360 + 360) % 360

/** Immutable list helpers for the organizer; every one returns the same array when nothing changes. */
export const rotateEntry = (entries: OrganizerEntry[], index: number, by: number): OrganizerEntry[] => {
  if (index < 0 || index >= entries.length) return entries
  return entries.map((entry, at) => at === index ? { ...entry, rot: normalizeQuarterTurn(entry.rot + by) } : entry)
}
export const insertAfter = (entries: OrganizerEntry[], index: number, entry: OrganizerEntry): OrganizerEntry[] => {
  if (index < -1 || index >= entries.length) return entries
  const next = entries.slice()
  next.splice(index + 1, 0, entry)
  return next
}
export const moveEntry = (entries: OrganizerEntry[], from: number, to: number): OrganizerEntry[] => {
  if (from === to || from < 0 || to < 0 || from >= entries.length || to >= entries.length) return entries
  const next = entries.slice()
  const [moved] = next.splice(from, 1)
  next.splice(to, 0, moved)
  return next
}

const drawBlankRuling = (page: ReturnType<PDFDocument['addPage']>, style: BlankPageStyle) => {
  if (style === 'plain') return
  const { width, height } = page.getSize()
  const color = rgb(0.78, 0.82, 0.88)
  const gap = 24
  const margin = 36
  if (style === 'lined') {
    for (let y = height - margin - gap; y > margin; y -= gap) page.drawLine({ start: { x: margin, y }, end: { x: width - margin, y }, thickness: 0.5, color })
    return
  }
  for (let y = height - margin; y >= margin; y -= 14) page.drawLine({ start: { x: margin, y }, end: { x: width - margin, y }, thickness: 0.4, color })
  for (let x = margin; x <= width - margin; x += 14) page.drawLine({ start: { x, y: margin }, end: { x, y: height - margin }, thickness: 0.4, color })
}

/**
 * Builds a PDF from organizer entries: source pages (repeats allowed) with an extra
 * turn, and new blank pages sized like the page before them (or the first source page).
 */
export const buildPdfFromEntries = async (source: Uint8Array, entries: OrganizerEntry[]): Promise<Uint8Array> => {
  if (!entries.length) throw new Error('Mindestens eine Seite muss bleiben.')
  let original: PDFDocument
  try {
    original = await PDFDocument.load(source, { ignoreEncryption: false })
  } catch (error) {
    if (error instanceof EncryptedPDFError || /is encrypted/iu.test(error instanceof Error ? error.message : '')) throw new Error(ENCRYPTED_PDF_PAGES_MESSAGE)
    throw error
  }
  const count = original.getPageCount()
  if (entries.some((entry) => entry.src !== 0 && (!Number.isInteger(entry.src) || entry.src < 1 || entry.src > count))) throw new Error('Ungültige Seitenauswahl.')
  const result = await PDFDocument.create()
  let size: [number, number] = [595.28, 841.89]
  const firstReal = entries.find((entry) => entry.src > 0)
  // The media box says nothing about /Rotate: a blank page copies the turn of the page before it as well.
  let turn = 0
  if (firstReal) { const first = original.getPage(firstReal.src - 1); size = [first.getWidth(), first.getHeight()]; turn = first.getRotation().angle }
  for (const entry of entries) {
    if (entry.src === 0) {
      const page = result.addPage(size)
      drawBlankRuling(page, entry.blank ?? 'plain')
      const blankTurn = normalizeQuarterTurn(turn + (entry.rot ?? 0))
      if (blankTurn) page.setRotation(degrees(blankTurn))
      continue
    }
    const [copied] = await result.copyPages(original, [entry.src - 1])
    if (entry.rot) copied.setRotation(degrees(normalizeQuarterTurn(copied.getRotation().angle + entry.rot)))
    result.addPage(copied)
    size = [copied.getWidth(), copied.getHeight()]
    turn = copied.getRotation().angle
  }
  return result.save()
}
