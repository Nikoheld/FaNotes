// Probes for the long-session soak (scripts/soak-long-session.mjs): what grows in the renderer, the main process and
// the helper processes while the app stays open. Everything here only reads; the instrumentation script runs in the
// renderer before the app code (page.addInitScript) and keeps counters, never the objects themselves.
import fs from 'node:fs'
import path from 'node:path'
import { descendants, memory as processMemory } from './../bench-desktop/lib/procs.mjs'

/** Runs in every renderer document before the app: counts live timers, frames, workers, canvases, bitmaps. */
export const INSTRUMENT = () => {
  if (window.__soak) return
  const soak = {
    timeouts: new Set(), intervals: new Set(), frames: new Set(),
    fired: { timeout: 0, interval: 0, frame: 0 }, workersStarted: 0, workersEnded: 0,
    bitmapsMade: 0, bitmapsClosed: 0, canvases: new Set(), offscreen: new Set(), made: { timeout: 0, interval: 0, frame: 0 },
  }
  window.__soak = soak
  const realTimeout = window.setTimeout.bind(window)
  const realClearTimeout = window.clearTimeout.bind(window)
  const realInterval = window.setInterval.bind(window)
  const realClearInterval = window.clearInterval.bind(window)
  const realFrame = window.requestAnimationFrame.bind(window)
  const realCancelFrame = window.cancelAnimationFrame.bind(window)
  window.setTimeout = (callback, delay, ...args) => {
    if (typeof callback !== 'function') return realTimeout(callback, delay, ...args)
    soak.made.timeout += 1
    const id = realTimeout((...inner) => { soak.timeouts.delete(id); soak.fired.timeout += 1; return callback(...inner) }, delay, ...args)
    soak.timeouts.add(id)
    return id
  }
  window.clearTimeout = (id) => { soak.timeouts.delete(id); return realClearTimeout(id) }
  window.setInterval = (callback, delay, ...args) => {
    if (typeof callback !== 'function') return realInterval(callback, delay, ...args)
    soak.made.interval += 1
    const id = realInterval((...inner) => { soak.fired.interval += 1; return callback(...inner) }, delay, ...args)
    soak.intervals.add(id)
    return id
  }
  window.clearInterval = (id) => { soak.intervals.delete(id); return realClearInterval(id) }
  window.requestAnimationFrame = (callback) => {
    soak.made.frame += 1
    const id = realFrame((time) => { soak.frames.delete(id); soak.fired.frame += 1; return callback(time) })
    soak.frames.add(id)
    return id
  }
  window.cancelAnimationFrame = (id) => { soak.frames.delete(id); return realCancelFrame(id) }
  const RealWorker = window.Worker
  window.Worker = class extends RealWorker {
    constructor(...args) {
      super(...args)
      soak.workersStarted += 1
      let ended = false
      const end = () => { if (!ended) { ended = true; soak.workersEnded += 1 } }
      const terminate = this.terminate.bind(this)
      this.terminate = () => { end(); terminate() }
    }
  }
  const realBitmap = window.createImageBitmap.bind(window)
  window.createImageBitmap = async (...args) => { const bitmap = await realBitmap(...args); soak.bitmapsMade += 1; return bitmap }
  const realClose = ImageBitmap.prototype.close
  ImageBitmap.prototype.close = function close() { soak.bitmapsClosed += 1; return realClose.call(this) }
  const realCreate = document.createElement.bind(document)
  document.createElement = (name, options) => {
    const element = realCreate(name, options)
    if (String(name).toLowerCase() === 'canvas') soak.canvases.add(new WeakRef(element))
    return element
  }
  const RealOffscreen = window.OffscreenCanvas
  if (RealOffscreen) {
    window.OffscreenCanvas = class extends RealOffscreen {
      constructor(...args) { super(...args); soak.offscreen.add(new WeakRef(this)) }
    }
  }
}

