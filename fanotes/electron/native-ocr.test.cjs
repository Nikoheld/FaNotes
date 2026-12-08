'use strict'

const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const { createNativeOcrHost } = require('./native-ocr.cjs')

test('a restarted sidecar is hashed once while the file stays the same, and again once it changes', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fanotes-native-ocr-'))
  const exe = path.join(dir, 'fanotes-ocr')
  const content = Buffer.alloc(2048, 7)
  fs.writeFileSync(exe, content, { mode: 0o755 })
  const manifest = (bytes) => fs.writeFileSync(path.join(dir, 'runtime-manifest.json'), JSON.stringify({
    format: 'fanotes-native-ocr-runtime-v1', engine: 'fanotes-ort-cpu',
    executable: { file: 'fanotes-ocr', size: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') },
  }))
  manifest(content)
  const spawnImpl = () => {
    const child = new EventEmitter()
    child.stdout = new EventEmitter(); child.stderr = new EventEmitter()
    child.stdin = Object.assign(new EventEmitter(), { write() {}, end() {} })
    child.kill = () => {}
    return child
  }
  const host = createNativeOcrHost({ executable: exe, model: { path: path.join(dir, 'm.onnx'), size: 1, sha256: 'a'.repeat(64) }, spawnImpl })
  const input = new Float32Array(128 * 64)
  const run = () => host.recognize({ input, width: 64, height: 128, threads: 1 }).catch(() => {})
  const realRead = fs.readFileSync
  let hashed = 0
  fs.readFileSync = (file, ...rest) => { if (file === exe) hashed += 1; return realRead(file, ...rest) }
  try {
    void run(); host.stop(); void run(); host.stop()
    assert.equal(hashed, 1, 'same file: hashed once')
    const changed = Buffer.alloc(4096, 9)
    fs.writeFileSync(exe, changed, { mode: 0o755 })
    manifest(changed)
    void run(); host.stop()
    assert.equal(hashed, 2, 'changed file: hashed again')
  } finally {
    fs.readFileSync = realRead
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
