// Checksum, decryption and encryption of large files in the sync's worker (src/lib/sync/fileWork.ts), and the download that is read
// as it comes in (api.ts). The worker is only a faster place, so here it dies, hangs and answers too late at every moment, and:
//   - the result is the one of the window, on the same bytes, and the window's bytes stay whole;
//   - what goes to the worker is parts of the file and a key that cannot be read out, nothing else;
//   - no nonce is used twice, except for an interrupted upload of exactly the same bytes;
//   - a damaged file or a wrong key is that error, never a second try;
//   - after a sign-out nothing goes on with the old key, and nothing lands in another vault.
// `node scripts/check-sync-file-work.mjs <words of a name>` runs only those. The parts do not depend on each other: without words
// each runs in a process of its own, four at a time.
import assert from 'node:assert/strict'
import { noteWorkerOptions, noteWorkerStats } from './lib/note-worker-shim.mjs'
import { spawn } from 'node:child_process'
import { randomBytes as nodeRandom, webcrypto } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer as createHttpServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { createServer } from 'vite'
import { listenLocal } from './lib/local-http.mjs'

const only = process.argv[2]
if (!only) {
  const parts = ['note is changed', 'note is deleted', 'note is renamed', 'files: ', 'another vault', 'a sign-out at every', 'through the worker', 'does not wait', 'dies while']
  let failed = 0
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (parts.length) {
      const part = parts.shift()
      const child = spawn(process.execPath, [fileURLToPath(import.meta.url), part], { stdio: ['ignore', 'pipe', 'pipe'] })
      let output = ''
      for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { output += chunk })
      const code = await new Promise((resolve) => child.on('close', resolve))
      console.log(output.trimEnd())
      // A part that runs nothing (a name was changed) is no pass.
      if (code !== 0 || !/ ok {2}/u.test(output)) { failed += 1; console.error(`FAILED part: ${part}`) }
    }
  }))
  console.log(failed ? `${failed} parts failed` : 'check-sync-file-work: all parts ok')
  process.exit(failed ? 1 : 0)
}

globalThis.window = Object.assign(Object.create(null), {
  setTimeout: (...args) => setTimeout(...args), clearTimeout: (...args) => clearTimeout(...args),
  addEventListener: () => undefined, removeEventListener: () => undefined,
  fanotes: { platform: 'test' }, location: { origin: 'http://127.0.0.1' },
})
// The real limits: small files stay in the window.
delete globalThis.fanotesSyncInlineBytes
const MB = 1024 * 1024
const print = console.log
const isServerLine = (args) => typeof args[0] === 'string' && args[0].startsWith('{"time"')
console.log = (...args) => { if (!isServerLine(args)) print(...args) }
const warnings = []
console.warn = (...args) => { if (!isServerLine(args)) warnings.push(args.join(' ')) }

const dataDirectory = mkdtempSync(join(tmpdir(), 'fanotes-file-work-'))
process.env.FANOTES_SYNC_DIR = dataDirectory
process.env.FANOTES_SYNC_REGISTER_PER_HOUR = '1000'
const { httpServer, origin: ORIGIN } = await listenLocal()
process.env.FANOTES_PUBLIC_ORIGIN = ORIGIN
const { handleSyncRequest } = await import('../../fanotes-site/sync-api.mjs')
httpServer.on('request', async (request, response) => {
  if (await handleSyncRequest(request, response, new URL(request.url, 'http://localhost'))) return
  response.writeHead(404)
  response.end()
})
const vite = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), appType: 'custom', logLevel: 'silent', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false } })

