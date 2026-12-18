import TrocrWorker from './trocrWorker?worker&inline'
import { effectiveOcrThreadCount, ocrWorkerKeepAliveMilliseconds } from './resourceLimits'

type TrocrWorkerResponse = {
  id?: string
  text?: string
  candidates?: string[]
  error?: string
}

export type TrocrLineRecognition = {
  text: string
  candidates: string[]
}

type PendingRequest = {
  resolve: (result: TrocrLineRecognition) => void
  reject: (error: Error) => void
  timeout: ReturnType<typeof globalThis.setTimeout>
}

const workers: Worker[] = []
const inFlight = new Map<Worker, number>()
/** Interactive OCR uses one worker; the background OCR host raises this (see setTrocrMaxWorkers). */
let maxWorkers = 1

export const setTrocrMaxWorkers = (count: number) => { maxWorkers = Math.max(1, Math.min(4, Math.floor(count) || 1)) }
let idleTimer: ReturnType<typeof globalThis.setTimeout> | null = null
/**
 * Every worker holds its own copy of the model (about 400 MB of WASM heap, which never shrinks). An
 * additional worker is stopped again after a short pause while the first one stays for the configured
 * keep-alive, so a burst of scans does not leave the second copy resident.
 */
export const EXTRA_WORKER_IDLE_MS = 10_000
let retireTimer: ReturnType<typeof globalThis.setTimeout> | null = null
const lastDone = new Map<Worker, number>()
/**
 * The thread count each worker was started with. The worker refuses a request whose runtime configuration differs
 * from its own, so a changed setting needs a fresh worker; the old one only finishes what it already accepted.
 */
const workerThreads = new Map<Worker, number>()
const draining = new Set<Worker>()
let unavailableUntil = 0
let desktopRuntimeModuleSourcePromise: Promise<string> | null = null
const pending = new Map<string, PendingRequest>()

const retireIdleExtras = () => {
  retireTimer = null
  const now = Date.now()
  for (let index = workers.length - 1; index >= 1; index -= 1) {
    const entry = workers[index]!
    if ((inFlight.get(entry) ?? 0) === 0 && now - (lastDone.get(entry) ?? 0) >= EXTRA_WORKER_IDLE_MS) {
      workers.splice(index, 1)
      inFlight.delete(entry)
      lastDone.delete(entry)
      entry.terminate()
    }
  }
  if (workers.length > 1) retireTimer = globalThis.setTimeout(retireIdleExtras, EXTRA_WORKER_IDLE_MS)
}

const stopWorker = (reason?: Error) => {
  if (idleTimer !== null) globalThis.clearTimeout(idleTimer)
  idleTimer = null
  if (retireTimer !== null) globalThis.clearTimeout(retireTimer)
  retireTimer = null
  for (const entry of [...workers.splice(0), ...draining]) entry.terminate()
  draining.clear()
  inFlight.clear()
  lastDone.clear()
  workerThreads.clear()
  pending.forEach((request) => {
    globalThis.clearTimeout(request.timeout)
    request.reject(reason ?? new Error('Die lokale TrOCR-Laufzeit wurde beendet.'))
  })
  pending.clear()
}

const scheduleIdleShutdown = () => {
  if (idleTimer !== null) globalThis.clearTimeout(idleTimer)
  // Reclaim the decoder, encoder and WASM heaps promptly after a conversion.
  // A subsequent conversion can still recreate the lazy worker at any time.
  idleTimer = globalThis.setTimeout(() => stopWorker(), ocrWorkerKeepAliveMilliseconds())
}

