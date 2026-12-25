/**
 * Run the bundled local line model over PDF pages that have no extractable text.
 * Pages that already have text are skipped. The PDF bytes are not rewritten.
 */

import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist'
import { enqueuePdfRender, renderLivePdfPage } from './pdfDocument'
import { ocrDocKey, recalledOcrPage, recognizeBitmapShared, rememberOcrPage, runOcrPageSlot, waitForOcrTurn } from './docSearch/ocrShared'
import {
  PDF_OCR_MAX_PAGES,
  PDF_OCR_MAX_PAGE_CHARS,
  pageNeedsLocalOcr,
  pdfOcrCacheUsable,
  pdfPagePlainText,
  pdfPagesNeedingOcr,
  sanitizePdfOcrCache,
  type PdfOcrPageRecord,
} from './pdfOcr'

const OCR_TARGET_WIDTH = 1400
const OCR_MAX_PIXELS = 4_000_000
/** Pages whose text is read before the scan looks for input again. */
const OCR_SCAN_SLICE = 8
/** A scanned document is written to its transcript file after this many newly read pages, not only at the end. */
const PERSIST_EVERY_PAGES = 2

export type PdfOcrSignal = { cancelled: () => boolean }

export const renderPdfPageForOcr = async (page: PDFPageProxy) => {
  const base = page.getViewport({ scale: 1 })
  let scale = Math.min(2.4, OCR_TARGET_WIDTH / Math.max(1, base.width))
  let viewport = page.getViewport({ scale })
  let width = Math.max(1, Math.round(viewport.width))
  let height = Math.max(1, Math.round(viewport.height))
  if (width * height > OCR_MAX_PIXELS) {
    scale *= Math.sqrt(OCR_MAX_PIXELS / (width * height))
    viewport = page.getViewport({ scale })
    width = Math.max(1, Math.round(viewport.width))
    height = Math.max(1, Math.round(viewport.height))
  }
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d', { alpha: false, willReadFrequently: true })
  if (!context) return null
  context.fillStyle = '#ffffff'
  context.fillRect(0, 0, width, height)
  await renderLivePdfPage(page, { canvas, canvasContext: context, viewport, intent: 'print' }).promise
  const image = context.getImageData(0, 0, width, height)
  // The page lives on as the pixel copy only: the canvas backing store goes at once, not at the next garbage collection.
  canvas.width = 0
  canvas.height = 0
  return { pixels: image.data, width, height }
}

/**
 * Recognize pages that fail the text-layer test and remember the transcript
 * for this file size and byte stamp. A later open of the same bytes does not
 * run the model again. All of it waits while the reader is busy with the app.
 */
