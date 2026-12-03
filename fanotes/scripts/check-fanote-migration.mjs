// The .fanote conversion of a synced vault end to end (docs/FANOTE_FORMAT.md 11; review 1 of 2026-12-03): two desktop
// devices with real vaults on disk (electron/sync.cjs), the real sync server module with the migration on
// (fanotes-site/sync-api.mjs, temp data, 127.0.0.1), the conversion IPC of electron/fanote-convert.cjs and the
// renderer's controller (src/lib/fanote/migrationClient.ts) with the sync engine's API and header.
// Covers: claim -> batches -> done converts A, B receives archives and the deletes, no legacy note comes back on
// either device (blocker 1), no duplicate on later starts (blocker 6), a vault that synced before is never converted
// as local (blocker 8), shared roots stay legacy (blocker 3), the claim is released when anything fails after it and
// nothing is claimed when the plan or the space check fails (high), undo keeps the server steps working and converts
// every run back on both devices. Synthetic data only.
import assert from 'node:assert/strict'
import { createServer as createHttpServer } from 'node:http'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const require = createRequire(import.meta.url)
const appRoot = fileURLToPath(new URL('..', import.meta.url))
const { createSyncHost } = require('../electron/sync.cjs')
const convert = require('../electron/fanote-convert.cjs')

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

const temporary = fs.mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), 'fanotes-fanote-migration-'))
process.env.FANOTES_SYNC_DIR = path.join(temporary, 'server')
process.env.FANOTES_FANOTE_MIGRATION = '1'
const PORT = 19_900 + Math.floor(Math.random() * 300)
const ORIGIN = `http://127.0.0.1:${PORT}`
process.env.FANOTES_PUBLIC_ORIGIN = ORIGIN
const originalLog = console.log
console.log = (...args) => { if (typeof args[0] === 'string' && args[0].startsWith('{"time"')) return; originalLog(...args) }
const { handleSyncRequest } = await import('../../fanotes-site/sync-api.mjs')
const httpServer = createHttpServer(async (request, response) => {
  if (await handleSyncRequest(request, response, new URL(request.url, 'http://localhost'))) return
  response.writeHead(404)
  response.end()
})
await new Promise((resolve) => httpServer.listen(PORT, '127.0.0.1', resolve))
const vite = await createServer({ root: appRoot, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
const { SyncApi } = await vite.ssrLoadModule('/src/lib/sync/api.ts')
const { SyncEngine } = await vite.ssrLoadModule('/src/lib/sync/engine.ts')
const { FanoteMigrationController, SYNC_HISTORY_MESSAGE } = await vite.ssrLoadModule('/src/lib/fanote/migrationClient.ts')

const PASSWORD = 'korrektes pferd batterie'
const T0 = Date.parse('2026-03-01T10:00:00.000Z')

const put = (root, relative, content, ageDays = 3) => {
  const target = path.join(root, ...relative.split('/'))
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, content)
  const when = new Date(T0 - ageDays * 86_400_000)
  fs.utimesSync(target, when, when)
}
const has = (root, relative) => fs.existsSync(path.join(root, ...relative.split('/')))
/** Note files of a vault (no internals, no backups). */
const notes = (root, dir = '') => {
  const out = []
  for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const relative = dir ? `${dir}/${entry.name}` : entry.name
    if (entry.name.startsWith('.')) continue
    if (entry.isDirectory()) out.push(...notes(root, relative))
    else out.push(relative)
  }
  return out.sort()
}

