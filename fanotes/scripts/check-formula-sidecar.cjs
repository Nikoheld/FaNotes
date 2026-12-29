'use strict'

// The committed `fanotes-ocr` of this platform with ONNX Runtime and a tiny stand-in for the formula model (740 bytes: it
// answers "3 4" to a white picture and "5" to a dark one), through the app's own service. Also runs on Windows.
//   node scripts/check-formula-sidecar.cjs
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createFormulaRowModel } = require('../electron/formula-row-model.cjs')

const appPath = path.resolve(__dirname, '..')
const userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'fanotes-formula-sidecar-'))
const directory = path.join(userDataPath, 'models', 'stand-in')
fs.mkdirSync(directory, { recursive: true })
const place = (name, bytes) => {
  fs.writeFileSync(path.join(directory, name), bytes)
  return { name, size: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex'), url: `https://huggingface.co/example/stand-in/resolve/main/${name}` }
}
const fixture = (part) => fs.readFileSync(path.join(__dirname, 'fixtures', `formula-stand-in-${part}.onnx`))
const model = {
  id: 'stand-in', license: 'MIT', homepage: 'https://huggingface.co/example/stand-in',
  encoder: place('encoder.onnx', fixture('encoder')),
  decoder: place('decoder.onnx', fixture('decoder')),
  tokenizer: place('tokenizer.json', Buffer.from(JSON.stringify({ model: { vocab: { a: 0, b: 1, '</s>': 2, 'Ġx': 3, 'Ġy': 4, 'Ġz': 5 } } }))),
}
const service = createFormulaRowModel({ appPath, resourcesPath: appPath, packaged: false, userDataPath, threadsFor: () => 2, keepAliveMs: () => 60_000, model })
const read = async (value) => (await service.recognize({ input: new Float32Array(384 * 384).fill(value), threads: 2 })).tokens

const run = async () => {
  assert.equal((await service.state()).installed, true)
  const white = await read(1)
  assert.deepEqual(white.map((token) => token.text), [' x', ' y'])
  assert.ok(white.every((token) => token.confidence > 0.9 && token.confidence <= 1 && token.other.confidence < token.confidence))
  assert.deepEqual((await read(-1)).map((token) => token.text), [' z'])
  service.stop()
  // The helper checks the files itself: changed bytes of the same length are not run.
  const file = path.join(directory, 'decoder.onnx')
  const bytes = fs.readFileSync(file)
  bytes[bytes.length - 1] ^= 1
  fs.writeFileSync(file, bytes)
  await assert.rejects(read(1), /beschädigt/u)
}
run().then(() => console.log(`Formula sidecar ok (${process.platform}-${process.arch})`), (error) => { console.error(error); process.exitCode = 1 })
  .finally(async () => {
    service.stop()
    await new Promise((resolve) => { setTimeout(resolve, 300) })
    fs.rmSync(userDataPath, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  })
