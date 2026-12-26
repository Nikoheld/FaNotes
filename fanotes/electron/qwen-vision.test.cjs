'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { PassThrough } = require('node:stream')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { createQwenVisionService, findOnPath } = require('./qwen-vision.cjs')

const makeFixture = (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fanotes-qwen-test-'))
  const previous = process.env.FANOTES_PYTHON
  const python = path.join(root, 'fake-python')
  fs.writeFileSync(python, '#!/bin/sh\n', { mode: 0o755 })
  process.env.FANOTES_PYTHON = python
  t.after(() => {
    if (previous === undefined) delete process.env.FANOTES_PYTHON
    else process.env.FANOTES_PYTHON = previous
    fs.rmSync(root, { recursive: true, force: true })
  })
  const workerSourcePath = path.join(root, 'worker-source.py')
  fs.writeFileSync(workerSourcePath, 'print("worker")\n')
  return { root, workerSourcePath }
}

/** A child process double: stdout gets `reply`, stdin optionally fails like a pipe to a process that already exited. */
const fakeSpawn = ({ reply = '', stdinError = null, code = 0 } = {}) => () => {
  const child = new EventEmitter()
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  child.stdin = new EventEmitter()
  child.stdin.end = () => {
    if (stdinError) setImmediate(() => child.stdin.emit('error', stdinError))
    setImmediate(() => {
      if (reply) child.stdout.write(reply)
      child.stdout.end()
      child.stderr.end()
      setImmediate(() => child.emit('close', code))
    })
  }
  child.kill = () => {}
  return child
}

const { readWorkerReply } = require('./qwen-vision-messages.cjs')

test('a worker that exits before reading stdin is reported as a probe error, not an uncaught EPIPE', async (t) => {
  const { root, workerSourcePath } = makeFixture(t)
  const epipe = Object.assign(new Error('write EPIPE'), { code: 'EPIPE' })
  const service = createQwenVisionService({
    userDataPath: root,
    workerSourcePath,
    spawnImpl: fakeSpawn({ stdinError: epipe, code: 1 }),
  })
  const result = await service.probe(true)
  assert.equal(result.ok, false)
  assert.match(result.error, /Worker|Python/u)
})

test('concurrent worker runs do not trip over each other while materializing the worker script', async (t) => {
  const { root, workerSourcePath } = makeFixture(t)
  const service = createQwenVisionService({
    userDataPath: root,
    workerSourcePath,
    spawnImpl: fakeSpawn({ reply: `${JSON.stringify({ ok: true, npu: true, genai: true, devices: ['NPU'] })}\n` }),
  })
  const results = await Promise.all(Array.from({ length: 12 }, () => service.probe(true)))
  for (const result of results) assert.equal(result.ok, true, result.error ?? '')
  assert.equal(fs.readFileSync(path.join(root, 'models', 'qwen-vision', 'runtime', 'qwen-vision-worker.py'), 'utf8'), 'print("worker")\n')
  const leftovers = fs.readdirSync(path.join(root, 'models', 'qwen-vision', 'runtime')).filter((name) => name.endsWith('.tmp'))
  assert.deepEqual(leftovers, [])
})

test('findOnPath ignores relative PATH entries and non-executable files', (t) => {
  const { root } = makeFixture(t)
  const tool = path.join(root, 'mytool')
  fs.writeFileSync(tool, '', { mode: 0o755 })
  fs.writeFileSync(path.join(root, 'plain'), '', { mode: 0o644 })
  assert.equal(findOnPath('mytool', `relative:${root}`), tool)
  assert.equal(findOnPath('mytool', 'relative'), null)
  assert.equal(findOnPath('plain', root), null)
  assert.equal(findOnPath('../mytool', root), null)
})

test('recognize rejects malformed images before touching the worker', async (t) => {
  const { root, workerSourcePath } = makeFixture(t)
  let spawned = 0
  const service = createQwenVisionService({
    userDataPath: root,
    workerSourcePath,
    spawnImpl: () => { spawned += 1; throw new Error('must not spawn') },
  })
  await assert.rejects(() => service.recognize({ width: 40, height: 40, pixels: new Uint8Array(10) }), /ungültig/u)
  await assert.rejects(() => service.recognize({ width: 4000, height: 40, pixels: new Uint8Array(4000 * 40 * 3) }), /ungültig/u)
  await assert.rejects(() => service.recognize(null), /ungültig/u)
  assert.equal(spawned, 0)
})

test('the Python worker answers a non-object request with a JSON error line', { skip: spawnSync('python3', ['-c', '1']).status !== 0 }, () => {
  for (const request of ['[]', '"probe"', '42', 'null']) {
    const run = spawnSync('python3', ['-I', path.join(__dirname, 'qwen-vision-worker.py')], { input: `${request}\n`, encoding: 'utf8' })
    const line = run.stdout.trim().split('\n').at(-1)
    assert.ok(line, `no output for ${request}: ${run.stderr.slice(-200)}`)
    const reply = JSON.parse(line)
    assert.equal(reply.ok, false)
    assert.equal(reply.error.code, 'request-invalid')
    assert.match(readWorkerReply(reply).error, /Anfrage/u)
  }
})

test('the Python worker install hints name the OpenVINO version the app requires', () => {
  const source = fs.readFileSync(path.join(__dirname, 'qwen-vision-worker.py'), 'utf8')
  assert.doesNotMatch(source, />=2024\.4/u)
})