/** One desktop: a vault on disk, its sync engine and host, the conversion IPC and the controller. */
const createDevice = (name, { sharedRoots = async () => [], vaultName = name } = {}) => {
  const root = path.join(temporary, `vault-${vaultName}`)
  const userData = path.join(temporary, `userdata-${name}`)
  fs.mkdirSync(root, { recursive: true })
  fs.mkdirSync(userData, { recursive: true })
  const host = createSyncHost({ vaultRoot: async () => root, userDataDirectory: userData, safeStorage: { isEncryptionAvailable: () => false }, trashItem: async (target) => { fs.rmSync(target, { recursive: true, force: true }) } })
  const engine = new SyncEngine(new SyncApi(ORIGIN))
  const settings = { vaultSync: true }
  engine.attach(host, {
    platform: 'linux',
    deviceName: () => name,
    automatic: () => false,
    vaultSync: () => settings.vaultSync,
    setVaultSync: (value) => { settings.vaultSync = value },
    mergeBases: true,
    appVersion: () => '2026.12.1',
  })
  const handlers = new Map()
  const faults = { failBatchOnce: null, freeBytes: null }
  convert.registerFanoteConversionIpc({
    handle: (channel, handler) => handlers.set(channel, handler),
    host: {
      vaultRoot: async () => root,
      isEnabled: () => true,
      chooseDirectory: async () => null,
      appVersion: 'test',
      deviceName: name,
      freeBytes: async (vault) => faults.freeBytes ?? Number((await fs.promises.statfs(vault)).bavail) * Number((await fs.promises.statfs(vault)).bsize),
    },
  })
  const C = convert.CONVERT_CHANNELS
  const call = (channel, ...args) => handlers.get(channel)(null, ...args)
  const ipc = {
    status: () => call(C.status),
    batch: async (options) => {
      if (faults.failBatchOnce && options?.limit === faults.failBatchOnce.limit) {
        faults.failBatchOnce = null
        return { error: { code: 'failed', message: 'Testfehler beim Planen' } }
      }
      return call(C.batch, options)
    },
    stragglers: (options) => call(C.stragglers, options),
    preflight: (options) => call(C.preflight, options),
    removed: (paths) => call(C.removed, paths),
    revert: (id) => call(C.revert, id),
    backups: () => call(C.backups),
    deleteBackup: (id) => call(C.deleteBackup, id),
    exportLegacy: async () => ({ canceled: true }),
  }
  const controller = new FanoteMigrationController()
  controller.attach(ipc, engine, true, { sharedRoots, busyWaitMs: 10, recheckMs: 60_000 })
  return { name, root, host, engine, settings, ipc, controller, faults }
}

const syncOk = async (device, label) => {
  await device.engine.syncNow('manual')
  const state = device.engine.getState()
  assert.equal(state.status, 'idle', `${label}: ${state.error}`)
  assert.deepEqual(state.failed, [], `${label}: nothing failed`)
  return state
}
const serverState = async (device) => (await device.engine.fanoteFormatState()).state

