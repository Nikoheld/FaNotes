'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createEnhancedMathService, cleanEnhancedMathLatex } = require('./enhanced-math.cjs')

const makeFixture = (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fanotes-math-test-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const runtime = path.join(root, 'runtime.bin')
  fs.writeFileSync(runtime, Buffer.alloc(20 * 1024, 1), { mode: 0o755 })
  const payload = Buffer.from('synthetic-model-bytes'.repeat(10))
  const model = {
    id: 'test-model',
    filename: 'test-model.gguf',
    size: payload.length,
    sha256: crypto.createHash('sha256').update(payload).digest('hex'),
    url: 'https://huggingface.co/example/test/resolve/main/test-model.gguf',
    homepage: 'https://huggingface.co/example/test',
    license: 'test',
  }
  return { root, runtime, payload, model }
}

const fakeResponse = (payload, contentLength) => ({
  ok: true,
  status: 200,
  url: 'https://huggingface.co/example/test/resolve/main/test-model.gguf',
  headers: { get: (name) => (name.toLowerCase() === 'content-length' ? contentLength : null) },
  body: (async function* chunks() {
    yield payload.subarray(0, 50)
    yield payload.subarray(50)
  })(),
})

test('download without a Content-Length header (chunked transfer) is accepted and verified by size and hash', async (t) => {
  const { root, runtime, payload, model } = makeFixture(t)
  const service = createEnhancedMathService({
    userDataPath: root,
    runtimePath: () => runtime,
    model,
    fetchImpl: async () => fakeResponse(payload, null),
  })
  const state = await service.install({ acceptLicense: true })
  assert.equal(state.installed, true)
})

test('download with a wrong Content-Length header is rejected', async (t) => {
  const { root, runtime, payload, model } = makeFixture(t)
  const service = createEnhancedMathService({
    userDataPath: root,
    runtimePath: () => runtime,
    model,
    fetchImpl: async () => fakeResponse(payload, String(payload.length + 5)),
  })
  await assert.rejects(() => service.install({ acceptLicense: true }), /Dateigr/u)
})

test('download with a corrupt body is rejected and leaves no model behind', async (t) => {
  const { root, runtime, payload, model } = makeFixture(t)
  const bad = Buffer.from(payload)
  bad[3] ^= 0xff
  const service = createEnhancedMathService({
    userDataPath: root,
    runtimePath: () => runtime,
    model,
    fetchImpl: async () => fakeResponse(bad, String(bad.length)),
  })
  await assert.rejects(() => service.install({ acceptLicense: true }), /Integrit/u)
  assert.deepEqual(fs.readdirSync(path.join(root, 'models', 'enhanced-math')), [])
})

test('LaTeX cleaning keeps formulas, trims redundant trailing braces and rejects unsafe input', () => {
  assert.equal(cleanEnhancedMathLatex('$$ \\frac{a}{b} $$'), '\\frac{a}{b}')
  assert.equal(cleanEnhancedMathLatex('x^{2}}}'), 'x^{2}')
  assert.equal(cleanEnhancedMathLatex('a}b{'), '')
  assert.equal(cleanEnhancedMathLatex('\\input{secret}'), '')
})
