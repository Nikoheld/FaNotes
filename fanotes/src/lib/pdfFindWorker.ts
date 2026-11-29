/** Runs a PDF find pattern off the UI thread: a user regex with nested quantifiers cannot be interrupted, only terminated. */
import { pdfFindRanges } from './pdfFind'

type Request = { id: number; source: string; flags: string; text: string; limit: number }

self.onmessage = ({ data }: MessageEvent<Request>) => {
  try {
    self.postMessage({ id: data.id, ranges: pdfFindRanges(data.text, new RegExp(data.source, data.flags), data.limit) })
  } catch {
    self.postMessage({ id: data.id, ranges: [] })
  }
}
self.postMessage({ ready: true })
