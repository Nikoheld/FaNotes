// A page whose bitmap could not be rendered is not stored as an empty transcript: it is retried on the next open.
//   node scripts/check-pdf-ocr-retry.mjs
import assert from 'node:assert/strict'
import { createServer } from 'vite'

const written = []
let cacheOnDisk = null
globalThis.window = globalThis
globalThis.addEventListener = () => {}
globalThis.removeEventListener = () => {}
globalThis.document = { createElement: () => ({ getContext: () => null }) }
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0)
globalThis.fanotes = {
  platform: 'linux',
  readPdfOcr: async () => cacheOnDisk,
  writePdfOcr: async (record) => { written.push(record); cacheOnDisk = { format: 'fanotes-pdf-ocr-v1', path: record.path, size: record.size, mtimeMs: 1, stamp: record.stamp, pages: record.pages } },
}

const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
try {
  const { runLocalPdfOcr } = await server.ssrLoadModule('/src/lib/pdfOcrRun.ts')
  const page = { getViewport: () => ({ width: 100, height: 100 }), getTextContent: async () => ({ items: [] }), cleanup() {} }
  const pdf = { numPages: 1, getPage: async () => page }
  const known = await runLocalPdfOcr({
    path: 'scan.pdf', pdf, size: 1000, stamp: 'abcdef01',
    signal: { cancelled: () => false }, onPages() {},
  })
  assert.equal(known.has(1), false, 'an unreadable page must not be remembered as an empty transcript')
  assert.equal(written.length, 0, 'nothing may be written for pages that could not be rendered')
  console.log('PDF OCR retry ok: an unreadable page is not stored as empty.')
} finally {
  await server.close()
}
