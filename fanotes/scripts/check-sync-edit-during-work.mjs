// The sync judges, merges and packs notes in a worker (src/lib/sync/noteWorkClient.ts), so the user can go on writing
// while it works. Here the user saves exactly while the worker computes, once at every single piece of work a cycle
// hands over: that save must win or be merged, as if it had come a moment before or after. Also with a worker that dies.
import assert from 'node:assert/strict'
import { noteWorkerOptions, noteWorkerStats } from './lib/note-worker-shim.mjs'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { listenLocal } from './lib/local-http.mjs'

const appRoot = fileURLToPath(new URL('..', import.meta.url))
globalThis.window = Object.assign(Object.create(null), {
  setTimeout: (...args) => setTimeout(...args),
  clearTimeout: (...args) => clearTimeout(...args),
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  fanotes: { platform: 'test' },
  location: { origin: 'http://127.0.0.1' },
})
const dataDirectory = mkdtempSync(join(tmpdir(), 'fanotes-sync-conflicts-'))
process.env.FANOTES_SYNC_DIR = dataDirectory
process.env.FANOTES_SYNC_REGISTER_PER_HOUR = '1000'
const { httpServer, origin: ORIGIN } = await listenLocal()
process.env.FANOTES_PUBLIC_ORIGIN = ORIGIN
const silence = console.log
console.log = (...args) => { if (typeof args[0] === 'string' && args[0].startsWith('{"time"')) return; silence(...args) }
console.warn = (...args) => { if (typeof args[0] === 'string' && args[0].startsWith('{"time"')) return; silence(...args) }
const { handleSyncRequest } = await import('../../fanotes-site/sync-api.mjs')
httpServer.on('request', async (request, response) => {
  const url = new URL(request.url, 'http://localhost')
  if (await handleSyncRequest(request, response, url)) return
  response.writeHead(404)
  response.end()
})
const vite = await createServer({ root: appRoot, appType: 'custom', logLevel: 'silent', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
const { SyncApi } = await vite.ssrLoadModule('/src/lib/sync/api.ts')
/** A new copy of the engine's modules: two real devices do not share what they remember about a note's versions. */
const freshEngine = async () => { vite.moduleGraph.invalidateAll(); return (await vite.ssrLoadModule('/src/lib/sync/engine.ts')).SyncEngine }

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const nodeFetch = globalThis.fetch
const PASSWORD = 'korrektes pferd batterie'
let passed = 0
const check = async (name, run) => {
  try {
    await run()
    passed += 1
    console.log(`  ok  ${name}`)
  } catch (error) {
    console.error(`FAILED: ${name}`)
    throw error
  }
}

// ── Engine against the server ───────────────────────────────────────────
const log = []
const makeDevice = async (id, name, { mergeBases = true, vaultSync, apiOptions } = {}) => {
  const files = new Map()
  let clock = 1_700_000_000_000
  const store = { state: new Map(), secrets: new Map() }
  const device = { name, files, store, busy: new Set(), conflicts: [] }
  const host = {
    async vaultId() { return device.vaultName ?? `vault-conflicts-${id}` },
    async scan() { return [...files.entries()].map(([path, file]) => ({ path, size: file.bytes.byteLength, mtimeMs: file.mtimeMs })) },
    async read(path) { const file = files.get(path); if (!file) throw new Error('ENOENT'); return file.bytes },
    async write(path, bytes, mtimeMs) { clock += 1000; files.set(path, { bytes: new Uint8Array(bytes), mtimeMs: mtimeMs || clock }); return { path, size: bytes.byteLength, mtimeMs: files.get(path).mtimeMs } },
    async remove(path) { files.delete(path) },
    async readState(vault) { if (device.slowState?.(vault)) await new Promise((resolve) => setTimeout(resolve, 400)); return store.state.get(vault) ?? null },
    async writeState(vault, json) {
      // A slow disk under the merge-base writer: the write lands after the caller moved on.
      if (device.slowBases && typeof json === 'string' && json.includes('"kind":"merge-base"')) await new Promise((resolve) => setTimeout(resolve, 150))
      if (json === null) store.state.delete(vault); else store.state.set(vault, json)
    },
    async readSecrets(slot = 'account') { return store.secrets.get(slot) ?? null },
    async writeSecrets(json, slot = 'account') { if (json === null) store.secrets.delete(slot); else store.secrets.set(slot, json) },
  }
  const fetchImpl = async (input, init = {}) => {
    const url = String(input)
    // A server that accepts the connection and never answers. Only an abort ends the request.
    if (device.hang?.(url, init)) {
      log.push({ device: name, method: init.method ?? 'GET', file: /\/sync\/files\/[a-f0-9]{64}$/u.test(url), status: 'hung' })
      return new Promise((_resolve, reject) => {
        const abort = () => reject(Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' }))
        if (init.signal?.aborted) abort()
        init.signal?.addEventListener('abort', abort)
      })
    }
    if (device.expired?.(url, init)) return new Response(JSON.stringify({ error: 'Die Anmeldung ist abgelaufen.' }), { status: 401, headers: { 'Content-Type': 'application/json' } })
    if (device.holdPut && (init.method ?? 'GET') === 'PUT') await device.holdPut
    if (device.slowPut && (init.method ?? 'GET') === 'PUT') await new Promise((resolve) => setTimeout(resolve, device.slowPut))
    const response = await nodeFetch(input, init)
    log.push({ device: name, method: init.method ?? 'GET', file: /\/sync\/files\/[a-f0-9]{64}$/u.test(url), status: response.status })
    // Something another device does after the server answered this request and before this device goes on.
    await device.afterResponse?.(url, init)
    // A stop (sign-out, sync switched off, quit) that arrives right after an upload landed.
    if ((init.method ?? 'GET') === 'PUT' && device.stopAfterPut) { device.stopAfterPut = false; device.engine.requestStop() }
    return response
  }
  const SyncEngine = await freshEngine()
  device.engine = new SyncEngine(new SyncApi(ORIGIN, fetchImpl, apiOptions))
  device.engine.attach(host, { platform: 'linux', deviceName: () => name, automatic: () => false, mergeBases, ...(vaultSync ? { vaultSync } : {}), isPathBusy: (path) => device.busy.has(path), excludedPrefixes: () => device.excluded ?? [], onApplied: () => undefined, onConflict: (conflict) => device.conflicts.push(conflict), onSignedOut: () => undefined })
  device.put = (path, text) => { clock += 1000; files.set(path, { bytes: encoder.encode(text), mtimeMs: clock }) }
  device.text = (path) => (files.has(path) ? decoder.decode(files.get(path).bytes) : null)
  device.sync = async () => { await device.engine.syncNow('manual'); await device.engine.flushMergeBases(); const state = device.engine.getState(); assert.equal(state.status, 'idle', `${name}: ${state.error}`); return state }
  device.copies = () => [...files.keys()].filter((path) => path.includes('(Konflikt'))
  return device
}
let accounts = 0
const world = async (names, options = []) => {
  accounts += 1
  const devices = []
  for (const [index, name] of names.entries()) devices.push(await makeDevice(`${accounts}-${index}`, name, options[index]))
  await devices[0].engine.start()
  await devices[0].engine.register(`conflicts${accounts}@example.com`, PASSWORD)
  for (const device of devices.slice(1)) {
    device.store.secrets.set('account', devices[0].store.secrets.get('account'))
    await device.engine.start()
  }
  return devices
}

const famd = await vite.ssrLoadModule('/src/lib/famd.ts')
const strokeOf = (id, shift) => ({ id, color: '#123456', size: 3, points: Array.from({ length: 12 }, (_, index) => ({ x: shift + index * 2.25, y: 40 + index, pressure: 0.5 })) })
const AT = '2026-12-01T00:00:00.000Z'
/** A handwritten note with these text lines and strokes. */
const noteOf = (lines, strokes) => {
  const payload = famd.emptyFamdPayload(AT)
  payload.ink = { version: 1, width: 1000, height: 1400, strokes }
  return famd.serializeFamd(`${lines.join('\n')}\n`, payload, 'v2')
}
const sha256Of = async (bytes) => Buffer.from(await crypto.subtle.digest('SHA-256', bytes)).toString('hex')
/** The compare-and-swap of electron/sync.cjs. */
const guarded = (device) => {
  const { write, remove } = device.engine.host
  const stale = async (path, expect) => {
    if (!expect || !('sha256' in expect)) return
    const now = device.files.get(path)
    if ((now ? await sha256Of(now.bytes) : null) !== expect.sha256) throw new Error('SYNC_STALE: changed')
  }
  device.engine.host.write = async (path, bytes, mtimeMs, vault, expect) => { await stale(path, expect); return write(path, bytes, mtimeMs, vault, expect) }
  device.engine.host.remove = async (path, vault, expect) => { await stale(path, expect); return remove(path, vault, expect) }
}

/**
 * A worker is started three times and no more. When it is made to die, whole files stay out of it (check-sync-file-work.mjs lets it die
 * with them), so its deaths fall on the notes that are judged and merged here.
 */
const setCrash = (crash) => {
  noteWorkerOptions.crash = crash
  if (crash) globalThis.fanotesFileWorkFrom = Infinity
  else delete globalThis.fanotesFileWorkFrom
}
const LINES = ['eins', 'zwei', 'drei', 'vier', 'fuenf', 'sechs', 'sieben', 'acht', 'neun']
const with_ = (changes) => LINES.map((line, index) => changes[index] ?? line)
const [S1, S2, OF_B, OF_A, LATE] = ['s1', 's2', 'vonB', 'vonA', 'spaet'].map((id, index) => strokeOf(id, 30 * index))
/** The late save: a changed last line and one more stroke, in the note as it is on disk at that moment. */
const lateSave = (text) => {
  const { markdown, payload } = famd.parseFamd(text)
  payload.ink.strokes.push(LATE)
  return famd.serializeFamd(markdown.replace('neun', 'NEUN spaet'), payload, 'v2')
}
/** What the tablet sent and what the laptop holds before its cycle, and what must be left in the end (with the late save). */
const situations = {
  'a change arrives': {
    remote: noteOf(with_({ 0: 'EINS vom Tablet' }), [S1, S2, OF_B]), before: null,
    end: ['EINS vom Tablet', 'NEUN spaet'], strokes: ['s1', 's2', 'spaet', 'vonB'],
  },
  'both changed': {
    remote: noteOf(with_({ 0: 'EINS vom Tablet' }), [S1, S2, OF_B]), before: noteOf(with_({ 4: 'FUENF vom Laptop' }), [S1, S2, OF_A]),
    end: ['EINS vom Tablet', 'FUENF vom Laptop', 'NEUN spaet'], strokes: ['s1', 's2', 'spaet', 'vonA', 'vonB'],
  },
  'an upload': {
    remote: null, before: noteOf(with_({ 4: 'FUENF vom Laptop' }), [S1, S2, OF_A]),
    end: ['FUENF vom Laptop', 'NEUN spaet'], strokes: ['s1', 's2', 'spaet', 'vonA'],
  },
}
for (const crash of [0, 5]) {
  // Every engine copy gives up on a worker that died three times and goes on in the window.
  setCrash(crash)
  for (const [title, situation] of Object.entries(situations)) {
    await check(`${title}: a save during any piece of work${crash ? ' of a worker that dies again and again' : ''} is kept and merged`, async () => {
      const during = new Set()
      let at = 1
      for (; ; at += 1) {
        assert.ok(at < 60, 'the cycle ends')
        noteWorkerOptions.onRun = null
        const [a, b] = await world(['Laptop', 'Tablet'])
        guarded(a)
        guarded(b)
        a.put('N.famd', noteOf(LINES, [S1, S2]))
        await a.sync()
        await b.sync()
        if (situation.remote) { b.put('N.famd', situation.remote); await b.sync() }
        if (situation.before) a.put('N.famd', situation.before)
        let seen = 0
        let saved = false
        noteWorkerOptions.onRun = (name) => {
          seen += 1
          if (seen !== at) return
          a.put('N.famd', lateSave(a.text('N.famd')))
          during.add(name)
          saved = true
        }
        await a.sync()
        noteWorkerOptions.onRun = null
        const held = [...a.files.entries()].filter(([path]) => path.startsWith('N')).map(([, file]) => decoder.decode(file.bytes))
        if (saved) assert.ok(held.some((text) => text.includes('NEUN spaet')), `${title}, work ${at}: the save is still here after the cycle`)
        if (!saved) { a.engine.dispose(); b.engine.dispose(); break }
        for (const device of [a, b, a, b]) await device.sync()
        for (const device of [a, b]) {
          const text = device.text('N.famd')
          for (const line of situation.end) assert.ok(text.includes(line), `${title}, work ${at}, ${device.name}: ${line}`)
          assert.deepEqual(famd.parseFamd(text).payload.ink.strokes.map((stroke) => stroke.id).sort(), situation.strokes, `${title}, work ${at}, ${device.name}: strokes`)
          assert.deepEqual(device.copies(), [], `${title}, work ${at}, ${device.name}: no copy`)
        }
        a.engine.dispose()
        b.engine.dispose()
      }
      assert.ok(at > 1, 'saves were played')
      console.log(`        ${at - 1} saves, during ${[...during].join(', ')}`)
    })
  }
}

// Two callers at once: while a cycle uploads something big, the express lane fetches new small notes beside it, through the
// same worker and the same memory of judged versions. The user makes (or changes) a note of that very name meanwhile.
for (const crash of [0, 5]) {
  setCrash(crash)
  await check(`a note fetched beside a big upload${crash ? ' with a worker that dies again and again' : ''}: the user's file of the same name is never replaced`, async () => {
    const during = new Set()
    let at = 1
    for (; ; at += 1) {
      assert.ok(at < 60, 'the cycle ends')
      noteWorkerOptions.onRun = null
      const [a, b] = await world(['Laptop', 'Tablet'])
      guarded(a)
      guarded(b)
      a.put('Heft.famd', noteOf(LINES, [S1, S2]))
      await a.sync()
      await b.sync()
      let release = () => undefined
      a.holdPut = new Promise((resolve) => { release = resolve })
      a.files.set('Film.png', { bytes: new Uint8Array(9 * 1024 * 1024).fill(at), mtimeMs: 1_700_000_900_000 })
      a.put('Heft.famd', noteOf(with_({ 4: 'FUENF vom Laptop' }), [S1, S2, OF_A]))
      const cycle = a.sync()
      for (let waited = 0; !a.engine.expressOpen; waited += 5) { assert.ok(waited < 20_000, 'the big upload started'); await new Promise((resolve) => setTimeout(resolve, 5)) }
      for (const name of ['N.famd', 'M.famd']) b.put(name, noteOf(with_({ 0: `EINS vom Tablet in ${name}` }), [S1, OF_B]))
      await b.sync()
      let seen = 0
      let saved = false
      noteWorkerOptions.onRun = (name) => {
        seen += 1
        if (seen !== at) return
        a.put('N.famd', a.files.has('N.famd') ? lateSave(a.text('N.famd')) : noteOf(with_({ 8: 'NEUN spaet' }), [S2, LATE]))
        during.add(name)
        saved = true
      }
      await a.engine.expressPull()
      noteWorkerOptions.onRun = null
      assert.ok(a.files.has('M.famd'), 'the express lane brought the other note while the upload was still held')
      if (saved) assert.ok([...a.files.entries()].some(([path, file]) => path.startsWith('N') && decoder.decode(file.bytes).includes('NEUN spaet')), `work ${at}: the save is still here`)
      release()
      await cycle
      for (const device of [a, b, a, b]) await device.sync()
      for (const device of [a, b]) {
        const all = (prefix) => [...device.files.entries()].filter(([path]) => path.startsWith(prefix)).map(([, file]) => decoder.decode(file.bytes)).join('\n')
        assert.ok(all('N').includes('EINS vom Tablet in N.famd'), `work ${at}, ${device.name}: the tablet's note`)
        if (saved) assert.ok(all('N').includes('NEUN spaet'), `work ${at}, ${device.name}: the user's note`)
        assert.ok(all('M').includes('EINS vom Tablet in M.famd'), `work ${at}, ${device.name}: the other note`)
        assert.ok(all('Heft').includes('FUENF vom Laptop'), `work ${at}, ${device.name}: the note of the running cycle`)
        assert.equal(device.files.get('Film.png')?.bytes.byteLength, 9 * 1024 * 1024)
      }
      a.engine.dispose()
      b.engine.dispose()
      if (!saved) break
    }
    assert.ok(at > 1, 'saves were played')
    console.log(`        ${at - 1} saves, during ${[...during].join(', ')}`)
  })
}
assert.ok(noteWorkerStats.results > 20, 'the worker did the work')
await vite.close()
await new Promise((resolve) => httpServer.close(resolve))
httpServer.closeAllConnections?.()
rmSync(dataDirectory, { recursive: true, force: true })
console.log(`sync edit during work: ok (${passed} checks, worker ${JSON.stringify(noteWorkerStats)})`)
process.exit(0)
