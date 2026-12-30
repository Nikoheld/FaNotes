'use strict'

// The optional model for formula rows in "Seite konvertieren" (pix2text-mfr, MIT): downloaded only when the user asks for
// it, checked by size and SHA-256, run by the `fanotes-ocr` sidecar (crates/fanotes-ort) and stopped when it is idle.
// Installed means used; removing it brings back the reading without it.

const crypto = require('node:crypto')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')

const { assertModelDownloadUrl } = require('./download-hosts.cjs')
const { createNativeOcrHost, nativeOcrExecutable, nativeOcrRuntime } = require('./native-ocr.cjs')

const REVISION = 'bea257edb2653f2ae413b084f2ac0e8299d08df0'
const HOMEPAGE = 'https://huggingface.co/breezedeus/pix2text-mfr'
const file = (name, size, sha256) => Object.freeze({ name, size, sha256, url: `${HOMEPAGE}/resolve/${REVISION}/${name}` })
const MODEL = Object.freeze({
  id: 'pix2text-mfr',
  license: 'MIT',
  homepage: HOMEPAGE,
  encoder: file('encoder_model.onnx', 87_496_990, 'bd8d5c322792e9ec45793af5569e9748f82a3d728a9e00213dbfc56c1486f37d'),
  decoder: file('decoder_model.onnx', 30_114_937, 'fd0f92d7a012f3dae41e1ac79421aea0ea888b5a66cb3f9a004e424f82f3daed'),
  tokenizer: file('tokenizer.json', 39_161, '3e2ab757277d22639bec28c9d7972e352d3d1dba223051fa674002dc5ab64df3'),
})
const SIDE = 384
const VALUES_PER_TOKEN = 4
const MAX_REDIRECTS = 5
/** A server that sends nothing for this long is given up. */
const STALL_MS = 60_000
/** A row that takes longer keeps the reading of the line model. */
const ROW_TIMEOUT_MS = 20_000

