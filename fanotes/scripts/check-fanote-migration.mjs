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
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { listenLocal } from './lib/local-http.mjs'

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
/** `strip` / `advertise`: GET /limits without or with `chunkedUpload`, whatever the server module says; null: as it is. */
let limitsMode = null
globalThis.fetch = async (input, init = {}) => {
  const headers = new Headers(init.headers)
  if (!headers.has('accept-language')) headers.set('Accept-Language', 'de-CH,de;q=0.9')
  const response = await nodeFetch(input, { ...init, headers })
  if (limitsMode && (init.method ?? 'GET') === 'GET' && /\/limits$/u.test(String(input)) && response.ok) {
    const body = await response.json()
    if (limitsMode === 'strip') delete body.chunkedUpload
    else body.chunkedUpload = { minBytes: 16 * 1024 * 1024, chunkBytes: 32 * 1024 * 1024, maxChunkBytes: 90 * 1024 * 1024, ...(body.chunkedUpload ?? {}) }
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  return response
}

const temporary = fs.mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), 'fanotes-fanote-migration-'))
process.env.FANOTES_SYNC_DIR = path.join(temporary, 'server')
process.env.FANOTES_FANOTE_MIGRATION = '1'
const { httpServer, origin: ORIGIN } = await listenLocal()
process.env.FANOTES_PUBLIC_ORIGIN = ORIGIN
const originalLog = console.log
console.log = (...args) => { if (typeof args[0] === 'string' && args[0].startsWith('{"time"')) return; originalLog(...args) }
const { handleSyncRequest } = await import('../../fanotes-site/sync-api.mjs')
httpServer.on('request', async (request, response) => {
  if (await handleSyncRequest(request, response, new URL(request.url, 'http://localhost'))) return
  response.writeHead(404)
  response.end()
})
const vite = await createServer({ root: appRoot, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
const { SyncApi } = await vite.ssrLoadModule('/src/lib/sync/api.ts')
const { SyncEngine, CHUNKED_UPLOAD_CLIENT } = await vite.ssrLoadModule('/src/lib/sync/engine.ts')
const { FanoteMigrationController, foldersAwayMessage, SYNC_HISTORY_MESSAGE, REVERTED_MESSAGE } = await vite.ssrLoadModule('/src/lib/fanote/migrationClient.ts')
const { translateTemplatedText: translate } = await vite.ssrLoadModule('/src/lib/uiTemplates.ts')
const core = await vite.ssrLoadModule('/src/lib/fanote/index.ts')
const MiB = 1024 * 1024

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
  /** The notes open in the window, and what each call of the conversion was told of them. */
  const open = { now: [], told: [] }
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
      open.told.push(['batch', options?.open])
      if (faults.failBatchOnce && options?.limit === faults.failBatchOnce.limit) {
        faults.failBatchOnce = null
        return { error: { code: 'failed', message: 'Testfehler beim Planen' } }
      }
      return call(C.batch, options)
    },
    stragglers: (options) => { open.told.push(['stragglers', options?.open]); return call(C.stragglers, options) },
    preflight: (options) => call(C.preflight, options),
    removed: (paths) => call(C.removed, paths),
    revert: (id, options) => call(C.revert, id, options),
    archives: () => call(C.archives),
    setNewNotePolicy: (policy) => call(C.policy, policy),
    backups: () => call(C.backups),
    deleteBackup: (id) => call(C.deleteBackup, id),
    exportLegacy: async () => ({ canceled: true }),
  }
  const attachOptions = { sharedRoots, openNotes: () => open.now, busyWaitMs: 10, recheckMs: 60_000 }
  const controller = new FanoteMigrationController()
  controller.attach(ipc, engine, true, attachOptions)
  return { name, root, host, engine, settings, ipc, controller, faults, attachOptions, open }
}