/** Reads the renderer-side counters (after the caller forced a GC): live canvases and their pixels, timers, workers. */
export const readRenderer = () => {
  const soak = window.__soak
  if (!soak) return null
  let attached = 0
  let attachedPixels = 0
  let detached = 0
  let detachedPixels = 0
  for (const ref of [...soak.canvases]) {
    const canvas = ref.deref()
    if (!canvas) { soak.canvases.delete(ref); continue }
    const pixels = canvas.width * canvas.height
    if (canvas.isConnected) { attached += 1; attachedPixels += pixels } else { detached += 1; detachedPixels += pixels }
  }
  let offscreen = 0
  let offscreenPixels = 0
  for (const ref of [...soak.offscreen]) {
    const canvas = ref.deref()
    if (!canvas) { soak.offscreen.delete(ref); continue }
    offscreen += 1
    offscreenPixels += canvas.width * canvas.height
  }
  let localStorageBytes = 0
  try { for (let index = 0; index < localStorage.length; index += 1) { const key = localStorage.key(index); localStorageBytes += key.length + (localStorage.getItem(key) ?? '').length } } catch { /* blocked */ }
  return {
    timeouts: soak.timeouts.size, intervals: soak.intervals.size, frames: soak.frames.size,
    fired: { ...soak.fired }, made: { ...soak.made },
    workersLive: soak.workersStarted - soak.workersEnded, workersStarted: soak.workersStarted,
    bitmapsLive: soak.bitmapsMade - soak.bitmapsClosed, bitmapsMade: soak.bitmapsMade,
    canvases: { attached, attachedMpx: Math.round(attachedPixels / 1e4) / 100, detached, detachedMpx: Math.round(detachedPixels / 1e4) / 100 },
    offscreen: { count: offscreen, mpx: Math.round(offscreenPixels / 1e4) / 100 },
    localStorageKb: Math.round(localStorageBytes / 1024),
    domNodes: document.getElementsByTagName('*').length,
  }
}

/** Main process through the --inspect port. `mainEval(expression)` returns the value. */
export const MAIN_PROBE = `(() => {
  const { app, ipcMain } = process.mainModule.require('electron')
  const v8 = process.mainModule.require('v8')
  if (!globalThis.__gc) { v8.setFlagsFromString('--expose-gc'); globalThis.__gc = process.mainModule.require('vm').runInNewContext('gc') }
  globalThis.__gc()
  const mem = process.memoryUsage()
  const heap = v8.getHeapStatistics()
  const resources = {}
  for (const name of process.getActiveResourcesInfo()) resources[name] = (resources[name] ?? 0) + 1
  const metrics = app.getAppMetrics().map((item) => ({ pid: item.pid, type: item.type, name: item.name ?? '', workingSetMb: Math.round((item.memory?.workingSetSize ?? 0) / 1024), cpu: Math.round(item.cpu.percentCPUUsage * 10) / 10 }))
  const ipc = globalThis.__ipcCounts ?? {}
  return { rssMb: Math.round(mem.rss / 1048576), heapUsedMb: Math.round(mem.heapUsed / 104857.6) / 10, externalMb: Math.round(mem.external / 104857.6) / 10, arrayBuffersMb: Math.round(mem.arrayBuffers / 104857.6) / 10, heapTotalMb: Math.round(heap.total_heap_size / 104857.6) / 10, nativeContexts: heap.number_of_native_contexts, detachedContexts: heap.number_of_detached_contexts, resources, metrics, ipcTotal: Object.values(ipc).reduce((sum, value) => sum + value, 0), ipc }
})()`