try {
  // ── Two devices, one account, a legacy vault ──
  const A = createDevice('Laptop', { sharedRoots: async () => ['Geteilt'] })
  const B = createDevice('Tablet')
  put(A.root, 'Bio/Zelle.md', '# Zelle\n\nMembran und Kern.\n')
  put(A.root, 'Bio/Zelle.famd', '---\nfanotes: 1\n---\n# Zelle\n\nMembran und Kern.\n')
  put(A.root, 'Mathe.md', '# Mathe\n\nPythagoras\n')
  put(A.root, 'Geteilt/Projekt.md', '# Projekt\n\nmit Ben\n')
  put(A.root, 'Fach/Skript.pdf', Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(4000, 3), Buffer.from('\n%%EOF\n')]))
  await A.engine.start()
  await A.engine.register('fanote-migration@example.com', PASSWORD)
  A.settings.vaultSync = true
  A.engine.vaultSyncChanged()
  await B.engine.start()
  await B.engine.login('fanote-migration@example.com', PASSWORD)
  B.settings.vaultSync = true
  B.engine.vaultSyncChanged()
  await syncOk(A, 'A uploads the legacy vault')
  await syncOk(B, 'B pulls it')
  assert.ok(has(B.root, 'Bio/Zelle.md') && has(B.root, 'Mathe.md'))
  const before = notes(A.root)

  // ── Free space or planning fails before the claim: nothing is claimed, the gate stays open ──
  A.faults.freeBytes = 10
  await A.controller.start()
  assert.equal(A.controller.getState().phase, 'error')
  assert.match(A.controller.getState().message, /Zu wenig freier Speicher/u)
  assert.equal(await serverState(A), 'none', 'no claim without room')
  assert.deepEqual(notes(A.root), before)
  A.faults.freeBytes = null

  // ── A failure after the claim releases it (the gate opens again: leader-leased -> pending) ──
  A.faults.failBatchOnce = { limit: 0 }
  await A.controller.retry()
  assert.equal(A.controller.getState().phase, 'error')
  const released = await A.engine.fanoteFormatState()
  assert.equal(released.state, 'pending', 'released before any note was converted')
  assert.equal(released.leader, null)
  assert.deepEqual(notes(A.root), before)

  // ── The conversion (A leads; B announces the capability without the flag) ──
  await A.controller.retry()
  assert.equal(A.controller.getState().phase, 'finished', A.controller.getState().message)
  assert.equal(await serverState(B), 'converted')
  assert.deepEqual(notes(A.root), ['Bio/Zelle.fanote', 'Fach/Skript.fanote', 'Geteilt/Projekt.md', 'Mathe.fanote'], 'converted, the shared folder stays legacy')
  await syncOk(B, 'B pulls the conversion')
  assert.deepEqual(notes(B.root), notes(A.root), 'B has the archives, and the legacy notes are deleted there too')

  // ── Blocker 1: no legacy note comes back, on A or B, over several cycles and starts ──
  for (let round = 0; round < 2; round += 1) {
    await syncOk(A, `A cycle ${round}`)
    await syncOk(B, `B cycle ${round}`)
  }
  assert.deepEqual(notes(A.root), ['Bio/Zelle.fanote', 'Fach/Skript.fanote', 'Geteilt/Projekt.md', 'Mathe.fanote'], 'nothing re-downloaded on A')
  assert.deepEqual(notes(B.root), notes(A.root))
  const journalItems = () => JSON.parse(fs.readFileSync(path.join(A.root, '.fanotes/fanote-migration.json'), 'utf8')).items.length
  const itemsBefore = journalItems()
  await A.controller.maybeStart()
  await A.controller.retry()
  assert.equal(journalItems(), itemsBefore, 'later starts plan nothing again')
  assert.ok(!notes(A.root).some((file) => file.includes('Konflikt')), 'no duplicate archive')

  // ── A killed run: a legacy file removed without its delete mark is held, then marked from the journal ──
  put(A.root, 'Neu.md', '# Neu\n')
  await syncOk(A, 'A uploads a straggler')
  await syncOk(B, 'B pulls it')
  const killed = convert.createConverter({ appVersion: 'test', deviceName: 'Laptop' })
  await killed.convertStragglers(A.root, { exclude: ['Geteilt'] }) // converted by a run whose renderer died before marking anything
  assert.ok(has(A.root, 'Neu.fanote') && !has(A.root, 'Neu.md'))
  const heldState = await syncOk(A, 'A after the killed run')
  assert.equal(has(A.root, 'Neu.md'), false, 'not downloaded again next to its archive')
  assert.deepEqual(A.engine.heldLegacyPaths(), ['Neu.md'])
  assert.equal(heldState.formatHeld, 1)
  await A.controller.maybeStart()
  await syncOk(A, 'A after the controller marked the leftover')
  await syncOk(B, 'B pulls')
  assert.equal(has(B.root, 'Neu.md'), false)
  assert.equal(has(B.root, 'Neu.fanote'), true)

  // ── Blocker 8: a vault that synced before is never converted as local ──
  {
    const C = createDevice('Altgerät', { vaultName: 'Altgerät' })
    put(C.root, 'Lokal.md', '# Lokal\n')
    await C.engine.start()
    await C.engine.login('fanote-migration@example.com', PASSWORD)
    C.settings.vaultSync = true
    C.engine.vaultSyncChanged()
    await syncOk(C, 'C syncs once')
    C.settings.vaultSync = false
    C.engine.vaultSyncChanged()
    await C.controller.start()
    assert.equal(C.controller.getState().message, SYNC_HISTORY_MESSAGE)
    assert.equal(has(C.root, 'Lokal.md'), true, 'nothing converted without the server')
    assert.equal(has(C.root, 'Lokal.fanote'), false)
    await C.engine.logout()
    await C.controller.start()
    assert.equal(C.controller.getState().message, SYNC_HISTORY_MESSAGE, 'signed out: still not local')
    assert.equal(has(C.root, 'Lokal.fanote'), false)
    C.engine.dispose()
    // A vault that never had an account converts locally.
    const L = createDevice('Lokalgerät')
    put(L.root, 'Für mich.md', '# Für mich\n')
    await L.engine.start()
    await L.controller.start()
    assert.equal(L.controller.getState().phase, 'finished', L.controller.getState().message)
    assert.deepEqual(notes(L.root), ['Für mich.fanote'])
    L.engine.dispose()
  }

  // ── Undo with an account: the flag stays on for the steps, every run converts back, on both devices ──
  const reverted = await A.controller.revert()
  assert.equal(reverted, true, A.controller.getState().message)
  assert.equal(await serverState(A), 'none')
  assert.deepEqual(notes(A.root), ['Bio/Zelle.famd', 'Bio/Zelle.md', 'Fach/Skript.pdf', 'Geteilt/Projekt.md', 'Lokal.md', 'Mathe.md', 'Neu.md'])
  await syncOk(A, 'A after the undo')
  await syncOk(B, 'B pulls the undo')
  assert.deepEqual(notes(B.root), notes(A.root), 'B is back to the legacy notes, without archives')
  await syncOk(A, 'A again')
  assert.deepEqual(notes(A.root), ['Bio/Zelle.famd', 'Bio/Zelle.md', 'Fach/Skript.pdf', 'Geteilt/Projekt.md', 'Lokal.md', 'Mathe.md', 'Neu.md'], 'no archive comes back')

  A.engine.dispose()
  B.engine.dispose()
  console.log('check-fanote-migration: ok')
} finally {
  await vite.close()
  httpServer.close()
  fs.rmSync(temporary, { recursive: true, force: true })
}
