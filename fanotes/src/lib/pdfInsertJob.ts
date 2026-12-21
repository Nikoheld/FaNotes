import { appendPdfPages, extractPdfPages, insertPdfPages, type PdfPagesToInsert } from './pdfInsert'
import type { PdfInsertJob, PdfInsertJobResult } from './pdfInsertWorker'

let worker: Worker | null = null
let nextId = 1
const pending = new Map<number, { resolve: (value: PdfInsertJobResult & { ok: true }) => void; reject: (error: Error) => void }>()

const failAll = (message: string) => {
  for (const [id, entry] of pending) { pending.delete(id); entry.reject(new Error(message)) }
  worker?.terminate()
  worker = null
}

const startWorker = (): Worker | null => {
  if (worker) return worker
  if (typeof Worker === 'undefined') return null
  try {
    const created = new Worker(new URL('./pdfInsertWorker.ts', import.meta.url), { type: 'module' })
    created.onmessage = (event: MessageEvent<PdfInsertJobResult>) => {
      const entry = pending.get(event.data.id)
      if (!entry) return
      pending.delete(event.data.id)
      if (event.data.ok) entry.resolve(event.data)
      else entry.reject(new Error(event.data.message))
    }
    created.onerror = () => failAll('Das PDF konnte nicht verarbeitet werden.')
    worker = created
    return created
  } catch {
    return null
  }
}

type JobBody = PdfInsertJob extends infer Job ? Job extends { id: number } ? Omit<Job, 'id'> : never : never

const run = (job: JobBody): Promise<PdfInsertJobResult & { ok: true }> | null => {
  const host = startWorker()
  if (!host) return null
  const id = nextId++
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject })
    // The bytes are copied in: the caller keeps its own (the note's file is never handed away).
    host.postMessage({ ...job, id })
  })
}

/** The chosen pages as their own PDF. Off the main thread; inline when no worker can start. */
export const extractPagesOffThread = async (source: Uint8Array, pages: number[]): Promise<Uint8Array> => {
  const job = run({ op: 'extract', source, pages })
  return job ? (await job).bytes : extractPdfPages(source, pages)
}

/** The note's PDF with the chosen pages of `source` appended. Off the main thread; inline when no worker can start. */
export const appendPagesOffThread = async (target: Uint8Array, source: Uint8Array, pages: number[]): Promise<{ bytes: Uint8Array; oldCount: number }> => {
  const job = run({ op: 'append', target, source, pages })
  if (job) {
    const result = await job
    return { bytes: result.bytes, oldCount: result.oldCount ?? 0 }
  }
  const { bytes, oldCount } = await appendPdfPages(target, source, pages)
  return { bytes, oldCount }
}

/** The note's PDF with pages put behind page `after`. Off the main thread; inline when no worker can start. */
export const insertPagesOffThread = async (target: Uint8Array, insert: PdfPagesToInsert, after: number): Promise<Uint8Array> => {
  const job = run({ op: 'insert', target, insert, after })
  return job ? (await job).bytes : insertPdfPages(target, insert, after)
}

/** Ends running PDF work (a cancelled insertion); the next job starts a new worker. */
export const cancelPdfInsertJobs = () => { if (pending.size) failAll('Abgebrochen.') }
