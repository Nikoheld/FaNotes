// The window's part of the journal on this device (electron/audit): errors, freezes, slow input and the sync log. The
// main process checks and writes it. Without the desktop app nothing here starts.
import { describeError, isBenignError } from '../diagnostics.mjs'
import { phaseOfTask, STALL_MIN_MS } from '../stallMonitor'
import { syncEngine } from '../sync/engine'
import { installAuditBridge } from './bridge'
import { addFigure, sendFigures } from './figures'
import { followSyncLog } from './syncLog'

/** Shorter tasks happen all the time and tell nothing. */
const LONG_TASK_MS = 200
const SLOW_INPUT_MS = 100
const TYPING = /^(?:key|(?:before)?input|composition)/u

const observe = (options: PerformanceObserverInit, each: (entry: PerformanceEntry) => void) => {
  try { new PerformanceObserver((list) => { for (const entry of list.getEntries()) each(entry) }).observe(options) } catch { /* not known to this engine */ }
}

/** `mainWindow`: only that one runs the sync. */
export const installAuditClient = ({ mainWindow }: { mainWindow: boolean }) => {
  const audit = window.fanotes?.audit
  if (!audit) return
  const reportError = (error: unknown, fallback = '', at?: { file?: string; line?: number; col?: number }) => {
    if (isBenignError(error instanceof Error ? error.message : fallback)) return
    audit.record({ k: 'error', ...describeError(error, fallback, { withMessage: true, at }) })
  }
  window.addEventListener('error', (event) => {
    // A picture or script that did not load has no message; it is no exception.
    if (event.message) reportError(event.error, event.message, { file: event.filename, line: event.lineno, col: event.colno })
  })
  window.addEventListener('unhandledrejection', (event) => reportError(event.reason))
  window.addEventListener('pagehide', sendFigures)
  document.addEventListener('visibilitychange', () => { if (document.hidden) sendFigures() })
  observe({ type: 'longtask', buffered: false }, (entry) => {
    // A hidden window is slowed down by the system on purpose; nobody waits for it.
    if (entry.duration < LONG_TASK_MS || document.hidden) return
    addFigure('window.long-task', entry.duration)
    if (entry.duration >= STALL_MIN_MS) audit.record({ k: 'freeze', ms: Math.round(entry.duration), phase: phaseOfTask(entry.startTime, entry.startTime + entry.duration) })
  })
  observe({ type: 'event', durationThreshold: SLOW_INPUT_MS, buffered: false } as PerformanceObserverInit, (entry) => {
    if (TYPING.test(entry.name)) addFigure('input.slow', entry.duration)
  })
  if (!mainWindow) return
  followSyncLog(syncEngine, audit.record)
  installAuditBridge()
}