function createFormulaRowModel({ appPath, resourcesPath, packaged, userDataPath, threadsFor, keepAliveMs, fetchImpl = globalThis.fetch, createHost = createNativeOcrHost, model = MODEL, stallMs = STALL_MS }) {
  const directory = path.join(userDataPath, 'models', model.id)
  const files = [model.encoder, model.decoder, model.tokenizer]
  const size = files.reduce((sum, entry) => sum + entry.size, 0)
  const location = { packaged, resourcesPath, appPath }
  const pathOf = (entry) => path.join(directory, entry.name)
  /** The last thing asked for that is not done yet: `{ kind, promise, run }`. Installing and removing go one after the other, whichever window asks. */
  let latest = null
  let turn = Promise.resolve()
  let host = null
  let words = null
  let idleTimer = null

  const supported = () => {
    try {
      return fs.lstatSync(nativeOcrExecutable(location)).isFile()
    } catch {
      return false
    }
  }

  /** There with the right size. The contents are checked after the download and again whenever the model is loaded. */
  const present = async (entry) => {
    const info = await fsp.lstat(pathOf(entry)).catch(() => null)
    return Boolean(info?.isFile() && info.size === entry.size)
  }
  const installed = async () => !latest && (await Promise.all(files.map(present))).every(Boolean)

  const state = async () => ({
    supported: supported(),
    installed: await installed(),
    downloading: latest?.kind === 'install',
    removing: latest?.kind === 'remove',
    received: latest?.run?.received ?? 0,
    size,
    license: model.license,
    homepage: model.homepage,
  })

  const digest = async (filename) => {
    const hash = crypto.createHash('sha256')
    for await (const chunk of fs.createReadStream(filename)) hash.update(chunk)
    return hash.digest('hex')
  }

  /** Follows redirects one by one: each target is checked before it is contacted. */
  const request = async (entry, run) => {
    let url = assertModelDownloadUrl(entry.url, entry.url).href
    for (let step = 0; step <= MAX_REDIRECTS; step += 1) {
      const response = await fetchImpl(url, { redirect: 'manual', signal: run.controller.signal, headers: { 'User-Agent': 'FaNotes formula-row-model/1' } })
      const target = [301, 302, 303, 307, 308].includes(response?.status) ? response.headers.get('location') : null
      if (!target) return response
      await response.body?.cancel?.().catch(() => {})
      url = assertModelDownloadUrl(entry.url, new URL(target, url).href).href
    }
    throw new Error('Unsicheres Downloadziel abgelehnt.')
  }

  const fetchFile = async (entry, run) => {
    const before = run.received
    if (await present(entry) && await digest(pathOf(entry)) === entry.sha256) {
      run.received = before + entry.size
      return
    }
    const temporary = `${pathOf(entry)}.${crypto.randomUUID()}.tmp`
    let handle = null
    let stall = null
    const alive = () => {
      clearTimeout(stall)
      stall = setTimeout(() => run.controller.abort(new Error('Der Modellserver antwortet nicht mehr.')), stallMs)
    }
    try {
      alive()
      const response = await request(entry, run)
      if (!response?.ok || !response.body) throw new Error(`Modell-Download fehlgeschlagen (${response?.status ?? 'Netzwerk'}).`)
      handle = await fsp.open(temporary, 'wx', 0o600)
      const hash = crypto.createHash('sha256')
      let received = 0
      for await (const part of response.body) {
        alive()
        const chunk = Buffer.from(part)
        received += chunk.length
        if (received > entry.size) throw new Error('Der Modell-Download überschreitet die erwartete Grösse.')
        hash.update(chunk)
        await handle.writeFile(chunk)
        run.received = before + received
      }
      run.controller.signal.throwIfAborted()
      if (received !== entry.size || hash.digest('hex') !== entry.sha256) throw new Error('Das heruntergeladene Formelmodell hat die Integritätsprüfung nicht bestanden.')
      await handle.sync()
      await handle.close()
      handle = null
      await fsp.rename(temporary, pathOf(entry))
    } finally {
      clearTimeout(stall)
      await handle?.close().catch(() => {})
      await fsp.rm(temporary, { force: true }).catch(() => {})
    }
  }

  /** What an ended app left behind of a download. */
  const removeLeftovers = async () => {
    for (const name of await fsp.readdir(directory).catch(() => [])) {
      if (name.endsWith('.tmp')) await fsp.rm(path.join(directory, name), { force: true })
    }
  }

  /** The same wish twice is one; a new one waits for the work before it. */
  const ask = async (kind, run, work) => {
    if (latest?.kind !== kind) {
      latest?.run?.controller.abort(new Error('Der Download wurde abgebrochen.'))
      const own = { kind, run, promise: turn.then(work) }
      latest = own
      const done = () => { if (latest === own) latest = null }
      turn = own.promise.then(done, done)
    }
    await latest.promise
    await turn
    return state()
  }

  /** Files that are complete stay when a later one fails: the next try goes on from there. */
  const install = async () => {
    if (!supported()) throw new Error('Die native OCR-Laufzeit ist nicht verfügbar.')
    const run = { controller: new AbortController(), received: 0 }
    return ask('install', run, async () => {
      try {
        run.controller.signal.throwIfAborted()
        stop()
        await fsp.mkdir(directory, { recursive: true, mode: 0o700 })
        await removeLeftovers()
        for (const entry of files) await fetchFile(entry, run)
      } catch (error) {
        throw run.controller.signal.aborted && run.controller.signal.reason instanceof Error ? run.controller.signal.reason : error
      }
    })
  }

  /** Also ends a download that is running. */
  const remove = () => ask('remove', null, async () => {
    stop()
    for (const entry of files) await fsp.rm(pathOf(entry), { force: true })
    await removeLeftovers()
    await fsp.rmdir(directory).catch(() => {})
  })

  function stop() {
    clearTimeout(idleTimer)
    idleTimer = null
    host?.stop()
    host = null
    words = null
  }

  const vocabulary = async () => {
    const bytes = await fsp.readFile(pathOf(model.tokenizer))
    if (crypto.createHash('sha256').update(bytes).digest('hex') !== model.tokenizer.sha256) throw new Error('Das Formelmodell ist beschädigt.')
    const list = []
    // `Ġ` is how the tokenizer writes a space.
    for (const [text, id] of Object.entries(JSON.parse(bytes.toString('utf8')).model.vocab)) list[id] = text.replaceAll('Ġ', ' ')
    return list
  }

  /** The LaTeX tokens of one row, or null when the model is not installed. */
  const recognize = async (request) => {
    const input = request?.input
    if (!(input instanceof Float32Array) || input.length !== SIDE * SIDE) throw new Error('Das Formelbild ist ungültig.')
    if (!await installed()) return null
    const list = words ?? await vocabulary()
    if (latest) return null
    words = list
    host ??= createHost({
      executable: nativeOcrExecutable(location),
      runtime: nativeOcrRuntime(location),
      model: { path: pathOf(model.encoder), size: model.encoder.size, sha256: model.encoder.sha256 },
      decoder: { path: pathOf(model.decoder), size: model.decoder.size, sha256: model.decoder.sha256 },
      modelHeight: SIDE,
      requestTimeoutMs: ROW_TIMEOUT_MS,
    })
    const current = host
    clearTimeout(idleTimer)
    try {
      const { probabilities, dims } = await current.recognize({ input, width: SIDE, height: SIDE, threads: threadsFor(request.threads) })
      if (dims[2] !== VALUES_PER_TOKEN) throw new Error('Die native OCR-Antwort ist ungültig.')
      const tokens = []
      // The last entry is the end sign.
      for (let at = 0; at + VALUES_PER_TOKEN < probabilities.length; at += VALUES_PER_TOKEN) {
        const [id, confidence, otherId, otherConfidence] = probabilities.subarray(at, at + VALUES_PER_TOKEN)
        tokens.push({ text: list[id] ?? '', confidence, other: { text: list[otherId] ?? '', confidence: otherConfidence } })
      }
      return { tokens }
    } finally {
      if (host === current) {
        clearTimeout(idleTimer)
        idleTimer = setTimeout(() => { if (host === current && !current.pending) stop() }, keepAliveMs())
        idleTimer.unref?.()
      }
    }
  }

  return { state, install, remove, recognize, stop }
}

module.exports = { MODEL, createFormulaRowModel }
