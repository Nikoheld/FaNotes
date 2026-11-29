// Stop on logout / sync switched off: a running cycle takes no further file after the ones in flight, the state
// stays consistent, and the next cycle resumes without lost or duplicated changes. Uses the real server module
// with slow transfers and a request log.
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

const requests = []
const nodeFetch = globalThis.fetch
globalThis.fetch = async (input, init = {}) => {
  const headers = new Headers(init.headers)
  if (!headers.has('accept-language')) headers.set('Accept-Language', 'de-CH,de;q=0.9')
  const url = String(input)
  const method = init.method ?? 'GET'
  const isPut = method === 'PUT' && /\/sync\/files\//u.test(url)
  const isGet = method === 'GET' && /\/sync\/files\//u.test(url)
  requests.push({ method, url, kind: isPut ? 'put' : isGet ? 'get' : /\/logout$/u.test(url) ? 'logout' : 'other' })
  if (isPut || isGet) await new Promise((resolve) => setTimeout(resolve, 60))
  return nodeFetch(input, { ...init, headers })
}
const count = (from, kind) => requests.slice(from).filter((request) => request.kind === kind).length
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const until = async (check, what) => { for (let i = 0; i < 3000; i += 1) { if (check()) return; await sleep(10) } throw new Error(`timeout: ${what}`) }

const dataDirectory = mkdtempSync(join(tmpdir(), 'fanotes-sync-stop-'))
process.env.FANOTES_SYNC_DIR = dataDirectory
const PORT = 19_400 + Math.floor(Math.random() * 300)
const ORIGIN = `http://127.0.0.1:${PORT}`
process.env.FANOTES_PUBLIC_ORIGIN = ORIGIN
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
const createHost = (id) => {
  const files = new Map()
  const writes = []
  let clock = 1_700_000_000_000
  const store = { state: new Map(), secrets: null }
  return {
    files,
    writes,
    put(path, content) { clock += 1000; files.set(path, { bytes: encoder.encode(content), mtimeMs: clock }) },
    async vaultId() { return `vault-${id}` },
    async scan() { return [...files.entries()].map(([path, file]) => ({ path, size: file.bytes.byteLength, mtimeMs: file.mtimeMs })) },
    async read(path) { return files.get(path).bytes },
    async write(path, bytes, mtimeMs) { writes.push(path); files.set(path, { bytes: new Uint8Array(bytes), mtimeMs: mtimeMs || (clock += 1000) }); return { path, size: bytes.byteLength, mtimeMs: files.get(path).mtimeMs } },
    async remove(path) { files.delete(path) },
    async readState(vault) { return store.state.get(vault) ?? null },
    async writeState(vault, json) { if (json === null) store.state.delete(vault); else store.state.set(vault, json) },
    async readSecrets() { return store.secrets },
    async writeSecrets(json) { store.secrets = json },
  }
}
const flags = { vaultSync: true }
const createEngine = (host, name) => {
  const engine = new SyncEngine(new SyncApi(ORIGIN))
  engine.attach(host, { platform: 'linux', deviceName: () => name, automatic: () => false, vaultSync: () => flags.vaultSync, isPathBusy: () => false, excludedPrefixes: () => [], onApplied: () => undefined, onConflict: () => undefined, onSignedOut: () => undefined })
  return engine
}
const MAX_IN_FLIGHT = 6
const FILES = 60
const fill = (host, prefix) => { for (let index = 0; index < FILES; index += 1) host.put(`${prefix}/Note ${String(index).padStart(3, '0')}.md`, `# ${prefix} ${index}\n\n${'Zeile. '.repeat(50 + index)}\n`) }
const sameFiles = (a, b) => {
  assert.equal(a.files.size, b.files.size)
  for (const [path, file] of a.files) assert.equal(Buffer.from(b.files.get(path).bytes).toString(), Buffer.from(file.bytes).toString(), path)
}

