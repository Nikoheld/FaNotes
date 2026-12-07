'use strict'

// Background OCR host. Reading text lines with the local TrOCR model is the CPU cost of document
// indexing (about nine tenths of it). It runs here, in its own hidden renderer process, instead of in
// the window the user types in:
//   - the process priority is lowered (below normal on Windows, nice 10 on Linux), so typing, pen input
//     and every other program come first;
//   - the number of OCR workers is one by default and never more than cores - 2 (see `workerCount`); each
//     worker runs the model on one thread;
//   - the process is closed again a while after the last request, which returns its memory.
// Requests are event driven (IPC); nothing here polls.

const os = require('node:os')
const path = require('node:path')

const CHANNEL_LINE = 'fanotes-ocr-host:line'
const CHANNEL_RESULT = 'fanotes-ocr-host:result'
const CHANNEL_READY = 'fanotes-ocr-host:ready'
const MAX_LINE_PIXELS = 4096 * 1024 * 4
const READY_TIMEOUT_MS = 30_000
const REQUEST_TIMEOUT_MS = 120_000

/**
 * One worker, one ONNX thread, unless the user raised "OCR-Rechenkerne": then that many workers, never more than
 * cores - 2 (min 1) or 4. Below 12 GB RAM, with little free memory or on battery it is always one.
 */
const SMALL_MEMORY_BYTES = 12 * 1024 ** 3
/** Every worker holds its own copy of the model (~450 MB resident); a second one needs this much free on top. */
const MIN_FREE_FOR_SECOND_WORKER = 3 * 1024 ** 3
const workerCount = (configured, cores = os.cpus().length, totalMemory = os.totalmem(), onBattery = false, freeMemory = Infinity) => {
  if (onBattery || totalMemory < SMALL_MEMORY_BYTES || freeMemory < MIN_FREE_FOR_SECOND_WORKER) return 1
  const ceiling = Math.max(1, Math.min(4, cores - 2))
  const wanted = Number.isSafeInteger(configured) && configured >= 1 ? Math.min(4, configured) : 1
  return Math.max(1, Math.min(wanted, ceiling))
}

/**
 * Lowers the priority of a process. On Linux setpriority() acts on one thread, not the whole process
 * (QA-032: the OCR renderer still ran at nice 0 because only its main thread was lowered), so every
 * thread under /proc/<pid>/task is set; threads created later inherit the nice value of their creator,
 * and the caller repeats this when the host (re)starts or gets work. Failures are ignored: it is not
 * permitted everywhere and the process then just runs at normal priority.
 */
const lowerProcessPriority = (pid, { osModule = os, fsModule = require('node:fs'), platform = process.platform } = {}) => {
  if (!Number.isSafeInteger(pid) || pid <= 0) return 0
  const level = osModule.constants.priority.PRIORITY_BELOW_NORMAL
  let lowered = 0
  const set = (id) => {
    try { osModule.setPriority(id, level); lowered += 1 } catch { /* gone, or not permitted */ }
  }
  set(pid)
  if (platform === 'linux') {
    let threads = []
    try { threads = fsModule.readdirSync(`/proc/${pid}/task`) } catch { /* no procfs */ }
    for (const name of threads) {
      const id = Number(name)
      if (Number.isSafeInteger(id) && id > 0 && id !== pid) set(id)
    }
  }
  return lowered
}

const lowerPriority = (webContents) => {
  try {
    lowerProcessPriority(webContents.getOSProcessId())
  } catch {
    // The process may already be gone.
  }
}

const validRequest = (request) => (
  request
  && typeof request === 'object'
  && Number.isSafeInteger(request.width) && request.width >= 8 && request.width <= 4096
  && Number.isSafeInteger(request.height) && request.height >= 8 && request.height <= 1024
  && ArrayBuffer.isView(request.pixels)
  && request.pixels.byteLength === request.width * request.height * 4
  && request.pixels.byteLength <= MAX_LINE_PIXELS
)

/**
 * @param {{ BrowserWindow: any, ipcMain: any, pagePath: () => string, devUrl: () => string | null, preload: string,
 *   configuredWorkers: () => number, onBattery?: () => boolean, keepAliveMs: () => number, createWindow?: (options: any) => any }} options
 */
