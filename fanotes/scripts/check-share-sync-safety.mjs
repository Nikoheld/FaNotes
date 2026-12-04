// Share sync safety (user shares, desktop): the share manager's host is bound to the vault (a running cycle never
// touches another vault), a moved single-file share source is not a delete for the recipients, and a recipient's
// save that lands after the pull's scan is kept as a conflict copy instead of being overwritten.
// Real server module on a local port, in-memory vaults, synthetic notes. Usage: node scripts/check-share-sync-safety.mjs
import assert from 'node:assert/strict'
import { createServer as createHttpServer } from 'node:http'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const appRoot = fileURLToPath(new URL('..', import.meta.url))
const read = (relative) => readFileSync(join(appRoot, relative), 'utf8')

globalThis.window = Object.assign(Object.create(null), {
  setTimeout: (...args) => setTimeout(...args),
  clearTimeout: (...args) => clearTimeout(...args),
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  fanotes: { platform: 'test' },
  location: { origin: 'http://127.0.0.1' },
})
const nodeFetch = globalThis.fetch
globalThis.fetch = (input, init = {}) => {
  const headers = new Headers(init.headers)
  if (!headers.has('accept-language')) headers.set('Accept-Language', 'de-CH,de;q=0.9')
  return nodeFetch(input, { ...init, headers })
}

// The server logs one JSON line per request; keep the check output readable.
const log = console.log
console.log = (...args) => { if (typeof args[0] === 'string' && args[0].startsWith('{"time"')) return; log(...args) }

const dataDirectory = mkdtempSync(join(tmpdir(), 'fanotes-account-share-'))
process.env.FANOTES_SYNC_DIR = dataDirectory
process.env.FANOTES_MCP_DIR = join(dataDirectory, 'mcp')
process.env.FANOTES_SYNC_REGISTER_PER_HOUR = '1000'
const PORT = 19_100 + Math.floor(Math.random() * 300)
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