try {
  // 1. Sync switched off in the middle of an initial upload.
  const hostA = createHost('a')
  const A = createEngine(hostA, 'Laptop')
  await A.start()
  await A.register('stop@example.com', 'korrektes pferd batterie')
  fill(hostA, 'Eins')
  flags.vaultSync = true
  A.vaultSyncChanged()
  await A.syncNow()
  // (the first sync above uploaded everything; add a fresh batch for the interrupted one)
  const uploadedFirst = count(0, 'put')
  assert.equal(uploadedFirst, FILES)
  fill(hostA, 'Zwei')
  let from = requests.length
  const running = A.syncNow()
  await until(() => count(from, 'put') >= 10, 'uploads running')
  flags.vaultSync = false
  const mark = requests.length
  const putsAtStop = count(from, 'put')
  A.vaultSyncChanged()
  assert.equal(A.getState().status, 'stopping', 'the chip shows the stop while it completes')
  await running
  const stoppedPuts = count(from, 'put')
  assert.ok(stoppedPuts - putsAtStop <= MAX_IN_FLIGHT, `only files in flight finish (${stoppedPuts - putsAtStop})`)
  assert.ok(stoppedPuts < FILES, 'the cycle did not finish all files')
  assert.equal(A.getState().status, 'idle', A.getState().error ?? '')
  assert.equal(A.getState().error, null)
  const settled = requests.length
  await sleep(300)
  assert.equal(requests.length, settled, 'no request after the stop completed')
  assert.ok(mark <= settled)
  // The state is consistent: every uploaded file has a base, a resume uploads exactly the rest.
  flags.vaultSync = true
  from = requests.length
  A.vaultSyncChanged()
  await until(() => A.getState().status === 'idle' && count(from, 'put') > 0, 'resume').catch((error) => { console.log('DEBUG', JSON.stringify({ s: A.getState().status, e: A.getState().error, pu: A.getState().pausedUntil, puts: count(from, 'put'), reqs: requests.length - from, log: A.getState().log.slice(-4) })); throw error })
  await A.syncNow()
  assert.equal(count(0, 'put'), 2 * FILES, 'no file uploaded twice, none lost')
  assert.equal(A.getState().trackedFiles, 2 * FILES)
  assert.equal(A.getState().conflicts.length, 0)

  // 2. Logout in the middle of an upload.
  const hostC = createHost('c')
  const C = createEngine(hostC, 'Zweitgerät')
  await C.start()
  await C.register('stop2@example.com', 'korrektes pferd batterie')
  fill(hostC, 'Drei')
  flags.vaultSync = true
  C.vaultSyncChanged()
  from = requests.length
  const runningC = C.syncNow()
  await until(() => count(from, 'put') >= 10, 'uploads running (logout)')
  const putsAtLogout = count(from, 'put')
  const startedAt = Date.now()
  await C.logout()
  const took = Date.now() - startedAt
  await runningC
  assert.ok(count(from, 'put') - putsAtLogout <= MAX_IN_FLIGHT, 'only files in flight finished before the logout')
  assert.ok(count(from, 'put') < FILES, 'the logout did not wait for the whole cycle')
  assert.ok(took < 5000, `logout is quick (${took} ms)`)
  assert.equal(C.getState().status, 'signed-out')
  assert.equal(C.getSession(), null)
  const afterLogout = requests.length
  await sleep(300)
  assert.equal(requests.length, afterLogout, 'nothing is sent to the server after the logout')
  assert.equal(requests.slice(from).filter((request) => request.kind === 'logout').length, 1)
  // The last request before the logout call's own is a finished file; nothing follows the logout request.
  assert.equal(requests.at(-1).kind, 'logout', 'the logout request is the last one')

  // 3. Sync switched off in the middle of a download; resume finishes without duplicates.
  const hostB = createHost('b')
  const B = createEngine(hostB, 'Tablet')
  await B.start()
  flags.vaultSync = true
  await B.login('stop@example.com', 'korrektes pferd batterie')
  from = requests.length
  const runningB = B.syncNow()
  await until(() => count(from, 'get') >= 10, 'downloads running')
  const getsAtStop = count(from, 'get')
  flags.vaultSync = false
  B.vaultSyncChanged()
  await runningB
  assert.ok(count(from, 'get') - getsAtStop <= 4, `only downloads in flight finish (${count(from, 'get') - getsAtStop})`)
  assert.ok(hostB.files.size < 2 * FILES, 'the cycle stopped before the end')
  assert.equal(B.getState().status, 'idle', B.getState().error ?? '')
  const settledB = requests.length
  await sleep(300)
  assert.equal(requests.length, settledB, 'no request after the stop completed (download)')
  flags.vaultSync = true
  B.vaultSyncChanged()
  await sleep(50)
  await B.syncNow()
  sameFiles(hostA, hostB)
  assert.equal(new Set(hostB.writes).size, hostB.writes.length, 'no file written twice')
  assert.equal(B.getState().trackedFiles, 2 * FILES)
  const quiet = requests.length
  await B.syncNow()
  await A.syncNow()
  assert.equal(count(quiet, 'put'), 0, 'a converged vault uploads nothing')
  assert.equal(count(quiet, 'get'), 0)
  assert.equal(A.getState().conflicts.length + B.getState().conflicts.length, 0)

  console.log('check-sync-stop: ok')
} finally {
  await vite.close()
  httpServer.close()
  rmSync(dataDirectory, { recursive: true, force: true })
}
process.exit(0)
