/**
 * Window side of the "Formularfelder" detection: asks pdf.js for a page's operator list, text and widgets (all
 * three are produced in pdf.js' own worker), hands them to the detection worker and keeps the result.
 *
 * Pages are read when they come into view (`ensure`, served first) and the rest of the document in an idle
 * background pass, one page at a time. Results are kept per document and page in memory and in a small on-disk
 * cache (cache.ts). The window's thread only copies data: the operator list is slimmed and sent in slices, so no
 * step takes long even on a page full of drawings.
 */
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist'
import { slimPdfFormAnnotations } from './acro'
import { readPdfFormCache, writePdfFormCache, type PdfFormCachedPage } from './cache'
import { pdfFormDingbatFonts, pdfFormOpCodes, slimOperatorList, type PdfFormOpCodes, type PdfFormTextItem } from './vector'
import type { PdfFormField } from './types'

export type PdfFormPageEntry = PdfFormCachedPage & { quarter: number }

export type PdfFormBitmap = { data: ArrayBuffer; width: number; height: number; channels: 1 | 4 }

export type PdfFormDetectorOptions = {
  pdf: PDFDocumentProxy
  /** Fingerprint of the PDF's bytes; '' keeps the results in memory only. */
  cacheKey: string
  /** The turn a page is shown at (its own /Rotate plus the viewer's turn). */
  quarterOf: (page: PDFPageProxy) => number
  /** A bitmap of a scanned page about `width` px wide; null when none can be made. */
  raster?: (page: PDFPageProxy, pageNumber: number, quarter: number, width: number, height: number) => Promise<PdfFormBitmap | null>
  onPage?: (pageNumber: number, entry: PdfFormPageEntry) => void
  /** True while the page is painted on screen: its parsed content is then left to the viewer. */
  inUse?: (pageNumber: number) => boolean
}

export type PdfFormDetectorStats = {
  /** Pages analysed in this session (not served from a cache). */
  pages: number
  cached: number
  /** Time the worker spent analysing, in total. */
  workerMs: number
  /** Longest stretch of this module's own work on the window's thread for one page. */
  mainMaxMs: number
  done: boolean
}

export type PdfFormDetector = {
  /** Reads this page soon (it is on screen). */
  ensure: (pageNumber: number) => void
  /** The page is no longer on screen: a read that was only queued for it is dropped (a page being read finishes). */
  release: (pageNumber: number) => void
  page: (pageNumber: number) => PdfFormPageEntry | undefined
  /** Pages queued as "on screen" and not read yet (for the UI check). */
  urgentPages: () => number[]
  /** Reads every page not asked for yet, nearest to `around` first, while the window is idle. */
  startBackground: (around?: number) => void
  stats: () => PdfFormDetectorStats
  dispose: () => void
}

const OPERATOR_SLICE = 2500
const RASTER_WIDTH = 1300
/** A background pass over a very long document stays near the page being read. */
const BACKGROUND_PAGE_LIMIT = 40

type WorkerReply = { id: number; fields?: PdfFormField[]; wantsRaster?: boolean; ms?: number; error?: string }

let worker: Worker | null = null
let workerUsers = 0
let sequence = 0
const waiting = new Map<number, (reply: WorkerReply) => void>()