let passed = 0
const check = async (name, run) => {
  if (!name.includes(only)) return
  // Only for something that waits for ever. The longest part takes 30 s alone, and over 90 s on a machine with eight of them at once.
  const tooLong = setTimeout(() => { console.error(`FAILED: ${name}\nAssertionError: it did not end`); process.exit(1) }, 240_000)
  try { await run(); clearTimeout(tooLong); passed += 1; print(`  ok  ${name}`) } catch (error) { console.error(`FAILED: ${name}`); throw error }
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const same = (left, right) => Buffer.compare(Buffer.from(left.buffer, left.byteOffset, left.byteLength), Buffer.from(right.buffer, right.byteOffset, right.byteLength)) === 0
const bytesOf = (size) => new Uint8Array(nodeRandom(size))
const hex = (bytes) => Buffer.from(bytes).toString('hex')

/** Everything the window posts to a worker. */
let posted = []
/** Called for every message on its way to the worker; true: it is lost, as with a worker that hangs from here on. */
let intercept = null
let ended = 0
const Shim = globalThis.Worker
globalThis.Worker = class extends Shim {
  postMessage(message, transfer) { posted.push(message); if (intercept?.(message, this)) return; super.postMessage(message, transfer) }
  terminate() { ended += 1; super.terminate() }
}
/** The modules anew: a worker that failed three times is not started again. */
const fresh = async () => {
  vite.moduleGraph.invalidateAll()
  posted = []
  intercept = null
  Object.assign(noteWorkerOptions, { crash: 0, mute: false })
  const load = (name) => vite.ssrLoadModule(`/src/lib/sync/${name}.ts`)
  return { ...await load('fileWork'), client: await load('noteWorkClient'), crypto: await load('crypto'), engine: await load('engine'), api: await load('api') }
}
const newKey = (extractable = false) => webcrypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, extractable, ['encrypt', 'decrypt'])
const ID = 'a'.repeat(64)
const nonceOf = (blob) => hex(blob.subarray(0, 12))
// A part is handed over with its buffer, so its bytes are looked at before it goes.
const keepNonces = (seen) => (message) => { if (message.type === 'part' && message.size === 12) seen.push(hex(message.bytes)); return false }

