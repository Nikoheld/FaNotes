/// <reference lib="webworker" />
// Cuts or appends PDF pages off the main thread: pdf-lib parses and rewrites the whole file, which freezes the window
// for a big PDF. The page logic itself is lib/pdfInsert.ts.
import { appendPdfPages, extractPdfPages, insertPdfPages, type PdfPagesToInsert } from './pdfInsert'

export type PdfInsertJob =
  | { id: number; op: 'extract'; source: Uint8Array; pages: number[] }
  | { id: number; op: 'append'; target: Uint8Array; source: Uint8Array; pages: number[] }
  | { id: number; op: 'insert'; target: Uint8Array; insert: PdfPagesToInsert; after: number }

export type PdfInsertJobResult =
  | { id: number; ok: true; bytes: Uint8Array; oldCount?: number }
  | { id: number; ok: false; message: string }

self.onmessage = (event: MessageEvent<PdfInsertJob>) => {
  const job = event.data
  void (async () => {
    try {
      if (job.op === 'extract' || job.op === 'insert') {
        const bytes = job.op === 'insert' ? await insertPdfPages(job.target, job.insert, job.after) : await extractPdfPages(job.source, job.pages)
        const result: PdfInsertJobResult = { id: job.id, ok: true, bytes }
        ;(self as unknown as Worker).postMessage(result, [bytes.buffer as ArrayBuffer])
      } else {
        const { bytes, oldCount } = await appendPdfPages(job.target, job.source, job.pages)
        const result: PdfInsertJobResult = { id: job.id, ok: true, bytes, oldCount }
        ;(self as unknown as Worker).postMessage(result, [bytes.buffer as ArrayBuffer])
      }
    } catch (error) {
      const result: PdfInsertJobResult = { id: job.id, ok: false, message: error instanceof Error ? error.message : 'Das PDF konnte nicht verarbeitet werden.' }
      ;(self as unknown as Worker).postMessage(result)
    }
  })()
}
