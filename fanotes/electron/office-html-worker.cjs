'use strict'

// Worker thread entry: renders an untrusted docx/pptx to print HTML so a slow or
// hostile package can never block the Electron main process. Receives
// { bytes, kind, title } and posts { ok: true, rendered } or { ok: false, message }.
const { parentPort, workerData } = require('node:worker_threads')
const { readZip } = require('./office-zip.cjs')
const { docxToHtml } = require('./office-docx-html.cjs')
const { pptxToHtml } = require('./office-pptx-html.cjs')

try {
  const zip = readZip(Buffer.from(workerData.bytes))
  const rendered = workerData.kind === 'word' ? docxToHtml(zip, { title: workerData.title }) : pptxToHtml(zip, { title: workerData.title })
  parentPort.postMessage({ ok: true, rendered })
} catch (error) {
  parentPort.postMessage({ ok: false, message: String(error?.message || error) })
}