const spawnWorker = (threads: number) => {
  // Electron cannot reliably start an ES-module worker directly from inside
  // app.asar/file://. Vite's inline worker is still loaded only with this lazy
  // OCR module, but runs from a CSP-approved blob URL on Desktop and Web.
  const next = new TrocrWorker({
    name: 'fanotes-trocr',
  })
  next.onmessage = (event: MessageEvent<TrocrWorkerResponse>) => {
    const id = event.data?.id
    if (!id) return
    const request = pending.get(id)
    if (!request) return
    pending.delete(id)
    inFlight.set(next, Math.max(0, (inFlight.get(next) ?? 1) - 1))
    lastDone.set(next, Date.now())
    if (draining.has(next) && (inFlight.get(next) ?? 0) === 0) {
      draining.delete(next)
      inFlight.delete(next)
      lastDone.delete(next)
      workerThreads.delete(next)
      next.terminate()
    }
    if (workers.length > 1 && retireTimer === null) retireTimer = globalThis.setTimeout(retireIdleExtras, EXTRA_WORKER_IDLE_MS)
    globalThis.clearTimeout(request.timeout)
    if (typeof event.data.text === 'string') {
      const candidates = Array.isArray(event.data.candidates)
        ? event.data.candidates.filter((entry): entry is string => typeof entry === 'string').slice(0, 4)
        : []
      request.resolve({
        text: event.data.text,
        candidates: candidates.includes(event.data.text)
          ? candidates
          : [event.data.text, ...candidates].slice(0, 4),
      })
    }
    else request.reject(new Error(event.data.error || 'Das lokale TrOCR-Modell hat kein Ergebnis geliefert.'))
    if (![...inFlight.values()].some((count) => count > 0)) scheduleIdleShutdown()
  }
  next.onerror = () => {
    unavailableUntil = Date.now() + 30_000
    stopWorker(new Error('Der lokale TrOCR-Worker konnte nicht gestartet werden.'))
  }
  workers.push(next)
  inFlight.set(next, 0)
  workerThreads.set(next, threads)
  return next
}

/** Takes workers started with another thread count out of rotation; busy ones are stopped once they are done. */
const retireStaleWorkers = (threads: number) => {
  for (let index = workers.length - 1; index >= 0; index -= 1) {
    const entry = workers[index]!
    if (workerThreads.get(entry) === threads) continue
    workers.splice(index, 1)
    if ((inFlight.get(entry) ?? 0) === 0) {
      inFlight.delete(entry)
      lastDone.delete(entry)
      workerThreads.delete(entry)
      entry.terminate()
    } else draining.add(entry)
  }
}

/** The least busy worker; another one is started while all are busy and the limit allows it. */
const createWorker = (threads: number) => {
  retireStaleWorkers(threads)
  const idle = workers.find((entry) => (inFlight.get(entry) ?? 0) === 0)
  if (idle) return idle
  if (workers.length < maxWorkers) return spawnWorker(threads)
  return workers.reduce((best, entry) => ((inFlight.get(entry) ?? 0) < (inFlight.get(best) ?? 0) ? entry : best))
}

const recognitionAssetRoot = () => window.fanotes.platform === 'web'
  ? new URL('./ocr/', document.baseURI).href
  : 'fanotes-model://local/'

type RuntimeManifest = {
  assets?: Array<{
    file?: string
    size?: number
    sha256?: string
  }>
}

const bytesToHex = (bytes: ArrayBuffer) => Array.from(new Uint8Array(bytes), (value) => (
  value.toString(16).padStart(2, '0')
)).join('')

const loadVerifiedDesktopRuntimeModule = (root: string) => {
  if (window.fanotes.platform === 'web') return Promise.resolve<string | undefined>(undefined)
  if (!desktopRuntimeModuleSourcePromise) {
    desktopRuntimeModuleSourcePromise = (async () => {
      const moduleName = 'ort-wasm-simd-threaded.mjs'
      const [manifestResponse, moduleResponse] = await Promise.all([
        fetch(new URL('trocr-runtime/manifest.json', root)),
        fetch(new URL(`trocr-runtime/${moduleName}`, root)),
      ])
      if (!manifestResponse.ok || !moduleResponse.ok) {
        throw new Error('Die lokale TrOCR-Laufzeit konnte nicht vollständig geladen werden.')
      }
      const manifest = await manifestResponse.json() as RuntimeManifest
      const asset = manifest.assets?.find((entry) => entry.file === moduleName)
      const bytes = await moduleResponse.arrayBuffer()
      if (
        !asset
        || !Number.isSafeInteger(asset.size)
        || asset.size !== bytes.byteLength
        || bytes.byteLength < 1_000
        || bytes.byteLength > 64 * 1024
        || !/^[a-f0-9]{64}$/u.test(asset.sha256 ?? '')
      ) throw new Error('Das lokale TrOCR-Laufzeitmanifest ist ungültig.')
      const actualDigest = bytesToHex(await globalThis.crypto.subtle.digest('SHA-256', bytes))
      if (actualDigest !== asset.sha256) {
        throw new Error('Die lokale TrOCR-Laufzeit hat die Integritätsprüfung nicht bestanden.')
      }
      return new TextDecoder().decode(bytes)
    })().catch((error) => {
      desktopRuntimeModuleSourcePromise = null
      throw error
    })
  }
  return desktopRuntimeModuleSourcePromise
}