/** Counts ipcMain.handle / .on traffic by channel. Installed once, after the app registered its handlers. */
export const MAIN_IPC_COUNTER = `(() => {
  const { ipcMain } = process.mainModule.require('electron')
  if (globalThis.__ipcCounts) return 'already'
  const counts = (globalThis.__ipcCounts = {})
  const bump = (channel) => { counts[channel] = (counts[channel] ?? 0) + 1 }
  const handlers = ipcMain._invokeHandlers
  if (handlers instanceof Map) for (const [channel, handler] of [...handlers]) handlers.set(channel, (...args) => { bump(channel); return handler(...args) })
  const emit = ipcMain.emit.bind(ipcMain)
  ipcMain.emit = (channel, ...args) => { bump(channel); return emit(channel, ...args) }
  return handlers instanceof Map ? handlers.size : -1
})()`

const fileSize = (target) => { try { return fs.statSync(target).size } catch { return 0 } }
const directorySize = (directory) => {
  let total = 0
  let entries = []
  try { entries = fs.readdirSync(directory, { withFileTypes: true }) } catch { return 0 }
  for (const entry of entries) {
    const target = path.join(directory, entry.name)
    total += entry.isDirectory() ? directorySize(target) : fileSize(target)
  }
  return total
}

/** Sizes (KB) of what the app keeps on disk in its data directory: logs, config and state files, caches. */
export const diskSizes = (userData) => {
  const result = { logsKb: Math.round(directorySize(path.join(userData, 'logs')) / 1024), configKb: Math.round(fileSize(path.join(userData, 'config.json')) / 1024) }
  let stateKb = 0
  let totalKb = 0
  const biggest = []
  for (const entry of fs.readdirSync(userData, { withFileTypes: true })) {
    if (/^(Cache|Code Cache|GPUCache|DawnGraphiteCache|DawnWebGPUCache|Service Worker|Crashpad|blob_storage|Session Storage|Shared Dictionary)$/u.test(entry.name)) continue
    const target = path.join(userData, entry.name)
    const size = entry.isDirectory() ? directorySize(target) : fileSize(target)
    totalKb += size / 1024
    biggest.push([entry.name, Math.round(size / 1024)])
    if (/\.json$/u.test(entry.name) || entry.name === 'sync') stateKb += size / 1024
  }
  result.stateKb = Math.round(stateKb)
  result.dataKb = Math.round(totalKb)
  result.idbKb = Math.round(directorySize(path.join(userData, 'IndexedDB')) / 1024)
  result.localStorageDirKb = Math.round(directorySize(path.join(userData, 'Local Storage')) / 1024)
  result.top = biggest.sort((a, b) => b[1] - a[1]).slice(0, 5)
  return result
}

const cpuTicks = (pid) => {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8')
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
    return Number(fields[11]) + Number(fields[12])
  } catch { return null }
}

/** Per process kind: RSS (MB) and CPU seconds since the previous call; `rootPid` is the xvfb-run wrapper. */
export const processTable = (rootPid) => {
  const table = processMemory(rootPid)
  const byKind = {}
  for (const item of table.processes) {
    let cmdline = ''
    try { cmdline = fs.readFileSync(`/proc/${item.pid}/cmdline`, 'utf8').replace(/\0/gu, ' ') } catch { continue }
    if (!/electron/u.test(cmdline)) continue
    const type = /--type=([\w-]+)/u.exec(cmdline)?.[1] ?? 'main'
    if (/xvfb-run|\/bin\/sh/u.test(cmdline) && !/--type=/u.test(cmdline) && /xvfb-run/u.test(cmdline)) continue
    const kind = type === 'gpu-process' ? 'gpu' : type
    byKind[kind] = byKind[kind] ?? { count: 0, rssMb: 0, pssMb: 0, ticks: 0 }
    byKind[kind].count += 1
    byKind[kind].rssMb += item.rssMb
    byKind[kind].pssMb += item.pssMb ?? 0
    byKind[kind].ticks += cpuTicks(item.pid) ?? 0
  }
  for (const value of Object.values(byKind)) { value.rssMb = Math.round(value.rssMb); value.pssMb = Math.round(value.pssMb) }
  return byKind
}

export const electronPids = (rootPid) => descendants(rootPid)
