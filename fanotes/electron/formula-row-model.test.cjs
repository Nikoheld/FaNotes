'use strict'

const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const { MODEL, createFormulaRowModel } = require('./formula-row-model.cjs')
const { nativeOcrExecutable } = require('./native-ocr.cjs')

const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex')
const contents = {
  'encoder.onnx': Buffer.from('encoder '.repeat(40)),
  'decoder.onnx': Buffer.from('decoder '.repeat(20)),
  'tokenizer.json': Buffer.from(JSON.stringify({ model: { vocab: { '<pad>': 0, '</s>': 2, 'Ġx': 1, 'Ġ=': 3, '2': 4 } } })),
}
const entry = (name) => ({ name, size: contents[name].length, sha256: sha256(contents[name]), url: `https://huggingface.co/example/test/resolve/abc/${name}` })
const model = { id: 'test-rows', license: 'MIT', homepage: 'https://huggingface.co/example/test', encoder: entry('encoder.onnx'), decoder: entry('decoder.onnx'), tokenizer: entry('tokenizer.json') }

const redirect = (location) => ({ ok: false, status: 302, headers: new Headers({ location }), body: null })
const answer = (url, bytes = contents[path.posix.basename(url)]) => ({ ok: true, status: 200, url, body: (async function* parts() { yield bytes.subarray(0, 9); yield bytes.subarray(9) })() })

function fixture(t, { fetchImpl = async (url) => answer(url), keepAliveMs = () => 60_000, stallMs } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fanotes-formula-rows-'))
  const executable = nativeOcrExecutable({ packaged: false, appPath: root })
  fs.mkdirSync(path.dirname(executable), { recursive: true })
  fs.writeFileSync(executable, 'x')
  const fetched = []
  const hosts = []
  const service = createFormulaRowModel({
    appPath: root, resourcesPath: root, packaged: false, userDataPath: root, threadsFor: () => 2, keepAliveMs, model, stallMs,
    fetchImpl: async (url, init) => { fetched.push(path.posix.basename(url)); return fetchImpl(url, init) },
    createHost: (options) => {
      const host = { options, stops: 0, pending: 0, stop() { this.stops += 1 }, recognize: async () => ({ probabilities: Float32Array.from([1, 0.5, 4, 0.25, 3, 1, 1, 0, 4, 1, 1, 0, 2, 1, 1, 0]), dims: [1, 4, 4] }) }
      hosts.push(host)
      return host
    },
  })
  t.after(() => { service.stop(); fs.rmSync(root, { recursive: true, force: true }) })
  return { service, fetched, hosts, directory: path.join(root, 'models', 'test-rows') }
}
const row = () => ({ input: new Float32Array(384 * 384), threads: 2 })

