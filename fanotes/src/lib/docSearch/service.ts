/**
 * Wires the document index into the running app: one indexer per open vault,
 * persisted in IndexedDB, extraction in the background whenever the user is
 * not typing or writing, and a small event bus for progress and page reveals.
 */
import type { DocIndex, DocRecord, SearchResult } from './docIndex'
import { createBrowserExtractor, listSearchDocuments, OCR_ENGINE_ID, type DocSearchHostApi } from './extract'
import { useExtendedDesktopOcrModel } from '../resourceLimits'
import { DocIndexer, type IndexerProgress } from './indexer'
import { openDocSearchStore, vaultKeyFor } from './store'
import { openOcrCache, type OcrCacheStore } from './ocrCache'

/** Input this recent means "the user is working"; indexing waits. */
const QUIET_MS = 1500
const CHANGE_DEBOUNCE_MS = 1500

/** Mirrors to the system-search sidecars at most this often, in documents per call. */
const OS_SYNC_DELAY_MS = 4000
const OS_SYNC_BATCH = 25
/** The main process still had the setting off (saving is a moment behind the switch). */
const OS_SYNC_RETRY_MS = 3000

type Listener = (progress: IndexerProgress) => void

let lastInput = 0
let activityInstalled = false
const installActivityTracking = () => {
  if (activityInstalled || typeof window === 'undefined') return
  activityInstalled = true
  const mark = () => { lastInput = performance.now() }
  for (const type of ['keydown', 'pointerdown', 'wheel', 'touchstart'] as const) window.addEventListener(type, mark, { capture: true, passive: true })
  // A pen or a pressed mouse moving across a page is writing.
  window.addEventListener('pointermove', (event) => { if (event.buttons || event.pointerType === 'pen') mark() }, { capture: true, passive: true })
}

const sleep = (ms: number) => new Promise<void>((resolve) => { window.setTimeout(resolve, ms) })

const LOW_BATTERY_LEVEL = 0.2
type BatteryLike = EventTarget & { charging: boolean; level: number }
const powerWaiters = new Set<() => void>()
const getBattery = async () => {
  try {
    const read = (navigator as Navigator & { getBattery?: () => Promise<BatteryLike> }).getBattery
    return typeof read === 'function' ? await read.call(navigator) : null
  } catch {
    return null
  }
}
/**
 * On a low battery, background OCR waits until the device is charging or the level recovers. The wait
 * is driven by the battery's own change events; nothing polls.
 */
const waitForPower = async () => {
  const battery = await getBattery()
  const low = () => Boolean(battery && !battery.charging && battery.level < LOW_BATTERY_LEVEL)
  if (!battery || !low()) return
  await new Promise<void>((resolve) => {
    const done = () => {
      battery.removeEventListener('chargingchange', check)
      battery.removeEventListener('levelchange', check)
      powerWaiters.delete(done)
      resolve()
    }
    const check = () => { if (!low()) done() }
    battery.addEventListener('chargingchange', check)
    battery.addEventListener('levelchange', check)
    powerWaiters.add(done)
  })
}

const idle = () => new Promise<void>((resolve) => {
  if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(() => resolve(), { timeout: 1000 })
  else window.setTimeout(resolve, 50)
})

/** Changes on every app start, so each story is read once per session even if it changed while the app was closed. */
const SESSION = Math.random().toString(36).slice(2, 10)

/** Lines read in parallel by the OCR host (1 until the host reports its worker count). */
let hostWorkers = 1
let hostBrokenUntil = 0
let cachePromise: Promise<OcrCacheStore | null> | null = null
const ocrCache = () => (cachePromise ??= openOcrCache().catch(() => null))

/** Part of every cache key: the model that reads the page changes the text. */
const ocrEngineKey = (platform: string) => `${OCR_ENGINE_ID}/${platform === 'web' ? 'web' : useExtendedDesktopOcrModel() ? 'desktop-extended' : 'desktop-compact'}`

/**
 * Background OCR reads lines in the desktop OCR host (own low-priority process). If the host cannot run,
 * this window's own worker does it, as before.
 */
