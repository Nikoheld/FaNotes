// A server that serves a file's metadata and content blob in the wrong combination must not get anything written
// into the vault: the metadata blob in place of the content blob (same key, same AAD), the content blob in place of
// the metadata, and the content of an older version next to the current metadata. The engine compares the SHA-256
// of the decrypted content with the one in the decrypted metadata before it writes. Synthetic data, real server module.
import assert from 'node:assert/strict'
import { createServer as createHttpServer } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const appRoot = fileURLToPath(new URL('..', import.meta.url))
globalThis.window = Object.assign(Object.create(null), {
  setTimeout: (...args) => setTimeout(...args),
  clearTimeout: (...args) => clearTimeout(...args),
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  fanotes: { platform: 'test' },
  location: { origin: 'http://127.0.0.1' },
})
const dataDirectory = mkdtempSync(join(tmpdir(), 'fanotes-sync-meta-match-'))
process.env.FANOTES_SYNC_DIR = dataDirectory
process.env.FANOTES_SYNC_REGISTER_PER_HOUR = '1000'
const PORT = await new Promise((resolve) => { const probe = createHttpServer(); probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)) }) })
const ORIGIN = `http://127.0.0.1:${PORT}`
process.env.FANOTES_PUBLIC_ORIGIN = ORIGIN
const silence = console.log
console.log = (...args) => { if (typeof args[0] === 'string' && args[0].startsWith('{"time"')) return; silence(...args) }
console.warn = (...args) => { if (typeof args[0] === 'string' && args[0].startsWith('{"time"')) return; silence(...args) }
const { handleSyncRequest } = await import('../../fanotes-site/sync-api.mjs')
const httpServer = createHttpServer(async (request, response) => {
  const url = new URL(request.url, 'http://localhost')
  if (await handleSyncRequest(request, response, url)) return
  response.writeHead(404)
  response.end()
})
await new Promise((resolve) => httpServer.listen(PORT, '127.0.0.1', resolve))
const vite = await createServer({ root: appRoot, appType: 'custom', logLevel: 'silent', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
const { SyncApi } = await vite.ssrLoadModule('/src/lib/sync/api.ts')
const { SyncEngine } = await vite.ssrLoadModule('/src/lib/sync/engine.ts')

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
const makeDevice = (id, name, { mergeBases = true, vaultSync, apiOptions } = {}) => {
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
    if (device.slowPut && (init.method ?? 'GET') === 'PUT') await new Promise((resolve) => setTimeout(resolve, device.slowPut))
    const response = await device.tamper?.(url, init, () => nodeFetch(input, init)) ?? await nodeFetch(input, init)
    log.push({ device: name, method: init.method ?? 'GET', file: /\/sync\/files\/[a-f0-9]{64}$/u.test(url), status: response.status })
    // A stop (sign-out, sync switched off, quit) that arrives right after an upload landed.
    if ((init.method ?? 'GET') === 'PUT' && device.stopAfterPut) { device.stopAfterPut = false; device.engine.requestStop() }
    return response
  }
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
  const devices = names.map((name, index) => makeDevice(`${accounts}-${index}`, name, options[index]))
  await devices[0].engine.start()
  await devices[0].engine.register(`conflicts${accounts}@example.com`, PASSWORD)
  for (const device of devices.slice(1)) {
    device.store.secrets.set('account', devices[0].store.secrets.get('account'))
    await device.engine.start()
  }
  return devices
}
const since = (mark, filter) => log.slice(mark).filter(filter).length
const refused = (mark, device) => since(mark, (item) => item.file && item.method === 'PUT' && item.status === 409 && (!device || item.device === device.name))
const puts = (mark, device) => since(mark, (item) => item.file && item.method === 'PUT' && (!device || item.device === device.name))


const sha256 = async (bytes) => Buffer.from(await crypto.subtle.digest('SHA-256', bytes)).toString('hex')
const fileUrl = /\/sync\/files\/[a-f0-9]{64}$/u
const blobResponse = async (response, bytes) => new Response(bytes, { status: 200, headers: { 'X-FaNotes-Revision': response.headers.get('X-FaNotes-Revision') ?? '1', 'X-FaNotes-Meta': response.headers.get('X-FaNotes-Meta') ?? '', 'X-FaNotes-Sha256': await sha256(bytes), 'Content-Length': String(bytes.byteLength) } })
const fromBase64 = (text) => new Uint8Array(Buffer.from(text, 'base64'))

await check('content blob swapped with the metadata blob is refused, nothing is written', async () => {
  const [a, c] = await world(['Laptop', 'Neu'])
  a.put('N.md', 'geheim eins\n')
  await a.sync()
  let served = 0
  c.tamper = async (url, init, real) => {
    const response = await real()
    if (!fileUrl.test(url) || (init.method ?? 'GET') !== 'GET' || response.status !== 200) return response
    served += 1
    return blobResponse(response, fromBase64(response.headers.get('X-FaNotes-Meta') ?? ''))
  }
  await c.engine.syncNow('manual')
  assert.ok(served > 0, 'the tampered download happened')
  assert.equal(c.text('N.md'), null, 'the vault holds nothing')
  assert.deepEqual([...c.files.keys()], [])
  c.tamper = null
  await c.sync()
  assert.equal(c.text('N.md'), 'geheim eins\n', 'an honest server recovers on the next cycle')
})

await check('content blob served as the metadata is skipped, nothing is written', async () => {
  const [a, c] = await world(['Laptop', 'Neu'])
  a.put('N.md', 'geheim zwei\n')
  await a.sync()
  let swapped = 0
  c.tamper = async (url, init, real) => {
    const response = await real()
    if (!/\/sync\/changes/u.test(url) || response.status !== 200) return response
    const body = await response.json()
    for (const entry of body.entries ?? []) {
      if (!entry || typeof entry.meta !== 'string' || !entry.meta) continue
      const file = await nodeFetch(`${ORIGIN}/sync/files/${entry.id}`, { headers: init.headers })
      entry.meta = Buffer.from(await file.arrayBuffer()).toString('base64')
      swapped += 1
    }
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }
  await c.engine.syncNow('manual')
  assert.ok(swapped > 0, 'the change list was tampered')
  assert.equal(c.text('N.md'), null)
  assert.deepEqual([...c.files.keys()], [])
})

await check('an older version next to the current metadata is refused: no rollback, no corruption', async () => {
  const [a, b, c] = await world(['Laptop', 'Tablet', 'Neu'])
  a.put('N.md', 'version eins\n')
  await a.sync()
  let oldBlob = null
  b.tamper = async (url, init, real) => {
    const response = await real()
    if (fileUrl.test(url) && (init.method ?? 'GET') === 'GET' && response.status === 200 && !oldBlob) oldBlob = new Uint8Array(await response.clone().arrayBuffer())
    return response
  }
  await b.sync()
  assert.equal(b.text('N.md'), 'version eins\n')
  assert.ok(oldBlob, 'the old blob was captured')
  a.put('N.md', 'version zwei, neuer\n')
  await a.sync()
  const replay = async (url, init, real) => {
    const response = await real()
    if (!fileUrl.test(url) || (init.method ?? 'GET') !== 'GET' || response.status !== 200) return response
    return blobResponse(response, oldBlob)
  }
  // the device that holds version one (nothing local changed) is not rolled sideways or corrupted
  b.tamper = replay
  await b.engine.syncNow('manual')
  assert.equal(b.text('N.md'), 'version eins\n', 'unchanged')
  assert.deepEqual(b.copies(), [])
  // a new device gets nothing instead of the old text under the new metadata
  c.tamper = replay
  await c.engine.syncNow('manual')
  assert.equal(c.text('N.md'), null)
  assert.deepEqual([...c.files.keys()], [])
  b.tamper = null
  c.tamper = null
  await b.sync()
  await c.sync()
  assert.equal(b.text('N.md'), 'version zwei, neuer\n')
  assert.equal(c.text('N.md'), 'version zwei, neuer\n')
})

console.log(`check-sync-meta-match: ok (${passed} checks)`)
await vite.close()
httpServer.close()
rmSync(dataDirectory, { recursive: true, force: true })
process.exit(0)