export const runLocalPdfOcr = async (input: {
  path: string
  pdf: PDFDocumentProxy
  size: number
  stamp: string
  signal: PdfOcrSignal
  onPages: (pages: ReadonlyMap<number, string>) => void
  onState?: (running: boolean) => void
  /** The page the reader is on: pages near it are read first, the rest after. */
  focusPage?: () => number
}) => {
  const cancelled = () => input.signal.cancelled()
  // A stored transcript is searchable at once, before the pages are looked at again.
  let known = new Map<number, string>()
  try {
    const read = window.fanotes.readPdfOcr
    const loaded = typeof read === 'function' ? sanitizePdfOcrCache(await read(input.path)) : null
    if (pdfOcrCacheUsable(loaded, { size: input.size, stamp: input.stamp })) {
      known = new Map(loaded!.pages.map((page) => [page.page, page.text]))
    }
  } catch {
    known = new Map()
  }
  if (cancelled()) return new Map<number, string>()
  if (known.size > 0) input.onPages(new Map(known))

  const collected: Array<{ page: number; text: string }> = []
  const last = Math.min(input.pdf.numPages, 2000)
  let short = 0
  // Only the first pages without text are recognized; once those are found the rest need no look.
  for (let page = 1; page <= last && short < PDF_OCR_MAX_PAGES; page += 1) {
    if ((page - 1) % OCR_SCAN_SLICE === 0) await waitForOcrTurn(cancelled)
    if (cancelled()) return new Map<number, string>()
    let pdfPage: PDFPageProxy | null = null
    let text = ''
    try {
      pdfPage = await input.pdf.getPage(page)
      const content = await pdfPage.getTextContent({ includeMarkedContent: true, disableNormalization: true })
      text = pdfPagePlainText(content.items)
    } catch {
      text = ''
    } finally {
      pdfPage?.cleanup?.()
    }
    collected.push({ page, text })
    if (pageNeedsLocalOcr(text)) short += 1
  }
  const needed = pdfPagesNeedingOcr(collected)
  if (cancelled() || needed.length === 0) return new Map<number, string>()
  input.onPages(new Map(known))
  const missing = needed.filter((page) => !known.has(page))
  if (missing.length === 0 || input.signal.cancelled()) return known
  input.onState?.(true)

  let added = false
  let unsaved = 0
  /** Keeps what is read so far on disk: a quit or crash in the middle of a long scan loses at most a few pages. */
  const persist = async () => {
    unsaved = 0
    if (known.size === 0) return
    const pages: PdfOcrPageRecord[] = [...known.entries()]
      .sort((left, right) => left[0] - right[0])
      .map(([page, text]) => ({ page, text }))
    try {
      await window.fanotes.writePdfOcr?.({ path: input.path, size: input.size, stamp: input.stamp, pages })
    } catch {
      // Search can still use the transcript for this open.
    }
  }
  const docKey = ocrDocKey(input.path, input.size, input.stamp)
  const remaining = [...missing]
  // The page on screen, then the ones after it, then the ones before it.
  const takeNext = () => {
    const focus = Math.max(1, Math.floor(input.focusPage?.() ?? 1))
    let best = 0
    let bestDistance = Infinity
    remaining.forEach((candidate, index) => {
      const distance = candidate >= focus ? candidate - focus : focus - candidate + 100_000
      if (distance < bestDistance) { bestDistance = distance; best = index }
    })
    return remaining.splice(best, 1)[0]!
  }
  while (remaining.length > 0) {
    if (input.signal.cancelled()) break
    const pageNumber = takeNext()
    // The vault index may have read this page while the note was open.
    const recalled = recalledOcrPage(docKey, pageNumber, 'note')
    if (recalled) {
      known.set(pageNumber, recalled.text.slice(0, PDF_OCR_MAX_PAGE_CHARS))
      added = true
      input.onPages(new Map(known))
      continue
    }
    await waitForOcrTurn(cancelled)
    if (cancelled()) break
    try {
      // One page bitmap at a time, shared with the vault index; the open note goes first.
      const outcome = await runOcrPageSlot(async () => {
        if (cancelled()) return null
        let bitmap: Awaited<ReturnType<typeof renderPdfPageForOcr>> = null
        try {
          // Lowest render lane: a page the reader is looking at goes first.
          bitmap = await enqueuePdfRender(async () => {
            const pdfPage = await input.pdf.getPage(pageNumber)
            try {
              return await renderPdfPageForOcr(pdfPage)
            } finally {
              pdfPage.cleanup?.()
            }
          }, 'thumbnail')
        } catch {
          return { unreadable: true as const }
        }
        if (!bitmap) return { unreadable: true as const }
        const result = await recognizeBitmapShared(bitmap, {
          platform: window.fanotes.platform,
          shouldStop: cancelled,
          pause: () => waitForOcrTurn(cancelled),
        })
        bitmap = null
        return { unreadable: false as const, text: result.text.slice(0, PDF_OCR_MAX_PAGE_CHARS), confidence: result.confidence }
      }, true)
      // Leaves the page unfinished (and uncached) when the document is closed.
      if (!outcome || cancelled()) break
      if (outcome.unreadable) {
        // The page could not be rendered (memory pressure, a canvas failure). It stays out of the transcript, so
        // it is tried again the next time the document is opened, instead of being remembered as empty for good.
        continue
      } else {
        known.set(pageNumber, outcome.text)
        if (outcome.text.trim()) rememberOcrPage(docKey, pageNumber, { text: outcome.text, confidence: outcome.confidence }, 'note')
      }
      added = true
      unsaved += 1
      input.onPages(new Map(known))
      if (unsaved >= PERSIST_EVERY_PAGES) await persist()
    } catch {
      // The local model is unavailable. Pages already read stay cached; this page is tried again later.
      break
    }
  }
  input.onState?.(false)

  if (added) await persist()
  return known
}
