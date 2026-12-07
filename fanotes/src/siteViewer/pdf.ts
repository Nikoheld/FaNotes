// PDF pages for the website viewer, painted with pdf.js (vendored under /vendor/pdfjs/ and loaded only when a note holds
// a PDF). Scripting, eval and XFA are off; the document never leaves the browser.
import { bitmapSize } from './ink'

const PDFJS_URL = '/vendor/pdfjs/pdf.min.mjs'
const PDFJS_WORKER_URL = '/vendor/pdfjs/pdf.worker.min.mjs'
export const MAX_PDF_PAGES = 4000

type PdfViewport = { width: number; height: number; scale: number; rotation: number; transform: number[]; convertToViewportPoint: (x: number, y: number) => [number, number] }
type PdfRenderTask = { promise: Promise<void>; cancel: () => void }
export type PdfTextItem = { str: string; transform: number[]; width: number; height: number }
export type PdfPage = {
  rotate: number
  view: number[]
  getViewport: (options: { scale: number; rotation?: number }) => PdfViewport
  render: (options: { canvasContext: CanvasRenderingContext2D; canvas?: HTMLCanvasElement; viewport: PdfViewport; transform?: number[] }) => PdfRenderTask
  getTextContent: () => Promise<{ items: Array<Partial<PdfTextItem>> }>
  cleanup: () => void
}
export type PdfDocument = { numPages: number; getPage: (number: number) => Promise<PdfPage>; destroy: () => Promise<void> }

type PdfLibrary = {
  GlobalWorkerOptions: { workerSrc: string }
  getDocument: (options: Record<string, unknown>) => { promise: Promise<PdfDocument>; destroy: () => Promise<void> }
}

let library: Promise<PdfLibrary> | null = null

const loadLibrary = () => {
  library ??= (import(/* @vite-ignore */ PDFJS_URL) as Promise<PdfLibrary>).then((pdfjs) => {
    pdfjs.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_URL
    return pdfjs
  })
  return library
}

export const openPdf = async (bytes: Uint8Array): Promise<PdfDocument> => {
  const pdfjs = await loadLibrary()
  // pdf.js takes the buffer over, so it gets a copy: the caller may want the bytes again (a download).
  const task = pdfjs.getDocument({
    data: bytes.slice(),
    isEvalSupported: false,
    enableXfa: false,
    enableScripting: false,
    disableFontFace: false,
    useSystemFonts: true,
    stopAtErrors: false,
    maxImageSize: 64 * 1024 * 1024,
  })
  const document = await task.promise
  if (document.numPages > MAX_PDF_PAGES) {
    await task.destroy().catch(() => undefined)
    throw new Error('Zu viele PDF-Seiten')
  }
  return document
}

/** Size of a page in CSS px at width 1, as shown (with the page's own /Rotate unless `rotation` says otherwise). */
export const pageAspect = (page: PdfPage, rotation?: number): number => {
  const viewport = page.getViewport({ scale: 1, ...(rotation === undefined ? {} : { rotation }) })
  return viewport.height / Math.max(1e-6, viewport.width)
}

export type PdfPainter = { cancel: () => void; done: Promise<boolean> }

/** Paints `page` into `canvas` at `cssWidth` CSS px. */
export const paintPdfPage = (canvas: HTMLCanvasElement, page: PdfPage, cssWidth: number, dpr: number, rotation?: number): PdfPainter => {
  const base = page.getViewport({ scale: 1, ...(rotation === undefined ? {} : { rotation }) })
  const scale = cssWidth / Math.max(1e-6, base.width)
  const viewport = page.getViewport({ scale, ...(rotation === undefined ? {} : { rotation }) })
  const cssHeight = viewport.height
  const size = bitmapSize(cssWidth, cssHeight, dpr)
  // Paint into a scratch canvas and swap, so a repaint never shows a blank page in between.
  const scratch = document.createElement('canvas')
  scratch.width = size.width
  scratch.height = size.height
  const context = scratch.getContext('2d')
  if (!context) return { cancel: () => undefined, done: Promise.resolve(false) }
  context.fillStyle = '#ffffff'
  context.fillRect(0, 0, size.width, size.height)
  const ratio = size.width / Math.max(1, cssWidth)
  const task = page.render({ canvasContext: context, canvas: scratch, viewport, transform: [ratio, 0, 0, ratio, 0, 0] })
  let cancelled = false
  const done = task.promise.then(() => {
    if (cancelled) return false
    canvas.width = size.width
    canvas.height = size.height
    canvas.style.width = `${cssWidth}px`
    canvas.style.height = `${cssHeight}px`
    canvas.getContext('2d')?.drawImage(scratch, 0, 0)
    return true
  }, () => false)
  return { cancel: () => { cancelled = true; try { task.cancel() } catch { /* already finished */ } }, done }
}

/** A PDF page as a PNG blob, for worksheet PDFs that sit inside the text flow. */
export const pdfPageBlob = async (page: PdfPage, cssWidth: number, dpr: number): Promise<Blob | null> => {
  const canvas = document.createElement('canvas')
  const painter = paintPdfPage(canvas, page, cssWidth, dpr)
  if (!(await painter.done)) return null
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
}
