'use strict'
// Worker thread of fanote-zip-pool.cjs: the archive writer (a pure-JS deflate) for big notes and history snapshots, and the
// comparison of handwriting, and the picture of a note for its tab. A finished archive is handed over, not copied.
const { parentPort } = require('node:worker_threads')
const core = require('./fanote-core.bundle.cjs')
const { pngOfBitmap } = require('./bitmap-png.cjs')
const { sameFamdNote } = require('./famd.cjs')

parentPort.on('message', async (message) => {
  try {
    if (message.kind === 'writeZip') {
      const result = core.writeZip(message.entries)
      parentPort.postMessage({ id: message.id, ok: true, result }, [result.buffer])
    } else if (message.kind === 'writeFanote') {
      const result = await core.writeFanote(message.args)
      parentPort.postMessage({ id: message.id, ok: true, result }, [result.bytes.buffer])
    } else if (message.kind === 'sameFamdNote') {
      parentPort.postMessage({ id: message.id, ok: true, result: sameFamdNote(message.a, message.b) })
    } else if (message.kind === 'png') {
      const result = pngOfBitmap(message.pixels, message.width, message.height)
      parentPort.postMessage({ id: message.id, ok: true, result }, [result.buffer])
    } else {
      throw new Error(`unknown job ${message.kind}`)
    }
  } catch (error) {
    parentPort.postMessage({ id: message.id, ok: false, message: String(error?.message || error), code: error?.code })
  }
})
