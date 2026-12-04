import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { pdfJsDocumentOptions } from './pdfDocument'

export { PDF_INSERT_MAX_IMAGE_PAGES } from './pdfInsertCore'

/** Widest side of a page picture in px: sharp on a 4K screen at 100 %, still a few hundred KB per page. */
export const PDF_INSERT_IMAGE_WIDTH = 1800

type Loaded = { numPages: number; getPage: (number: number) => Promise<PdfPage>; destroy: () => Promise<void> }
type PdfPage = {
  getViewport: (options: { scale: number }) => { width: number; height: number }
  render: (options: { canvasContext: CanvasRenderingContext2D; viewport: { width: number; height: number }; canvas?: HTMLCanvasElement }) => { promise: Promise<void> }
  cleanup: () => void
}

const open = async (bytes: Uint8Array): Promise<Loaded> => {
  const { getDocument, GlobalWorkerOptions } = await import('pdfjs-dist')
  GlobalWorkerOptions.workerSrc = pdfWorkerUrl
  const task = getDocument({
    // pdf.js takes the buffer over; the caller keeps its bytes.
    data: bytes.slice(),
    disableAutoFetch: true,
    disableStream: true,
    disableRange: true,
    ...pdfJsDocumentOptions(),
  })
  const pdf = await task.promise
  return { numPages: pdf.numPages, getPage: (number) => pdf.getPage(number) as unknown as Promise<PdfPage>, destroy: () => task.destroy() }
}

/** Page count of a PDF, read by pdf.js (fails with its own message for a broken or protected file). */
export const countPdfPages = async (bytes: Uint8Array): Promise<number> => {
  const loaded = await open(bytes)
  try {
    return loaded.numPages
  } finally {
    await loaded.destroy().catch(() => undefined)
  }
}

/**
 * The chosen pages as PNG bytes, one at a time (the UI thread gets a turn between pages), each at most `PDF_INSERT_IMAGE_WIDTH`
 * px wide on white. `onPage` runs after every page so a dialog can show progress or stop (return false).
 */
export const renderPdfPagesToPng = async (
  bytes: Uint8Array,
  pages: readonly number[],
  onPage?: (done: number, total: number) => boolean | void,
): Promise<Uint8Array[]> => {
  const loaded = await open(bytes)
  const out: Uint8Array[] = []
  try {
    for (const number of pages) {
      const page = await loaded.getPage(number)
      const base = page.getViewport({ scale: 1 })
      const scale = Math.min(8, PDF_INSERT_IMAGE_WIDTH / Math.max(1, base.width), 4800 / Math.max(1, base.height))
      const viewport = page.getViewport({ scale })
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(viewport.width))
      canvas.height = Math.max(1, Math.round(viewport.height))
      const context = canvas.getContext('2d')
      if (!context) throw new Error('Die Seite konnte nicht gezeichnet werden.')
      context.fillStyle = '#fff'
      context.fillRect(0, 0, canvas.width, canvas.height)
      await page.render({ canvasContext: context, viewport, canvas }).promise
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
      page.cleanup()
      canvas.width = 0
      canvas.height = 0
      if (!blob) throw new Error('Die Seite konnte nicht als Bild gespeichert werden.')
      out.push(new Uint8Array(await blob.arrayBuffer()))
      if (onPage?.(out.length, pages.length) === false) break
      await new Promise((resolve) => window.setTimeout(resolve, 0))
    }
  } finally {
    await loaded.destroy().catch(() => undefined)
  }
  return out
}
