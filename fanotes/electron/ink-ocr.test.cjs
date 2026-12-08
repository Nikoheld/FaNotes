'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')

// The sidecar host is replaced by a counting fake: a second host for the same model would be a second sidecar process.
const nativePath = require.resolve('./native-ocr.cjs')
const real = require(nativePath)
const created = []
require.cache[nativePath].exports = {
  ...real,
  createNativeOcrHost: (options) => {
    const host = { options, stops: 0, pending: 0, recognize: async () => ({ probabilities: new Float32Array(1), dims: [1, 1, 1] }), stop() { this.stops += 1 } }
    created.push(host)
    return host
  },
}
const { createInkOcr } = require('./ink-ocr.cjs')

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fanotes-ink-ocr-'))
  const directory = path.join(root, 'public', 'ocr', 'fanotes-ink')
  fs.mkdirSync(directory, { recursive: true })
  fs.writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify({
    format: 'fanotes-ink-recognizer-v1', version: '1', models: { desktop: { file: 'm.onnx', size: 10, sha256: 'a'.repeat(64) } },
  }))
  return { root, ocr: createInkOcr({ appPath: root, resourcesPath: root, packaged: false, userDataPath: root, threadsFor: () => 1, keepAliveMs: () => 60_000 }) }
}

test('concurrent first lines share one sidecar host', async () => {
  const { root, ocr } = fixture()
  created.length = 0
  const line = { input: new Float32Array(64 * 32), width: 32, height: 64 }
  await Promise.all([ocr.recognizeLine(line), ocr.recognizeLine(line), ocr.recognizeLine(line)])
  assert.equal(created.length, 1, 'one host (one sidecar process) for three parallel lines')
  ocr.stop()
  fs.rmSync(root, { recursive: true, force: true })
})

test('installing a personal model leaves exactly the model and its report', async () => {
  const { root, ocr } = fixture()
  const bytes = new Uint8Array(1_000_001)
  bytes[0] = 0x08
  const state = await ocr.installPersonalModel({ bytes, report: { name: 'mine.onnx' } })
  assert.equal(state.installed, true)
  assert.deepEqual(fs.readdirSync(path.join(root, 'ink-recognition')).sort(), ['personal-model.json', 'personal-model.onnx'])
  ocr.stop()
  fs.rmSync(root, { recursive: true, force: true })
})