const syncOk = async (device, label) => {
  await device.engine.syncNow('manual')
  const state = device.engine.getState()
  assert.equal(state.status, 'idle', `${label}: ${state.error}`)
  assert.deepEqual(state.failed, [], `${label}: nothing failed`)
  return state
}
const serverState = async (device) => (await device.engine.fanoteFormatState()).state
/** Folders a check made read-only; writable again before the temp dir is removed. */
const lockedDirs = []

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

  // ── Review 2, B-new: an archive may not be bigger than what this device can upload ──
  // Without a chunkedUpload advertisement, or without the chunked client (#1702), that is one request; with both, the
  // server's per-file limit. Both cases are checked against the server module of this tree.
  const serverLimits = await (await nodeFetch(`${ORIGIN}/api/v1/sync/limits`)).json()
  const oneRequest = typeof serverLimits.maxSingleRequestBytes === 'number' ? serverLimits.maxSingleRequestBytes : 90 * MiB
  const archiveLimit = async (mode) => {
    limitsMode = mode
    A.engine.uploadLimitsCache = null
    try { return await A.engine.uploadLimitBytes() } finally { limitsMode = null; A.engine.uploadLimitsCache = null }
  }
  const withoutChunks = await archiveLimit('strip')
  const serverFileLimit = Math.min(1024 * MiB, A.engine.getState().info?.usage?.maxFileBytes ?? 100 * MiB + 28)
  assert.ok(serverFileLimit > oneRequest, `the server takes files above one request (${serverFileLimit} > ${oneRequest})`)
  assert.equal(withoutChunks, Math.min(serverFileLimit, oneRequest) - 28, 'no chunked upload advertised: min(server limit, one request) less the encryption overhead')
  assert.equal(await archiveLimit('advertise'), (CHUNKED_UPLOAD_CLIENT ? serverFileLimit : Math.min(serverFileLimit, oneRequest)) - 28,
    CHUNKED_UPLOAD_CLIENT ? 'advertised and this client chunks: the server limit' : 'advertised, but this client sends one request: still one request')

  // ── Review 2, H1: with the flag on, new notes stay legacy files until the account is converted ──
  await A.controller.updateNotePolicy(true)
  assert.equal(convert.newNoteAsArchive(A.root, ''), false, 'account not converted: a new note is a legacy file')
  assert.equal(convert.newNoteAsArchive(path.join(temporary, 'nirgends'), ''), false, 'a vault the controller never told: legacy')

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

  // "Umwandeln" in Konto & Sync asks for exactly this pass; it used to open a page only (FN-33).
  assert.match(fs.readFileSync(new URL('../src/components/SettingsModal.tsx', import.meta.url), 'utf8'), /onOpenFormat=\{\(\) => \{ if \([^)]*fanoteFormatForced\) void fanoteMigration\.retry\(\)/u)

  // ── The conversion (A leads; B announces the capability without the flag) ──
  // Every call says what is open at that moment: a copy of handwriting that is open is not taken away (check-fanote-resume.mjs).
  A.open.now = ['Mathe.md']
  A.open.told.length = 0
  await A.controller.retry()
  assert.equal(A.controller.getState().phase, 'finished', A.controller.getState().message)
  assert.ok(A.open.told.length >= 2 && A.open.told.every(([, paths]) => paths?.join() === 'Mathe.md'), JSON.stringify(A.open.told))
  const app = fs.readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
  assert.match(app, /openNotes: \(\) => \[\.\.\.tabsRef\.current\.map\(\(tab\) => tab\.path\), \.\.\.\[activePathRef\.current, splitPathRef\.current\]/u, 'the app names its tabs, windows and both columns')
  assert.equal(await serverState(B), 'converted')
  assert.deepEqual(notes(A.root), ['Bio/Zelle.fanote', 'Fach/Skript.fanote', 'Geteilt/Projekt.md', 'Mathe.fanote'], 'converted, the shared folder stays legacy')
  await syncOk(B, 'B pulls the conversion')
  assert.deepEqual(notes(B.root), notes(A.root), 'B has the archives, and the legacy notes are deleted there too')
  // Converted: new notes are archives, except in a shared root and in "Mit mir geteilt/" (review 2, H1).
  assert.equal(convert.newNoteAsArchive(A.root, ''), true)
  assert.equal(convert.newNoteAsArchive(A.root, 'Bio'), true)
  assert.equal(convert.newNoteAsArchive(A.root, 'Geteilt'), false, 'a shared folder stays legacy')
  assert.equal(convert.newNoteAsArchive(A.root, 'Geteilt/Unterordner'), false)
  assert.equal(convert.newNoteAsArchive(A.root, 'Mit mir geteilt/Ben'), false)
  await B.controller.updateNotePolicy(true)
  assert.equal(convert.newNoteAsArchive(B.root, ''), true, 'B: the account is converted')

  // New notes never fall back to legacy files because the server could not be asked (offline, signed out, the first
  // seconds of a session): an unknown answer keeps the policy, and without any policy the vault's finished journal decides.
  assert.deepEqual(await A.ipc.setNewNotePolicy({ archives: false, excluded: [], unknown: true }), { ok: true, kept: true })
  assert.equal(convert.newNoteAsArchive(A.root, ''), true, 'an unknown answer keeps the last known policy')
  {
    const fresh = path.join(temporary, 'journal-only')
    fs.mkdirSync(path.join(fresh, '.fanotes'), { recursive: true })
    assert.equal(await convert.newNoteAsArchiveFor(fresh, ''), false, 'no policy and no journal: legacy')
    fs.copyFileSync(path.join(A.root, '.fanotes/fanote-migration.json'), path.join(fresh, '.fanotes/fanote-migration.json'))
    assert.equal(await convert.newNoteAsArchiveFor(fresh, ''), true, 'no policy yet, but a finished conversion here: archives')
    assert.equal(await convert.newNoteAsArchiveFor(fresh, 'Mit mir geteilt/Ben'), false, 'never in the shared inbox')
  }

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

  let leftoverLegacy = []
  // ── Leftovers: a legacy note arrives after the conversion (a device that still wrote the old format) ──
  // The owner's report: "old file types are converted again and again". The legacy file is converted in place right
  // after the sync that brought it (no app restart needed), with one notice that names the device, a second pass has
  // nothing to say, the legacy file's deletion reaches the other device, and no content is lost.
  {
    const notices = []
    A.attachOptions.onStragglers = (info) => notices.push({ at: 'A', ...info })
    B.attachOptions.onStragglers = (info) => notices.push({ at: 'B', ...info })
    await A.controller.maybeStart()
    await B.controller.maybeStart()
    assert.equal(A.controller.getState().phase, 'finished')
    assert.equal(B.controller.getState().phase, 'finished')
    notices.length = 0
    // B writes the old format (an Android note created before the fix, a device with the format off).
    put(B.root, 'Alt/Vom Tablet.md', '# Vom Tablet\n\nneu auf B\n', 0)
    await syncOk(B, 'B uploads a legacy note')
    // Delivered as the sync engine does: the files it wrote and the devices they came from.
    const appliedOnA = []
    A.engine.options.onApplied = (change) => { appliedOnA.push(change); A.controller.noteApplied(change) }
    A.attachOptions.stragglerDelayMs = 20
    await syncOk(A, 'A pulls the legacy note')
    assert.ok(appliedOnA.some((change) => change.written.includes('Alt/Vom Tablet.md')), 'the legacy file arrived on A')
    assert.deepEqual(appliedOnA.flatMap((change) => change.from ?? []), ['Tablet'], 'the sync names the device the file came from')
    const until = async (check, label) => { for (let i = 0; i < 200 && !check(); i += 1) await new Promise((resolve) => { setTimeout(resolve, 25) }); assert.ok(check(), label) }
    await until(() => has(A.root, 'Alt/Vom Tablet.fanote') && !has(A.root, 'Alt/Vom Tablet.md'), 'A converted it in place, without a restart')
    await until(() => notices.length === 1, 'one notice')
    assert.deepEqual(notices[0], { at: 'A', converted: 1, from: ['Tablet'] }, 'the notice says where it came from')
    assert.ok(!notes(A.root).some((file) => file.endsWith('.md') && file.startsWith('Alt/')), 'only .fanote remains on A')
    const text = (await core.openFanote(fs.readFileSync(path.join(A.root, 'Alt/Vom Tablet.fanote')))).readText?.('note.md')
    assert.match(String(await text), /neu auf B/u, "B's content is intact in the archive")
    // A second pass finds nothing: no repeated notice.
    assert.equal(await A.controller.stragglerPass(), 0)
    assert.equal(notices.length, 1, 'no second notice')
    await syncOk(A, 'A uploads the archive and the delete')
    await syncOk(B, 'B pulls them')
    assert.equal(has(B.root, 'Alt/Vom Tablet.md'), false, 'the legacy file is deleted on B too')
    assert.equal(has(B.root, 'Alt/Vom Tablet.fanote'), true)
    await syncOk(A, 'A again')
    assert.equal(has(A.root, 'Alt/Vom Tablet.md'), false, 'nothing comes back on A')
    assert.equal(notices.length, 1, 'syncing again announces nothing')
    // The old copy comes back (a device re-uploads the legacy file unchanged): removed silently, a backup exists.
    const before = fs.readFileSync(path.join(A.root, 'Alt/Vom Tablet.fanote'))
    put(A.root, 'Alt/Vom Tablet.md', '# Vom Tablet\n\nneu auf B\n', 0)
    assert.equal(await A.controller.stragglerPass(), 0, 'a copy of an archived note is not "new"')
    assert.equal(has(A.root, 'Alt/Vom Tablet.md'), false)
    assert.deepEqual(fs.readFileSync(path.join(A.root, 'Alt/Vom Tablet.fanote')), before, 'the archive is untouched')
    assert.equal(notices.length, 1, 'a returning duplicate is no notice')
    await syncOk(A, 'A deletes the duplicate on the server')
    await syncOk(B, 'B pulls')
    assert.equal(has(B.root, 'Alt/Vom Tablet.md'), false)
    // A legacy note B edited after A converted it: its edit must not resurrect the old name; it is merged as a conflict archive.
    put(A.root, 'Alt/Rechnen.md', '# Rechnen\n\nA\n', 0)
    await syncOk(A, 'A uploads Rechnen.md')
    await syncOk(B, 'B pulls Rechnen.md')
    await A.controller.stragglerPass()
    await syncOk(A, 'A uploads the archive')
    put(B.root, 'Alt/Rechnen.md', '# Rechnen\n\nA und Änderung von B\n', 0)
    await syncOk(B, 'B pulls the conversion while it has a local edit')
    assert.ok(has(B.root, 'Alt/Rechnen.md') && has(B.root, 'Alt/Rechnen.fanote'), 'B keeps its edit next to the archive for now')
    await syncOk(A, 'A after B')
    assert.equal(has(A.root, 'Alt/Rechnen.md'), false, "B's edit did not bring the old file back to A")
    B.attachOptions.stragglerDelayMs = 20
    assert.ok(await B.controller.stragglerPass() >= 1, "B merges its edit into a conflict archive")
    assert.equal(has(B.root, 'Alt/Rechnen.md'), false)
    const konflikt = notes(B.root).filter((file) => /^Alt\/Rechnen \(Konflikt .*\)\.fanote$/u.test(file))
    assert.equal(konflikt.length, 1, "B's edit survives as a conflict archive")
    await syncOk(B, 'B uploads the conflict archive')
    await syncOk(A, 'A pulls it')
    assert.equal(has(A.root, 'Alt/Rechnen.md'), false, 'only .fanote on A')
    leftoverLegacy = ['Alt/Rechnen.md', 'Alt/Vom Tablet.md', konflikt[0].replace(/\.fanote$/u, '.md')]
    A.engine.options.onApplied = undefined
    A.attachOptions.stragglerDelayMs = undefined
    B.attachOptions.stragglerDelayMs = undefined
  }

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
    assert.equal(convert.newNoteAsArchive(L.root, ''), true, 'a vault without an account: new notes are archives')
    L.engine.dispose()
  }

  // ── Archives this device's journal does not know: B converts its own note (a straggler run), and a new archive note ──
  put(B.root, 'Tablet.md', '# Tablet\n\nvon B\n')
  await syncOk(B, 'B uploads its note')
  await B.controller.retry()
  assert.equal(has(B.root, 'Tablet.fanote'), true, 'B converted its own note')
  const nativ = await core.writeFanote({ kind: 'markdown', title: 'Nativ', created: '2026-12-01T08:00:00.000Z', modified: '2026-12-01T08:00:00.000Z', generator: { app: 'FaNotes', version: '2026.12.1', platform: 'linux' }, entries: { 'note.md': new TextEncoder().encode('# Nativ\n\nals Archiv angelegt\n') } })
  put(B.root, 'Nativ.fanote', nativ.bytes)
  await syncOk(B, 'B uploads them')
  await syncOk(A, 'A pulls them')
  assert.equal(has(A.root, 'Tablet.fanote') && has(A.root, 'Nativ.fanote'), true)
  // An archive that cannot be converted back on A (its folder is read-only there): the undo stops before `done`.
  const sperre = await core.writeFanote({ kind: 'markdown', title: 'Sperre', created: '2026-12-01T08:00:00.000Z', modified: '2026-12-01T08:00:00.000Z', generator: { app: 'FaNotes', version: '2026.12.1', platform: 'linux' }, entries: { 'note.md': new TextEncoder().encode('# Sperre\n') } })
  put(A.root, 'Fest/Sperre.fanote', sperre.bytes)
  await syncOk(A, 'A uploads it')
  await syncOk(B, 'B pulls it')
  const lockable = process.getuid?.() !== 0
  if (lockable) { fs.chmodSync(path.join(A.root, 'Fest'), 0o555); lockedDirs.push(path.join(A.root, 'Fest')) }
  const legacyAfterUndo = [...leftoverLegacy, 'Bio/Zelle.famd', 'Bio/Zelle.md', 'Fach/Skript.pdf', 'Fest/Sperre.md', 'Geteilt/Projekt.md', 'Lokal.md', 'Mathe.md', 'Nativ.md', 'Neu.md', 'Tablet.md'].sort()

  // ── Undo with an account: the flag stays on for the steps, every archive converts back, on both devices (review 2, H2) ──
  if (lockable) {
    assert.equal(await A.controller.revert(), false, 'not finished while an archive is left')
    assert.match(A.controller.getState().message, /Fest\/Sperre\.fanote/u)
    assert.equal(await serverState(A), 'reverting', 'no `done` while an archive remains (old clients stay gated)')
    fs.chmodSync(path.join(A.root, 'Fest'), 0o755)
  }
  const reverted = await A.controller.revert()
  assert.equal(reverted, true, A.controller.getState().message)
  assert.equal(await serverState(A), 'none')
  assert.deepEqual(notes(A.root), legacyAfterUndo, "also B's run and the new archive note are back in the legacy form")
  await syncOk(A, 'A after the undo')
  await syncOk(B, 'B pulls the undo')
  assert.deepEqual(notes(B.root), notes(A.root), 'B is back to the legacy notes, without archives')
  assert.equal(fs.readFileSync(path.join(B.root, 'Nativ.md'), 'utf8'), '# Nativ\n\nals Archiv angelegt\n')
  await syncOk(A, 'A again')
  assert.deepEqual(notes(A.root), legacyAfterUndo, 'no archive comes back')
  // B has the flag on: it does not convert again by itself after the undo (review 2, H2), and new notes are legacy.
  await B.controller.maybeStart()
  assert.equal(B.controller.getState().message, REVERTED_MESSAGE)
  assert.equal(await serverState(B), 'none')
  assert.ok(!notes(B.root).some((file) => file.endsWith('.fanote')), 'nothing converted on B')
  await A.controller.updateNotePolicy(true)
  await B.controller.updateNotePolicy(true)
  assert.equal(convert.newNoteAsArchive(A.root, ''), false)
  assert.equal(convert.newNoteAsArchive(B.root, ''), false)

  // ── Review 2 (final), H3: a normal app start does not convert an undone account again ──
  // The app attaches with its default settings first and again once the saved ones are loaded (flag on). Neither is
  // the user turning the format on, with the default off or (later) on.
  for (const defaultOn of [false, true]) {
    const started = new FanoteMigrationController()
    started.attach(B.ipc, B.engine, defaultOn, B.attachOptions)
    started.attach(B.ipc, B.engine, true, B.attachOptions)
    await started.maybeStart()
    assert.equal(started.getState().message, REVERTED_MESSAGE, `app start (default ${defaultOn ? 'on' : 'off'}): no conversion after the undo`)
    assert.equal(await serverState(B), 'none')
    assert.ok(!notes(B.root).some((file) => file.endsWith('.fanote')), 'nothing converted on B')
  }
  // The Settings switch (a user event) does convert again.
  const toggled = new FanoteMigrationController()
  toggled.attach(B.ipc, B.engine, false, B.attachOptions)
  toggled.userTurnedOn()
  toggled.attach(B.ipc, B.engine, true, B.attachOptions)
  await toggled.maybeStart()
  assert.equal(await serverState(B), 'converted', toggled.getState().message)
  assert.ok(has(B.root, 'Mathe.fanote'), 'the user turned it on: converted again')

  // ── An undo with folders that are not there: all are named, and after the second try the notes left out are counted ──
  const answers = [
    { restored: 1, rewritten: 0, gone: [], goneFolders: 0, failed: [{ path: 'S/T/Y.md', error: 'x', folder: 'S/T' }, { path: 'S/X.md', error: 'x', folder: 'S' }, { path: 'R/Z.md', error: 'x', folder: 'R' }], total: 4 },
    { restored: 0, rewritten: 0, gone: ['S/T/Y.md', 'S/X.md'], goneFolders: 2, failed: [{ path: 'R/Z.md', error: 'x' }], total: 3 },
    { restored: 0, rewritten: 0, gone: ['R/Z.md'], goneFolders: 1, failed: [], total: 1 },
  ]
  const alone = new FanoteMigrationController()
  alone.attach({ status: async () => ({ backups: [] }), revert: async () => answers.shift() }, null, false, {})
  assert.equal(await alone.revert(), false)
  assert.match(alone.getState().message, /^Die Ordner „S“ und „R“ sind gerade nicht da\./u)
  assert.equal(await alone.revert(), false)
  assert.equal(await alone.revert(), true)
  assert.deepEqual([alone.getState().leftOut, alone.getState().phase], [3, 'idle'], 'left out in the second and the third try')
  assert.match(foldersAwayMessage(['S', 'S']), /^Der Ordner „S“ ist gerade nicht da\./u)
  assert.match(foldersAwayMessage(['A', 'B', 'C']), /^Die Ordner „A“, „B“ und „C“ sind/u)
  assert.match(foldersAwayMessage(['A', 'B', 'C', 'D']), /^Die Ordner „A“, „B“, „C“ und 1 weiterer sind/u)
  assert.match(foldersAwayMessage(['A', 'B', 'C', 'D', 'E']), /^Die Ordner „A“, „B“, „C“ und 2 weitere sind/u)
  for (const [names, english] of [[['A', 'B'], '“A” and “B” are'], [['A', 'B', 'C'], '“A”, “B” and “C” are'], [['A', 'B', 'C', 'D'], '“A”, “B”, “C” and 1 more are'], [['A', 'B', 'C', 'D', 'E'], '“A”, “B”, “C” and 2 more are']]) {
    assert.ok(translate(foldersAwayMessage(names)).startsWith(`The folders ${english} not there right now.`), translate(foldersAwayMessage(names)))
  }

  A.engine.dispose()
  B.engine.dispose()
  console.log('check-fanote-migration: ok')
} finally {
  for (const dir of lockedDirs) try { fs.chmodSync(dir, 0o755) } catch { /* gone */ }
  await vite.close()
  httpServer.close()
  fs.rmSync(temporary, { recursive: true, force: true })
}