export const recognizeTrocrLineCandidates = async (
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  timeoutMs = 60_000,
) => {
  if (Date.now() < unavailableUntil) {
    return Promise.reject(new Error('Das lokale TrOCR-Modell befindet sich nach einem Ladefehler kurz im Fallback-Modus.'))
  }
  if (pixels.byteLength !== width * height * 4) {
    return Promise.reject(new Error('Die gerenderte TrOCR-Zeile besitzt eine ungültige Grösse.'))
  }
  const id = globalThis.crypto?.randomUUID?.() ?? `trocr-${Date.now()}-${Math.random().toString(16).slice(2)}`
  const root = recognitionAssetRoot()
  const modelId = window.fanotes.platform === 'web' ? 'fanotes-trocr-web' : 'fanotes-trocr'
  const runtimeModuleSource = await loadVerifiedDesktopRuntimeModule(root)
  const transferable = Uint8ClampedArray.from(pixels).buffer
  return new Promise<TrocrLineRecognition>((resolve, reject) => {
    let timeout: ReturnType<typeof globalThis.setTimeout> | undefined
    let counted: Worker | null = null
    try {
      if (idleTimer !== null) { globalThis.clearTimeout(idleTimer); idleTimer = null }
      const threads = effectiveOcrThreadCount(window.fanotes.platform === 'web' ? 2 : 4)
      const target = createWorker(threads)
      // A worker reads its lines one after the other: a line queued behind k others only starts after them,
      // so it gets k + 1 budgets. Otherwise a healthy but busy worker would time out (and, as a timeout
      // restarts the worker, fail every other pending line with it).
      const queued = inFlight.get(target) ?? 0
      timeout = globalThis.setTimeout(() => {
        pending.delete(id)
        unavailableUntil = Date.now() + 15_000
        stopWorker(new Error('Die lokale TrOCR-Erkennung hat das Zeitlimit überschritten.'))
        reject(new Error('Die lokale TrOCR-Erkennung hat das Zeitlimit überschritten.'))
      }, Math.max(5_000, Math.min(120_000, timeoutMs)) * (queued + 1))
      pending.set(id, { resolve, reject, timeout })
      inFlight.set(target, queued + 1)
      counted = target
      target.postMessage({
        id,
        pixels: transferable,
        width,
        height,
        modelRoot: root,
        modelId,
        runtimeWasmUrl: new URL('trocr-runtime/ort-wasm-simd-threaded.wasm', root).href,
        runtimeModuleUrl: new URL('trocr-runtime/ort-wasm-simd-threaded.mjs', root).href,
        runtimeModuleSource,
        threads,
      }, [transferable])
    } catch (error) {
      pending.delete(id)
      if (timeout !== undefined) globalThis.clearTimeout(timeout)
      // A send that threw never gets an answer: without this the worker counted as busy for good, the idle shutdown
      // never ran and the model's heap stayed resident.
      if (counted && inFlight.has(counted)) {
        inFlight.set(counted, Math.max(0, (inFlight.get(counted) ?? 1) - 1))
        if (![...inFlight.values()].some((count) => count > 0)) scheduleIdleShutdown()
      }
      reject(error instanceof Error ? error : new Error('Der lokale TrOCR-Worker konnte nicht angesprochen werden.'))
    }
  })
}

export const recognizeTrocrLine = async (
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  timeoutMs = 60_000,
) => (await recognizeTrocrLineCandidates(pixels, width, height, timeoutMs)).text

export const resetTrocrRecognitionForTests = () => {
  unavailableUntil = 0
  stopWorker()
}
