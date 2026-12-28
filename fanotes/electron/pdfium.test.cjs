'use strict'

const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const { tempFolder } = require('../scripts/lib/temp-folder.cjs')

test('a sidecar that misses the deadline is stopped, so it cannot linger or serve stale documents', async () => {
  const dir = tempFolder('fanotes-pdfium-')
  const fake = path.join(dir, 'fanotes-pdfium')
  fs.writeFileSync(fake, '#!/bin/sh\n', { mode: 0o755 })
  process.env.FANOTES_PDFIUM_BIN = fake
  const { createPdfiumHost } = require('./pdfium.cjs')
  const children = []
  const spawnImpl = () => {
    const child = new EventEmitter()
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    child.stdin = Object.assign(new EventEmitter(), { writable: true, write() { return true }, end() {} })
    child.killed = false
    child.kill = () => { child.killed = true }
    children.push(child)
    return child
  }
  const keepAlive = setInterval(() => {}, 1_000) // the host's timers are unref'ed
  const host = createPdfiumHost(spawnImpl, { requestTimeoutMs: 20 })
  const request = { key: 'a.pdf', pageIndex: 0, pixelWidth: 1, pixelHeight: 1, pagePixelWidth: 1, pagePixelHeight: 1, originX: 0, originY: 0, rotation: 0, readBytes: async () => Buffer.from('%PDF') }
  await assert.rejects(host.renderPdfPage(request), /nicht rechtzeitig/u)
  assert.equal(children.length, 1)
  await new Promise((resolve) => setTimeout(resolve, 2_200))
  assert.equal(children[0].killed, true, 'the wedged sidecar was killed')
  clearInterval(keepAlive)
  fs.rmSync(dir, { recursive: true, force: true })
})