test('the pinned model names one revision on Hugging Face and every file with size and digest', () => {
  for (const file of [MODEL.encoder, MODEL.decoder, MODEL.tokenizer]) {
    assert.match(file.url, /^https:\/\/huggingface\.co\/breezedeus\/pix2text-mfr\/resolve\/[0-9a-f]{40}\//u)
    assert.match(file.sha256, /^[0-9a-f]{64}$/u)
    assert.ok(file.size > 0)
  }
})

test('nothing is fetched or started before the user installs the model', async (t) => {
  const { service, fetched, hosts, directory } = fixture(t)
  assert.equal((await service.state()).installed, false)
  assert.equal(await service.recognize(row()), null)
  assert.deepEqual([fetched, hosts, fs.existsSync(directory)], [[], [], false])
})

test('installed: a row gives its tokens, with one host for all rows', async (t) => {
  const { service, fetched, hosts } = fixture(t)
  const [first, second] = await Promise.all([service.install(), service.install()])
  assert.ok(first.installed && second.installed)
  assert.equal(fetched.length, 3, 'two presses are one download')
  const [read] = await Promise.all([service.recognize(row()), service.recognize(row()), service.recognize(row())])
  assert.deepEqual(read.tokens.map((token) => token.text), [' x', ' =', '2'])
  assert.deepEqual(read.tokens[0], { text: ' x', confidence: 0.5, other: { text: '2', confidence: 0.25 } })
  assert.equal(hosts.length, 1)
  assert.equal(hosts[0].options.decoder.sha256, model.decoder.sha256)
  await assert.rejects(service.recognize({ input: new Float32Array(5) }), /ungültig/u)
})

test('changed bytes are refused, and the next try fetches only what is missing', async (t) => {
  let broken = true
  const { service, fetched, directory } = fixture(t, {
    fetchImpl: async (url) => answer(url, broken && url.endsWith('decoder.onnx') ? Buffer.alloc(contents['decoder.onnx'].length, 1) : undefined),
  })
  await assert.rejects(service.install(), /Integritätsprüfung/u)
  assert.equal((await service.state()).installed, false)
  assert.deepEqual(fs.readdirSync(directory), ['encoder.onnx'])
  broken = false
  // As after the end of the app in the middle of a download.
  fs.writeFileSync(path.join(directory, 'decoder.onnx.1.tmp'), 'half')
  assert.equal((await service.install()).installed, true)
  assert.deepEqual(fetched, ['encoder.onnx', 'decoder.onnx', 'decoder.onnx', 'tokenizer.json'])
  assert.deepEqual(fs.readdirSync(directory).sort(), Object.keys(contents).sort())
})

test('a longer file and a foreign host are refused', async (t) => {
  const longer = fixture(t, { fetchImpl: async (url) => answer(url, Buffer.alloc(5_000)) })
  await assert.rejects(longer.service.install(), /erwartete Grösse/u)
  const foreign = fixture(t, { fetchImpl: async (url) => redirect('https://evil.example/encoder.onnx') })
  await assert.rejects(foreign.service.install(), /Unsicheres Downloadziel/u)
  assert.deepEqual(fs.readdirSync(foreign.directory), [])
})

test('a connection that stalls, before or in the middle of a file, ends with a message; then the download can start again', async (t) => {
  let stalls = 'middle'
  const server = http.createServer((request, response) => {
    if (stalls === 'before') return
    const bytes = contents[path.posix.basename(request.url)]
    response.writeHead(200, { 'content-length': bytes.length })
    if (stalls) response.write(bytes.subarray(0, 9))
    else response.end(bytes)
  })
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  t.after(() => { server.closeAllConnections(); server.close() })
  const { service, directory } = fixture(t, {
    stallMs: 150,
    // A real connection; only its address is the one of the test server.
    fetchImpl: async (url, init) => {
      const response = await fetch(`http://127.0.0.1:${server.address().port}/${path.posix.basename(url)}`, init)
      return { ok: response.ok, status: response.status, url, body: response.body }
    },
  })
  for (stalls of ['middle', 'before']) {
    await assert.rejects(service.install(), /antwortet nicht mehr/u)
    const { downloading, installed } = await service.state()
    assert.deepEqual([downloading, installed, fs.readdirSync(directory)], [false, false, []])
  }
  stalls = ''
  assert.equal((await service.install()).installed, true)
})

test('a redirect is followed step by step, and no foreign host is contacted', async (t) => {
  const good = []
  const cdn = fixture(t, { fetchImpl: async (url, init) => {
    good.push([new URL(url).hostname, init.redirect])
    return url.includes('cdn') ? answer(url) : redirect(`https://cdn.hf.co/x/${path.posix.basename(url)}`)
  } })
  assert.equal((await cdn.service.install()).installed, true)
  assert.deepEqual(good.slice(0, 2), [['huggingface.co', 'manual'], ['cdn.hf.co', 'manual']])
  for (const target of ['https://evil.example/encoder.onnx', 'http://huggingface.co/encoder.onnx', '//evil.example/encoder.onnx']) {
    const asked = []
    const { service } = fixture(t, { fetchImpl: async (url) => { asked.push(url); return redirect(target) } })
    await assert.rejects(service.install(), /Unsicheres Downloadziel/u)
    assert.deepEqual(asked, [model.encoder.url])
  }
  const circle = fixture(t, { fetchImpl: async (url) => redirect(url) })
  await assert.rejects(circle.service.install(), /Unsicheres Downloadziel/u)
})

test('installing and removing at the same time go one after the other', async (t) => {
  for (const order of ['install remove install', 'remove install remove', 'install remove', 'remove install']) {
    const { service, directory } = fixture(t, { fetchImpl: async (url) => { await new Promise((resolve) => { setTimeout(resolve, 3) }); return answer(url) } })
    if (order.startsWith('remove')) await service.install()
    const steps = order.split(' ')
    await Promise.allSettled(steps.map((step) => service[step]()))
    const { installed, downloading, removing } = await service.state()
    assert.deepEqual([installed, downloading, removing], [steps.at(-1) === 'install', false, false], order)
    assert.deepEqual(fs.existsSync(directory) ? fs.readdirSync(directory).sort() : [], installed ? Object.keys(contents).sort() : [], order)
  }
})

test('removing ends a running download and leaves nothing', async (t) => {
  let started
  const begun = new Promise((resolve) => { started = resolve })
  const { service, directory } = fixture(t, {
    fetchImpl: async (url, { signal }) => ({ ok: true, status: 200, url, body: (async function* parts() {
      yield Buffer.from('enc')
      started()
      await new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
    })() }),
  })
  const install = assert.rejects(service.install(), /abgebrochen/u)
  await begun
  assert.equal((await service.state()).downloading, true)
  assert.equal((await service.remove()).installed, false)
  await install
  assert.equal(fs.existsSync(directory), false)
})

test('an installed model can be removed; the process ends with it and when it is idle', async (t) => {
  const { service, hosts, directory } = fixture(t, { keepAliveMs: () => 20 })
  await service.install()
  await service.recognize(row())
  while (!hosts[0].stops) await new Promise((resolve) => { setTimeout(resolve, 5) })
  await service.recognize(row())
  assert.equal(hosts.length, 2, 'a new process after the idle time')
  await service.remove()
  assert.equal(hosts[1].stops, 1)
  assert.equal(fs.existsSync(directory), false)
  assert.equal(await service.recognize(row()), null)
})