try {
  await check('files: the same results as in the window, for every size around the limits', async () => {
    const work = await fresh()
    const data = await newKey()
    for (const size of [0, 1, 4 * MB, 4 * MB + 1, 8 * MB, 9 * MB + 7]) {
      const plain = bytesOf(size)
      const before = plain.slice()
      const results = noteWorkerStats.results
      const sha = await work.crypto.sha256Hex(plain)
      assert.equal(await work.hashFile(plain), sha)
      const sealed = await work.sealFile({ data }, ID, plain)
      assert.equal(sealed.sha256, await work.crypto.sha256Hex(sealed.blob))
      assert.ok(same(await work.crypto.decryptBytes({ data }, ID, sealed.blob), plain))
      const opened = await work.openFile({ data }, ID, sealed.blob, sealed.sha256)
      assert.ok(same(opened.plain, plain))
      assert.deepEqual([opened.blobSha256, opened.plainSha256], [sealed.sha256, sha])
      assert.ok(same(plain, before), 'the window still has its bytes')
      const there = noteWorkerStats.results - results
      if (size > 4 * MB) assert.equal(there, 3, `${size} bytes: all three in the worker`)
      // The ciphertext of 4 MB is a few bytes longer, so only opening it goes to the worker.
      else assert.equal(there, size === 4 * MB ? 1 : 0, `${size} bytes stay in the window`)
    }
    work.client.dropKeyWork()
  })

  await check('files: only parts of the file and a key that cannot be read out go to the worker', async () => {
    const work = await fresh()
    const plain = bytesOf(5 * MB)
    const data = await newKey()
    const { blob, sha256 } = await work.sealFile({ data }, ID, plain)
    await work.openFile({ data }, ID, blob, sha256)
    let keys = 0
    for (const message of posted) {
      if (message.type === 'part') {
        assert.deepEqual(Object.keys(message).sort(), ['bytes', 'field', 'id', 'offset', 'size', 'type'])
        continue
      }
      assert.deepEqual(Object.keys(message).sort(), ['id', 'input', 'name', 'type'])
      for (const [name, value] of Object.entries(message.input)) {
        if (name === 'key') {
          keys += 1
          assert.ok(value instanceof CryptoKey)
          assert.equal(value.extractable, false)
          assert.equal(value.algorithm.name, 'AES-GCM')
          assert.deepEqual([...value.usages].sort(), ['decrypt', 'encrypt'])
          await assert.rejects(webcrypto.subtle.exportKey('raw', value))
        } else if (typeof value === 'string') assert.ok([ID, sha256].includes(value), name)
        else assert.deepEqual(Object.keys(value), ['$bytes', 'size'], name)
      }
    }
    assert.equal(keys, 2)
    work.client.dropKeyWork()
    // A key that can be read out never leaves the window; the work is done all the same.
    posted = []
    const readable = await newKey(true)
    const raw = await webcrypto.subtle.exportKey('raw', readable)
    const own = await work.sealFile({ data: readable }, ID, plain)
    assert.ok(same((await work.openFile({ data: readable }, ID, own.blob, own.sha256)).plain, plain))
    assert.equal(posted.length, 0)
    assert.ok(raw.byteLength === 32)
  })

  await check('files: the worker dies at every message: same result, whole bytes, and never the nonce of the lost attempt', async () => {
    const data = await newKey()
    const plain = bytesOf(9 * MB)
    const sha = await webcrypto.subtle.digest('SHA-256', plain).then(hex)
    const { crypto: tools } = await fresh()
    const blob = await tools.encryptBytes({ data }, ID, plain)
    const blobSha = await tools.sha256Hex(blob)
    // Three parts of the file, one of the nonce, and the request itself.
    for (let dies = 1; dies <= 5; dies += 1) {
      for (const job of ['hash', 'open', 'seal']) {
        const work = await fresh()
        noteWorkerOptions.crash = dies
        const crashed = noteWorkerStats.crashed
        const nonces = []
        intercept = keepNonces(nonces)
        if (job === 'hash') assert.equal(await work.hashFile(plain), sha)
        else if (job === 'open') {
          const opened = await work.openFile({ data }, ID, blob, blobSha)
          assert.ok(same(opened.plain, plain))
          assert.equal(opened.plainSha256, sha)
        } else {
          const sealed = await work.sealFile({ data }, ID, plain)
          assert.ok(same(await work.crypto.decryptBytes({ data }, ID, sealed.blob), plain))
          assert.equal(sealed.sha256, await work.crypto.sha256Hex(sealed.blob))
          assert.equal(noteWorkerStats.crashed - crashed, 1, 'the worker died')
          for (const nonce of nonces) assert.notEqual(nonceOf(sealed.blob), nonce, 'a fresh nonce for the second attempt')
        }
        assert.equal(plain.byteLength, 9 * MB)
        assert.equal(blob.byteLength, 9 * MB + 28)
        work.client.dropKeyWork()
      }
    }
    assert.equal(await webcrypto.subtle.digest('SHA-256', plain).then(hex), sha)
  })

  await check('files: every upload has a nonce of its own; an interrupted one keeps its nonce, but only for the same bytes', async () => {
    const work = await fresh()
    const data = await newKey()
    const plain = bytesOf(5 * MB)
    const sha = await work.crypto.sha256Hex(plain)
    const first = await work.sealFile({ data }, ID, plain)
    const second = await work.sealFile({ data }, ID, plain)
    assert.notEqual(nonceOf(first.blob), nonceOf(second.blob))
    const iv = first.blob.slice(0, 12)
    assert.ok(same((await work.sealFile({ data }, ID, plain, { iv, plainSha256: sha })).blob, first.blob), 'the ciphertext the server holds part of')
    const other = plain.slice()
    other[4 * MB + 3] ^= 1
    await assert.rejects(work.sealFile({ data }, ID, other, { iv, plainSha256: sha }), /interrupted upload/u)
    // The same rules when the worker dies in the middle.
    const died = await fresh()
    noteWorkerOptions.crash = 3
    assert.ok(same((await died.sealFile({ data }, ID, plain, { iv, plainSha256: sha })).blob, first.blob))
    for (const { client } of [work, died]) client.dropKeyWork()
  })

  await check('files: a damaged file or a wrong key is that error, not a second try in the window', async () => {
    const work = await fresh()
    const data = await newKey()
    const { blob, sha256 } = await work.sealFile({ data }, ID, bytesOf(5 * MB))
    const damaged = blob.slice()
    damaged[3 * MB] ^= 1
    const opened = await work.openFile({ data }, ID, damaged, sha256)
    assert.equal(opened.plain, null, 'bytes with another hash are not even opened')
    assert.notEqual(opened.blobSha256, sha256)
    const digests = []
    const { decrypt } = webcrypto.subtle
    webcrypto.subtle.decrypt = (...args) => { digests.push('decrypt here'); return decrypt.apply(webcrypto.subtle, args) }
    try {
      await assert.rejects(work.openFile({ data }, ID, damaged, await work.crypto.sha256Hex(damaged)), /nicht entschlüsselt/u)
      await assert.rejects(work.openFile({ data: await newKey() }, ID, blob, sha256), /nicht entschlüsselt/u)
      await assert.rejects(work.openFile({ data }, 'b'.repeat(64), blob, sha256), /nicht entschlüsselt/u)
      assert.deepEqual(digests, [])
    } finally { delete webcrypto.subtle.decrypt }
    work.client.dropKeyWork()
  })

  await check('files: a worker that hangs is left after a time that grows with the file, and a late answer is thrown away', async () => {
    globalThis.fanotesFileWorkLimitMs = 200
    try {
      const data = await newKey()
      for (const lost of ['part', 'run']) {
        const work = await fresh()
        const plain = bytesOf(5 * MB)
        const late = []
        intercept = (message, target) => {
          if (message.type !== lost) return false
          // It would answer after all, long after the window went on without it.
          late.push(() => target.onmessage?.({ data: { id: message.id, type: 'done', result: { blob: new Uint8Array([1, 2, 3]), sha256: 'zu spät' } } }))
          return true
        }
        const from = performance.now()
        const sealed = await work.sealFile({ data }, ID, plain)
        const took = performance.now() - from
        // 200 ms and 1 ms per KB: 5.1 s, in two halves.
        assert.ok(took > 5000 && took < 12_000, `${lost}: ${Math.round(took)} ms`)
        intercept = null
        for (const answer of late) answer()
        await sleep(20)
        assert.ok(same(await work.crypto.decryptBytes({ data }, ID, sealed.blob), plain))
        assert.equal(await work.hashFile(plain), await work.crypto.sha256Hex(plain), 'and the next file goes to a new worker')
        work.client.dropKeyWork()
      }
    } finally { delete globalThis.fanotesFileWorkLimitMs }
  })

  await check('files: signing out ends the worker that has the key, and what it worked on is thrown away', async () => {
    const work = await fresh()
    const data = await newKey()
    const plain = bytesOf(9 * MB)
    for (const at of [1, 2, 3, 4, 5]) {
      let seen = 0
      const before = ended
      intercept = () => { seen += 1; if (seen === at) queueMicrotask(() => work.client.dropKeyWork()); return false }
      await assert.rejects(work.sealFile({ data }, ID, plain), work.client.KeyWorkDropped, `message ${at}`)
      assert.equal(ended, before + 1)
      intercept = null
    }
    // Finished long ago: the worker still has the key somewhere in its memory.
    await work.sealFile({ data }, ID, plain)
    let before = ended
    work.client.dropKeyWork()
    assert.equal(ended, before + 1)
    // Work without a key is done in the window instead. A worker that never had one stays.
    await work.sealFile({ data }, ID, plain)
    let once = false
    intercept = () => { if (!once) { once = true; queueMicrotask(() => work.client.dropKeyWork()) } return false }
    assert.equal(await work.hashFile(plain), await work.crypto.sha256Hex(plain))
    intercept = null
    await work.hashFile(plain)
    before = ended
    work.client.dropKeyWork()
    assert.equal(ended, before)
  })

  await check('files: a large download is read as it comes in, whatever length the headers name', async () => {
    const { api } = await fresh()
    const body = bytesOf(6 * MB)
    let answer = null
    const server = createHttpServer((_request, response) => answer(response))
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const whole = []
    const fetchImpl = async (...args) => {
      const response = await fetch(...args)
      const { arrayBuffer } = response
      response.arrayBuffer = () => { whole.push(1); return arrayBuffer.call(response) }
      if (answer.length_) Object.defineProperty(response, 'headers', { value: new Headers([...response.headers, ['Content-Length', String(answer.length_)]]) })
      return response
    }
    const client = new api.SyncApi(`http://127.0.0.1:${server.address().port}`, fetchImpl)
    const session = { accountId: 'a', deviceId: 'd', token: 't' }
    const headers = { 'X-FaNotes-Revision': '3', 'X-FaNotes-Sha256': 'x' }
    try {
      answer = (response) => { response.writeHead(200, { ...headers, 'Content-Length': body.length }); response.end(body) }
      assert.ok(same((await client.download(session, ID)).blob, body))
      assert.equal(whole.length, 0, 'read in parts')
      // A proxy that packs the body and names the packed length, a longer or a shorter one.
      const text = Buffer.alloc(9 * MB, 'abc')
      for (const [sent, plain] of [[gzipSync(body), body], [Buffer.concat([gzipSync(text, { level: 0 })]), text]]) {
        answer = (response) => { response.writeHead(200, { ...headers, 'Content-Encoding': 'gzip', 'Content-Length': sent.length }); response.end(sent) }
        assert.ok(same((await client.download(session, ID)).blob, new Uint8Array(plain)))
      }
      answer = Object.assign((response) => { response.writeHead(200, { ...headers, 'Transfer-Encoding': 'chunked' }); response.end(body) }, { length_: 5 * MB })
      assert.ok(same((await client.download(session, ID)).blob, body), 'more than was named')
      assert.equal(whole.length, 0)
      answer = (response) => { response.writeHead(200, { ...headers, 'Content-Length': body.length }); response.write(body.subarray(0, 5 * MB)); setTimeout(() => response.destroy(), 50) }
      await assert.rejects(client.download(session, ID), 'a connection that breaks off is an error, not a short file')
      answer = (response) => { response.writeHead(200, { ...headers, 'Content-Length': 1000 }); response.end(body.subarray(0, 1000)) }
      assert.equal((await client.download(session, ID)).blob.length, 1000)
      assert.equal(whole.length, 1, 'a small one as before')
    } finally { server.closeAllConnections(); server.close() }
  })

  // ── The engine against the server ──
  const PASSWORD = 'korrektes pferd batterie'
  const sha256Of = async (bytes) => hex(await webcrypto.subtle.digest('SHA-256', bytes))
  let accounts = 0
  const makeDevice = async (name, vaults = new Map([['vault', new Map()]])) => {
    const device = { name, vaults, vault: [...vaults.keys()][0], state: new Map(), secrets: new Map(), writes: [], fetch: null }
    let clock = 1_700_000_000_000
    const filesOf = (id) => vaults.get(id ?? device.vault)
    /** electron/sync.cjs: a file operation names its vault, and a write the bytes it replaces. */
    const guard = (id) => { if (id !== undefined && id !== device.vault) throw new Error('another vault is open') }
    const host = {
      async vaultId() { return device.vault },
      async scan(id) { guard(id); return [...filesOf().entries()].map(([path, file]) => ({ path, size: file.bytes.byteLength, mtimeMs: file.mtimeMs })) },
      async read(path, id) { guard(id); const file = filesOf().get(path); if (!file) throw new Error('ENOENT'); return file.bytes.slice() },
      async write(path, bytes, mtimeMs, id, expect) {
        guard(id)
        const now = filesOf().get(path)
        if (expect && (now ? await sha256Of(now.bytes) : null) !== expect.sha256) throw new Error('SYNC_STALE: changed')
        clock += 1000
        device.writes.push(`${device.vault}/${path}`)
        filesOf().set(path, { bytes: new Uint8Array(bytes), mtimeMs: mtimeMs || clock })
        return { path, size: bytes.byteLength, mtimeMs: filesOf().get(path).mtimeMs }
      },
      async remove(path, id) { guard(id); filesOf().delete(path) },
      async readState(id) { return device.state.get(id) ?? null },
      async writeState(id, json) { if (json === null) device.state.delete(id); else device.state.set(id, json) },
      async readSecrets(slot = 'account') { return device.secrets.get(slot) ?? null },
      async writeSecrets(json, slot = 'account') { if (json === null) device.secrets.delete(slot); else device.secrets.set(slot, json) },
    }
    device.launch = async () => {
      device.work = await fresh()
      const { SyncEngine } = device.work.engine
      device.engine = new SyncEngine(new device.work.api.SyncApi(ORIGIN, async (input, init = {}) => (await device.fetch?.(String(input), init)) ?? fetch(input, init), device.apiOptions))
      device.engine.attach(host, { platform: 'linux', deviceName: () => name, automatic: () => false, mergeBases: true, isPathBusy: () => false, excludedPrefixes: () => [], onApplied: () => undefined, onConflict: () => undefined, onSignedOut: () => undefined })
      await device.engine.start()
    }
    device.put = (path, bytes) => { clock += 1000; filesOf().set(path, { bytes, mtimeMs: clock }) }
    device.get = (path) => filesOf().get(path)?.bytes ?? null
    device.sync = async () => { await device.engine.syncNow('manual'); await device.engine.flushMergeBases(); const state = device.engine.getState(); assert.equal(state.status, 'idle', `${name}: ${state.error}`); return state }
    device.names = () => [...filesOf().keys()].sort()
    await device.launch()
    return device
  }
  const pair = async (vaultsOfB) => {
    accounts += 1
    const a = await makeDevice('Laptop')
    await a.engine.register(`filework${accounts}@example.com`, PASSWORD)
    const b = await makeDevice('Tablet', vaultsOfB)
    b.secrets.set('account', a.secrets.get('account'))
    await b.launch()
    return [a, b]
  }
  const PDF = 'Skript.pdf'

  await check('engine: a large file goes up and comes down through the worker', async () => {
    const [a, b] = await pair()
    const [first, second] = [bytesOf(6 * MB), bytesOf(7 * MB)]
    // The first time there is no older version here whose hash is asked for.
    for (const [content, wanted] of [[first, 3], [second, 4]]) {
      a.put(PDF, content)
      const results = noteWorkerStats.results
      await a.sync()
      await b.sync()
      assert.ok(same(b.get(PDF), content))
      assert.equal(noteWorkerStats.results - results, wanted, 'hash and seal there, hash and open here')
    }
    assert.deepEqual([a.names(), b.names()], [[PDF], [PDF]])
  })

  /** What the user does to the note `path` of `device`, and what must be true at the end. */
  const deeds = {
    changed: (device, path) => { const own = bytesOf(5 * MB); device.put(path, own); return () => assert.ok(device.names().some((name) => same(device.get(name), own)), 'the own version is here') },
    deleted: (device, path) => { device.vaults.get(device.vault).delete(path); device.engine.markDeleted(path); return () => undefined },
    renamed: (device, path) => {
      const files = device.vaults.get(device.vault)
      const { bytes } = files.get(path)
      const to = path.replace('.pdf', ' neu.pdf')
      files.delete(path)
      device.put(to, bytes)
      device.engine.markGone(path, [])
      return () => assert.ok(same(device.get(to), bytes), 'the renamed file keeps its bytes')
    },
  }
  for (const [kind, act] of Object.entries(deeds)) await check(`engine: the note is ${kind} at every message while its large version arrives`, async () => {
    let moments = 0
    for (let at = 1; at < 40; at += 1) {
      const [a, b] = await pair()
      a.put(PDF, bytesOf(5 * MB))
      await a.sync()
      await b.sync()
      const remote = bytesOf(6 * MB)
      a.put(PDF, remote)
      await a.sync()
      let seen = 0
      let verify = null
      intercept = () => { seen += 1; if (seen === at) verify = act(b, PDF); return false }
      await b.sync()
      intercept = null
      if (!verify) break
      moments += 1
      for (const device of [b, a, b]) await device.sync()
      verify()
      assert.ok([a, b].some((device) => device.names().some((name) => same(device.get(name), remote))), `at ${at}: the other device's version is somewhere`)
      for (const device of [a, b]) device.engine.dispose()
    }
    assert.ok(moments >= 5, `${moments} moments`)
    print(`      ${moments} moments`)
  })

  for (const kind of ['vault', 'sign-out']) await check(`engine: another ${kind} at every message: nothing is written into the wrong place`.replace('another sign-out', 'a sign-out'), async () => {
    {
      let moments = 0
      for (let at = 1; at < 12; at += 1) {
        const [a, b] = await pair(new Map([['eins', new Map()], ['zwei', new Map([['Eigenes.md', { bytes: new TextEncoder().encode('# zwei\n'), mtimeMs: 1 }]])]]))
        a.put(PDF, bytesOf(6 * MB))
        await a.sync()
        let seen = 0
        let done = null
        intercept = () => {
          seen += 1
          if (seen === at) done = kind === 'vault' ? (b.vault = 'zwei', b.engine.switchVault()) : b.engine.logout()
          return false
        }
        await b.engine.syncNow('manual')
        intercept = null
        await done
        if (!done) break
        moments += 1
        assert.deepEqual([...b.vaults.get('zwei').keys()], ['Eigenes.md'], `${kind} at ${at}`)
        assert.ok(b.writes.every((name) => name.startsWith('eins/')))
        if (kind === 'sign-out') {
          assert.equal(b.engine.keys, null)
          // Nothing starts over by itself with the old key.
          const before = posted.length
          await sleep(30)
          assert.equal(posted.length, before)
        }
        a.engine.dispose()
        b.engine.dispose()
      }
      assert.ok(moments >= 3, `${kind}: ${moments} moments`)
      print(`      ${kind}: ${moments} moments`)
    }
  })

  await check('engine: a sign-out does not wait for a worker that hangs', async () => {
    const [a] = await pair()
    a.put(PDF, bytesOf(6 * MB))
    intercept = (message) => message.name === 'sealFile'
    const cycle = a.engine.syncNow('manual')
    while (!posted.some((message) => message.name === 'sealFile')) await sleep(20)
    const from = performance.now()
    await a.engine.logout()
    await cycle
    const took = performance.now() - from
    intercept = null
    assert.ok(took < 8000, `${Math.round(took)} ms`)
    assert.equal(a.engine.keys, null)
    assert.equal(a.get(PDF).byteLength, 6 * MB)
  })

  await check('engine: the worker dies while it encrypts, the app is killed during the upload, and the upload goes on: the file arrives right', async () => {
    const [a, b] = await pair()
    const content = bytesOf(40 * MB)
    a.put(PDF, content)
    await a.launch()
    // Its checksum takes ten parts and a request, its encryption one part more: the worker has everything, and dies.
    noteWorkerOptions.crash = 23
    const nonces = []
    intercept = keepNonces(nonces)
    let chunks = 0
    // Killed after some chunks: no request is answered any more, and nothing of this start is written.
    let dead = false
    a.fetch = async (url, init) => {
      if (dead) return new Promise(() => undefined)
      if (/\/uploads\//u.test(url) && (init.method ?? 'GET') !== 'GET') { chunks += 1; if (chunks === 3) { dead = true; return new Promise(() => undefined) } }
      return null
    }
    void a.engine.syncNow('manual')
    while (!dead) await sleep(20)
    const saved = JSON.parse(a.state.get('vault'))
    const pending = saved.uploads[PDF]
    assert.ok(pending, 'the interrupted upload is remembered')
    assert.equal(nonces.length, 1)
    assert.ok(!nonces.includes(pending.iv), 'with the nonce of the ciphertext that was sent, not of the attempt that died')
    const state = a.state.get('vault')
    a.fetch = null
    a.engine.dispose()
    await a.launch()
    a.state.set('vault', state)
    const requests = []
    a.fetch = async (url, init) => { requests.push(`${init.method ?? 'GET'} ${new URL(url).pathname.replace(/[a-f0-9]{24,}/gu, ':id')}`); return null }
    await a.sync()
    assert.ok(!requests.some((line) => /^POST .*\/uploads$/u.test(line)), `the upload goes on where it was: ${requests.join(', ')}`)
    await b.sync()
    assert.ok(same(b.get(PDF), content))
  })
  assert.ok(!warnings.some((line) => /[a-f0-9]{64}/u.test(line)), 'no key and no hash in a message')
} finally {
  await vite.close()
  httpServer.closeAllConnections?.()
  httpServer.close()
  rmSync(dataDirectory, { recursive: true, force: true })
}
print(`check-sync-file-work: ok (${passed} checks)`)
process.exit(0)
