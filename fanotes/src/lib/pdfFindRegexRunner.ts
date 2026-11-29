import { pdfFindRanges } from './pdfFind'

/** What one page of a user regex may cost before the pattern counts as runaway (backtracking cannot be interrupted). */
export const PDF_FIND_PAGE_BUDGET_MS = 1500
const WORKER_START_CAP_MS = 15_000

export type PdfFindRanges = Array<{ start: number; end: number }>

export type PdfFindRegexRunner = {
  /** The matches in `text`, or `null` once the pattern ran over its budget (the runner is dead then). */
  ranges: (text: string, limit: number) => Promise<PdfFindRanges | null>
  dispose: () => void
}

/**
 * Runs `pattern` in a worker so a catastrophic pattern costs a terminated worker, not a frozen window. Without
 * Worker support (tests, old shells) the pattern runs inline, as before.
 */
export const createPdfFindRegexRunner = (pattern: RegExp, budgetMs = PDF_FIND_PAGE_BUDGET_MS): PdfFindRegexRunner => {
  if (typeof Worker === 'undefined') {
    return { ranges: async (text, limit) => pdfFindRanges(text, pattern, limit), dispose: () => {} }
  }
  let worker: Worker | null = null
  let ready: Promise<boolean> | null = null
  let dead = false
  let serial = 0
  let settle: ((value: PdfFindRanges | null) => void) | null = null
  const stop = () => {
    dead = true
    worker?.terminate()
    worker = null
    settle?.(null)
    settle = null
  }
  const start = () => {
    ready ??= new Promise<boolean>((resolve) => {
      try {
        worker = new Worker(new URL('./pdfFindWorker.ts', import.meta.url), { type: 'module' })
      } catch { resolve(false); return }
      const cap = window.setTimeout(() => resolve(false), WORKER_START_CAP_MS)
      worker.onerror = () => { window.clearTimeout(cap); resolve(false) }
      worker.onmessage = (event: MessageEvent<{ ready?: boolean }>) => { if (event.data.ready) { window.clearTimeout(cap); resolve(true) } }
    })
    return ready
  }
  return {
    async ranges(text, limit) {
      if (dead) return null
      if (!(await start())) {
        // No worker could start: fall back to the inline run.
        return dead ? null : pdfFindRanges(text, pattern, limit)
      }
      if (dead || !worker) return null
      const current = worker
      const id = (serial += 1)
      return new Promise<PdfFindRanges | null>((resolve) => {
        const timer = window.setTimeout(stop, budgetMs)
        settle = (value) => { window.clearTimeout(timer); settle = null; resolve(value) }
        current.onmessage = (event: MessageEvent<{ id?: number; ranges?: PdfFindRanges }>) => {
          if (event.data.id === id) settle?.(event.data.ranges ?? [])
        }
        current.postMessage({ id, source: pattern.source, flags: pattern.flags, text, limit })
      })
    },
    dispose: stop,
  }
}