const recognizeLine = async (pixels: Uint8ClampedArray, width: number, height: number) => {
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

class DocSearchService {
  private indexer: DocIndexer | null = null
  private storyVersions = new Map<string, number>()
  private closeStore: (() => void) | null = null
  private vaultKey = ''
  private listeners = new Set<Listener>()
  private changeTimer: number | null = null
  private generation = 0
  private latest: IndexerProgress | null = null
  private osEnabled = false
  private osSent = new Map<string, string>()
  private osPruned = false
  private osExclusions = ''
  private osBusy = false
  private osTimer: number | null = null

  get ready() { return Boolean(this.indexer) }
  get index(): DocIndex | null { return this.indexer?.index ?? null }

  /** Opens (or switches to) the index of one vault and starts a pass. */
  async start(input: { api: DocSearchHostApi; platform: string; vaultPath: string; version?: string }) {
    if (typeof indexedDB === 'undefined') return
    installActivityTracking()
    const key = await vaultKeyFor(input.platform, input.vaultPath)
    if (key === this.vaultKey && this.indexer) { this.scheduleSoon(0); return }
    this.stop()
    void input.api.getOcrIndexInfo?.().then((info) => { hostWorkers = Math.max(1, Math.min(4, info.workers)) }).catch(() => undefined)
    const generation = ++this.generation
    const store = await openDocSearchStore(key)
    if (generation !== this.generation) { store.close(); return }
    this.vaultKey = key
    this.closeStore = store.close
    const api = input.api
    this.indexer = new DocIndexer({
      store,
      list: async () => listSearchDocuments(await api.getTree(), (path) => `${SESSION}:${this.storyVersions.get(path) ?? 0}`),
      extractor: createBrowserExtractor({
        api,
        // The TrOCR client (ONNX runtime glue) loads on the first scanned page, not at startup.
        recognize: recognizeLine,
        cache: () => ocrCache(),
        engine: ocrEngineKey(input.platform),
        concurrency: () => hostWorkers,
        producer: `fanotes-${input.platform}/${input.version ?? 'dev'} doc-search/1`,
      }),
      gate: async () => {
        // Background work only while the user is not typing or writing.
        for (;;) {
          if (generation !== this.generation) return
          const quietFor = performance.now() - lastInput
          if (quietFor >= QUIET_MS || document.hidden) break
          await sleep(QUIET_MS - quietFor + 50)
        }
        await idle()
        if (generation === this.generation) await waitForPower()
      },
      onProgress: (progress) => {
        if (generation !== this.generation) return
        this.latest = progress
        if (this.osEnabled) this.scheduleOsSync(OS_SYNC_DELAY_MS)
        for (const listener of this.listeners) listener(progress)
      },
    })
    await this.indexer.load()
    this.scheduleSoon(2500)
  }

  /** Closes the current vault's index (vault switch, reset, sign-out of the app). */
  stop() {
    this.generation += 1
    for (const release of [...powerWaiters]) release()
    this.indexer?.cancel()
    this.indexer = null
    this.closeStore?.()
    this.closeStore = null
    this.vaultKey = ''
    if (this.changeTimer !== null) window.clearTimeout(this.changeTimer)
    this.changeTimer = null
    if (this.osTimer !== null) window.clearTimeout(this.osTimer)
    this.osTimer = null
    this.osSent.clear()
    this.osPruned = false
  }

  /**
   * Desktop system search (Windows Search, GNOME, KRunner, rofi, file indexers): while on, what this index holds
   * is mirrored to plain-text sidecars by the main process. The index is only read (listDocs/unitsOf).
   */
  setOsSearch(enabled: boolean) {
    if (enabled === this.osEnabled) return
    this.osEnabled = enabled
    this.osSent.clear()
    this.osPruned = false
    if (enabled) this.scheduleOsSync(1500)
  }

  /**
   * The folders kept out of the system search changed (sync-excluded + AI-excluded settings). The main process drops the
   * sidecars of newly excluded folders itself, but notes of a folder that is no longer excluded were counted as sent:
   * forget what was sent so the next pass writes them again.
   */
  setOsExclusions(key: string) {
    if (key === this.osExclusions) return
    this.osExclusions = key
    if (!this.osEnabled) return
    this.osSent.clear()
    // osSent no longer knows what was written, so a note deleted from now on is only found by a full prune.
    this.osPruned = false
    this.scheduleOsSync(1500)
  }

  private scheduleOsSync(delay: number) {
    if (this.osTimer !== null) window.clearTimeout(this.osTimer)
    this.osTimer = window.setTimeout(() => { this.osTimer = null; void this.runOsSync() }, delay)
  }

  private async runOsSync() {
    const send = window.fanotes?.syncOsSearch
    const index = this.indexer?.index
    if (!this.osEnabled || !send || !index || this.osBusy || this.latest?.state === 'loading') return
    const generation = this.generation
    this.osBusy = true
    try {
      let retryLater = false
      const current = new Map<string, string>()
      const changed: DocRecord[] = []
      for (const doc of index.listDocs()) {
        const signature = `${doc.fingerprint}|${doc.status}|${doc.ocrPages}|${doc.updatedAt}`
        current.set(doc.path, signature)
        if (this.osSent.get(doc.path) !== signature) changed.push(doc)
      }
      for (let at = 0; at < changed.length; at += OS_SYNC_BATCH) {
        const upserts: Array<{ path: string; title: string; units: Array<{ kind: string; source: string; page?: number; text: string }> }> = []
        const signatures = new Map<string, string>()
        for (const doc of changed.slice(at, at + OS_SYNC_BATCH)) {
          const units = index.unitsOf(doc.path).map((unit) => ({ kind: unit.kind, source: unit.source, ...(unit.page ? { page: unit.page } : {}), text: unit.text }))
          // A document that is being read again has no units for a moment: keep its sidecar until the new text is in.
          // An indexed note that really became empty must lose its sidecar text, so only a partial read keeps it.
          if (!units.length && doc.status === 'partial' && this.osSent.has(doc.path)) continue
          upserts.push({ path: doc.path, title: doc.title, units })
          signatures.set(doc.path, current.get(doc.path) ?? '')
        }
        if (generation !== this.generation || !this.osEnabled) return
        const result = upserts.length ? await send({ upserts }) : null
        if (result?.off) { this.scheduleOsSync(OS_SYNC_RETRY_MS); return }
        // Documents the main process did not write (payload cap, a file system error) are sent again later.
        const deferred: string[] = Array.isArray(result?.deferred) ? result.deferred : []
        const failed: string[] = Array.isArray(result?.failed) ? result.failed : []
        const unsent = new Set<string>([...deferred, ...failed])
        for (const [path, signature] of signatures) if (!unsent.has(path)) this.osSent.set(path, signature)
        if (deferred.length) retryLater = true
      }
      if (retryLater) this.scheduleOsSync(OS_SYNC_RETRY_MS)
      // Sidecars of deleted or renamed documents go once the pass is over (the index is complete then).
      const gone = [...this.osSent.keys()].filter((path) => !current.has(path))
      if (generation === this.generation && this.osEnabled && this.latest?.state === 'idle' && this.latest.pending === 0 && (gone.length || !this.osPruned)) {
        if ((await send({ keep: [...current.keys()] }))?.off) { this.scheduleOsSync(OS_SYNC_RETRY_MS); return }
        this.osPruned = true
        for (const path of gone) this.osSent.delete(path)
      }
    } catch {
      // The sidecars are a convenience; the next progress event tries again.
    } finally {
      this.osBusy = false
    }
  }

  /** Call after saves, imports, renames, moves, deletes and sync. Coalesced. */
  notifyChanged() { this.scheduleSoon(CHANGE_DEBOUNCE_MS) }

  /** A story's files changed (writing-mode save, sync): it is read again on the next pass. */
  notifyStoryChanged(storyPath: string) {
    this.storyVersions.set(storyPath, (this.storyVersions.get(storyPath) ?? 0) + 1)
    this.notifyChanged()
  }

  private scheduleSoon(delay: number) {
    if (this.changeTimer !== null) window.clearTimeout(this.changeTimer)
    this.changeTimer = window.setTimeout(() => {
      this.changeTimer = null
      if (this.indexer && !this.indexer.isPaused) void this.indexer.schedule()
    }, delay)
  }

  search(query: string): SearchResult[] {
    const started = performance.now()
    const results = this.indexer?.index.search(query) ?? []
    // Visible in the performance timeline (and to the search performance check).
    try { performance.measure('fanotes:doc-search', { start: started, end: performance.now() }) } catch { /* no timeline */ }
    return results
  }

  progress() { return this.latest ?? this.indexer?.progress() ?? null }

  subscribe(listener: Listener) {
    this.listeners.add(listener)
    const current = this.progress()
    if (current) listener(current)
    return () => { this.listeners.delete(listener) }
  }

  pause() { this.indexer?.pause() }
  resume() { void this.indexer?.resume() }
  retry() { void this.indexer?.retryFailed() }
  rebuild() { void this.indexer?.rebuild() }
  issues() {
    return (this.indexer?.index.listDocs() ?? [])
      .filter((doc) => doc.status === 'unsupported' || doc.status === 'failed' || doc.issues.length)
      .map((doc) => ({ path: doc.path, title: doc.title, status: doc.status, reason: doc.reason, issues: doc.issues }))
  }
}

export const docSearch = new DocSearchService()

export { requestPdfReveal } from './reveal'
