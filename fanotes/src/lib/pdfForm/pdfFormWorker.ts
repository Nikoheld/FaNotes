// Worker side of the "Formularfelder" detection (client.ts): the page analysis runs here, off the window's thread.
// DOM-free on purpose; pdf.js itself stays in the window (and its own worker), this side only gets plain data.
import { analyzePdfFormPage, analyzePdfFormRaster, type PdfFormPageInput } from './analyze'
import type { PdfFormField } from './types'

type Request =
  // A long operator list arrives in slices, so no single message stalls the window while it is cloned.
  | { type: 'operators'; id: number; fnArray: number[]; argsArray: unknown[] }
  | { type: 'page'; id: number; input: Omit<PdfFormPageInput, 'operators'> & { operators: null } }
  | { type: 'raster'; id: number; page: number; quarter: number; data: ArrayBuffer; width: number; height: number; channels: 1 | 4; pageWidth: number; pageHeight: number; known: PdfFormField[] }
  | { type: 'drop'; id: number }

const pending = new Map<number, { fnArray: number[]; argsArray: unknown[] }>()

self.onmessage = (event: MessageEvent<Request>) => {
  const request = event.data
  try {
    if (request.type === 'operators') {
      const held = pending.get(request.id)
      if (held) {
        for (const fn of request.fnArray) held.fnArray.push(fn)
        for (const args of request.argsArray) held.argsArray.push(args)
      } else {
        pending.set(request.id, { fnArray: request.fnArray, argsArray: request.argsArray })
      }
      return
    }
    if (request.type === 'drop') {
      pending.delete(request.id)
      return
    }
    if (request.type === 'page') {
      const operators = pending.get(request.id) ?? null
      pending.delete(request.id)
      const started = performance.now()
      const result = analyzePdfFormPage({ ...request.input, operators })
      self.postMessage({ id: request.id, fields: result.fields, wantsRaster: result.wantsRaster, ms: performance.now() - started })
      return
    }
    const started = performance.now()
    const fields = analyzePdfFormRaster({
      page: request.page,
      quarter: request.quarter,
      known: request.known,
      bitmap: { data: new Uint8Array(request.data), width: request.width, height: request.height, channels: request.channels, pageWidth: request.pageWidth, pageHeight: request.pageHeight },
    })
    self.postMessage({ id: request.id, fields, wantsRaster: false, ms: performance.now() - started })
  } catch (error) {
    pending.delete(request.id)
    self.postMessage({ id: request.id, error: error instanceof Error ? error.message : String(error) })
  }
}