const acquireWorker = (): Worker | null => {
  workerUsers += 1
  if (worker) return worker
  try {
    worker = new Worker(new URL('./pdfFormWorker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = (event: MessageEvent<WorkerReply>) => {
      const resolve = waiting.get(event.data.id)
      waiting.delete(event.data.id)
      resolve?.(event.data)
    }
    worker.onerror = () => {
      for (const [id, resolve] of waiting) resolve({ id, error: 'worker' })
      waiting.clear()
    }
  } catch {
    worker = null
  }
  return worker
}

const releaseWorker = () => {
  workerUsers = Math.max(0, workerUsers - 1)
  if (workerUsers > 0 || !worker) return
  worker.terminate()
  worker = null
  for (const [id, resolve] of waiting) resolve({ id, error: 'closed' })
  waiting.clear()
}

const ask = (id: number): Promise<WorkerReply> => new Promise((resolve) => { waiting.set(id, resolve) })

/** Lets input and paint run before the next slice of work. */
const yieldToWindow = (): Promise<void> => new Promise((resolve) => {
  const scheduler = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler
  if (scheduler?.yield) void scheduler.yield().then(resolve, () => resolve())
  else setTimeout(resolve, 0)
})

const whenIdle = (): Promise<void> => new Promise((resolve) => {
  if (typeof requestIdleCallback === 'function') requestIdleCallback(() => resolve(), { timeout: 600 })
  else setTimeout(resolve, 40)
})

let opCodes: PdfFormOpCodes | null = null
let annotationsOff = 0

export const createPdfFormDetector = (options: PdfFormDetectorOptions): PdfFormDetector => {
  const { pdf } = options
  const pages = new Map<number, PdfFormPageEntry>()
  const urgent: number[] = []
  let background: number[] = []
  let running = false
  let disposed = false
  let dirty = false
  let saveTimer = 0
  let disk: Promise<Map<string, PdfFormCachedPage>> | null = null
  const stats: PdfFormDetectorStats = { pages: 0, cached: 0, workerMs: 0, mainMaxMs: 0, done: false }
  let live: Worker | null | undefined

  const diskPages = () => (disk ??= options.cacheKey ? readPdfFormCache(options.cacheKey) : Promise.resolve(new Map<string, PdfFormCachedPage>()))

  const save = () => {
    if (!dirty || !options.cacheKey) return
    dirty = false
    const record = new Map<string, PdfFormCachedPage>()
    void diskPages().then((known) => {
      for (const [key, value] of known) record.set(key, value)
      for (const [number, entry] of pages) record.set(`${number}:${entry.quarter}`, { fields: entry.fields, widthPt: entry.widthPt, heightPt: entry.heightPt })
      return writePdfFormCache(options.cacheKey, record)
    }).catch(() => undefined)
  }
  const scheduleSave = () => {
    dirty = true
    if (saveTimer) return
    saveTimer = window.setTimeout(() => { saveTimer = 0; save() }, 2500)
  }

  const store = (pageNumber: number, entry: PdfFormPageEntry) => {
    pages.set(pageNumber, entry)
    options.onPage?.(pageNumber, entry)
  }

  const analyse = async (pageNumber: number, fromBackground: boolean) => {
    const page = await pdf.getPage(pageNumber)
    if (disposed) return
    const quarter = (((Math.round(options.quarterOf(page) / 90) * 90) % 360) + 360) % 360
    const cached = (await diskPages()).get(`${pageNumber}:${quarter}`)
    if (disposed) return
    if (cached) {
      stats.cached += 1
      store(pageNumber, { ...cached, quarter })
      return
    }
    if (live === undefined) live = acquireWorker()
    if (!live) { store(pageNumber, { fields: [], widthPt: 1, heightPt: 1, quarter }); return }
    if (!opCodes) {
      const pdfjs = await import('pdfjs-dist')
      opCodes = pdfFormOpCodes(pdfjs.OPS as unknown as Record<string, number>)
      annotationsOff = pdfjs.AnnotationMode.DISABLE
    }
    const viewport = page.getViewport({ scale: 1, rotation: quarter })
    const [operators, text, annotations] = await Promise.all([
      page.getOperatorList({ annotationMode: annotationsOff }).catch(() => null),
      page.getTextContent().catch(() => null),
      page.getAnnotations({ intent: 'display' }).catch(() => []),
    ])
    if (disposed) return
    const id = ++sequence
    // ---- this module's own work on the window's thread, in slices -------------
    let slice = performance.now()
    const tick = () => { stats.mainMaxMs = Math.max(stats.mainMaxMs, performance.now() - slice) }
    const slim = slimOperatorList(operators, opCodes)
    tick()
    const total = slim.operators.fnArray.length
    for (let from = 0; from < total; from += OPERATOR_SLICE) {
      if (from > 0) { await yieldToWindow(); slice = performance.now() }
      if (disposed) { live.postMessage({ type: 'drop', id }); return }
      live.postMessage({ type: 'operators', id, fnArray: slim.operators.fnArray.slice(from, from + OPERATOR_SLICE), argsArray: slim.operators.argsArray.slice(from, from + OPERATOR_SLICE) })
      tick()
    }
    if (total > OPERATOR_SLICE) { await yieldToWindow(); slice = performance.now() }
    const items: PdfFormTextItem[] = []
    const textItems = (text?.items ?? []) as Array<{ str?: unknown; transform?: ArrayLike<number>; width?: number; height?: number; fontName?: string }>
    // The operator list is loaded, so the page's fonts are known by their real names.
    const dingbats = pdfFormDingbatFonts(page.commonObjs, textItems.map((entry) => entry.fontName))
    for (const entry of textItems) {
      if (typeof entry.str !== 'string' || !entry.transform) continue
      items.push({ str: entry.str, transform: Array.from(entry.transform), width: Number(entry.width) || 0, height: Number(entry.height) || 0, fontName: entry.fontName, ...(entry.fontName && dingbats.has(entry.fontName) ? { dingbats: true } : {}) })
    }
    const reply = ask(id)
    live.postMessage({
      type: 'page',
      id,
      input: {
        page: pageNumber, quarter, width: viewport.width, height: viewport.height, base: Array.from(viewport.transform),
        operators: null, glyphWidths: slim.glyphWidths, ops: opCodes, text: items, annotations: slimPdfFormAnnotations(annotations),
      },
    })
    tick()
    // -----------------------------------------------------------------------------
    let result = await reply
    if (disposed) return
    stats.workerMs += result.ms ?? 0
    if (result.wantsRaster && options.raster) {
      const scale = Math.min(3, RASTER_WIDTH / Math.max(1, viewport.width))
      const bitmap = await options.raster(page, pageNumber, quarter, Math.round(viewport.width * scale), Math.round(viewport.height * scale)).catch(() => null)
      if (disposed) return
      if (bitmap) {
        const rasterId = ++sequence
        const rasterReply = ask(rasterId)
        live.postMessage({ type: 'raster', id: rasterId, page: pageNumber, quarter, data: bitmap.data, width: bitmap.width, height: bitmap.height, channels: bitmap.channels, pageWidth: viewport.width, pageHeight: viewport.height, known: result.fields ?? [] }, [bitmap.data])
        const raster = await rasterReply
        if (disposed) return
        stats.workerMs += raster.ms ?? 0
        if (!raster.error) result = raster
      }
    }
    stats.pages += 1
    store(pageNumber, { fields: result.error ? [] : result.fields ?? [], widthPt: viewport.width, heightPt: viewport.height, quarter })
    if (!result.error) scheduleSave()
    // A page that is not on screen gives its operator list and pictures back at once.
    if (fromBackground && !options.inUse?.(pageNumber)) { try { page.cleanup() } catch { /* still in use */ } }
  }

  const run = async () => {
    if (running || disposed) return
    running = true
    try {
      for (;;) {
        if (disposed) return
        let fromBackground = false
        let next = urgent.pop()
        if (next === undefined) {
          next = background.shift()
          fromBackground = true
        }
        if (next === undefined) break
        if (pages.has(next)) continue
        if (fromBackground) await whenIdle()
        if (disposed) return
        // A page that came into view while waiting goes first.
        if (fromBackground && urgent.length) { background.unshift(next); continue }
        try {
          await analyse(next, fromBackground)
        } catch {
          if (!disposed) store(next, { fields: [], widthPt: 1, heightPt: 1, quarter: 0 })
        }
      }
      if (!background.length && !urgent.length && pages.size >= Math.min(pdf.numPages, BACKGROUND_PAGE_LIMIT)) stats.done = true
    } finally {
      running = false
    }
  }

  return {
    ensure: (pageNumber) => {
      if (disposed || pageNumber < 1 || pageNumber > pdf.numPages || pages.has(pageNumber)) return
      const at = urgent.indexOf(pageNumber)
      if (at >= 0) urgent.splice(at, 1)
      urgent.push(pageNumber)
      void run()
    },
    // The page's layer unmounted (scrolled away): it is no longer urgent. The background pass still reaches it.
    release: (pageNumber) => {
      const at = urgent.indexOf(pageNumber)
      if (at >= 0) urgent.splice(at, 1)
    },
    page: (pageNumber) => pages.get(pageNumber),
    urgentPages: () => [...urgent],
    startBackground: (around = 1) => {
      if (disposed) return
      const order: number[] = []
      for (let number = 1; number <= pdf.numPages; number += 1) if (!pages.has(number)) order.push(number)
      order.sort((a, b) => Math.abs(a - around) - Math.abs(b - around) || a - b)
      background = order.slice(0, BACKGROUND_PAGE_LIMIT)
      void run()
    },
    stats: () => ({ ...stats }),
    dispose: () => {
      if (disposed) return
      disposed = true
      if (saveTimer) window.clearTimeout(saveTimer)
      saveTimer = 0
      save()
      urgent.length = 0
      background = []
      if (live !== undefined) releaseWorker()
    },
  }
}
