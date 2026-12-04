// The note export's HTML (`renderNoteHtml`) with the heavy parts in a worker: the window keeps answering input while a
// long note is parsed and rendered. Pictures are still read here (they need the app's file access). Without workers
// (tests in Node, a worker that cannot start) it renders on this thread as before.
import { exportLanguage, noteHtmlDocument, noteHtmlImages, renderNoteHtml, type NoteHtml, type NoteHtmlScan } from './html'
import { prepareNoteMarkdown } from './prepare'
import type { NoteExportInput, NoteExportOptions } from './types'

/** The worker is kept for a while after the last export (a conversion asks for one preview after another). */
const IDLE_MS = 30_000
/** A note that takes longer than this is given up (the preview keeps its placeholder; an export shows an error). */
const REQUEST_TIMEOUT_MS = 120_000

type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }
let worker: Worker | null = null
let broken = false
let nextId = 1
let idleTimer: ReturnType<typeof setTimeout> | null = null
const pending = new Map<number, Pending>()

const stop = (reason: Error) => {
  worker?.terminate()
  worker = null
  for (const [, entry] of pending) { clearTimeout(entry.timer); entry.reject(reason) }
  pending.clear()
}

const ensureWorker = (): Worker | null => {
  if (worker) return worker
  if (broken || typeof Worker === 'undefined') return null
  try {
    worker = new Worker(new URL('./htmlWorker.ts', import.meta.url), { type: 'module', name: 'fanotes-note-html' })
  } catch {
    broken = true
    return null
  }
  worker.onmessage = (event: MessageEvent<{ id: number; error?: string } & Record<string, unknown>>) => {
    const entry = pending.get(event.data.id)
    if (!entry) return
    pending.delete(event.data.id)
    clearTimeout(entry.timer)
    if (event.data.error !== undefined) entry.reject(new Error(event.data.error))
    else entry.resolve(event.data)
  }
  worker.onerror = (event) => {
    event.preventDefault?.()
    console.warn('FaNotes: the note export worker failed; exports render in the window.', event.message || '')
    broken = true
    stop(new Error('worker-failed'))
  }
  return worker
}

const ask = <T>(message: Record<string, unknown>): Promise<T> => {
  const target = ensureWorker()
  if (!target) return Promise.reject(new Error('worker-unavailable'))
  if (idleTimer) { clearTimeout(idleTimer); idleTimer = null }
  const id = nextId++
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id)
      // A worker stuck on one note would hold every later one: start a fresh one next time.
      const timedOut = new Error('Die Notiz brauchte zu lange für den Export.')
      stop(timedOut)
      reject(timedOut)
    }, REQUEST_TIMEOUT_MS)
    pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer })
    target.postMessage({ ...message, id })
  }).finally(() => {
    if (pending.size === 0 && worker) {
      if (idleTimer) clearTimeout(idleTimer)
      idleTimer = setTimeout(() => { if (pending.size === 0) stop(new Error('idle')) }, IDLE_MS)
    }
  })
}

const isWorkerProblem = (error: unknown) => error instanceof Error && (error.message === 'worker-unavailable' || error.message === 'worker-failed')

/** `renderNoteHtml` with the parse and the render in a worker; the same result. */
export async function renderNoteHtmlOffThread(input: NoteExportInput, options: NoteExportOptions): Promise<NoteHtml> {
  try {
    // Cleaning the text (a few regex passes) stays here; it needs the .famd module, which is not for the worker.
    const { scan } = await ask<{ scan: NoteHtmlScan }>({ type: 'scan', markdown: prepareNoteMarkdown(String(input.markdown ?? '')), title: input.title })
    const images = await noteHtmlImages(scan.sources, input)
    const language = exportLanguage()
    const { body } = await ask<{ body: string }>({ type: 'body', markdown: scan.markdown, images: [...images], language })
    return noteHtmlDocument(body, scan, input, options, language)
  } catch (error) {
    if (isWorkerProblem(error)) return renderNoteHtml(input, options)
    throw error
  }
}