function createOcrHost(options) {
  let win = null
  let ready = null
  let sequence = 0
  let idleTimer = null
  const pending = new Map()

  const workers = () => workerCount(options.configuredWorkers(), os.cpus().length, os.totalmem(), Boolean(options.onBattery?.()), os.freemem())

  const failAll = (error) => {
    for (const waiter of pending.values()) { clearTimeout(waiter.timer); waiter.reject(error) }
    pending.clear()
  }

  const close = () => {
    if (idleTimer) clearTimeout(idleTimer)
    idleTimer = null
    const current = win
    win = null
    ready = null
    failAll(new Error('OCR-Host beendet'))
    if (current && !current.isDestroyed()) current.destroy()
  }

  const scheduleClose = () => {
    if (idleTimer) clearTimeout(idleTimer)
    idleTimer = setTimeout(() => { idleTimer = null; if (!pending.size) close() }, Math.max(1, options.keepAliveMs()))
    idleTimer.unref?.()
  }

  const onMessage = (event, channel, id, payload) => {
    if (!win || event.sender !== win.webContents) return
    if (channel === CHANNEL_RESULT) {
      const waiter = pending.get(id)
      if (!waiter) return
      pending.delete(id)
      clearTimeout(waiter.timer)
      if (payload && typeof payload.text === 'string') waiter.resolve(payload.text.slice(0, 2000))
      else waiter.reject(new Error(typeof payload?.error === 'string' ? payload.error.slice(0, 200) : 'OCR fehlgeschlagen'))
      if (!pending.size) scheduleClose()
    }
  }

  const start = () => {
    if (win && ready) return ready
    const created = options.createWindow ? options.createWindow({ workers: workers() }) : new options.BrowserWindow({
      show: false,
      width: 320,
      height: 240,
      skipTaskbar: true,
      focusable: false,
      webPreferences: {
        preload: options.preload,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false,
        spellcheck: false,
        // The OCR must keep running while nothing is shown.
        backgroundThrottling: false,
        devTools: false,
        additionalArguments: [`--fanotes-ocr-workers=${workers()}`],
      },
    })
    win = created
    const contents = created.webContents
    lowerPriority(contents)
    contents.on('did-start-loading', () => lowerPriority(contents))
    contents.on('will-attach-webview', (event) => event.preventDefault())
    contents.on('will-navigate', (event) => event.preventDefault())
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    created.on('closed', () => { if (win === created) { win = null; ready = null; failAll(new Error('OCR-Host beendet')) } })
    contents.on('render-process-gone', () => { if (win === created) close() })
    ready = new Promise((resolve, reject) => {
      const timer = setTimeout(() => { reject(new Error('OCR-Host startet nicht')); close() }, READY_TIMEOUT_MS)
      const handler = (event, channel) => {
        if (channel !== CHANNEL_READY || event.sender !== contents) return
        clearTimeout(timer)
        options.ipcMain.removeListener('fanotes-ocr-host', handler)
        lowerPriority(contents)
        resolve()
      }
      options.ipcMain.on('fanotes-ocr-host', handler)
      created.once('closed', () => { clearTimeout(timer); options.ipcMain.removeListener('fanotes-ocr-host', handler) })
    })
    ready.catch(() => undefined)
    const dev = options.devUrl()
    void (dev ? created.loadURL(`${dev}/ocr-host.html`) : created.loadFile(options.pagePath())).catch(() => close())
    return ready
  }

  options.ipcMain.on('fanotes-ocr-host', (event, channel, id, payload) => onMessage(event, channel, id, payload))

  /** Reads one text line. Rejects when the host cannot run; the caller falls back to its own worker. */
  const recognize = async (request) => {
    if (!validRequest(request)) throw new Error('Die OCR-Eingabe ist ungültig.')
    if (idleTimer) { clearTimeout(idleTimer); idleTimer = null }
    await start()
    const target = win
    if (!target || target.isDestroyed()) throw new Error('OCR-Host nicht verfügbar')
    const id = ++sequence
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new Error('OCR-Zeitlimit')); if (!pending.size) scheduleClose() }, REQUEST_TIMEOUT_MS)
      pending.set(id, { resolve, reject, timer })
      // Worker threads the renderer started since the last call inherit the lowered value, but re-apply cheaply.
      lowerPriority(target.webContents)
      target.webContents.send(CHANNEL_LINE, id, { pixels: request.pixels, width: request.width, height: request.height })
    })
  }

  return { recognize, close, workers, get running() { return Boolean(win) } }
}

module.exports = { createOcrHost, workerCount, lowerProcessPriority, validRequest, CHANNEL_LINE, CHANNEL_RESULT, CHANNEL_READY }
