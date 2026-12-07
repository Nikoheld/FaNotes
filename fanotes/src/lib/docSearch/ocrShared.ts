/**
 * What the two background readers of scanned PDF pages share: the open PDF note (pdfOcrRun) and the vault
 * index (docSearch/extract). Before this, both recognized the same pages at the same time, each on its own
 * schedule. Now:
 *   - one page at a time is rendered and read, whoever asked (the open note goes before the vault index);
 *   - a page one of them has read is not read again by the other;
 *   - the line and page caches (IndexedDB, by pixel hash) are the same, so a second open costs nothing;
 *   - everything waits while the user scrolls, zooms, types or writes, and on battery power unless a search needs it.
 */
import { waitForQuietInput } from '../inputQuiet'
import { useExtendedDesktopOcrModel } from '../resourceLimits'
import { recognizePageCached, openOcrCache, type OcrCacheStore } from './ocrCache'
import { preparePageInWorker } from './ocrPrep'

export const OCR_ENGINE_ID = 'fanotes-trocr-v1'

/** Lines read in parallel by the OCR host (1 until the host reports its worker count). */
let hostWorkers = 1
let hostBrokenUntil = 0
let cachePromise: Promise<OcrCacheStore | null> | null = null

export const setOcrHostWorkers = (count: number) => { hostWorkers = Math.max(1, Math.min(4, Math.floor(count) || 1)) }
export const ocrHostWorkers = () => hostWorkers
export const sharedOcrCache = () => (cachePromise ??= openOcrCache().catch(() => null))

/** Part of every cache key: the model that reads the page changes the text. */
export const ocrEngineKey = (platform: string) => `${OCR_ENGINE_ID}/${platform === 'web' ? 'web' : useExtendedDesktopOcrModel() ? 'desktop-extended' : 'desktop-compact'}`

/**
 * Background OCR reads lines in the desktop OCR host (own low-priority process). If the host cannot run,
 * this window's own worker does it, as before.
 */
export const recognizeLine = async (pixels: Uint8ClampedArray, width: number, height: number) => {
  const host = window.fanotes?.recognizeIndexLine
  if (host && Date.now() >= hostBrokenUntil) {
    try {
      return await host({ pixels, width, height })
    } catch {
      hostBrokenUntil = Date.now() + 60_000
    }
  }
  return (await import('../trocrClient')).recognizeTrocrLine(pixels, width, height)
}

// ---- power: no background reading on battery unless the user is searching ----------------------------------------

const BATTERY_REFRESH_MS = 20_000
let onBattery = false
let batteryCheckedAt = -Infinity
let demandUntil = 0

/** A search is looking at pages that are not read yet: reading may run for the next minute even on battery power. */
export const noteOcrDemand = () => { demandUntil = Date.now() + 60_000 }

const refreshBattery = async () => {
  if (performance.now() - batteryCheckedAt < BATTERY_REFRESH_MS) return
  batteryCheckedAt = performance.now()
  try {
    const info = await window.fanotes?.getOcrIndexInfo?.()
    if (info) { onBattery = Boolean(info.onBattery); setOcrHostWorkers(info.workers) }
  } catch { /* unknown: treated as mains power */ }
}

export const ocrPowerAllowed = async () => {
  await refreshBattery()
  return !onBattery || Date.now() < demandUntil
}

// ---- idle gate ---------------------------------------------------------------------------------------------------

const wait = (ms: number) => new Promise<void>((resolve) => { window.setTimeout(resolve, ms) })

/** Resolves once the app may spend battery on reading pages (mains power, or a search is waiting for them). */
export const waitForOcrPower = async (cancelled: () => boolean = () => false) => {
  while (!cancelled() && !(await ocrPowerAllowed())) await wait(2000)
}

/**
 * Resolves when background reading may use the processor: no scrolling, zooming, typing or writing for a few
 * seconds (or the window is hidden), and not on battery power. Cancelled work returns at once.
 */
export const waitForOcrTurn = async (cancelled: () => boolean = () => false) => {
  for (;;) {
    await waitForQuietInput(cancelled)
    if (cancelled() || await ocrPowerAllowed()) return
    await waitForOcrPower(cancelled)
  }
}

// ---- one page at a time ------------------------------------------------------------------------------------------

type Slot = { run: () => void; foreground: boolean }
const waiting: Slot[] = []
let busy = false

const nextSlot = () => {
  if (busy) return
  const index = waiting.findIndex((slot) => slot.foreground)
  const slot = waiting.splice(index >= 0 ? index : 0, 1)[0]
  if (!slot) return
  busy = true
  slot.run()
}

/**
 * Runs `job` (render one page, read its lines, drop the bitmap) when no other background page is being read.
 * The open note (`foreground`) goes before the vault index. At most one page bitmap is alive at a time.
 */
export const runOcrPageSlot = <T,>(job: () => Promise<T>, foreground = false) => new Promise<T>((resolve, reject) => {
  waiting.push({
    foreground,
    run: () => {
      void job().then(resolve, reject).finally(() => { busy = false; nextSlot() })
    },
  })
  nextSlot()
})

// ---- pages read so far, per document version ------------------------------------------------------------------

type Reader = 'note' | 'index'
type ReadPage = { text: string; confidence: number; by: Reader }
const pagesRead = new Map<string, Map<number, ReadPage>>()
const MAX_REMEMBERED_DOCS = 12

export const ocrDocKey = (path: string, size: number, stamp: string) => `${path}|${size}|${stamp}`

/** `by` is the reader that produced the text; the other reader may reuse it, the same reader reads again on purpose. */
export const rememberOcrPage = (key: string, page: number, value: Omit<ReadPage, 'by'>, by: Reader) => {
  let pages = pagesRead.get(key)
  if (!pages) {
    pages = new Map()
    pagesRead.set(key, pages)
    if (pagesRead.size > MAX_REMEMBERED_DOCS) pagesRead.delete(pagesRead.keys().next().value as string)
  }
  pages.set(page, { ...value, by })
}

export const recalledOcrPage = (key: string, page: number, reader: Reader) => {
  const found = pagesRead.get(key)?.get(page)
  return found && found.by !== reader ? found : undefined
}

/** One page bitmap through the shared caches and the orientation check. */
export const recognizeBitmapShared = (
  bitmap: { pixels: Uint8ClampedArray; width: number; height: number },
  options: { platform: string; shouldStop: () => boolean; pause: () => Promise<void>; concurrency?: number },
) => sharedOcrCache().then((store) => recognizePageCached({
  bitmap,
  recognize: recognizeLine,
  store,
  engine: ocrEngineKey(options.platform),
  prepare: preparePageInWorker,
  concurrency: options.concurrency ?? hostWorkers,
  shouldStop: options.shouldStop,
  pause: options.pause,
}))