const vite = await createServer({ root: appRoot, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
const crypto = await vite.ssrLoadModule('/src/lib/sync/crypto.ts')
const { SyncApi, SyncApiError } = await vite.ssrLoadModule('/src/lib/sync/api.ts')
const { SyncEngine, isSyncablePath } = await vite.ssrLoadModule('/src/lib/sync/engine.ts')
const { UserShareManager } = await vite.ssrLoadModule('/src/lib/sync/userShares.ts')

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const until = async (check, what, ms = 4000) => {
  const end = Date.now() + ms
  for (;;) {
    const value = await check()
    if (value) return value
    if (Date.now() > end) throw new Error(`timed out: ${what}`)
    await sleep(25)
  }
}

/** In-memory vault, state and keychain (with the separate device-key slot) standing in for Electron main. */
const createFakeHost = (id, { protectedSecrets = true } = {}) => {
  const files = new Map()
  let clock = 1_700_000_000_000
  const store = { state: new Map(), secrets: new Map() }
  return {
    files,
    store,
    put(path, content) {
      clock += 1000
      files.set(path, { bytes: typeof content === 'string' ? encoder.encode(content) : content, mtimeMs: clock })
    },
    text(path) { return files.has(path) ? decoder.decode(files.get(path).bytes) : null },
    secretsProtected: protectedSecrets,
    calls: [],
    vaultNow: `vault-${id}`,
    beforeScanReturns: null,
    check(op, expected) {
      this.calls.push({ op, expected })
      if (expected && expected !== this.vaultNow) throw new Error('vault mismatch')
    },
    async vaultId() { return `vault-${id}` },
    async scan(expected) {
      this.check('scan', expected)
      const listing = await this.scanNow()
      if (this.beforeScanReturns) { const hook = this.beforeScanReturns; this.beforeScanReturns = null; hook() }
      return listing
    },
    async scanNow() { return [...files.entries()].map(([path, file]) => ({ path, size: file.bytes.byteLength, mtimeMs: file.mtimeMs })) },
    async read(path, expected) { this.check('read', expected); if (!files.has(path)) throw new Error(`missing ${path}`); return files.get(path).bytes },
    async write(path, bytes, mtimeMs, expected) {
      this.check('write', expected)
      files.set(path, { bytes: new Uint8Array(bytes), mtimeMs: mtimeMs || (clock += 1000) })
      return { path, size: bytes.byteLength, mtimeMs: files.get(path).mtimeMs }
    },
    async remove(path, expected) { this.check('remove', expected); files.delete(path) },
    async readState(vaultId) { return store.state.get(vaultId) ?? null },
    async writeState(vaultId, json) { if (json === null) store.state.delete(vaultId); else store.state.set(vaultId, json) },
    async readSecrets(slot = 'account') { return store.secrets.get(slot) ?? null },
    async writeSecrets(json, slot = 'account') { if (json === null) store.secrets.delete(slot); else store.secrets.set(slot, json) },
  }
}

const devices = []
const createDevice = (name, hostOptions) => {
  const host = createFakeHost(name, hostOptions)
  const settings = { vaultSync: true }
  const engine = new SyncEngine(new SyncApi(ORIGIN))
  engine.attach(host, {
    platform: 'linux',
    deviceName: () => name,
    automatic: () => false,
    vaultSync: () => settings.vaultSync,
    setVaultSync: (value) => { settings.vaultSync = value },
    onApplied: () => undefined,
  })
  const shares = new UserShareManager(engine, new SyncApi(ORIGIN))
  const events = { incoming: [], gone: [], applied: [] }
  shares.attach(host, {
    onIncoming: (share) => events.incoming.push(share),
    onGone: (share, why) => events.gone.push({ share, why }),
    onApplied: (change) => events.applied.push(change),
  })
  const device = { name, host, settings, engine, shares, events }
  devices.push(device)
  return device
}

const serverFiles = (directory) => {
  const out = []
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const full = join(directory, entry.name)
    if (entry.isDirectory()) out.push(...serverFiles(full))
    else out.push(full)
  }
  return out
}

try {
  const anna = createDevice('anna-laptop')
  await anna.engine.start()
  await anna.engine.createAccount({ username: 'Anna_F' })
  const ben = createDevice('ben-laptop')
  await ben.engine.start()
  await ben.engine.createAccount({ username: 'Ben.K', password: 'ein langes passwort 42' })
  anna.shares.start()
  ben.shares.start()
  await until(() => anna.shares.getState().ready && ben.shares.getState().ready, 'both share managers ready')
  await until(() => anna.shares.getState().live && ben.shares.getState().live, 'push channels open')
  const copy = 'Mit mir geteilt/Anna_F/Mathe/Mathe.md'

  anna.host.put('Schule/Mathe.md', 'Version eins.')
  const shareId = await anna.shares.share({ path: 'Schule/Mathe.md', kind: 'note', username: 'ben.k', permission: 'read' })
  await until(() => ben.shares.getState().pending.length === 1, 'pending share')
  await ben.shares.respond(shareId, true)
  await until(() => ben.host.text(copy) === 'Version eins.', 'accepted share appears')
  await sleep(200)

  // Finding 2: every file call of a share cycle names the vault.
  anna.host.calls.length = 0
  await anna.shares.syncShare(shareId)
  assert.ok(anna.host.calls.length > 0)
  assert.ok(anna.host.calls.every((call) => call.expected === 'vault-anna-laptop'), `unbound host calls: ${JSON.stringify(anna.host.calls.filter((call) => !call.expected))}`)
  // A vault switch in the main process: the running cycle must not touch the new vault.
  anna.host.vaultNow = 'vault-other'
  anna.host.put('Schule/Mathe.md', 'Version eins, im neuen Tresor anders.')
  await anna.shares.syncShare(shareId)
  anna.host.vaultNow = 'vault-anna-laptop'
  await sleep(300)
  assert.equal(ben.host.text(copy), 'Version eins.', "another vault's file never reaches the share")
  anna.host.put('Schule/Mathe.md', 'Version eins.')
  await anna.shares.syncShare(shareId)

  // Finding 3: moving the shared single note is not a delete for the recipient.
  anna.host.files.set('Schule/Verschoben.md', anna.host.files.get('Schule/Mathe.md'))
  anna.host.files.delete('Schule/Mathe.md')
  await anna.shares.syncShare(shareId)
  await sleep(500)
  assert.equal(ben.host.text(copy), 'Version eins.', 'the recipient keeps the note when the source moved')
  anna.host.files.set('Schule/Mathe.md', anna.host.files.get('Schule/Verschoben.md'))
  anna.host.files.delete('Schule/Verschoben.md')
  await anna.shares.syncShare(shareId)

  // Finding 4: a save that reaches disk after the pull's scan is not overwritten silently.
  let armed = false
  ben.host.beforeScanReturns = null
  const realScan = ben.host.scan.bind(ben.host)
  ben.host.scan = async (expected) => {
    const listing = await realScan(expected)
    if (armed) { armed = false; ben.host.put(copy, 'Ben hat gerade lokal gespeichert.') }
    return listing
  }
  armed = true
  anna.host.put('Schule/Mathe.md', 'Version zwei vom Besitzer.')
  anna.engine.notifyLocalChange()
  await anna.shares.syncShare(shareId)
  await until(() => ben.host.text(copy) === 'Version zwei vom Besitzer.', 'the owner version arrives')
  const kept = [...ben.host.files.keys()].filter((path) => path.includes('Konflikt'))
  assert.ok(kept.some((path) => ben.host.text(path) === 'Ben hat gerade lokal gespeichert.'), `the local save is kept as a conflict copy (files: ${[...ben.host.files.keys()].join(', ')})`)

  console.log('share sync safety checks passed')
} finally {
  for (const device of devices) {
    try { device.shares.dispose() } catch { /* ignore */ }
    try { device.engine.dispose() } catch { /* ignore */ }
  }
  await vite.close()
  httpServer.closeAllConnections?.()
  httpServer.close()
  rmSync(dataDirectory, { recursive: true, force: true })
  setTimeout(() => process.exit(process.exitCode ?? 0), 50).unref()
}
