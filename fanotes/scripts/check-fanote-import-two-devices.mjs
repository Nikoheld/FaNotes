// The importer for old-format notes with sync (docs/FANOTE_FORMAT.md 11.6): real vaults on disk (electron/sync.cjs), the
// real sync server module (temp data, 127.0.0.1), the importer's IPC and its renderer side (src/lib/fanote/importClient.ts),
// and the conversion controller that calls it. Two devices with the same loose notes, in every order of import and
// sync, end with one archive per note and no conflict copy when nobody edited anything; an edit made offline survives;
// an account that is not ready, or whose state is unknown, is left untouched; shares stay; a killed run is finished.
// Synthetic data only. Run: node scripts/check-fanote-import-two-devices.mjs
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import { createServer as createHttpServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const require = createRequire(import.meta.url)
const { Readable } = require('node:stream')
const appRoot = fileURLToPath(new URL('..', import.meta.url))
const { createSyncHost, knownSyncPaths, vaultHasSyncHistory } = require('../electron/sync.cjs')
const { storedStateShowsSync } = require('../electron/syncHistory.mjs')
const convert = require('../electron/fanote-convert.cjs')
const { createImporter, importCandidateFolders, registerFanoteImportIpc, scanImportCandidates, IMPORT_CHANNELS } = require('../electron/fanote-import.cjs')
const { createVaultWatcher, isIgnoredImportWatchPath } = require('../electron/vault-watch.cjs')
const famd = require('../electron/famd.cjs')
const store = require('../electron/fanote-store.cjs')

globalThis.window = Object.assign(Object.create(null), {
  setTimeout: (...args) => setTimeout(...args),
  clearTimeout: (...args) => clearTimeout(...args),
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  fanotes: { platform: 'test' },
  location: { origin: 'http://127.0.0.1' },
})
const temporary = fs.mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), 'fanotes-import-two-'))
process.env.FANOTES_SYNC_DIR = path.join(temporary, 'server')
process.env.FANOTES_FANOTE_MIGRATION = '1'
const originalLog = console.log
console.log = (...args) => { if (typeof args[0] === 'string' && args[0].startsWith('{"time"')) return; originalLog(...args) }
let handleSyncRequest = null
const httpServer = createHttpServer(async (request, response) => {
  if (await handleSyncRequest(request, response, new URL(request.url, 'http://localhost'))) return
  response.writeHead(404)
  response.end()
})
await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve))
const ORIGIN = `http://127.0.0.1:${httpServer.address().port}`
process.env.FANOTES_PUBLIC_ORIGIN = ORIGIN
;({ handleSyncRequest } = await import('../../fanotes-site/sync-api.mjs'))
const nodeFetch = globalThis.fetch
globalThis.fetch = (input, init = {}) => {
  const headers = new Headers(init.headers)
  if (!headers.has('accept-language')) headers.set('Accept-Language', 'de-CH,de;q=0.9')
  return nodeFetch(input, { ...init, headers })
}
const vite = await createServer({ root: appRoot, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
const { SyncApi } = await vite.ssrLoadModule('/src/lib/sync/api.ts')
const { SyncEngine } = await vite.ssrLoadModule('/src/lib/sync/engine.ts')
const { FanoteMigrationController } = await vite.ssrLoadModule('/src/lib/fanote/migrationClient.ts')
const { OldNotesImporter, oldNotesMayBeImported } = await vite.ssrLoadModule('/src/lib/fanote/importClient.ts')
const { parseConflictCopyPath } = await vite.ssrLoadModule('/src/lib/sync/conflicts.ts')
const core = await vite.ssrLoadModule('/src/lib/fanote/index.ts')

const PASSWORD = 'korrektes pferd batterie'
const T0 = Date.parse('2026-03-01T10:00:00.000Z')
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
const put = (root, relative, content, ageDays = 3) => {
  const target = path.join(root, ...relative.split('/'))
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, content)
  const when = new Date(T0 - ageDays * 86_400_000)
  fs.utimesSync(target, when, when)
}
const has = (root, relative) => fs.existsSync(path.join(root, ...relative.split('/')))
const walk = (root, dir = '') => fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((entry) => {
  const relative = dir ? `${dir}/${entry.name}` : entry.name
  return entry.isDirectory() ? walk(root, relative) : [relative]
})
const notes = (root) => walk(root).filter((file) => !file.split('/').some((part) => part.startsWith('.'))).sort()
const bytesOf = (root) => Object.fromEntries(notes(root).map((file) => [file, sha(fs.readFileSync(path.join(root, file)))]))
const openArchive = (root, file) => core.openFanote(fs.readFileSync(path.join(root, file)))

const createDevice = (name, { sharedRoots = async () => [], flag = true, vaultSync = true } = {}) => {
  /** The vault main has open; `openVault` changes it as the app does. */
  let open = null
  const root = path.join(temporary, `vault-${name}`)
  const userData = path.join(temporary, `userdata-${name}`)
  open = root
  fs.mkdirSync(root, { recursive: true })
  fs.mkdirSync(userData, { recursive: true })
  const host = createSyncHost({ vaultRoot: async () => open, userDataDirectory: userData, safeStorage: { isEncryptionAvailable: () => false }, trashItem: async (target) => { fs.rmSync(target, { recursive: true, force: true }) } })
  const engine = new SyncEngine(new SyncApi(ORIGIN))
  const settings = { vaultSync }
  engine.attach(host, { platform: 'linux', deviceName: () => name, automatic: () => false, vaultSync: () => settings.vaultSync, setVaultSync: (value) => { settings.vaultSync = value }, mergeBases: true, appVersion: () => '2026.12.1' })
  const handlers = new Map()
  const handle = (channel, handler) => handlers.set(channel, handler)
  const call = (channel, ...args) => handlers.get(channel)(null, ...args)
  const converter = convert.registerFanoteConversionIpc({ handle, host: {
    vaultRoot: async () => open, isCurrentVault: (vault) => vault === open, isEnabled: () => flag, chooseDirectory: async () => null, appVersion: 'test', deviceName: name, settleMs: 0,
    // As in main.cjs: what the sync's own state on disk says, whatever the renderer believes.
    knownSyncPaths: (vault) => knownSyncPaths(userData, vault),
    vaultHasSyncHistory: (vault) => vaultHasSyncHistory(userData, vault),
  } })
  registerFanoteImportIpc({ handle, host: converter.host })
  const C = convert.CONVERT_CHANNELS
  const convertIpc = {
    status: () => call(C.status), batch: (options) => call(C.batch, options), stragglers: (options) => call(C.stragglers, options), preflight: (options) => call(C.preflight, options),
    removed: (paths) => call(C.removed, paths), revert: (id, options) => call(C.revert, id, options), archives: () => call(C.archives), setNewNotePolicy: (policy) => call(C.policy, policy),
    backups: () => call(C.backups), deleteBackup: (id) => call(C.deleteBackup, id), exportLegacy: async () => ({ canceled: true }),
  }
  const runs = []
  const ipc = {
    pending: (options) => call(IMPORT_CHANNELS.pending, options),
    run: async (options) => { const answer = await call(IMPORT_CHANNELS.run, options); runs.push(answer); return answer },
    removed: (paths, vault) => call(IMPORT_CHANNELS.removed, paths, vault),
  }
  const notices = []
  const importer = new OldNotesImporter()
  importer.attach(ipc, engine, { sharedRoots, onImported: (result) => notices.push(result), busyAgainMs: 60_000 })
  const controller = new FanoteMigrationController()
  controller.attach(convertIpc, engine, flag, { sharedRoots, importer, busyWaitMs: 10, recheckMs: 60_000, stragglerDelayMs: 20 })
  return { name, root, openVault: (vault) => { open = vault }, engine, settings, ipc, importer, controller, notices, runs }
}
const syncOk = async (device, label) => {
  await device.engine.syncNow('manual')
  const state = device.engine.getState()
  assert.equal(state.status, 'idle', `${label}: ${state.error}`)
  assert.deepEqual(state.failed, [], `${label}: nothing failed`)
}
let accounts = 0
/** Two signed-in devices of one account; `converted`: its conversion (of an empty vault) finished, nothing is gated. */
const pair = async (label, { converted = true, options = {} } = {}) => {
  const A = createDevice(`${label}-Laptop`, options)
  const B = createDevice(`${label}-Tablet`, options)
  const email = `import-${accounts += 1}@example.com`
  await A.engine.start()
  await A.engine.register(email, PASSWORD)
  A.engine.vaultSyncChanged()
  await B.engine.start()
  await B.engine.login(email, PASSWORD)
  B.engine.vaultSyncChanged()
  await syncOk(A, `${label}: A starts`)
  await syncOk(B, `${label}: B starts`)
  if (converted) {
    await A.controller.start()
    assert.equal((await B.engine.fanoteFormatState()).state, 'converted', A.controller.getState().message)
    await syncOk(B, `${label}: B sees it`)
  }
  return { A, B }
}
const PDF = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(4000, 3), Buffer.from('\n%%EOF\n')])
const sidePageFamd = (id) => {
  const at = new Date(T0).toISOString()
  return famd.serializeFamd('', { updatedAt: at, ink: { id: `${id}-ink`, updatedAt: at, strokes: [{ id: `${id}-stroke`, tool: 'pen', points: [{ x: 0.1, y: 0.2 }, { x: 0.3, y: 0.4 }] }] } }, 'v2')
}
const LOOSE = {
  'Bio/Zelle.md': '# Zelle\n\nMembran und Kern.\n', 'Bio/Zelle.famd': '---\nfanotes: 1\n---\n# Zelle\n\nMembran und Kern.\n',
  'Mathe.md': '# Mathe\n\nPythagoras\n', 'Mathe.pdf': PDF, 'Fach/Skript.pdf': PDF, 'Roman.story/story.json': '{"title":"Roman"}', 'Roman.story/scenes/1.md': 'Es war einmal\n', 'Hausaufgaben.md': '- [ ] Blatt 3\n',
}
const ARCHIVES = ['Bio/Zelle.fanote', 'Fach/Skript.fanote', 'Hausaufgaben.fanote', 'Mathe (PDF).fanote', 'Mathe.fanote', 'Roman.fanote']
const loose = (device, files = LOOSE) => { for (const [file, content] of Object.entries(files)) put(device.root, file, content) }
const settle = async (A, B, label) => { for (let round = 0; round < 3; round += 1) { await syncOk(A, `${label}: A ${round}`); await syncOk(B, `${label}: B ${round}`) } }
const runImport = async (device, label) => { const outcome = await device.importer.run(); assert.equal(outcome.waiting, null, label); assert.deepEqual(outcome.left, [], label); return outcome }
/** Every byte of the old files is in an archive or a backup of one of the devices. */
const assertAllKept = async (devices, contents, label) => {
  const held = new Set()
  for (const { root } of devices) for (const file of walk(root)) {
    held.add(sha(fs.readFileSync(path.join(root, file))))
    if (file.endsWith('.fanote')) for (const bytes of (await (await openArchive(root, file)).readAll()).values()) held.add(sha(bytes))
  }
  for (const content of contents) assert.ok(held.has(sha(content)), `${label}: a version is lost: ${String(content).slice(0, 40)}`)
}
const assertSame = async (A, B, names, label) => {
  assert.deepEqual(notes(A.root), names, `${label}: one archive per note on A`)
  assert.deepEqual(bytesOf(B.root), bytesOf(A.root), `${label}: the same on B`)
  await assertAllKept([A, B], Object.values(LOOSE), label)
  // Nothing left to do or to say on either device, and nothing new comes of asking.
  for (const device of [A, B]) {
    const notices = device.notices.length
    assert.equal((await device.importer.run()).imported, 0, label)
    assert.equal(device.notices.length, notices, label)
  }
  await settle(A, B, label)
  assert.deepEqual([notes(A.root), notes(B.root)], [names, names], `${label}: it stays so`)
}

const results = []
const test = async (name, body) => {
  const started = Date.now()
  try { await body(); results.push(['PASS', `${name} (${Date.now() - started} ms)`]) } catch (error) { results.push(['FAIL', name, error]) }
}
const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms) })
const until = async (predicate, label) => {
  for (let wait = 0; wait < 250 && !predicate(); wait += 1) await pause(20); assert.ok(predicate(), label)
}
const watchImports = (root, onChange, options = {}) => createVaultWatcher({
  getRoots: () => [root], scan: () => scanImportCandidates(root),
  scanFolders: async (folders) => importCandidateFolders(await scanImportCandidates(root, null, folders), folders),
  isIgnoredPath: isIgnoredImportWatchPath, fileChangesOnly: true, onChange, debounceMs: 5, intervalMs: 20, healthyIntervalMs: 20, ...options,
})
const retryResult = (left = []) => ({ imported: 0, conflicts: 0, duplicates: 0, renamed: [], reread: [], left, more: false, removedPaths: [], backup: null })
const mockRetry = (run, pending = null) => {
  const state = { account: 'A', now: 1000, runs: 0, pendingCalls: 0, notes: 1, stamp: 'same', unfinished: false, history: false, shared: [] }
  const engine = {
    getState: () => ({ status: 'idle', vaultId: 'v', account: { accountId: state.account }, vaultSync: false, failed: [] }),
    getSession: () => ({ accountId: state.account }), vaultHasSyncHistory: async () => state.history, heldLegacyPaths: () => [],
    whileQuiet: (body) => body(), markDeleted: () => undefined, syncNow: async () => undefined,
    fanoteFormatState: async () => ({ state: 'converted' }), uploadLimitBytes: async () => 0,
  }
  const host = {
    pending: async () => { state.pendingCalls += 1; return pending ? pending(state) : { notes: state.notes, stamp: state.stamp, unfinished: state.unfinished } },
    run: async () => { state.runs += 1; return run(state) }, removed: async () => ({ paths: [] }),
  }
  const importer = new OldNotesImporter()
  importer.attach(host, engine, { sharedRoots: async () => state.shared, busyAgainMs: 60_000, retryCooldownMs: 600_000, now: () => state.now })
  return { state, importer, host, engine }
}

await test('A imports and syncs first, then B (its loose copies are old copies of archived notes)', async () => {
  const { A, B } = await pair('a-first')
  loose(A); loose(B)
  assert.equal((await runImport(A, 'A')).imported, 6)
  await syncOk(A, 'A uploads')
  await runImport(B, 'B')
  await settle(A, B, 'a-first')
  await assertSame(A, B, ARCHIVES, 'a-first')
  assert.equal(A.notices.length, 1, 'one notice on A')
  assert.equal(A.notices[0].imported, 6)
  assert.match(A.notices[0].backup, /^\.fanotes\/legacy-backup\//u)
  assert.deepEqual(B.notices.map(({ imported, duplicates }) => [imported, duplicates]), [[0, 6]], 'B says once that it removed its old copies')
})

await test('B imports and syncs first, then A', async () => {
  const { A, B } = await pair('b-first')
  loose(A); loose(B)
  await runImport(B, 'B')
  await syncOk(B, 'B uploads')
  await runImport(A, 'A')
  await settle(A, B, 'b-first')
  await assertSame(A, B, ARCHIVES, 'b-first')
})

/** The importer brings the sync up to date first. These two leave that out: both imported before either heard of it. */
const importUnsynced = async (device) => {
  const answer = await device.ipc.run({ exclude: [], synced: true, vault: device.engine.getState().vaultId })
  assert.deepEqual(answer.left, [])
  for (const file of answer.removedPaths) device.engine.markDeleted(file)
  return answer
}
for (const uploaded of [false, true]) {
  await test(`both import before any sync (${uploaded ? 'the loose notes were on the server' : 'nothing was uploaded yet'}), then sync in either order`, async () => {
    for (const order of ['AB', 'BA']) {
      const label = `both-${uploaded ? 'up' : 'new'}-${order}`
      const { A, B } = await pair(label)
      loose(A)
      if (uploaded) { await syncOk(A, 'A uploads the loose notes'); await syncOk(B, 'B pulls them'); for (const file of Object.keys(LOOSE)) assert.ok(has(B.root, file)) } else loose(B)
      await importUnsynced(A)
      await importUnsynced(B)
      assert.deepEqual(notes(A.root), ARCHIVES)
      assert.deepEqual(notes(B.root), ARCHIVES)
      const [first, second] = order === 'AB' ? [A, B] : [B, A]
      await settle(first, second, label)
      await assertSame(A, B, ARCHIVES, label)
    }
  })
}

await test('both at the same moment, with their syncs', async () => {
  const { A, B } = await pair('same-moment')
  loose(A)
  await syncOk(A, 'A uploads'); await syncOk(B, 'B pulls')
  await Promise.all([A.importer.run(), B.importer.run()])
  await settle(A, B, 'same-moment')
  await runImport(A, 'A again'); await runImport(B, 'B again')
  await settle(A, B, 'same-moment')
  await assertSame(A, B, ARCHIVES, 'same-moment')
})

await test('B was offline and edited an old file: A\'s archive stays, the edit is an archive of its own on both, named alike', async () => {
  for (const first of ['import', 'sync']) {
    const { A, B } = await pair(`offline-${first}`)
    loose(A)
    await syncOk(A, 'A uploads'); await syncOk(B, 'B pulls')
    await runImport(A, 'A'); await syncOk(A, 'A uploads the archives')
    const edited = '# Mathe\n\nPythagoras und Thales\n'
    put(B.root, 'Mathe.md', edited, 1)
    if (first === 'import') await importUnsynced(B)
    else await syncOk(B, 'B comes back')
    await settle(A, B, `offline-${first}`)
    for (const device of [A, B]) await device.importer.run()
    await settle(A, B, `offline-${first}`)
    assert.deepEqual(bytesOf(B.root), bytesOf(A.root), `offline-${first}: the same on both`)
    const names = notes(A.root)
    const extra = names.filter((file) => !ARCHIVES.includes(file))
    assert.equal(names.length, ARCHIVES.length + 1, names.join(', '))
    assert.match(extra[0], first === 'sync' ? /^Mathe \(Konflikt alte Datei [0-9a-f]{8} \d{4}-\d{2}-\d{2} \d{2}-\d{2}\)\.fanote$/u : /^Mathe \(Konflikt .+\)\.fanote$/u)
    assert.equal(parseConflictCopyPath(extra[0])?.originalPath, 'Mathe.fanote', 'the conflicts page knows the name')
    const texts = await Promise.all(['Mathe.fanote', extra[0]].map(async (file) => (await openArchive(A.root, file)).readText('note.md')))
    assert.deepEqual(texts.sort(), [LOOSE['Mathe.md'], edited].sort())
    await assertAllKept([A, B], [...Object.values(LOOSE), edited], `offline-${first}`)
  }
})

await test('B has edits that were never uploaded and an archive of the same note arrives: nothing is overwritten', async () => {
  const { A, B } = await pair('both-edit')
  loose(A, { 'Mathe.md': LOOSE['Mathe.md'] }); loose(B, { 'Mathe.md': 'auf B ganz anders\n' })
  await runImport(A, 'A'); await syncOk(A, 'A uploads')
  await runImport(B, 'B')
  await settle(A, B, 'both-edit')
  assert.equal(notes(A.root).length, 2)
  assert.deepEqual(bytesOf(B.root), bytesOf(A.root))
  await assertAllKept([A, B], [LOOSE['Mathe.md'], 'auf B ganz anders\n'], 'both-edit')
})

await test('a synced account that is not ready stays untouched, byte for byte, also signed out or with sync off', async () => {
  const { A, B } = await pair('unready', { converted: false })
  loose(A)
  await syncOk(A, 'A uploads'); await syncOk(B, 'B pulls')
  const before = bytesOf(A.root)
  const untouched = (label) => {
    assert.deepEqual(bytesOf(A.root), before, label)
    assert.ok(!has(A.root, '.fanotes/legacy-backup') && !has(A.root, '.fanotes/fanote-migration.json'), label)
    assert.deepEqual([A.runs, A.notices], [[], []], label)
  }
  for (const state of ['none', 'pending', 'claimed', 'reverting']) {
    const ask = A.engine.fanoteFormatState
    A.engine.fanoteFormatState = async () => ({ ...(await ask.call(A.engine)), state })
    assert.deepEqual(await oldNotesMayBeImported(A.engine), { allowed: false, reason: 'account-not-ready' })
    assert.equal((await A.importer.run()).waiting, 'not-allowed')
    assert.equal((await A.importer.run(true)).waiting, 'not-allowed', 'also when the user asks')
    untouched(state)
    A.engine.fanoteFormatState = async () => { throw new Error('offline') }
    assert.deepEqual(await oldNotesMayBeImported(A.engine), { allowed: false, reason: 'unknown' })
    assert.equal((await A.importer.run()).waiting, 'not-allowed')
    A.engine.fanoteFormatState = ask
  }
  A.settings.vaultSync = false
  A.engine.vaultSyncChanged()
  assert.deepEqual(await oldNotesMayBeImported(A.engine), { allowed: false, reason: 'signed-out' })
  assert.equal((await A.importer.run()).waiting, 'not-allowed')
  untouched('sync off')
  await A.engine.logout()
  assert.deepEqual(await oldNotesMayBeImported(A.engine), { allowed: false, reason: 'signed-out' })
  assert.equal((await A.importer.run()).waiting, 'not-allowed')
  untouched('signed out')
  // Main looks for itself: a caller that takes the vault for one without sync is refused.
  assert.equal((await A.ipc.run({ exclude: [], synced: false, vault: A.engine.getState().vaultId })).error.code, 'sync-history')
  assert.deepEqual(bytesOf(A.root), before)
})

await test('the account changes back while a vault is imported: the next batch does not run', async () => {
  const { A } = await pair('turns')
  loose(A)
  const ask = A.engine.fanoteFormatState
  let calls = 0
  A.engine.fanoteFormatState = async () => { calls += 1; const view = await ask.call(A.engine); return calls === 1 ? view : { ...view, state: 'reverting' } }
  assert.equal((await A.importer.run()).waiting, 'not-allowed')
  assert.deepEqual(A.runs, [])
  for (const file of Object.keys(LOOSE)) assert.ok(has(A.root, file))
})

await test('a vault without an account: imported by the app start through the conversion controller, shown as finished', async () => {
  const A = createDevice('alone')
  await A.engine.start()
  loose(A)
  assert.deepEqual(await oldNotesMayBeImported(A.engine), { allowed: true, synced: false, target: { vault: A.engine.getState().vaultId, account: null } })
  await A.controller.start()
  assert.equal(A.controller.getState().phase, 'finished', A.controller.getState().message)
  assert.deepEqual(notes(A.root), ARCHIVES)
  assert.equal(A.notices.length, 1)
  // A file dropped into the vault.
  put(A.root, 'Neu.pdf', PDF)
  A.controller.noteApplied({ written: ['Neu.pdf'] })
  for (let i = 0; i < 400 && has(A.root, 'Neu.pdf'); i += 1) await new Promise((resolve) => { setTimeout(resolve, 25) })
  assert.ok(has(A.root, 'Neu.fanote') && !has(A.root, 'Neu.pdf'))
  const off = createDevice('flag-off', { flag: false })
  await off.engine.start()
  loose(off)
  assert.equal((await off.importer.run()).waiting, 'disabled')
  assert.deepEqual(notes(off.root), Object.keys(LOOSE).sort())
})

await test('shares stay old-format files; when the list of shares is not known, nothing is imported', async () => {
  let roots = []
  const { A, B } = await pair('shares', { options: { sharedRoots: async () => roots } })
  roots = null
  loose(A)
  put(A.root, 'Gruppe/Projekt.md', 'mit Ben\n')
  put(A.root, 'Mit mir geteilt/Ben/Notiz.md', 'von Ben\n')
  const before = bytesOf(A.root)
  assert.equal((await A.importer.run()).waiting, 'shares')
  assert.deepEqual(bytesOf(A.root), before)
  roots = ['Gruppe']
  await runImport(A, 'A')
  await settle(A, B, 'shares')
  assert.equal(fs.readFileSync(path.join(A.root, 'Gruppe/Projekt.md'), 'utf8'), 'mit Ben\n')
  assert.ok(has(A.root, 'Mit mir geteilt/Ben/Notiz.md') && !has(A.root, 'Gruppe/Projekt.fanote'))
  assert.deepEqual(notes(A.root).filter((file) => file.endsWith('.fanote')), ARCHIVES)
})

await test('signed in with the sync off, in a vault that never synced: a shared note stays, and an unknown list stops everything', async () => {
  let roots = ['X.md']
  const A = createDevice('sync-off', { vaultSync: false, sharedRoots: async () => { if (roots instanceof Error) throw roots; return roots } })
  await A.engine.start()
  await A.engine.register(`import-${accounts += 1}@example.com`, PASSWORD)
  put(A.root, 'X.md', 'geteilt\n')
  put(A.root, 'X.pdf', PDF)
  put(A.root, 'Y.md', 'meins\n')
  const before = bytesOf(A.root)
  const permission = await oldNotesMayBeImported(A.engine)
  assert.deepEqual([permission.allowed, permission.synced, Boolean(A.engine.getSession())], [true, false, true], 'the case of the report')
  for (const unknown of [null, new Error('offline')]) {
    const known = roots
    roots = unknown
    assert.equal((await A.importer.run()).waiting, 'shares', String(unknown))
    assert.deepEqual(bytesOf(A.root), before, String(unknown))
    roots = known
  }
  assert.equal((await A.importer.run()).imported, 1)
  assert.deepEqual(notes(A.root), ['X.md', 'X.pdf', 'Y.fanote'])
  assert.equal(fs.readFileSync(path.join(A.root, 'X.md'), 'utf8'), 'geteilt\n')
})

await test('signed in with the sync off, and a note was renamed or deleted: the vault still never synced, so its old notes are imported, now and later', async () => {
  const device = createDevice('Umbenannt', { vaultSync: false, sharedRoots: async () => [] })
  await device.engine.start()
  await device.engine.register(`import-${accounts += 1}@example.com`, PASSWORD)
  device.settings.vaultSync = false
  device.engine.vaultSyncChanged()
  device.engine.markDeleted('Alt.md') // what a rename or delete tells the sync
  await until(() => device.engine.getState().vaultId && fs.existsSync(path.join(temporary, 'userdata-Umbenannt', 'sync', `state-${device.engine.getState().vaultId}.json`)), 'the sync state is on disk')
  put(device.root, 'Neu.md', '# Neu\n')
  assert.equal((await device.importer.run()).imported, 1)
  // The import marks the old file as deleted as well.
  put(device.root, 'Später.md', '# Später\n')
  assert.equal((await device.importer.run()).imported, 1)
  assert.deepEqual(notes(device.root), ['Neu.fanote', 'Später.fanote'])
})

/** The state a renamed or deleted note leaves in a vault that never synced. */
const NEVER = { version: 1, accountId: 'a', cursor: 0, lastSyncAt: null, files: {}, conflicts: [], pendingDeletes: ['Alt.md'], skipped: [] }
const without = (field) => { const { [field]: _gone, ...rest } = NEVER; return rest }
const BASE = { id: 'i', revision: 1, sha256: 'x', size: 1, mtimeMs: 1 }
const ONLY_RENAMED = [NEVER, { ...NEVER, pendingDeletes: [] }, { ...NEVER, ctimes: {}, pendingRenames: [], uploads: {}, unsupported: [], excluded: ['Privat'], withoutAttachments: true }]
const SHOWS_SYNC = {
  'synced: cursor': { ...NEVER, cursor: 3 }, 'synced: time': { ...NEVER, lastSyncAt: '2026-12-01T10:00:00.000Z' }, 'synced: files': { ...NEVER, files: { 'A.md': BASE } },
  'syncedBefore': { ...NEVER, syncedBefore: true }, 'syncedBefore not true': { ...NEVER, syncedBefore: 1 }, 'syncedBefore false': { ...NEVER, syncedBefore: false },
  'signed out from another account': { ...NEVER, signedOutFrom: { accountId: 'b', label: '' } }, 'signedOutFrom without an account': { ...NEVER, signedOutFrom: {} }, 'signedOutFrom null': { ...NEVER, signedOutFrom: null },
  'foreignVault': { ...NEVER, foreignVault: 'b' }, 'foreignVault empty': { ...NEVER, foreignVault: '' }, 'foreignVault null': { ...NEVER, foreignVault: null },
  'cursor missing': without('cursor'), 'cursor null': { ...NEVER, cursor: null }, 'cursor text': { ...NEVER, cursor: '0' }, 'cursor -1': { ...NEVER, cursor: -1 },
  'time a number': { ...NEVER, lastSyncAt: 1 }, 'time missing': without('lastSyncAt'),
  'files a list': { ...NEVER, files: [] }, 'files missing': without('files'), 'only damaged files': { ...NEVER, files: { 'A.md': null, 'B.md': { id: 1 } } }, 'only files that do not sync': { ...NEVER, files: { '.fanotes/cache/x': BASE } },
  'upload open': { ...NEVER, uploads: { 'Heft.pdf': { uploadId: 'u' } } }, 'uploads null': { ...NEVER, uploads: null }, 'rename open': { ...NEVER, pendingRenames: [{ from: 'A.md', to: 'B.md' }] }, 'rename damaged': { ...NEVER, pendingRenames: [null] },
  'only skipped': { ...NEVER, skipped: [{ id: 'i', revision: 1 }] }, 'only unsupported': { ...NEVER, unsupported: [{ id: 'i', path: 'a:b' }] }, 'only conflicts': { ...NEVER, conflicts: [{ path: 'A.md', copyPath: 'B.md' }] },
  'unknown version': { ...NEVER, version: 2 }, 'unknown version and field': { ...NEVER, version: 2, neu: 1 }, 'unknown field': { ...NEVER, neu: 1 }, 'version missing': without('version'),
  'deletes damaged': { ...NEVER, pendingDeletes: [1] }, 'null': null, 'a list': [], 'a text': 'x',
}
const UNREADABLE = { 'empty file': '', 'half written': '{"version":1,"files":{', 'rubbish at the end': `${JSON.stringify(NEVER)}{` }

await test('sync off, but the vault synced before (once, with another account, or nobody can tell): window and main refuse, not a byte changes', async () => {
  const files = { 'Alt.md': '# Alt\n', 'Heft.pdf': PDF }
  const stateOf = (device) => path.join(temporary, `userdata-${device.name}`, 'sync', `state-${device.engine.getState().vaultId}.json`)
  const refused = async (device, label) => {
    const before = bytesOf(device.root)
    assert.equal((await oldNotesMayBeImported(device.engine)).allowed, false, `${label}: the window`)
    assert.equal((await device.importer.run()).waiting, 'not-allowed', label)
    assert.equal((await device.ipc.run({ exclude: [], synced: false, vault: device.engine.getState().vaultId })).error?.code, 'sync-history', `${label}: main`)
    assert.deepEqual(bytesOf(device.root), before, label)
  }
  const signIn = async (device, email) => {
    device.settings.vaultSync = false
    await device.engine.register(email, PASSWORD)
    device.settings.vaultSync = false
    device.engine.vaultSyncChanged()
  }

  const once = createDevice('einmal-synchron')
  await once.engine.start()
  await once.engine.register(`import-${accounts += 1}@example.com`, PASSWORD)
  once.engine.vaultSyncChanged()
  await syncOk(once, 'synced once')
  once.settings.vaultSync = false
  once.engine.vaultSyncChanged()
  for (const [name, bytes] of Object.entries(files)) put(once.root, name, bytes)
  await refused(once, 'synced once, then switched off')
  await once.engine.logout()
  await refused(once, 'signed out after a sync')
  await signIn(once, `import-${accounts += 1}@example.com`)
  await refused(once, 'signed in with another account')
  once.engine.markDeleted('Weg.md')
  await until(() => fs.readFileSync(stateOf(once), 'utf8').includes('Weg.md'), 'the mark is on disk')
  await refused(once, 'another account, and its state was written')

  // Only `foreignVault` names the sync (an older app); cloud sync is switched on without reaching the server, then off.
  const foreign = createDevice('fremder-Tresor')
  await foreign.engine.start()
  await signIn(foreign, `import-${accounts += 1}@example.com`)
  for (const [name, bytes] of Object.entries(files)) put(foreign.root, name, bytes)
  fs.mkdirSync(path.dirname(stateOf(foreign)), { recursive: true })
  fs.writeFileSync(stateOf(foreign), JSON.stringify({ ...NEVER, accountId: foreign.engine.getSession().accountId, foreignVault: 'a', foreignAccountId: 'x' }))
  await foreign.engine.switchVault()
  const changes = foreign.engine.api.changes
  foreign.engine.api.changes = async () => { throw new Error('offline') }
  foreign.settings.vaultSync = true
  foreign.engine.vaultSyncChanged()
  await until(() => !fs.readFileSync(stateOf(foreign), 'utf8').includes('foreignVault'), 'the notes belong to this account now')
  foreign.settings.vaultSync = false
  foreign.engine.vaultSyncChanged()
  await refused(foreign, 'foreignVault taken away')
  foreign.engine.api.changes = changes
})

await test('the stored sync state: only the one a rename or delete leaves says "never synced"; any other stays "synced" when it is loaded and written again', async () => {
  const { loadPersistedSyncState } = await vite.ssrLoadModule('/src/lib/sync/engine.ts')
  assert.equal(storedStateShowsSync(null), false)
  const again = (raw, account = 'a') => JSON.stringify(loadPersistedSyncState(raw, account))
  for (const state of ONLY_RENAMED) for (const raw of [JSON.stringify(state)]) assert.deepEqual([raw, again(raw), again(again(raw)), again(raw, 'b')].map(storedStateShowsSync), [false, false, false, false], raw)
  const cases = { ...Object.fromEntries(Object.entries(SHOWS_SYNC).map(([label, state]) => [label, JSON.stringify(state)])), ...UNREADABLE }
  for (const [label, raw] of Object.entries(cases)) assert.deepEqual([raw, again(raw), again(again(raw)), again(raw, 'b')].map(storedStateShowsSync), [true, true, true, true], label)
  // The sign-out mark of the account that signs in again is no sync; with anything else in the state it is one.
  const out = { signedOutFrom: { accountId: 'a', label: '' } }
  assert.equal(storedStateShowsSync(again(JSON.stringify({ ...NEVER, ...out }))), false)
  for (const [label, state] of Object.entries(SHOWS_SYNC)) if (state && typeof state === 'object' && !Array.isArray(state) && !('signedOutFrom' in state)) assert.equal(storedStateShowsSync(again(JSON.stringify({ ...state, ...out }))), true, `${label}, signed out`)
})

await test('each of these states in the app: window and main refuse, also after a rename wrote it again', async () => {
  const device = createDevice('Zustaende')
  await device.engine.start()
  await device.engine.register(`import-${accounts += 1}@example.com`, PASSWORD)
  device.settings.vaultSync = false
  device.engine.vaultSyncChanged()
  put(device.root, 'Alt.md', '# Alt\n')
  const before = bytesOf(device.root)
  const file = path.join(temporary, 'userdata-Zustaende', 'sync', `state-${device.engine.getState().vaultId}.json`)
  const accountId = device.engine.getSession().accountId
  const refused = async (label) => {
    assert.equal((await oldNotesMayBeImported(device.engine)).allowed, false, `${label}: the window`)
    assert.equal((await device.ipc.run({ exclude: [], synced: false, vault: device.engine.getState().vaultId })).error?.code, 'sync-history', `${label}: main`)
    assert.deepEqual(bytesOf(device.root), before, label)
  }
  const cases = Object.entries({ ...Object.fromEntries(Object.entries(SHOWS_SYNC).map(([label, state]) => [label, JSON.stringify(state?.accountId ? { ...state, accountId } : state)])), ...UNREADABLE })
  fs.mkdirSync(path.dirname(file), { recursive: true })
  for (const [label, put] of [...cases.map(([label, raw]) => [label, () => fs.writeFileSync(file, raw)]), ['over the size limit', () => { fs.writeFileSync(file, ''); fs.truncateSync(file, 64 * 1024 * 1024 + 1) }]]) {
    put()
    await device.engine.switchVault() // reads the state again, as a start does
    await refused(label)
    device.engine.markDeleted('Weg.md')
    await until(() => fs.statSync(file).size < 1_000_000 && fs.readFileSync(file, 'utf8').includes('Weg.md'), `${label}: written again`)
    await refused(`${label}, written again`)
  }
  fs.rmSync(file)
  fs.mkdirSync(file)
  await device.engine.switchVault()
  await refused('a folder in its place')
})

await test('never synced, signed out and in again with the same account: the notes are converted', async () => {
  const device = createDevice('nur-abgemeldet')
  const email = `import-${accounts += 1}@example.com`
  await device.engine.start()
  await device.engine.register(email, PASSWORD)
  device.settings.vaultSync = false
  device.engine.vaultSyncChanged()
  device.engine.markDeleted('Weg.md')
  await device.engine.logout()
  await device.engine.login(email, PASSWORD)
  device.settings.vaultSync = false
  device.engine.vaultSyncChanged()
  put(device.root, 'Alt.md', '# Alt\n')
  await runImport(device, 'signed in again')
  assert.deepEqual(notes(device.root), ['Alt.fanote'])
})

await test('the disk is full in the first sync: nothing is sent before the vault is marked', async () => {
  const device = createDevice('Platte-voll')
  await device.engine.start()
  await device.engine.register(`import-${accounts += 1}@example.com`, PASSWORD)
  put(device.root, 'Alt.md', '# Alt\n')
  const { host, api } = device.engine
  const { writeState } = host
  const upload = api.upload
  let sent = 0
  api.upload = async (...args) => { sent += 1; return upload.apply(api, args) }
  host.writeState = async () => { throw new Error('ENOSPC') }
  device.settings.vaultSync = true
  device.engine.vaultSyncChanged()
  for (let attempt = 0; attempt < 3; attempt += 1) await device.engine.syncNow('manual').catch(() => undefined)
  assert.deepEqual([sent, device.engine.getState().status], [0, 'error'])
  host.writeState = writeState
  await syncOk(device, 'there is room again')
  assert.ok(sent > 0)
})

await test('killed in the very first sync, right after the first note reached the server: the vault has synced', async () => {
  const device = createDevice('erster-Sync')
  await device.engine.start()
  await device.engine.register(`import-${accounts += 1}@example.com`, PASSWORD)
  device.settings.vaultSync = false
  put(device.root, 'Alt.md', '# Alt\n')
  const file = path.join(temporary, 'userdata-erster-Sync', 'sync', `state-${device.engine.getState().vaultId}.json`)
  assert.deepEqual([await device.engine.vaultHasSyncHistory(), storedStateShowsSync(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null)], [false, false], 'signed in, never synced')
  const api = device.engine.api
  const upload = api.upload
  const onDisk = []
  api.upload = async (...args) => { const revision = await upload.apply(api, args); onDisk.push(storedStateShowsSync(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null)); return revision }
  device.settings.vaultSync = true
  device.engine.vaultSyncChanged()
  await syncOk(device, 'first sync')
  assert.ok(onDisk.length > 0)
  assert.ok(onDisk.every(Boolean), 'what a kill would leave on disk after each upload')
})

await test('Settings: refused or waiting old notes are not called converted, and once they are the sentence is right', async () => {
  let roots = null
  const device = createDevice('Satz', { vaultSync: false, sharedRoots: async () => roots })
  await device.engine.start()
  await device.engine.register(`import-${accounts += 1}@example.com`, PASSWORD)
  put(device.root, 'Alt.md', '# Alt\n')
  await device.controller.maybeStart()
  assert.deepEqual([device.controller.getState().phase, device.controller.getState().deferred], ['finished', true])
  assert.deepEqual(notes(device.root), ['Alt.md'])
  roots = []
  await until(() => notes(device.root).includes('Alt.fanote') && !device.controller.getState().deferred, 'converted, and said so')
  const source = fs.readFileSync(new URL('../src/components/FanoteFormatSettings.tsx', import.meta.url), 'utf8')
  assert.match(source, /state\.phase === 'finished' && !state\.deferred && \(left\.length/u)
})

await test('a share list that is not loaded yet at the start: the import tries again by itself', async () => {
  let asked = 0
  const A = createDevice('late-list', { vaultSync: false, sharedRoots: async () => { asked += 1; return asked === 1 ? null : ['X.md'] } })
  A.importer.options.busyAgainMs = 30
  await A.engine.start()
  await A.engine.register(`import-${accounts += 1}@example.com`, PASSWORD)
  put(A.root, 'X.md', 'geteilt\n')
  put(A.root, 'Y.md', 'meins\n')
  assert.equal((await A.importer.run()).waiting, 'shares')
  // The archive is there before the old file goes: only both together are the end.
  for (let waited = 0; waited < 10_000 && !(has(A.root, 'Y.fanote') && !has(A.root, 'Y.md')); waited += 50) await new Promise((resolve) => setTimeout(resolve, 50))
  assert.deepEqual(notes(A.root), ['X.md', 'Y.fanote'])
})

await test('the share list: for this account and vault only, one light request for many batches, asked again after a change', async () => {
  const { UserShareManager } = await vite.ssrLoadModule('/src/lib/sync/userShares.ts')
  const one = { accountId: 'eins' }
  const make = ({ own = one, current = one, vault = 'v', answer = async () => {} } = {}) => {
    const asked = []
    const manager = new UserShareManager()
    const raw = { id: 's', role: 'owner' }
    Object.assign(manager, {
      session: own, identity: {}, vaultId: 'v', persisted: { v: 1, accountId: 'eins', shares: { r: { cursor: 0, files: {}, localRoot: 'Mit mir geteilt/A/B' } } },
      engine: { getSession: () => current, getState: () => ({ vaultId: vault }) },
      api: { listShares: async (_session, options) => { asked.push(options); await answer(manager); return { outgoing: [raw], incoming: [{ id: 'r', role: 'recipient' }, { id: 'neu', role: 'recipient' }], blocked: [] } } },
      open: async () => ({ view: { sourcePath: 'X.md' } }),
      syncShare: () => assert.fail('no share is synced for the list'),
      doRefresh: async () => {},
    })
    return { manager, asked }
  }
  const roots = ['X.md', 'Mit mir geteilt/A/B']
  const many = make()
  for (let batch = 0; batch < 100; batch += 1) assert.deepEqual(await many.manager.sharedRoots(), roots)
  assert.equal(many.asked.length, 1, '5000 notes are not 100 requests')
  assert.ok(many.asked[0].timeoutMs <= 10_000)
  await many.manager.refresh() // a share changed here, or the server told of one
  await many.manager.sharedRoots()
  assert.equal(many.asked.length, 2)
  const real = Date.now
  try { Date.now = () => real() + 10_001; await many.manager.sharedRoots() } finally { Date.now = real }
  assert.equal(many.asked.length, 3, 'an old answer does not count')
  many.manager.vaultId = 'w'
  assert.equal(await many.manager.sharedRoots(), null, 'another vault: the last answer is not used')

  let changed = false
  const during = make({ answer: async (manager) => { if (!changed) { changed = true; await manager.refresh() } } })
  assert.deepEqual(await during.manager.sharedRoots(), roots)
  assert.equal(during.asked.length, 2, 'a share changed while the answer was on its way')

  assert.equal(await make({ answer: async () => { throw new Error('offline') } }).manager.sharedRoots(), null)
  assert.equal(await make({ current: { accountId: 'zwei' } }).manager.sharedRoots(), null, 'the list of another account')
  assert.equal(await make({ vault: 'w' }).manager.sharedRoots(), null, 'the vault that was open before: received shares have another place there')
  assert.deepEqual(await make({ own: null, current: null }).manager.sharedRoots(), [])
  assert.equal(await make({ own: null }).manager.sharedRoots(), null)
  const failed = make()
  failed.manager.startFailed = true
  assert.equal(await failed.manager.sharedRoots(), null, 'the start did not get through')
})

await test('a server that does not answer does not hold the sync: the import gives up soon and tries again', async () => {
  const { A } = await pair('silent-server')
  let asked = 0
  Object.assign(A.importer.options, { askMs: 100, sharedRoots: () => { asked += 1; return asked === 1 ? Promise.resolve([]) : new Promise(() => {}) } })
  loose(A, { 'Mathe.md': LOOSE['Mathe.md'] })
  const outcome = await Promise.race([A.importer.run(), new Promise((resolve) => setTimeout(resolve, 5_000, { waiting: 'still holding the sync' }))])
  assert.deepEqual([outcome.waiting, asked], ['shares', 2])
  assert.deepEqual(notes(A.root), ['Mathe.md'])
  await syncOk(A, 'the sync goes on')
})

await test('an empty note: no notice, listed as empty, and the next pass takes it once something is in it', async () => {
  const { importNotice, leftReason } = await vite.ssrLoadModule('/src/lib/fanote/importNotice.ts')
  const A = createDevice('empty-note')
  await A.engine.start()
  put(A.root, 'Leer.md', '')
  assert.equal((await A.importer.run()).waiting, null)
  assert.deepEqual([A.notices.length, A.importer.getLeft()], [0, [{ path: 'Leer.md', reason: 'empty' }]])
  assert.match(leftReason('empty'), /empty.+converted once something is in it/u)
  put(A.root, 'Y.md', 'voll\n')
  await A.importer.run()
  assert.deepEqual(A.notices.map((notice) => importNotice(notice)), [{ text: '1 older note converted.', stays: false }], 'the empty one does not count')
  put(A.root, 'Leer.md', 'jetzt steht etwas da\n')
  await A.importer.run()
  assert.deepEqual([notes(A.root), A.importer.getLeft()], [['Leer.fanote', 'Y.fanote'], []])
})

const meanwhile = (device, change) => {
  const quiet = device.engine.whileQuiet.bind(device.engine)
  device.engine.whileQuiet = async (operation) => { device.engine.whileQuiet = quiet; await change(); return quiet(operation) }
}
const twoNotes = { 'Mathe.md': LOOSE['Mathe.md'], 'Bio.md': 'bio\n' }

await test('the server refuses the archives: the other device keeps the old notes, their pictures and side pages until they are up', async () => {
  const { A, B } = await pair('refused')
  const id = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa'
  const picture = `.fanotes/worksheets/${id}.png`
  const side = '.fanotes/pdf-side/Skript.pdf.famd'
  // `Skript.pdf` beside `Skript.md`: its archive is `Skript (PDF).fanote`.
  const old = {
    'Bild.md': `<!-- fanotes-worksheet:${id} -->\nBild\n`, [picture]: randomBytes(90_000), [`.fanotes/worksheets/${id}.json`]: `{"id":"${id}"}`,
    'Skript.md': 'Text\n', 'Skript.pdf': Buffer.concat([Buffer.from('%PDF-1.4\n'), randomBytes(90_000), Buffer.from('\n%%EOF\n')]), [side]: '---\nfanotes: 1\n---\nSeite daneben\n',
  }
  loose(A, old)
  await settle(A, B, 'the old notes are on both')
  const before = Object.fromEntries(Object.keys(old).map((file) => [file, sha(old[file])]))
  const onB = (files) => Object.fromEntries(files.map((file) => [file, has(B.root, file) ? sha(fs.readFileSync(path.join(B.root, file))) : null]))
  const through = globalThis.fetch
  globalThis.fetch = (input, init = {}) => (init.method === 'PUT' && (init.body?.byteLength ?? init.body?.size ?? 0) > 60_000
    ? Promise.resolve(new Response('{"error":"Der Server ist voll."}', { status: 507, headers: { 'Content-Type': 'application/json' } })) : through(input, init))
  try {
    assert.equal((await A.importer.run()).imported, 3)
    for (let round = 0; round < 2; round += 1) { await A.engine.syncNow('manual'); await syncOk(B, `B ${round}`) }
  } finally { globalThis.fetch = through }
  assert.deepEqual(notes(A.root), ['Bild.fanote', 'Skript (PDF).fanote', 'Skript.fanote'])
  const waiting = ['Bild.md', picture, `.fanotes/worksheets/${id}.json`, 'Skript.pdf', side]
  assert.deepEqual(onB(waiting), Object.fromEntries(waiting.map((file) => [file, before[file]])), 'B still has the whole notes')
  // A picture that could not be sent is tried again after a wait of its own.
  const now = Date.now
  try { Date.now = () => now() + 7 * 3_600_000; await settle(A, B, 'the server takes them again') } finally { Date.now = now }
  assert.deepEqual(notes(B.root), notes(A.root))
  assert.deepEqual(onB(waiting), Object.fromEntries(waiting.map((file) => [file, null])), 'and then they are gone')
  assert.deepEqual(bytesOf(B.root), bytesOf(A.root))
})

await test('another vault is opened while the import waits for the sync: neither vault is touched', async () => {
  const files = twoNotes
  for (const told of [true, false]) {
    const { A, B } = await pair(`vault-switch-${told ? 'told' : 'untold'}`)
    loose(A, files)
    const second = path.join(temporary, `vault-zweiter-${told}`)
    for (const [file, content] of Object.entries(files)) put(second, file, content)
    // The app opens the second vault. `untold`: main has, the sync engine does not know yet.
    meanwhile(A, async () => { A.openVault(second); if (told) await A.engine.switchVault() })
    const outcome = await A.importer.run()
    assert.deepEqual([outcome.waiting, outcome.imported], [told ? 'not-allowed' : 'other-vault', 0])
    for (const root of [A.root, second]) assert.deepEqual(notes(root), Object.keys(files).sort(), 'neither vault is touched')
    A.openVault(A.root)
    await A.engine.switchVault()
    await settle(A, B, 'back in the first vault')
    assert.deepEqual(notes(B.root), Object.keys(files).sort(), 'and nothing was deleted elsewhere')
  }
})

await test('another vault is opened during a batch: nothing is marked deleted in its sync', async () => {
  const files = twoNotes
  // What main removed is not marked in the sync of the vault that is open now.
  const { A } = await pair('vault-switch-late')
  loose(A, files)
  const second = path.join(temporary, 'vault-zweiter-spaet')
  for (const [file, content] of Object.entries(files)) put(second, file, content)
  const marked = []
  const mark = A.engine.markDeleted.bind(A.engine)
  A.engine.markDeleted = (file) => { marked.push(file); mark(file) }
  const run = A.ipc.run
  A.ipc.run = async (options) => { const answer = await run(options); A.openVault(second); await A.engine.switchVault(); return answer }
  await A.importer.run()
  assert.deepEqual(marked, [])
  assert.deepEqual(notes(second), Object.keys(files).sort())
})

await test('another account is signed in while the import waits for the sync: nothing is imported', async () => {
  const files = twoNotes
  const { A } = await pair('account-switch')
  loose(A, files)
  meanwhile(A, async () => {
    await A.engine.logout()
    await A.engine.register(`import-${accounts += 1}@example.com`, PASSWORD)
  })
  assert.equal((await A.importer.run()).waiting, 'not-allowed')
  assert.deepEqual(notes(A.root), Object.keys(files).sort())
})

await test('a note is shared while the import waits for the sync: it stays, the others are imported', async () => {
  const files = twoNotes
  let roots = []
  const { A } = await pair('share-meanwhile', { options: { sharedRoots: async () => roots } })
  loose(A, files)
  meanwhile(A, async () => { roots = ['Mathe.md'] })
  assert.equal((await A.importer.run()).imported, 1)
  assert.deepEqual(notes(A.root), ['Bio.fanote', 'Mathe.md'])
})

await test('the notice: at most two short sentences, and it stays only when there is something to look at', async () => {
  const { importNotice } = await vite.ssrLoadModule('/src/lib/fanote/importNotice.ts')
  const left = (count) => Array.from({ length: count }, (_, index) => ({ path: `A${index}.pdf`, reason: 'damaged' }))
  const say = (values) => importNotice({ imported: 0, conflicts: 0, duplicates: 0, renamed: [], reread: [], left: [], backup: '.fanotes/legacy-backup/0123456789abcdef0123456789abcdef', ...values })
  assert.deepEqual(say({ imported: 4, conflicts: 1, left: left(2), duplicates: 5 }), { text: '4 older notes converted. 3 need a look.', stays: true })
  assert.deepEqual(say({ imported: 1 }), { text: '1 older note converted.', stays: false })
  assert.deepEqual(say({ duplicates: 2 }), { text: '2 old copies of converted notes removed.', stays: false })
  assert.deepEqual(say({ left: left(1) }), { text: '1 older note needs a look.', stays: true })
  assert.deepEqual(say({ duplicates: 1, left: left(1) }), { text: '1 old copy of a converted note removed. 1 note needs a look.', stays: true })
})

await test('handwriting that is missing in the backup: the settings name the note and where the backup was', async () => {
  const { lostLine } = await vite.ssrLoadModule('/src/lib/fanote/importNotice.ts')
  const backup = '.fanotes/legacy-backup/0123/Mix.famd'
  assert.deepEqual(lostLine({ note: 'Mix.pdf', path: 'Mix.famd', backup }), { path: 'Mix.pdf', text: `Handwriting of this note is missing. It was only in the backup “${backup}”, and the file is gone or damaged there.` })
  assert.deepEqual(lostLine({ note: 'Mix.pdf', path: '.fanotes/pdf-side/Mix.pdf.famd', backup }), { path: 'Mix.pdf', text: `Extra pages of this PDF are missing. They were only in the backup “${backup}”, and the file is gone or damaged there.` })
})

await test('killed after the removal, before the sync was told: the old files do not come back', async () => {
  const { A, B } = await pair('killed')
  loose(A)
  await syncOk(A, 'A uploads'); await syncOk(B, 'B pulls')
  await createImporter({ settleMs: 0 }).run(A.root, { exclude: [], synced: true }) // nobody marks what it removed
  await syncOk(A, 'A after the kill')
  assert.ok(!notes(A.root).some((file) => file in LOOSE), 'not downloaded again')
  await A.importer.run()
  await settle(A, B, 'killed')
  await assertSame(A, B, ARCHIVES, 'killed')
})

await test('a note that stays locked is tried a few times, not for ever; one the user converted back is not tried again', async () => {
  for (const [reason, passes] of [['locked', 6], ['converted-back', 1]]) {
    let runs = 0, stamp = 'same', history = false
    const importer = new OldNotesImporter()
    const engine = { getState: () => ({ status: 'disabled', vaultId: 'v', account: null, vaultSync: false, failed: [] }), getSession: () => null, vaultHasSyncHistory: async () => history, heldLegacyPaths: () => [], whileQuiet: (body) => body(), markDeleted: () => undefined }
    const host = { pending: async () => ({ notes: 1, stamp, unfinished: false }), removed: async () => ({ paths: [] }), run: async () => { runs += 1; return { imported: 0, conflicts: 0, duplicates: 0, renamed: [], left: [{ path: 'A.md', reason }], more: false, removedPaths: [], backup: null } } }
    const notices = []
    importer.attach(host, engine, { onImported: (result) => notices.push(result), busyAgainMs: 1 })
    await importer.run()
    for (let quiet = 0, last = runs; quiet < 5; quiet = runs === last ? quiet + 1 : 0, last = runs) await pause(40)
    assert.equal(runs, passes, reason)
    assert.deepEqual([notices, importer.getLeft()], [[], []], reason)
    if (reason !== 'locked') continue
    importer.attach(host, engine, { busyAgainMs: 60 })
    history = true; await importer.run(); history = false; await importer.run() // early exit before pending()
    assert.equal(runs, 6, 'an early permission exit preserves the exhausted same-stamp budget')
    for (let trigger = 0; trigger < 5; trigger += 1) await importer.run()
    const dateNow = Date.now; Date.now = () => dateNow() + 300_001
    try { await importer.run() } finally { Date.now = dateNow }
    assert.equal(runs, 6, 'same-stamp hints stay bounded without age expiry')
    stamp = 'changed'; await importer.run()
    assert.equal(runs, 7)
    await until(() => runs === 8, 'the changed stamp gets its first short retry')
    importer.attach(undefined, null)
  }
})

await test('a note the drive could not read is tried again before it is named, and looked at again although no file changes', async () => {
  let readable = false
  const notices = []
  const { state, importer } = mockRetry(() => (readable ? { ...retryResult(), imported: 1 } : retryResult([{ path: 'A.md', reason: 'unreadable' }])))
  importer.options.onImported = (result) => notices.push(result)
  const outcomes = []
  for (let run = 0; run < 3; run += 1) outcomes.push(await importer.run())
  assert.deepEqual([outcomes.map(({ retry }) => retry), notices, importer.getLeft()], [[true, true, true], [], []], 'not worth a word yet')
  assert.ok(importer.timer !== null, 'tried again by itself')
  assert.equal((await importer.run()).retry, false)
  assert.deepEqual([notices.map(({ left }) => left), importer.getLeft()], [[[{ path: 'A.md', reason: 'unreadable' }]], [{ path: 'A.md', reason: 'unreadable' }]], 'then it is named, once')
  readable = true
  assert.equal(state.stamp, 'same')
  assert.deepEqual([(await importer.run()).imported, importer.getLeft()], [1, []], 'the next sweep imports it')
  assert.equal(notices.length, 2)
  importer.attach(undefined, null)
})

await test('pre-pass stamps attempt arrivals during the first and sixth passes', async () => {
  for (const finalRun of [1, 6]) {
    const { state, importer } = mockRetry((s) => {
      if (s.runs === finalRun) { s.stamp = 'arrived'; return retryResult(finalRun === 6 ? [{ path: 'A.md', reason: 'locked' }] : []) }
      return s.stamp === 'arrived' ? { ...retryResult(), imported: 1 } : retryResult([{ path: 'A.md', reason: 'locked' }])
    })
    for (let run = 0; run < finalRun; run += 1) await importer.run()
    const outcome = await importer.run()
    assert.equal(state.runs, finalRun + 1, `arrival during attempt ${finalRun} gets a real attempt`)
    assert.equal(outcome.imported, 1, `arrival during attempt ${finalRun} is imported`)
    importer.attach(undefined, null)
  }
})

await test('external replacement during the sixth failed rollback gets a fresh attempt', async () => {
  let bytes = 'original', observed = null
  const { state, importer } = mockRetry((s) => {
    if (s.runs === 6) { bytes = 'external bytes'; s.stamp = 'external'; return retryResult([{ path: 'A.md', reason: 'locked' }]) }
    if (s.runs > 6) observed = bytes
    return s.runs > 6 ? { ...retryResult(), imported: 1 } : retryResult([{ path: 'A.md', reason: 'locked' }])
  })
  for (let run = 0; run < 6; run += 1) await importer.run()
  const outcome = await importer.run()
  assert.equal(state.runs, 7)
  assert.equal(outcome.imported, 1)
  assert.equal(observed, 'external bytes')
  importer.attach(undefined, null)
})

await test('unfinished, host errors, and conversion-open waits cannot bypass six attempts', async () => {
  for (const kind of ['unfinished', 'error', 'waiting']) {
    const { state, importer } = mockRetry(() => kind === 'error' ? { error: { code: 'failed', message: 'synthetic' } } : kind === 'waiting' ? { waiting: 'conversion-open' } : retryResult())
    state.unfinished = kind === 'unfinished'
    if (kind === 'unfinished') {
      importer.options.busyAgainMs = 1
      await importer.run()
      await until(() => state.runs >= 6, 'unfinished timer retries reached the bound')
      await pause(30)
    }
    for (let hint = 0; hint < 10; hint += 1) await importer.run().catch(() => undefined)
    assert.equal(state.runs, 6, kind)
    assert.equal(importer.sequence.tries, 6, kind)
    importer.attach(undefined, null)
  }
})

await test('permission and share timer retries plus automatic hints stay bounded', async () => {
  for (const kind of ['permission', 'share']) {
    const { state, importer } = mockRetry(() => ({ ...retryResult(), imported: 1 }))
    importer.options.busyAgainMs = 1
    if (kind === 'permission') {
      state.history = true
      for (let hint = 0; hint < 10; hint += 1) await importer.run()
      assert.equal(importer.timer, null, 'permission exits schedule no timer')
    } else {
      state.shared = null
      await importer.run()
      await until(() => (importer.sequence?.tries ?? 0) >= 6, 'share: timer retries reached the bound')
      await pause(30)
    }
    assert.equal(importer.sequence.tries, 6, kind)
    assert.equal(state.runs, 0, `${kind}: no real run before recovery`)
    const exhaustedAt = importer.sequence.exhaustedAt
    for (let hint = 0; hint < 10; hint += 1) await importer.run()
    assert.equal(importer.sequence.tries, 6, `${kind}: automatic hints do not reset the bound`)
    assert.equal(importer.sequence.exhaustedAt, exhaustedAt, `${kind}: hints do not extend cooldown`)
    if (kind === 'permission') state.history = false
    else state.shared = []
    await importer.run()
    assert.equal(state.runs, 0, `${kind}: stamp=null recovery waits for cooldown`)
    state.now += 600_000
    const outcome = await importer.run()
    assert.equal(state.runs, 1, `${kind}: one fresh attempt after cooldown`)
    assert.equal(outcome.imported, 1)
    importer.attach(undefined, null)
  }
})

await test('pending waiting and error paths preserve stamp=null budget and cooldown', async () => {
  for (const kind of ['waiting', 'error']) {
    let mode = kind
    const { state, importer } = mockRetry(() => ({ ...retryResult(), imported: 1 }), () => mode === 'recovered' ? { notes: 1, stamp: 'recovered', unfinished: false } : kind === 'error' ? { error: { code: 'failed', message: 'synthetic pending error' } } : { waiting: 'conversion-open' })
    for (let hint = 0; hint < 10; hint += 1) await importer.run().catch(() => undefined)
    assert.equal(state.runs, 0)
    assert.equal(importer.sequence.tries, 6, kind)
    const exhaustedAt = importer.sequence.exhaustedAt
    for (let hint = 0; hint < 3; hint += 1) await importer.run().catch(() => undefined)
    assert.equal(importer.sequence.exhaustedAt, exhaustedAt, `${kind}: suppressed hints preserve cooldown`)
    mode = 'recovered'
    await importer.run().catch(() => undefined)
    assert.equal(state.runs, 0, `${kind}: recovered stamp is still bounded before cooldown`)
    state.now += 600_000
    const outcome = await importer.run()
    assert.equal(state.runs, 1, `${kind}: one real recovery attempt after cooldown`)
    assert.equal(outcome.imported, 1)
    importer.attach(undefined, null)
  }
})

await test('settled and no-notes early returns never clear an exhausted sequence', async () => {
  const { state, importer } = mockRetry(() => ({ ...retryResult(), imported: 1 }))
  await importer.run()
  assert.equal(state.runs, 1)
  assert.equal(importer.settled, 'same')
  state.history = true
  for (let hint = 0; hint < 5; hint += 1) await importer.run()
  const sequence = importer.sequence
  const exhaustedAt = sequence.exhaustedAt
  assert.equal(sequence.tries, 6)
  assert.equal(state.runs, 1, 'permission exits consume budget without a real run')
  state.history = false
  await importer.run()
  assert.equal(importer.sequence, sequence, 'the settled return retains retry identity')
  assert.equal(sequence.tries, 6)
  assert.equal(sequence.exhaustedAt, exhaustedAt)
  state.notes = 0
  await importer.run()
  assert.equal(importer.sequence, sequence, 'the no-notes return retains retry identity')
  assert.equal(sequence.tries, 6)
  assert.equal(sequence.exhaustedAt, exhaustedAt)
  state.notes = 1
  state.unfinished = true
  await importer.run()
  assert.equal(state.runs, 1, 'unfinished work is still suppressed inside cooldown')
  assert.equal(sequence.exhaustedAt, exhaustedAt)
  state.now += 600_000
  const outcome = await importer.run()
  assert.equal(state.runs, 2, 'one real attempt is allowed after cooldown')
  assert.equal(outcome.imported, 1)
  assert.equal(sequence.tries, 1)
  importer.attach(undefined, null)
})

await test('exhaustion cooldown suppresses rapid and five-minute hints, then allows one recovery', async () => {
  let locked = true
  const { state, importer } = mockRetry(() => locked ? retryResult([{ path: 'A.md', reason: 'locked' }]) : { ...retryResult(), imported: 1 })
  for (let run = 0; run < 6; run += 1) await importer.run()
  assert.equal(state.runs, 6)
  const sequence = importer.sequence
  const exhaustedAt = sequence.exhaustedAt
  for (let hint = 0; hint < 10; hint += 1) await importer.run()
  assert.equal(state.runs, 6, 'rapid hints never execute a seventh run')
  assert.equal(importer.sequence, sequence)
  assert.equal(sequence.exhaustedAt, exhaustedAt, 'suppressed hints do not extend cooldown')
  state.now += 300_000
  for (let hint = 0; hint < 3; hint += 1) await importer.run()
  assert.equal(state.runs, 6, 'five simulated minutes are still inside cooldown')
  assert.equal(sequence.exhaustedAt, exhaustedAt)
  state.now += 300_000
  locked = false
  const recovered = await importer.run()
  assert.equal(state.runs, 7, 'one fresh sequence starts after cooldown')
  assert.equal(recovered.imported, 1, 'the cleared lock can succeed')
  assert.equal(sequence.tries, 1)
  assert.equal(sequence.exhaustedAt, null)
  locked = true
  await importer.run(true)
  const secondSequence = importer.sequence
  for (let run = 0; run < 5; run += 1) await importer.run()
  assert.equal(state.runs, 13)
  assert.equal(secondSequence.tries, 6)
  const secondExhaustion = secondSequence.exhaustedAt
  await importer.run(true)
  const explicitSequence = importer.sequence
  assert.equal(state.runs, 14, 'an explicit request bypasses cooldown')
  assert.equal(explicitSequence.tries, 1)
  assert.notEqual(explicitSequence.exhaustedAt, secondExhaustion)
  importer.attach(undefined, null)
})

await test('a persistent lock gets exactly one fresh bounded sequence after cooldown', async () => {
  const { state, importer } = mockRetry(() => retryResult([{ path: 'A.md', reason: 'locked' }]))
  for (let run = 0; run < 6; run += 1) await importer.run()
  state.now += 600_000
  for (let run = 0; run < 6; run += 1) await importer.run()
  assert.equal(state.runs, 12, 'exactly six fresh attempts after cooldown')
  assert.equal(importer.sequence.tries, 6)
  const exhaustedAt = importer.sequence.exhaustedAt
  for (let hint = 0; hint < 10; hint += 1) await importer.run()
  assert.equal(state.runs, 12)
  assert.equal(importer.sequence.exhaustedAt, exhaustedAt)
  importer.attach(undefined, null)
})

await test('a changed stamp bypasses cooldown without waiting for a timer', async () => {
  const { state, importer } = mockRetry((s) => s.stamp === 'new' ? { ...retryResult(), imported: 1 } : retryResult([{ path: 'A.md', reason: 'locked' }]))
  for (let run = 0; run < 6; run += 1) await importer.run()
  const exhaustedAt = importer.sequence.exhaustedAt
  state.stamp = 'new'
  const outcome = await importer.run()
  assert.equal(state.runs, 7)
  assert.equal(outcome.imported, 1)
  assert.equal(importer.sequence.tries, 1)
  assert.equal(importer.sequence.exhaustedAt, null)
  assert.notEqual(exhaustedAt, null)
  importer.attach(undefined, null)
})

await test('account sequences are independent and account toggling cannot revive an exhausted budget', async () => {
  const { state, importer } = mockRetry(() => retryResult([{ path: 'A.md', reason: 'locked' }]))
  for (let run = 0; run < 6; run += 1) await importer.run()
  const accountA = importer.sequence
  state.account = 'B'
  await importer.run()
  assert.equal(state.runs, 7, 'account B gets its own first attempt with the same vault and stamp')
  const accountB = importer.sequence
  assert.notEqual(accountB, accountA)
  assert.equal(accountB.tries, 1)
  for (let run = 0; run < 5; run += 1) await importer.run()
  assert.equal(state.runs, 12)
  assert.equal(accountB.tries, 6)
  state.account = 'A'
  await importer.run()
  assert.equal(state.runs, 12, 'returning to A cannot reset A\'s exhausted sequence')
  assert.equal(importer.sequence, accountA)
  assert.equal(accountA.tries, 6)
  state.account = 'B'
  await importer.run()
  assert.equal(state.runs, 12, 'returning to B cannot reset B\'s exhausted sequence either')
  assert.equal(importer.sequence, accountB)
  state.now += 600_000
  state.account = 'A'
  await importer.run()
  assert.equal(state.runs, 13, 'A gets one fresh attempt only after its own cooldown')
  assert.equal(accountA.tries, 1)
  assert.ok(importer.timer !== null, 'the fresh locked attempt has a retry timer')
  importer.attach(undefined, null)
  assert.equal(importer.timer, null, 'detaching clears the old target\'s timer')
})

await test('an arrival during the running sixth pass gets one coalesced real follow-up', async () => {
  let release = null
  const { state, importer, engine } = mockRetry((s) => {
    if (s.runs === 6) return new Promise((resolve) => { release = () => resolve(retryResult([{ path: 'A.md', reason: 'locked' }])) })
    if (s.stamp === 'arrived') { s.recovered = true; return { ...retryResult(), imported: 1 } }
    return retryResult([{ path: 'A.md', reason: 'locked' }])
  })
  for (let run = 0; run < 5; run += 1) await importer.run()
  const controller = new FanoteMigrationController()
  Object.assign(controller, {
    host: {}, engine, enabled: true,
    state: { ...controller.getState(), phase: 'finished', status: { enabled: true } },
    options: { importer, stragglerDelayMs: 5, sweepMs: 0 },
  })
  const sixth = importer.run()
  await until(() => state.runs === 6 && release !== null, 'sixth real pass is running')
  state.stamp = 'arrived' // the physical arrival; no later watcher event will be sent
  const coalesced = importer.run()
  controller.noteApplied({ written: [], importHint: true })
  await until(() => controller.stragglerBusy, 'migration flush met the running sixth pass')
  await pause(20)
  assert.equal(state.runs, 6, 'coalesced callers do not overlap the sixth pass')
  release()
  await Promise.all([sixth, coalesced])
  await until(() => state.runs === 7 && importer.running === null, 'one seventh pass ran after release')
  assert.equal(state.recovered, true, 'the arrival was really imported')
  await pause(50)
  assert.equal(state.runs, 7, 'run coalescing and migration flush produce no eighth pass')
  controller.attach(undefined, null)
  importer.attach(undefined, null)
})

await test('transient importer refusals retain delayed hints, in-flight arrivals, and recovery with sweepMs:0', async () => {
  for (const waiting of ['sync', 'not-allowed', 'disabled', 'conversion-open']) {
    let calls = 0, releaseSecond = null, recovered = false, imported = 0, modeChecks = 0, conversionCalls = 0
    const importer = { available: true, run: async () => {
      calls += 1
      if (calls === 2) await new Promise((resolve) => { releaseSecond = resolve })
      if (recovered) { imported += 1; return { waiting: null, imported: 1 } }
      return { waiting, imported: 0 }
    } }
    const engine = {
      getState: () => ({ status: 'idle', account: { accountId: 'A' }, vaultSync: true }),
      getSession: () => ({ accountId: 'A' }), vaultHasSyncHistory: async () => true,
      fanoteFormatState: async () => { modeChecks += 1; return { state: 'converted' } },
      uploadLimitBytes: async () => 0, whileQuiet: (body) => body(), markDeleted: () => undefined,
    }
    const host = { stragglers: async () => { conversionCalls += 1; return { converted: 0, duplicates: 0, removedPaths: [] } } }
    const controller = new FanoteMigrationController()
    Object.assign(controller, {
      host, engine, enabled: true,
      state: { ...controller.getState(), phase: 'finished', status: { enabled: true } },
      // Keep this older no-spin window shorter than the responsive base; the dedicated generation test below proves 5 ms.
      options: { importer, stragglerDelayMs: 250, retryMs: 250, sweepMs: 0 },
    })
    controller.noteApplied({ written: [], importHint: true })
    await until(() => calls === 1 && !controller.stragglerBusy, `${waiting}: first transient pass finished`)
    assert.equal(controller.stragglerPending, true, `${waiting}: the refused physical hint is retained`)
    assert.ok(controller.stragglerTimer !== null, `${waiting}: a delayed retry exists with sweepMs:0`)
    assert.ok(modeChecks >= 1, `${waiting}: the controller's converted-mode check passed`)
    assert.equal(conversionCalls, waiting === 'conversion-open' ? 1 : 0, `${waiting}: only conversion-open enters the host conversion`)
    await until(() => calls === 2 && releaseSecond !== null, `${waiting}: second transient pass is running`)
    controller.noteApplied({ written: [], importHint: true })
    const generation = controller.stragglerGeneration
    releaseSecond()
    await until(() => !controller.stragglerBusy, `${waiting}: second transient pass finished`)
    assert.equal(controller.stragglerPending, true, `${waiting}: the newer in-flight hint survives`)
    assert.equal(controller.stragglerGeneration, generation, `${waiting}: finishing the older pass does not clear the newer generation`)
    assert.ok(controller.stragglerTimer !== null)
    await pause(15)
    assert.equal(calls, 2, `${waiting}: transient completion defers instead of spinning`)
    recovered = true
    await until(() => calls === 3 && imported === 1, `${waiting}: recovery eventually imports`)
    assert.equal(controller.stragglerPending, false)
    assert.ok(modeChecks >= 3)
    assert.equal(conversionCalls, waiting === 'conversion-open' ? 2 : 0, `${waiting}: even a completed host handoff retains the standalone hint`)
    await pause(80)
    assert.equal(calls, 3, `${waiting}: definitive recovery leaves no retry loop`)
    controller.attach(undefined, null)
  }
})

await test('the default transient defer is responsive with sweepMs:0 and cannot spin', async () => {
  let calls = 0, recovered = false
  const times = []
  const importer = { available: true, run: async () => {
    calls += 1
    times.push(Date.now())
    return recovered ? { waiting: null, imported: 1 } : { waiting: 'sync', imported: 0 }
  } }
  const engine = { getState: () => ({ status: 'idle', account: null, vaultSync: false }), getSession: () => null, vaultHasSyncHistory: async () => false }
  const controller = new FanoteMigrationController()
  Object.assign(controller, {
    host: {}, engine, enabled: true,
    state: { ...controller.getState(), phase: 'finished', status: { enabled: true } },
    // Deliberately no retryMs: the normal straggler delay is the responsive default, even with sweeps disabled.
    options: { importer, stragglerDelayMs: 40, sweepMs: 0 },
  })
  controller.noteApplied({ written: [], importHint: true })
  await until(() => calls === 3 && !controller.stragglerBusy, 'two default-delay transient retries ran')
  assert.ok(times[1] - times[0] >= 25 && times[2] - times[1] >= 25, `retry gaps were ${times.map((time, index) => index ? time - times[index - 1] : 0).slice(1)}`)
  assert.equal(controller.stragglerPending, true)
  recovered = true
  await until(() => calls === 4 && !controller.stragglerBusy, 'the default-delay retained hint recovered')
  assert.equal(controller.stragglerPending, false)
  await pause(100)
  assert.equal(calls, 4, 'definitive recovery leaves no timer loop')
  controller.attach(undefined, null)
})

await test('persistent refusals back off to a cap and recovery resets the delay', async () => {
  let calls = 0, refuse = true
  const times = [], delays = []
  const importer = { available: true, run: async () => {
    calls += 1
    times.push(Date.now())
    return refuse ? { waiting: 'sync', imported: 0 } : { waiting: null, imported: 1 }
  } }
  const engine = { getState: () => ({ status: 'idle', account: null, vaultSync: false }), getSession: () => null, vaultHasSyncHistory: async () => false }
  const controller = new FanoteMigrationController()
  Object.assign(controller, {
    host: {}, engine, enabled: true,
    state: { ...controller.getState(), phase: 'finished', status: { enabled: true } },
    options: { importer, retryMs: 20, stragglerDelayMs: 5, sweepMs: 60 },
  })
  const schedule = controller.scheduleStragglerPass.bind(controller)
  controller.scheduleStragglerPass = (ms) => { delays.push(ms); schedule(ms) }
  controller.noteApplied({ written: [], importHint: true })
  await until(() => calls === 5 && !controller.stragglerBusy, 'five persistent transient passes finished')
  assert.deepEqual(delays.slice(0, 6), [5, 20, 40, 60, 60, 60], 'the requested delays double and then remain capped')
  const gaps = times.slice(1).map((time, index) => time - times[index])
  assert.ok(gaps[0] >= 15 && gaps[1] >= 30 && gaps[2] >= 45 && gaps[3] >= 45, `real retry gaps were ${gaps}`)
  assert.equal(controller.stragglerRetries, 5)
  refuse = false
  await until(() => calls === 6 && !controller.stragglerBusy, 'the persistent refusal recovered')
  assert.equal(controller.stragglerRetries, 0, 'definitive success resets backoff')
  assert.equal(controller.stragglerPending, false)
  refuse = true
  controller.noteApplied({ written: [], importHint: true })
  await until(() => calls === 7 && !controller.stragglerBusy, 'a new refusal after recovery used the first delay')
  assert.equal(delays[delays.length - 1], 20, 'recovery restarts at the responsive base delay, not the cap')
  assert.equal(controller.stragglerRetries, 1)
  refuse = false
  await until(() => calls === 8 && !controller.stragglerBusy, 'the second recovery finished')
  await pause(80)
  assert.equal(calls, 8, 'no hot loop remains after definitive recovery')
  controller.attach(undefined, null)
})

await test('a bare transient sweep does not manufacture a pending hint', async () => {
  let calls = 0
  const importer = { available: true, run: async () => { calls += 1; return { waiting: 'sync', imported: 0 } } }
  const engine = { getState: () => ({ status: 'idle', account: null, vaultSync: false }), getSession: () => null, vaultHasSyncHistory: async () => false }
  const controller = new FanoteMigrationController()
  Object.assign(controller, {
    host: {}, engine, enabled: true,
    state: { ...controller.getState(), phase: 'finished', status: { enabled: true } },
    options: { importer, retryMs: 5, sweepMs: 0 },
  })
  await controller.stragglerPass()
  assert.equal(calls, 1)
  assert.equal(controller.stragglerPending, false)
  assert.equal(controller.stragglerTimer, null)
  await pause(20)
  assert.equal(calls, 1, 'no physical hint means no self-created retry loop')
  controller.attach(undefined, null)
})

await test('other-vault cannot carry a hint across vaults and a new physical arrival re-hints', async () => {
  const root = fs.mkdtempSync(path.join(temporary, 'other-vault-hint-'))
  let vault = 'old', importCalls = 0, watcher = null
  const targets = []
  const importer = { available: true, run: async () => {
    importCalls += 1
    targets.push(vault)
    return importCalls === 1 ? { waiting: 'other-vault', imported: 0 } : { waiting: null, imported: 1 }
  } }
  const engine = {
    getState: () => ({ status: 'idle', vaultId: vault, account: null, vaultSync: false, failed: [] }),
    getSession: () => null, vaultHasSyncHistory: async () => false, heldLegacyPaths: () => [],
    whileQuiet: (body) => body(), markDeleted: () => undefined,
  }
  const host = { status: async () => ({ enabled: true, backups: [] }), setNewNotePolicy: async () => ({}) }
  const controller = new FanoteMigrationController()
  const options = { importer, stragglerDelayMs: 5, retryMs: 20, sweepMs: 0 }
  try {
    controller.attach(host, engine, true, options)
    Object.assign(controller, { state: { ...controller.getState(), phase: 'finished', status: { enabled: true } } })
    controller.noteApplied({ written: [], importHint: true })
    await until(() => importCalls === 1 && !controller.stragglerBusy, 'the old vault refused the hint')
    assert.equal(controller.stragglerPending, false, 'other-vault consumes only the old vault hint')
    vault = 'new'
    controller.attach(host, engine, true, options) // the App attach effect after switchVault()
    Object.assign(controller, { state: { ...controller.getState(), phase: 'finished', status: { enabled: true } } })
    await pause(30)
    assert.equal(importCalls, 1, 'attaching the new vault does not run the old hint')
    watcher = watchImports(root, (diff) => { if (diff.added.length) controller.noteApplied({ written: [], importHint: true }) }, { intervalMs: 3_600_000, healthyIntervalMs: 3_600_000 })
    await watcher.rescan()
    await pause(30)
    assert.equal(importCalls, 1, 'the new watcher baseline is silent')
    put(root, 'New.md', '# New vault arrival\n')
    await watcher.rescan()
    await until(() => importCalls === 2, 'the new vault physical arrival produces its own hint')
    assert.deepEqual(targets, ['old', 'new'])
    assert.equal(controller.stragglerPending, false)
  } finally {
    watcher?.stop()
    controller.attach(undefined, null)
  }
})

await test('conversion-open in an active start conversion flushes a newer hint after finishing', async () => {
  let importCalls = 0, batchCalls = 0, releaseBatch = null, imported = 0
  const importer = { available: true, run: async () => {
    importCalls += 1
    if (importCalls > 1) { imported += 1; return { waiting: null, imported: 1 } }
    return { waiting: 'conversion-open', imported: 0 }
  } }
  const host = {
    status: async () => ({ enabled: true, backups: [] }), setNewNotePolicy: async () => ({}),
    batch: async () => {
      batchCalls += 1
      await new Promise((resolve) => { releaseBatch = resolve })
      return { done: 0, total: 0, empty: true, finished: true, stopped: false, converted: 0, failed: 0, pending: 0, removedPaths: [] }
    },
  }
  const engine = {
    getState: () => ({ status: 'idle', vaultId: 'v', account: null, vaultSync: false, failed: [] }),
    getSession: () => null, vaultHasSyncHistory: async () => false, heldLegacyPaths: () => [],
    whileQuiet: (body) => body(), markDeleted: () => undefined,
  }
  const controller = new FanoteMigrationController()
  controller.attach(host, engine, true, { importer, sweepMs: 0, stragglerDelayMs: 5, retryMs: 20 })
  await pause(0)
  const starting = controller.start()
  await until(() => batchCalls === 1 && releaseBatch !== null, 'the active controller conversion is running')
  assert.equal(controller.running, true)
  assert.equal(controller.getState().phase, 'converting')
  controller.noteApplied({ written: [], importHint: true })
  releaseBatch()
  await starting
  await until(() => importCalls === 2 && imported === 1, 'start() finally flushed the newer hint')
  assert.equal(controller.running, false)
  assert.equal(controller.getState().phase, 'finished')
  assert.equal(controller.stragglerPending, false)
  controller.attach(undefined, null)
})

await test('an unconverted view retains one delayed hint until the view becomes converted', async () => {
  const view = { state: 'pending' }
  let calls = 0
  const importer = { available: true, run: async () => { calls += 1; return { waiting: null } } }
  const engine = {
    getState: () => ({ status: 'idle', account: { accountId: 'A' }, vaultSync: true }),
    getSession: () => ({ accountId: 'A' }), vaultHasSyncHistory: async () => true,
    fanoteFormatState: async () => view,
  }
  const controller = new FanoteMigrationController()
  Object.assign(controller, {
    host: {}, engine, enabled: true,
    state: { ...controller.getState(), phase: 'finished', status: { enabled: true } },
    options: { importer, stragglerDelayMs: 5, sweepMs: 500 },
  })
  controller.noteApplied({ written: [], importHint: true })
  await until(() => controller.stragglerTimer !== null && controller.lastPassAt > 0, 'first pass met the unconverted view')
  await pause(10)
  assert.equal(calls, 0)
  assert.equal(controller.stragglerPending, true, 'the early return retains the pending bit')
  assert.ok(controller.stragglerTimer !== null, 'a concrete delayed trigger remains')
  const retainedTimer = controller.stragglerTimer
  await pause(10)
  assert.equal(calls, 0, 'the retained hint does not spin while conversion is open')
  assert.equal(controller.stragglerTimer, retainedTimer)
  view.state = 'converted'
  await until(() => calls === 1, 'the retained hint runs when the view is converted')
  assert.equal(controller.stragglerPending, false)
  await pause(700)
  assert.equal(calls, 1, 'no second arrival and no repeated timer are needed')
  controller.attach(undefined, null)
})

await test('a blocked signed-out view retains one delayed hint without spinning', async () => {
  let history = true, calls = 0
  const importer = { available: true, run: async () => { calls += 1; return { waiting: null } } }
  const engine = {
    getState: () => ({ status: 'idle', account: null, vaultSync: false }),
    getSession: () => null, vaultHasSyncHistory: async () => history,
  }
  const controller = new FanoteMigrationController()
  Object.assign(controller, {
    host: {}, engine, enabled: true,
    state: { ...controller.getState(), phase: 'finished', status: { enabled: true } },
    options: { importer, stragglerDelayMs: 5, sweepMs: 500 },
  })
  controller.noteApplied({ written: [], importHint: true })
  await until(() => controller.lastPassAt > 0, 'first pass met the blocked view')
  assert.equal(calls, 0)
  assert.equal(controller.stragglerPending, true)
  assert.ok(controller.stragglerTimer !== null, 'blocked mode leaves a concrete delayed trigger')
  await pause(10)
  assert.equal(calls, 0, 'no immediate signed-out spin')
  history = false
  await until(() => calls === 1, 'the retained hint runs when import is allowed')
  assert.equal(controller.stragglerPending, false)
  await pause(700)
  assert.equal(calls, 1)
  controller.attach(undefined, null)
})

await test('two arrivals during a slow pass retain one follow-up hint', async () => {
  const controller = new FanoteMigrationController()
  Object.assign(controller, {
    host: {}, engine: { getState: () => ({ status: 'idle', account: null, vaultSync: false }), vaultHasSyncHistory: async () => false },
    enabled: true, state: { ...controller.getState(), phase: 'finished', status: { enabled: true } }, options: { stragglerDelayMs: 5, sweepMs: 0 },
  })
  let calls = 0, release = null
  controller.stragglers = async () => { calls += 1; if (calls === 1) await new Promise((resolve) => { release = resolve }); return { converted: 0, retry: false } }
  controller.noteApplied({ written: [], importHint: true })
  await until(() => calls === 1, 'first pass started')
  controller.noteApplied({ written: [], importHint: true })
  await pause(30)
  assert.equal(calls, 1, 'the second timer met the busy pass')
  release()
  await until(() => calls === 2, 'pending hint flushed after the active pass')
  await pause(30)
  assert.equal(calls, 2, 'the follow-up is coalesced, not a loop')
  controller.attach(undefined, null)
})

await test('an arrival during the finishing conversion flushes after start()', async () => {
  let calls = 0, release = null
  const importer = { available: true, run: async () => { calls += 1; if (calls === 1) await new Promise((resolve) => { release = resolve }); return { waiting: null } } }
  const host = { status: async () => ({ enabled: true, backups: [] }), setNewNotePolicy: async () => ({}), removed: async () => ({ paths: [] }) }
  const engine = { getState: () => ({ status: 'idle', account: null, vaultSync: false, vaultId: 'v' }), getSession: () => null, vaultHasSyncHistory: async () => false, heldLegacyPaths: () => [] }
  const controller = new FanoteMigrationController()
  controller.attach(host, engine, true, { importer, sweepMs: 0, stragglerDelayMs: 5 })
  await pause(0)
  const starting = controller.start()
  await until(() => calls === 1, 'conversion running')
  controller.noteApplied({ written: [], importHint: true })
  await pause(30)
  assert.equal(calls, 1, 'the hint met the running conversion')
  release(); await starting
  await until(() => calls === 2, 'pending hint flushed after finishing')
  controller.attach(undefined, null)
})

await test('an unknown zero-family side page stays untouched and cannot reset retry identity', async () => {
  const root = fs.mkdtempSync(path.join(temporary, 'unknown-side-page-'))
  const physical = createImporter({ appVersion: 'test', deviceName: 'unknown-side', settleMs: 0 })
  let history = false, realRuns = 0
  const engine = {
    getState: () => ({ status: 'idle', vaultId: 'unknown-side', account: null, vaultSync: false, failed: [], pendingLocal: 0, heldRemote: 0 }),
    getSession: () => null, vaultHasSyncHistory: async () => history, heldLegacyPaths: () => [],
    whileQuiet: (body) => body(), markDeleted: () => undefined,
  }
  const host = {
    pending: async () => physical.pending(root, { exclude: [] }),
    run: async () => { realRuns += 1; return physical.run(root, { exclude: [], synced: false }) },
    removed: async () => ({ paths: [] }),
  }
  const importer = new OldNotesImporter()
  importer.attach(host, engine, { busyAgainMs: 60_000, retryCooldownMs: 600_000, now: () => 1000 })
  try {
    const before = await host.pending()
    assert.equal(before.notes, 0)
    await importer.run() // settles the empty stamp without an import attempt
    history = true
    for (let attempt = 0; attempt < 6; attempt += 1) assert.equal((await importer.run()).waiting, 'not-allowed')
    const sequence = importer.sequence
    const exhaustedAt = sequence.exhaustedAt
    assert.equal(sequence.tries, 6)
    history = false
    const side = sidePageFamd('unknown-zero-family')
    put(root, '.fanotes/pdf-side/Unknown.pdf.famd', side)
    const after = await host.pending()
    const outcome = await importer.run()
    assert.equal(after.notes, 0, 'an unowned internal page is deliberately not an import family')
    assert.equal(after.stamp, before.stamp, 'a non-actionable internal page does not change retry identity')
    assert.equal(outcome.imported, 0)
    assert.equal(realRuns, 0, 'the zero-family early return is intentional and safe')
    assert.equal(importer.sequence, sequence)
    assert.equal(sequence.tries, 6)
    assert.equal(sequence.exhaustedAt, exhaustedAt)
    assert.equal(fs.readFileSync(path.join(root, '.fanotes/pdf-side/Unknown.pdf.famd'), 'utf8'), side, 'the unknown page stays byte for byte')
  } finally {
    importer.attach(undefined, null)
  }
})

await test('a history-known side page arrives during cooldown and imports', async () => {
  const root = fs.mkdtempSync(path.join(temporary, 'known-side-page-'))
  put(root, 'A.pdf', PDF)
  const physical = createImporter({ appVersion: 'test', deviceName: 'known-side', settleMs: 0 })
  assert.equal((await physical.run(root, { exclude: [], synced: false })).imported, 1) // writes the ownership history
  const archivedAt = new Date(T0)
  fs.utimesSync(path.join(root, 'A.fanote'), archivedAt, archivedAt) // outside joinFor's 15 s quiet period
  put(root, 'B.md', '# B\n')
  let refuse = true, realRuns = 0
  const engine = {
    getState: () => ({ status: 'idle', vaultId: 'known-side', account: null, vaultSync: false, failed: [], pendingLocal: 0, heldRemote: 0 }),
    getSession: () => null, vaultHasSyncHistory: async () => false, heldLegacyPaths: () => [],
    whileQuiet: (body) => body(), markDeleted: () => undefined,
  }
  const host = {
    pending: async () => physical.pending(root, { exclude: [] }),
    run: async () => {
      if (refuse) return { waiting: 'conversion-open' }
      realRuns += 1
      return physical.run(root, { exclude: [], synced: false })
    },
    removed: async () => ({ paths: [] }),
  }
  const importer = new OldNotesImporter()
  importer.attach(host, engine, { busyAgainMs: 60_000, retryCooldownMs: 600_000, now: () => 1000 })
  try {
    const before = await host.pending()
    assert.equal(before.notes, 1)
    for (let attempt = 0; attempt < 6; attempt += 1) await importer.run()
    assert.equal(importer.sequence.tries, 6)
    assert.equal(realRuns, 0)
    refuse = false
    put(root, '.fanotes/pdf-side/A.pdf.famd', sidePageFamd('known-side'))
    const after = await host.pending()
    assert.equal(after.notes, 2, 'B.md and the history-known side page are both actionable')
    const outcome = await importer.run()
    assert.notEqual(after.stamp, before.stamp)
    assert.equal(realRuns, 1, 'the known arrival bypasses the exhausted same-stamp cooldown')
    assert.equal(outcome.imported, 1, 'B.md imports')
    assert.equal(outcome.duplicates, 1, `the known page joins A.fanote: ${JSON.stringify({ outcome, files: walk(root) })}`)
    assert.ok((await (await openArchive(root, 'A.fanote')).readAll()).has('side-pages.famd'))
    assert.equal(has(root, 'B.fanote'), true)
    assert.equal(has(root, 'B.md'), false)
    assert.equal(has(root, '.fanotes/pdf-side/A.pdf.famd'), false)
  } finally {
    importer.attach(undefined, null)
  }
})

await test('a new physical side page changes the retry stamp and imports during cooldown', async () => {
  const root = fs.mkdtempSync(path.join(temporary, 'side-page-stamp-'))
  put(root, 'A.pdf', PDF)
  const physical = createImporter({ appVersion: 'test', deviceName: 'side-stamp', settleMs: 0 })
  let now = 1000, refuse = true, refusals = 0, realRuns = 0
  const engine = {
    getState: () => ({ status: 'idle', vaultId: 'side-stamp', account: null, vaultSync: false, failed: [], pendingLocal: 0, heldRemote: 0 }),
    getSession: () => null, vaultHasSyncHistory: async () => false, heldLegacyPaths: () => [],
    whileQuiet: (body) => body(), markDeleted: () => undefined,
  }
  const host = {
    pending: async () => physical.pending(root, { exclude: [] }),
    run: async () => {
      if (refuse) { refusals += 1; return { waiting: 'conversion-open' } }
      realRuns += 1
      return physical.run(root, { exclude: [], synced: false })
    },
    removed: async () => ({ paths: [] }),
  }
  const importer = new OldNotesImporter()
  importer.attach(host, engine, { busyAgainMs: 60_000, retryCooldownMs: 600_000, now: () => now })
  try {
    const before = await host.pending()
    assert.equal(before.notes, 1)
    for (let attempt = 0; attempt < 6; attempt += 1) assert.equal((await importer.run()).waiting, 'conversion-open')
    assert.equal(refusals, 6)
    assert.equal(realRuns, 0)
    assert.equal(importer.sequence.tries, 6)
    refuse = false
    put(root, '.fanotes/pdf-side/A.pdf.famd', sidePageFamd('loose-pdf-side'))
    const after = await host.pending()
    const outcome = await importer.run()
    assert.equal(realRuns, 1, `the side-page arrival must bypass cooldown: before=${before.stamp} after=${after.stamp}`)
    assert.notEqual(after.stamp, before.stamp, 'physical PDF-side identity is part of the pre-pass stamp')
    assert.equal(outcome.imported, 1)
    const archive = await openArchive(root, 'A.fanote')
    assert.ok((await archive.readAll()).has('side-pages.famd'), 'the arriving page is imported with its loose PDF')
    assert.equal(has(root, 'A.pdf'), false)
    assert.equal(has(root, '.fanotes/pdf-side/A.pdf.famd'), false)
  } finally {
    importer.attach(undefined, null)
  }
})

await test('the importer\'s own side-page restorations keep one bounded stamp', async () => {
  const root = fs.mkdtempSync(path.join(temporary, 'side-page-rollback-'))
  const relative = '.fanotes/pdf-side/A.pdf.famd'
  const absolute = path.join(root, '.fanotes/pdf-side/A.pdf.famd')
  const side = sidePageFamd('rollback-side')
  put(root, 'A.pdf', PDF)
  put(root, relative, side)
  const physical = createImporter({ appVersion: 'test', deviceName: 'side-rollback', settleMs: 0, quietMs: 0 })
  const originalCreateReadStream = fs.createReadStream, originalLink = fs.promises.link
  let now = 1000, realRuns = 0, restorations = 0
  const stamps = []
  const engine = {
    getState: () => ({ status: 'idle', vaultId: 'side-rollback', account: null, vaultSync: false, failed: [], pendingLocal: 0, heldRemote: 0 }),
    getSession: () => null, vaultHasSyncHistory: async () => false, heldLegacyPaths: () => [],
    whileQuiet: (body) => body(), markDeleted: () => undefined,
  }
  const host = {
    pending: async () => { const answer = await physical.pending(root, { exclude: [] }); stamps.push(answer.stamp); return answer },
    run: async () => { realRuns += 1; return physical.run(root, { exclude: [], synced: false }) },
    removed: async () => ({ paths: [] }),
  }
  const importer = new OldNotesImporter()
  importer.attach(host, engine, { busyAgainMs: 60_000, retryCooldownMs: 600_000, now: () => now })
  fs.createReadStream = (target, ...args) => {
    if (String(target).includes(`${path.sep}.leaving${path.sep}`) && path.basename(String(target)) === 'A.pdf.famd') {
      const stream = new Readable({ read() {} })
      process.nextTick(() => stream.emit('error', Object.assign(new Error('synthetic side-page read lock'), { code: 'EBUSY' })))
      return stream
    }
    return originalCreateReadStream.call(fs, target, ...args)
  }
  fs.promises.link = async (from, to) => {
    if (String(from).includes(`${path.sep}.leaving${path.sep}`) && path.basename(String(from)) === 'A.pdf.famd' && String(to) === absolute) restorations += 1
    return originalLink.call(fs.promises, from, to)
  }
  try {
    for (let attempt = 0; attempt < 6; attempt += 1) await importer.run()
    assert.equal(realRuns, 6)
    assert.equal(importer.sequence.tries, 6)
    const exhaustedAt = importer.sequence.exhaustedAt
    now += 300_000
    for (let hint = 0; hint < 3; hint += 1) await importer.run()
    assert.equal(realRuns, 6, 'restored side-page hints cannot restart the bounded sequence')
    assert.equal(importer.sequence.exhaustedAt, exhaustedAt)
    assert.ok(restorations >= 6, `real putBack restorations happened: ${restorations}`)
    assert.equal(new Set(stamps).size, 1, `own removal/restoration changed the stamp: ${[...new Set(stamps)]}`)
    assert.ok(fs.readFileSync(path.join(root, 'A.pdf')).equals(PDF))
    assert.equal(fs.readFileSync(absolute, 'utf8'), side)
  } finally {
    fs.createReadStream = originalCreateReadStream
    fs.promises.link = originalLink
    importer.attach(undefined, null)
  }
})

await test('hidden delayed restoration hints keep one bounded retry sequence', async () => {
  const A = createDevice('bounded-stamp')
  const originalRename = fs.promises.rename, originalLink = fs.promises.link, dateNow = Date.now
  let watcher = null, hints = 0, restorations = 0
  try {
    await A.engine.start()
    await A.controller.start()
    assert.equal(A.controller.getState().phase, 'finished', A.controller.getState().message)
    put(A.root, 'Rollback.md', '# Rollback\n')
    put(A.root, 'Rollback.famd', '---\nfanotes: 1\n---\n# Rollback\n')
    A.importer.attach(A.ipc, A.engine, { sharedRoots: async () => [], busyAgainMs: 40 })
    watcher = watchImports(A.root, (diff) => { if (diff.added.length) { hints += 1; A.controller.noteApplied({ written: [], importHint: true }) } })
    await watcher.rescan()
    watcher.setActive(false) // hidden, no fs.watch: only the explicit delayed rescans below
    fs.promises.rename = async (from, to) => {
      if (path.basename(from) === 'Rollback.famd' && String(to).includes(`${path.sep}.leaving${path.sep}`)) {
        await watcher.rescan() // record the removal before rollback
        throw Object.assign(new Error('persistent synthetic removal lock'), { code: 'EBUSY' })
      }
      return originalRename.call(fs.promises, from, to)
    }
    fs.promises.link = async (from, to) => {
      if (path.basename(from) === 'Rollback.md' && String(from).includes(`${path.sep}.leaving${path.sep}`) && to === path.join(A.root, 'Rollback.md')) restorations += 1
      return originalLink.call(fs.promises, from, to)
    }
    A.controller.noteApplied({ written: [], importHint: true })
    let seen = 0
    for (let wait = 0; wait < 400 && A.runs.length < 6; wait += 1) {
      if (A.runs.length !== seen) {
        seen = A.runs.length
        if (seen === 1) Date.now = () => dateNow() + 300_001 // beyond the rejected markers' lifetime
        await watcher.rescan()
      }
      await pause(5)
    }
    await watcher.rescan()
    assert.equal(A.runs.length, 6, 'restoration hints continue, but never restart, the bounded sequence')
    assert.ok(restorations >= 6, `real rollbacks happened: ${restorations}`)
    assert.ok(hints > 0, 'restorations are not hidden by path/signature markers')
    await pause(150)
    assert.equal(A.runs.length, 6, 'same-stamp hints after the budget cannot run a seventh pass')
    assert.deepEqual([fs.readFileSync(path.join(A.root, 'Rollback.md'), 'utf8'), fs.readFileSync(path.join(A.root, 'Rollback.famd'), 'utf8')], ['# Rollback\n', '---\nfanotes: 1\n---\n# Rollback\n'])
  } finally {
    Date.now = dateNow
    fs.promises.rename = originalRename
    fs.promises.link = originalLink
    watcher?.stop()
    A.importer.attach(undefined, null)
    A.engine.dispose()
  }
})

await test('external replacement after a failed rollback survives either scan ordering', async () => {
  for (const mode of ['before', 'after']) {
    const dir = fs.mkdtempSync(path.join(temporary, `rollback-${mode}-`))
    const file = path.join(dir, 'Rollback.famd'), aside = path.join(dir, '.aside.famd')
    fs.writeFileSync(file, 'original')
    let stamp = 'original', runs = 0, hints = 0, observed = null, watcher = null
    const importer = new OldNotesImporter()
    const engine = { getState: () => ({ status: 'disabled', vaultId: mode, account: null, vaultSync: false, failed: [] }), getSession: () => null, vaultHasSyncHistory: async () => false, heldLegacyPaths: () => [], whileQuiet: (body) => body(), markDeleted: () => undefined }
    const result = (left) => ({ imported: 0, conflicts: 0, duplicates: 0, renamed: [], left, more: false, removedPaths: [], backup: null })
    const host = {
      pending: async () => ({ notes: 1, stamp, unfinished: false }), removed: async () => ({ paths: [] }),
      run: async () => {
        runs += 1
        if (runs > 1) { observed = fs.readFileSync(file, 'utf8'); return result([]) }
        fs.renameSync(file, aside)
        if (mode === 'after') await watcher.rescan() // baseline the removal before rollback
        fs.renameSync(aside, file)
        return result([{ path: 'Rollback.famd', reason: 'locked' }])
      },
    }
    watcher = watchImports(dir, (diff) => { if (diff.added.length) { hints += 1; void importer.run() } }, { intervalMs: 3600000, healthyIntervalMs: 3600000 })
    importer.attach(host, engine, { busyAgainMs: 100 })
    try {
      await watcher.rescan()
      await importer.run()
      fs.writeFileSync(file, 'external bytes')
      const when = new Date(Date.now() + 1000); fs.utimesSync(file, when, when)
      stamp = 'external'
      await watcher.rescan()
      assert.equal(hints, mode === 'after' ? 1 : 0, `${mode}: only an observed removal makes the replacement an addition`)
      await until(() => runs === 2, `${mode}: changed-stamp retry read the replacement`)
      assert.equal(observed, 'external bytes')
    } finally {
      watcher.stop()
      importer.attach(undefined, null)
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

await test('review: every deferred importer outcome carries explicit retry metadata', async () => {
  for (const [kind, expected] of [
    ['permission', true], ['shares', true], ['pending-disabled', true], ['pending-error-suppressed', true],
    ['conversion-open', true], ['other-vault', false], ['locked', true], ['damaged', false],
    ['unfinished', true], ['success', false], ['cooldown', true], ['no-notes', false],
  ]) {
    const { state, importer } = mockRetry((s) => {
      if (kind === 'conversion-open' || kind === 'other-vault') return { waiting: kind }
      if (kind === 'locked' || kind === 'cooldown') return retryResult([{ path: 'A.md', reason: 'locked' }])
      if (kind === 'damaged') return retryResult([{ path: 'A.md', reason: 'damaged' }])
      if (kind === 'success') return { ...retryResult(), imported: 1 }
      return retryResult()
    }, (s) => kind === 'pending-disabled' ? { waiting: 'disabled' } : kind === 'pending-error-suppressed' ? { error: { code: 'failed', message: 'synthetic pending error' } } : { notes: s.notes, stamp: s.stamp, unfinished: s.unfinished })
    try {
      if (kind === 'permission') state.history = true
      if (kind === 'shares') state.shared = null
      if (kind === 'unfinished') state.unfinished = true
      if (kind === 'no-notes') state.notes = 0
      if (kind === 'cooldown' || kind === 'pending-error-suppressed') {
        for (let attempt = 0; attempt < 6; attempt += 1) await importer.run().catch(() => undefined)
      }
      const outcome = await importer.run()
      assert.equal(outcome.retry, expected, `${kind}: ${JSON.stringify(outcome)}`)
    } finally {
      importer.attach(undefined, null)
    }
  }
})

await test('review: cooldown suppression and retryable leftovers retain the real controller hint', async () => {
  for (const kind of ['sync', 'locked']) {
    let recovered = false
    const { state, importer, engine } = mockRetry(() => recovered ? { ...retryResult(), imported: 1 } : kind === 'sync' ? { waiting: 'sync' } : retryResult([{ path: 'A.md', reason: 'locked' }]))
    const controller = new FanoteMigrationController()
    try {
      for (let attempt = 0; attempt < 6; attempt += 1) await importer.run()
      assert.equal(state.runs, 6, kind)
      assert.equal(importer.sequence.tries, 6, kind)
      const outcomes = []
      const run = importer.run.bind(importer)
      importer.run = (explicit = false) => {
        const answer = run(explicit)
        void answer.then((outcome) => outcomes.push(outcome), () => undefined)
        return answer
      }
      Object.assign(controller, {
        host: {}, engine, enabled: true,
        state: { ...controller.getState(), phase: 'finished', status: { enabled: true } },
        options: { importer, stragglerDelayMs: 1, retryMs: 60_000, sweepMs: 0 },
      })
      controller.noteApplied({ written: [], importHint: true })
      await until(() => outcomes.length >= 1 && !controller.stragglerBusy, `${kind}: the suppressed controller pass finished`)
      assert.equal(state.runs, 6, `${kind}: suppression executes no seventh real run`)
      assert.equal(outcomes[0].waiting, null, kind)
      assert.equal(controller.stragglerPending, true, `${kind}: waiting:null suppression is not definitive success`)
      assert.ok(controller.stragglerTimer !== null, `${kind}: a bounded later trigger remains with sweepMs:0`)
      assert.equal(outcomes[0].retry, true, `${kind}: suppression has explicit deferred metadata`)
      recovered = true
      state.now += 600_000
      await controller.stragglerPass() // fire the retained trigger deterministically instead of waiting 60 s
      assert.equal(state.runs, 7, `${kind}: the cleared refusal recovers after cooldown`)
      assert.equal(controller.stragglerPending, false, kind)
    } finally {
      controller.attach(undefined, null)
      importer.attach(undefined, null)
    }
  }
})

await test('review: a coalesced caller retains its hint when the follow-up is suppressed', async () => {
  let release = null, blockSixth = false
  const { state, importer, engine } = mockRetry((s) => {
    if (s.runs === 6 && blockSixth) return new Promise((resolve) => { release = () => resolve({ ...retryResult(), imported: 1 }) })
    if (s.runs < 6) return retryResult([{ path: 'A.md', reason: 'locked' }])
    return { ...retryResult(), imported: 1 }
  })
  const controller = new FanoteMigrationController()
  try {
    for (let attempt = 0; attempt < 5; attempt += 1) await importer.run()
    blockSixth = true
    const sixth = importer.run()
    await until(() => state.runs === 6 && release !== null, 'the sixth real pass is running')
    const coalesced = importer.run()
    Object.assign(controller, {
      host: {}, engine, enabled: true,
      state: { ...controller.getState(), phase: 'finished', status: { enabled: true } },
      // The initial hint is responsive; a retained refusal must not spin while this test inspects it.
      options: { importer, stragglerDelayMs: 1, retryMs: 60_000, sweepMs: 0 },
    })
    controller.noteApplied({ written: [], importHint: true })
    await until(() => controller.stragglerBusy, 'the controller caller joined the running sixth pass')
    state.unfinished = true // the follow-up bypasses the settled return, then meets the exhausted cooldown
    release()
    const [current, joined] = await Promise.all([sixth, coalesced])
    await until(() => state.pendingCalls >= 7 && importer.running === null, 'the coalesced follow-up was suppressed')
    await pause(10)
    assert.equal(state.runs, 6, 'neither the current pass nor its suppressed follow-up executes a seventh run')
    assert.equal(joined.retry, true, 'the caller joining the current pass receives its own deferred outcome')
    assert.equal(current.retry, false, 'the current definitive pass remains definitive for its original caller')
    assert.equal(controller.stragglerPending, true, 'the controller does not clear its hint on the current outcome')
    assert.ok(controller.stragglerTimer !== null, 'the retained coalesced hint has a bounded later trigger')
  } finally {
    release?.()
    controller.attach(undefined, null)
    importer.attach(undefined, null)
  }
})

await test('review: controller hints are invalidated by account and vault identity before the timer fires', async () => {
  for (const next of [{ vault: 'v', account: 'B' }, { vault: 'v', account: null }, { vault: 'other', account: 'A' }]) {
    let vault = 'v', account = 'A'
    const calls = []
    const importer = { available: true, run: async () => { calls.push([vault, account]); return { waiting: null, retry: false, imported: 1 } } }
    const engine = {
      getState: () => ({ status: 'idle', vaultId: vault, account: account ? { accountId: account } : null, vaultSync: false, failed: [], pendingLocal: 0, heldRemote: 0 }),
      getSession: () => account ? { accountId: account } : null, vaultHasSyncHistory: async () => false, heldLegacyPaths: () => [],
      whileQuiet: (body) => body(), markDeleted: () => undefined,
    }
    const host = { status: async () => ({ enabled: true, backups: [] }), setNewNotePolicy: async () => ({}) }
    const controller = new FanoteMigrationController()
    const options = { importer, stragglerDelayMs: 20, retryMs: 5, sweepMs: 0 }
    try {
      controller.attach(host, engine, true, options)
      await until(() => controller.getState().status?.enabled === true, 'initial attach refreshed')
      Object.assign(controller, { state: { ...controller.getState(), phase: 'finished' } })
      controller.noteApplied({ written: [], importHint: true })
      const generation = controller.stragglerGeneration
      vault = next.vault; account = next.account
      // Same host, engine object, enabled flag and options: only vault/account identity changed.
      controller.attach(host, engine, true, options)
      assert.equal(controller.stragglerPending, false, JSON.stringify(next))
      assert.equal(controller.stragglerTimer, null, JSON.stringify(next))
      assert.equal(controller.stragglerRetries, 0, JSON.stringify(next))
      assert.equal(controller.stragglerGeneration, generation + 1, JSON.stringify(next))
      await pause(40)
      assert.equal(calls.length, 0, `${JSON.stringify(next)}: the old timer cannot execute under the new identity`)
      Object.assign(controller, { state: { ...controller.getState(), phase: 'finished' } })
      controller.noteApplied({ written: [], importHint: true })
      await until(() => calls.length === 1, `${JSON.stringify(next)}: the new identity gets its own physical hint`)
      assert.deepEqual(calls, [[next.vault, next.account]])
    } finally {
      controller.attach(undefined, null)
    }
  }
})

await test('review: an old in-flight pass cannot recreate state after A to B to A', async () => {
  let account = 'A', release = null
  const calls = []
  const importer = { available: true, run: async () => {
    calls.push(account)
    if (calls.length === 1) await new Promise((resolve) => { release = resolve })
    return calls.length === 1 ? { waiting: 'sync', retry: true, imported: 0 } : { waiting: null, retry: false, imported: 1 }
  } }
  const engine = {
    getState: () => ({ status: 'idle', vaultId: 'v', account: { accountId: account }, vaultSync: false, failed: [], pendingLocal: 0, heldRemote: 0 }),
    getSession: () => ({ accountId: account }), vaultHasSyncHistory: async () => false, heldLegacyPaths: () => [],
    whileQuiet: (body) => body(), markDeleted: () => undefined,
  }
  const host = { status: async () => ({ enabled: true, backups: [] }), setNewNotePolicy: async () => ({}) }
  const controller = new FanoteMigrationController()
  const options = { importer, stragglerDelayMs: 5, retryMs: 60_000, sweepMs: 0 }
  try {
    controller.attach(host, engine, true, options)
    await until(() => controller.getState().status?.enabled === true, 'attach refreshed')
    Object.assign(controller, { state: { ...controller.getState(), phase: 'finished' } })
    controller.noteApplied({ written: [], importHint: true })
    const pass = controller.stragglerPass()
    await until(() => calls.length === 1 && release !== null, 'the old-account pass is in flight')
    account = 'B'; controller.attach(host, engine, true, options)
    account = 'A'; controller.attach(host, engine, true, options)
    release()
    await pass
    await pause(20)
    assert.equal(calls.length, 1, 'the old completion did not run another pass')
    assert.equal(controller.stragglerPending, false, 'the old completion did not recreate the cleared hint')
    assert.equal(controller.stragglerTimer, null, 'the old completion did not recreate a timer')
  } finally {
    release?.()
    controller.attach(undefined, null)
  }
})

await test('review: an in-flight pass notices a raw account change even before any attach effect', async () => {
  let account = 'A', release = null
  const calls = []
  const importer = { available: true, run: async () => {
    calls.push(account)
    if (calls.length === 1) await new Promise((resolve) => { release = resolve })
    return { waiting: 'sync', retry: true, imported: 0 }
  } }
  const engine = {
    getState: () => ({ status: 'idle', vaultId: 'v', account: { accountId: account }, vaultSync: false, failed: [], pendingLocal: 0, heldRemote: 0 }),
    getSession: () => ({ accountId: account }), vaultHasSyncHistory: async () => false, heldLegacyPaths: () => [],
    whileQuiet: (body) => body(), markDeleted: () => undefined,
  }
  const host = { status: async () => ({ enabled: true, backups: [] }), setNewNotePolicy: async () => ({}) }
  const controller = new FanoteMigrationController()
  try {
    controller.attach(host, engine, true, { importer, stragglerDelayMs: 5, retryMs: 60_000, sweepMs: 0 })
    await until(() => controller.getState().status?.enabled === true, 'attach refreshed')
    Object.assign(controller, { state: { ...controller.getState(), phase: 'finished' } })
    controller.noteApplied({ written: [], importHint: true })
    const pass = controller.stragglerPass()
    await until(() => calls.length === 1 && release !== null, 'the A pass is in flight')
    account = 'B' // deliberately no attach/reidentify call before the old pass completes
    release()
    await pass
    await pause(20)
    assert.equal(calls.length, 1)
    assert.equal(controller.stragglerPending, false, 'the raw identity change clears the old hint at the completion checkpoint')
    assert.equal(controller.stragglerTimer, null, 'the raw identity change leaves no old timer')
  } finally {
    release?.()
    controller.attach(undefined, null)
  }
})

await test('review: a fresh maybeStart adopts the current account and vault without a duplicate attach', async () => {
  let vault = null, account = null
  const calls = []
  const importer = { available: true, run: async () => { calls.push([vault, account]); return { waiting: null, retry: false, imported: 0 } } }
  const engine = {
    getState: () => ({ status: 'idle', vaultId: vault, account: account ? { accountId: account } : null, vaultSync: false, failed: [], pendingLocal: 0, heldRemote: 0 }),
    getSession: () => account ? { accountId: account } : null, vaultHasSyncHistory: async () => false, heldLegacyPaths: () => [],
    whileQuiet: (body) => body(), markDeleted: () => undefined,
  }
  const host = { status: async () => ({ enabled: true, backups: [] }), setNewNotePolicy: async () => ({}) }
  const controller = new FanoteMigrationController()
  try {
    controller.attach(host, engine, true, { importer, sweepMs: 0 })
    await until(() => controller.getState().status?.enabled === true, 'initial attach refreshed')
    vault = 'v'; account = 'B'
    await controller.maybeStart()
    assert.deepEqual(calls, [['v', 'B']], 'the fresh call runs under the new identity, not the attachment-time null identity')
    assert.equal(controller.getState().phase, 'finished')
  } finally {
    controller.attach(undefined, null)
  }
})

await test('review: the App migration attach effect follows both vault identity dependencies', () => {
  const source = fs.readFileSync(path.join(appRoot, 'src/App.tsx'), 'utf8')
  const start = source.indexOf('fanoteMigration.attach(')
  const end = source.indexOf('// Whether new notes may be archives', start)
  assert.ok(start >= 0 && end > start, 'the migration attach effect was found')
  const effect = source.slice(start, end)
  assert.match(effect, /syncState\.vaultId/u, 'vault id changes reattach even when every other dependency is unchanged')
  assert.match(effect, /bootstrap\?\.vaultPath|bootstrap\.vaultPath/u, 'vault path changes reattach even when every other dependency is unchanged')
})

await test('review: recovery without a new physical hint cannot reset an exhausted null stamp', async () => {
  let mode = 'disabled'
  const { state, importer } = mockRetry(() => ({ ...retryResult(), imported: 1 }), () => mode === 'disabled' ? { waiting: 'disabled' } : { notes: 1, stamp: 'recovered', unfinished: false })
  try {
    for (let attempt = 0; attempt < 6; attempt += 1) await importer.run()
    assert.equal(state.runs, 0)
    assert.equal(importer.sequence.stamp, null)
    assert.equal(importer.sequence.tries, 6)
    const exhaustedAt = importer.sequence.exhaustedAt
    mode = 'recovered'
    for (let cycle = 0; cycle < 3; cycle += 1) {
      const recovered = await importer.run()
      assert.equal(state.runs, 0, 'a scan recovery alone is not a new physical arrival')
      assert.equal(recovered.retry, true, 'suppressed recovery remains explicitly deferred')
      assert.equal(importer.sequence.stamp, null, 'a suppressed scan does not commit retry identity')
      assert.equal(importer.sequence.tries, 6)
      assert.equal(importer.sequence.exhaustedAt, exhaustedAt)
      mode = 'disabled'
      await importer.run()
      assert.equal(importer.sequence.exhaustedAt, exhaustedAt, 'alternating errors do not extend or reset cooldown')
      mode = 'recovered'
    }
  } finally {
    importer.attach(undefined, null)
  }
})

await test('review: a dedicated physical hint releases an exhausted null stamp for one real attempt', async () => {
  let mode = 'disabled'
  const { state, importer, engine } = mockRetry((s) => { s.recovered = true; return { ...retryResult(), imported: 1 } }, () => mode === 'disabled' ? { waiting: 'disabled' } : { notes: 1, stamp: 'recovered', unfinished: false })
  const controller = new FanoteMigrationController()
  try {
    for (let attempt = 0; attempt < 6; attempt += 1) await importer.run()
    assert.equal(importer.sequence.stamp, null)
    assert.equal(importer.sequence.tries, 6)
    mode = 'recovered'
    Object.assign(controller, {
      host: {}, engine, enabled: true,
      state: { ...controller.getState(), phase: 'finished', status: { enabled: true } },
      options: { importer, stragglerDelayMs: 60_000, retryMs: 60_000, sweepMs: 0 },
    })
    controller.noteApplied({ written: [], importHint: true })
    await controller.stragglerPass()
    assert.equal(state.runs, 1, 'the genuine physical arrival bypasses the exhausted null sequence')
    assert.equal(state.recovered, true, 'the arrival reached a real host run')
    assert.equal(importer.sequence.stamp, 'recovered', 'the consumed attempt commits its pre-pass stamp')
    assert.equal(importer.sequence.tries, 1)
    assert.equal(controller.stragglerPending, false)
  } finally {
    controller.attach(undefined, null)
    importer.attach(undefined, null)
  }
})

await test('review: only the dedicated importHint path notifies physical-arrival identity', () => {
  let physicalHints = 0
  const importer = { available: true, physicalHint: () => { physicalHints += 1 }, run: async () => ({ waiting: null, retry: false, imported: 0 }) }
  const engine = { getState: () => ({ status: 'idle', account: null, vaultSync: false }), getSession: () => null, vaultHasSyncHistory: async () => false }
  const controller = new FanoteMigrationController()
  try {
    Object.assign(controller, {
      host: {}, engine, enabled: true,
      state: { ...controller.getState(), phase: 'finished', status: { enabled: true } },
      options: { importer, stragglerDelayMs: 60_000, sweepMs: 0 },
    })
    controller.noteApplied({ written: ['A.famd'] }) // an ordinary legacy-note notification/autosave path
    assert.equal(physicalHints, 0, 'ordinary noteApplied does not reset importer arrival identity')
    controller.noteApplied({ written: [], importHint: true })
    assert.equal(physicalHints, 1, 'only the physical added-only hint notifies the importer')
  } finally {
    controller.attach(undefined, null)
  }
})

await test('review: active start propagates a transient importer outcome into bounded recovery', async () => {
  let calls = 0, recovered = false
  const importer = { available: true, run: async () => {
    calls += 1
    return recovered ? { waiting: null, retry: false, imported: 1 } : { waiting: 'sync', retry: true, imported: 0 }
  } }
  const engine = {
    getState: () => ({ status: 'idle', vaultId: 'v', account: { accountId: 'A' }, vaultSync: true, failed: [], pendingLocal: 0, heldRemote: 0 }),
    getSession: () => ({ accountId: 'A' }), vaultHasSyncHistory: async () => true, heldLegacyPaths: () => [],
    fanoteFormatState: async () => ({ state: 'converted' }), syncNow: async () => undefined, uploadLimitBytes: async () => 0,
    whileQuiet: (body) => body(), markDeleted: () => undefined,
  }
  const host = { status: async () => ({ enabled: true, backups: [] }), setNewNotePolicy: async () => ({}) }
  const controller = new FanoteMigrationController()
  try {
    controller.attach(host, engine, true, { importer, stragglerDelayMs: 5, retryMs: 20, sweepMs: 0 })
    await until(() => controller.getState().status?.enabled === true, 'attach refreshed')
    await controller.start()
    assert.equal(calls, 1, 'start was the only trigger')
    assert.equal(controller.getState().phase, 'finished')
    assert.equal(controller.stragglerPending, true, 'the transient start outcome retains recovery even without noteApplied')
    assert.ok(controller.stragglerTimer !== null, 'active start schedules a concrete retry with sweepMs:0')
    recovered = true
    await until(() => calls === 2 && !controller.stragglerBusy, 'the retained active-start hint recovered')
    assert.equal(controller.stragglerPending, false)
    await pause(60)
    assert.equal(calls, 2, 'definitive recovery leaves no active-start retry loop')
  } finally {
    controller.attach(undefined, null)
  }
})

await test('review: an older refusal cannot replace a newer generation timer or backoff count', async () => {
  let calls = 0, block = false, release = null
  const importer = { available: true, run: async () => {
    calls += 1
    if (block) await new Promise((resolve) => { release = resolve })
    return { waiting: 'sync', retry: true, imported: 0 }
  } }
  const engine = { getState: () => ({ status: 'idle', account: null, vaultSync: false }), getSession: () => null, vaultHasSyncHistory: async () => false }
  const controller = new FanoteMigrationController()
  const delays = []
  try {
    Object.assign(controller, {
      host: {}, engine, enabled: true,
      state: { ...controller.getState(), phase: 'finished', status: { enabled: true } },
      options: { importer, retryMs: 20, stragglerDelayMs: 5, sweepMs: 60 },
    })
    const schedule = controller.scheduleStragglerPass.bind(controller)
    // Record the requested delay, but keep the real timer long enough that every pass below is explicitly driven.
    controller.scheduleStragglerPass = (ms) => { delays.push(ms); schedule(60_000) }
    controller.noteApplied({ written: [], importHint: true })
    for (let pass = 0; pass < 4; pass += 1) await controller.stragglerPass()
    assert.deepEqual(delays, [5, 20, 40, 60, 60])
    assert.equal(controller.stragglerRetries, 4)
    block = true
    const older = controller.stragglerPass()
    await until(() => calls === 5 && release !== null, 'the older transient pass is in flight')
    controller.noteApplied({ written: [], importHint: true })
    assert.equal(delays[delays.length - 1], 5, 'the new hint initially has its responsive timer')
    release()
    await older
    assert.equal(delays[delays.length - 1], 5, 'the older refusal leaves the newer generation at the base straggler delay')
    assert.equal(controller.stragglerRetries, 4, 'the older refusal does not increment the newer generation count')
    block = false
    await controller.stragglerPass()
    assert.equal(delays[delays.length - 1], 60, 'the newer pass applies the retained capped backoff when it refuses')
    assert.equal(controller.stragglerRetries, 5, 'only the newer pass increments the retained count')
  } finally {
    release?.()
    controller.attach(undefined, null)
  }
})

const overlapEngine = (state) => ({
  getState: () => ({
    status: 'idle', vaultId: state.vault, account: state.account ? { accountId: state.account } : null,
    vaultSync: state.vaultSync, failed: [], pendingLocal: 0, heldRemote: 0, formatHeld: 0,
  }),
  getSession: () => state.account ? { accountId: state.account } : null,
  vaultHasSyncHistory: async () => state.history,
  fanoteFormatState: async () => ({ state: 'converted' }),
  heldLegacyPaths: () => [], whileQuiet: (body) => body(), markDeleted: () => undefined,
  syncNow: async () => undefined, uploadLimitBytes: async () => 0,
})
const overlapHost = () => ({
  status: async () => ({ enabled: true, backups: [] }), setNewNotePolicy: async () => ({}),
  stragglers: async () => ({ converted: 0, duplicates: 0, removedPaths: [] }),
})

const vaultSwitchOverlap = async (sweepMs, rawFirstEvent) => {
  const state = { vault: 'A', account: null, vaultSync: false, history: false, remaining: { A: 1, B: 1 }, version: 0 }
  const engine = overlapEngine(state)
  const runs = []
  let releaseOld = null, blockOld = true
  const importHost = {
    pending: async ({ vault }) => ({
      notes: state.remaining[vault] ?? 0,
      stamp: `${vault}/${state.version}/${state.remaining[vault] ?? 0}`,
      unfinished: false,
    }),
    run: async ({ vault }) => {
      runs.push([vault, state.account])
      if (vault === 'A' && blockOld) {
        blockOld = false
        await new Promise((resolve) => { releaseOld = resolve })
      }
      const imported = state.remaining[vault] ?? 0
      state.remaining[vault] = 0
      state.version += 1
      return { ...retryResult(), imported }
    },
    removed: async () => ({ paths: [] }),
  }
  const importer = new OldNotesImporter()
  importer.attach(importHost, engine, { sharedRoots: async () => [], busyAgainMs: 60_000 })
  const host = overlapHost()
  const controller = new FanoteMigrationController()
  const options = { importer, sweepMs, stragglerDelayMs: 5, retryMs: 10 }
  try {
    controller.attach(host, engine, true, options)
    await until(() => controller.getState().status?.enabled === true, 'initial identity attach refreshed')
    const starting = controller.start()
    await until(() => releaseOld !== null, 'the old-vault import is in flight')
    let rawPhysicalCalls = () => 0
    if (rawFirstEvent) {
      state.vault = 'B'
      let physicalCalls = 0
      const physicalHint = importer.physicalHint.bind(importer)
      importer.physicalHint = () => { physicalCalls += 1; physicalHint() }
      // The first raw event is dropped for isolation; the current-identity full scan must still import B.
      controller.noteApplied({ written: [], importHint: true })
      assert.equal(physicalCalls, 0, 'the old event is not recorded as a physical hint under B')
      // No maybeStart() call here: identityChanged alone must hand off to a full B scan.
      rawPhysicalCalls = () => physicalCalls
    } else {
      // App ordering: setBootstrap first, then syncEngine.switchVault updates vaultId.
      controller.attach(host, engine, true, options)
      void controller.maybeStart()
      state.vault = 'B'
      controller.attach(host, engine, true, options)
      void controller.maybeStart()
      controller.noteApplied({ written: [], importHint: true })
    }
    releaseOld()
    await starting
    await until(() => !controller.running && controller.getState().phase === 'finished' && state.remaining.B === 0,
      `vault handoff imports B with sweepMs:${sweepMs}`)
    assert.deepEqual(runs.map(([vault]) => vault), ['A', 'B'], 'one coalesced B start and no new old-A run')
    assert.equal(rawPhysicalCalls(), 0, 'handoff does not fabricate a physical-arrival reset')
    state.remaining.B = 1
    state.version += 1
    controller.noteApplied({ written: [], importHint: true })
    await until(() => state.remaining.B === 0 && runs.filter(([vault]) => vault === 'B').length === 2,
      'a later real importHint is imported after the handoff')
    await pause(30)
    assert.deepEqual(runs.map(([vault]) => vault), ['A', 'B', 'B'], 'no duplicate start or retry loop')
    assert.equal(controller.getState().phase, 'finished')
  } finally {
    releaseOld?.()
    controller.attach(undefined, null)
    importer.attach(undefined, null)
  }
}

await test('review follow-up: raw vault-switch overlap hands off and imports with sweepMs:0', async () => {
  await vaultSwitchOverlap(0, true)
})

await test('review follow-up: App-ordered vault-switch overlap recovers with sweeps enabled', async () => {
  await vaultSwitchOverlap(20, false)
})

await test('review follow-up: sign-in during a 120-note import hands off the remaining 20 and a later hint', async () => {
  const state = { vault: 'V', account: null, vaultSync: false, history: false, remaining: 120, version: 0 }
  const engine = overlapEngine(state)
  const runCalls = []
  let imported = 0, releaseSecond = null
  const importHost = {
    pending: async () => ({ notes: state.remaining, stamp: `V/${state.version}/${state.remaining}`, unfinished: false }),
    run: async ({ synced }) => {
      runCalls.push({ account: state.account, synced })
      if (runCalls.length === 2) await new Promise((resolve) => { releaseSecond = resolve })
      const count = runCalls.length <= 2 ? Math.min(50, state.remaining) : state.remaining
      state.remaining -= count
      imported += count
      state.version += 1
      return { ...retryResult(), imported: count, more: state.remaining > 0 }
    },
    removed: async () => ({ paths: [] }),
  }
  const importer = new OldNotesImporter()
  importer.attach(importHost, engine, { sharedRoots: async () => [], busyAgainMs: 60_000 })
  const host = overlapHost()
  const controller = new FanoteMigrationController()
  try {
    controller.attach(host, engine, true, { importer, sweepMs: 0, stragglerDelayMs: 5, retryMs: 10 })
    await until(() => controller.getState().status?.enabled === true, 'local attach refreshed')
    const starting = controller.start()
    await until(() => runCalls.length === 2 && releaseSecond !== null, 'the second old-account batch is in flight')
    assert.equal(state.remaining, 70, '50 notes finished before the long second batch')
    state.account = 'A'; state.vaultSync = true; state.history = true
    controller.attach(host, engine, true, { importer, sweepMs: 0, stragglerDelayMs: 5, retryMs: 10 })
    void controller.maybeStart()
    releaseSecond()
    await starting
    await until(() => !controller.running && controller.getState().phase === 'finished' && state.remaining === 0,
      'the current account imports the remaining 20 after sign-in')
    assert.equal(imported, 120)
    assert.deepEqual(runCalls.map(({ account }) => account), [null, null, 'A'], 'no old-account batch starts after sign-in')
    assert.equal(runCalls[2].synced, true)
    state.remaining = 1
    state.version += 1
    controller.noteApplied({ written: [], importHint: true })
    await until(() => imported === 121 && runCalls.length === 4, 'a later hint imports under the signed-in account')
    await pause(30)
    assert.equal(runCalls.length, 4, 'the handoff and later hint do not create a retry loop')
    assert.equal(controller.getState().phase, 'finished')
  } finally {
    releaseSecond?.()
    controller.attach(undefined, null)
    importer.attach(undefined, null)
  }
})

await test('review follow-up: a refused old-identity pass cannot spend the new account budget', async () => {
  const state = { vault: 'V', account: 'A', vaultSync: false, history: true }
  const engine = overlapEngine(state)
  let releasePermission = null, permissionCalls = 0
  engine.vaultHasSyncHistory = async () => {
    permissionCalls += 1
    if (permissionCalls === 1) await new Promise((resolve) => { releasePermission = resolve })
    return true
  }
  const importHost = {
    pending: async () => { throw new Error('pending must not be reached for a refused permission') },
    run: async () => { throw new Error('run must not be reached for a refused permission') },
    removed: async () => ({ paths: [] }),
  }
  const importer = new OldNotesImporter()
  importer.attach(importHost, engine, { sharedRoots: async () => [], busyAgainMs: 60_000 })
  try {
    const refused = importer.run()
    await until(() => permissionCalls === 1 && releasePermission !== null, 'the A permission answer is in flight')
    state.account = 'B'
    releasePermission()
    assert.equal((await refused).waiting, 'not-allowed')
    const keyB = JSON.stringify(['V', 'B'])
    assert.equal(importer.sequences.get(keyB)?.tries ?? 0, 0, 'the refused A pass did not consume B identity budget')
    await importer.run()
    assert.equal(importer.sequences.get(keyB)?.tries, 1, 'B receives its own first attempt, not A leftover accounting')
  } finally {
    releasePermission?.()
    importer.attach(undefined, null)
  }
})

await test('review follow-up: synced in-progress handoff remains retryable instead of looking complete', async () => {
  const state = { vault: 'V', account: 'A', vaultSync: true, history: true }
  const engine = overlapEngine(state)
  let importerCalls = 0, conversionCalls = 0
  const importer = { available: true, run: async () => {
    importerCalls += 1
    return importerCalls === 1 ? { waiting: 'conversion-open', retry: true, imported: 0 } : { waiting: null, retry: false, imported: 1 }
  } }
  const host = {
    ...overlapHost(),
    stragglers: async () => { conversionCalls += 1; return { skipped: 'in-progress', converted: 0, removedPaths: [] } },
  }
  const controller = new FanoteMigrationController()
  try {
    controller.attach(host, engine, true, { importer, sweepMs: 0, stragglerDelayMs: 5, retryMs: 10 })
    await until(() => controller.getState().status?.enabled === true, 'synced attach refreshed')
    await controller.start()
    assert.equal(conversionCalls, 1)
    assert.equal(controller.stragglerPending, true, 'skipped:in-progress is not a completed active handoff')
    assert.ok(controller.stragglerTimer !== null, 'the active start retains a bounded recovery trigger')
    await controller.stragglerPass()
    assert.equal(importerCalls, 2, 'the retained pass reaches the importer again')
    assert.equal(controller.stragglerPending, false)
    assert.equal(controller.getState().phase, 'finished')
  } finally {
    controller.attach(undefined, null)
  }
})

await test('review follow-up: handoff preserves failure pause and an explicit retry request', async () => {
  const state = { vault: 'V', account: null, vaultSync: false, history: false }
  const engine = overlapEngine(state)
  const explicitCalls = []
  let release = null
  const importer = { available: true, run: async (explicit) => {
    explicitCalls.push(explicit)
    if (explicitCalls.length === 1) await new Promise((resolve) => { release = resolve })
    return { waiting: null, retry: false, imported: 0 }
  } }
  const host = overlapHost()
  const controller = new FanoteMigrationController()
  try {
    controller.attach(host, engine, true, { importer, sweepMs: 0, stragglerDelayMs: 5, retryMs: 10 })
    await until(() => controller.getState().status?.enabled === true, 'attach refreshed')
    const starting = controller.start()
    await until(() => explicitCalls.length === 1 && release !== null, 'the older start is running')
    controller.lastFailureAt = Date.now()
    await controller.maybeStart()
    assert.equal(controller.startWanted, false, 'an automatic request does not bypass the failure pause')
    await controller.retry()
    assert.equal(controller.startWanted, true, 'the explicit request is coalesced while the older start runs')
    release()
    await starting
    await until(() => explicitCalls.length === 2 && !controller.running, 'the wanted handoff ran once')
    assert.deepEqual(explicitCalls, [false, true], 'the older completion cannot clear the newer explicit request')
    await pause(30)
    assert.equal(explicitCalls.length, 2, 'no automatic retry loop follows the explicit handoff')
  } finally {
    release?.()
    controller.attach(undefined, null)
  }
})

await test('review follow-up: an explicit request never leaks into a different vault handoff', async () => {
  const state = { vault: 'A', account: null, vaultSync: false, history: false }
  const engine = overlapEngine(state)
  const calls = []
  let release = null
  const importer = { available: true, run: async (explicit) => {
    calls.push({ vault: state.vault, explicit })
    if (calls.length === 1) await new Promise((resolve) => { release = resolve })
    return { waiting: null, retry: false, imported: 0 }
  } }
  const host = overlapHost()
  const controller = new FanoteMigrationController()
  const options = { importer, sweepMs: 0, stragglerDelayMs: 5, retryMs: 10 }
  try {
    controller.attach(host, engine, true, options)
    await until(() => controller.getState().status?.enabled === true, 'attach refreshed')
    const starting = controller.retry() // explicit for A, then blocked in its first import
    await until(() => calls.length === 1 && release !== null, 'the explicit A start is running')
    state.vault = 'B'
    controller.attach(host, engine, true, options)
    void controller.maybeStart() // automatic for B; A's explicit request must not follow it
    release()
    await starting
    await until(() => calls.length === 2 && !controller.running, 'the B handoff finished')
    assert.deepEqual(calls, [{ vault: 'A', explicit: true }, { vault: 'B', explicit: false }])
    await pause(30)
    assert.equal(calls.length, 2)
  } finally {
    release?.()
    controller.attach(undefined, null)
  }
})

/** A local vault whose fake importer records every pass; the first pass waits for `release()`. */
const blockedImport = async (body, hostParts = {}) => {
  const state = { vault: 'A', account: null, vaultSync: false, history: false }
  const engine = overlapEngine(state)
  const calls = []
  let open = null, fail = null
  const importer = { available: true, run: async (explicit) => {
    calls.push(`${state.vault}:${explicit ? 'explicit' : 'automatic'}`)
    if (calls.length === 1) await new Promise((resolve, reject) => { open = resolve; fail = reject })
    return { waiting: null, retry: false, imported: 0 }
  } }
  const host = { ...overlapHost(), ...hostParts }
  const controller = new FanoteMigrationController()
  const appEffect = () => {
    controller.attach(host, engine, true, { importer, sweepMs: 0, stragglerDelayMs: 5, retryMs: 10 })
    return controller.maybeStart()
  }
  try {
    controller.attach(host, engine, true, { importer, sweepMs: 0, stragglerDelayMs: 5, retryMs: 10 })
    await until(() => controller.getState().status?.enabled === true, 'attach refreshed')
    await body({
      controller, calls, engine, appEffect,
      blocked: () => until(() => open !== null, 'the first pass is running'),
      release: () => open(),
      failFirst: () => fail(new Error('disk')),
      switchTo: (vault) => { state.vault = vault; void appEffect() },
      settled: async (count) => {
        await until(() => calls.length >= count && !controller.running, `${count} passes finished`)
        await pause(40) // any duplicate handoff or retry loop would show up here
      },
    })
  } finally {
    open?.()
    controller.attach(undefined, null)
  }
}

await test('harden: an automatic App follow-up to an explicit start stays automatic', async () => {
  await blockedImport(async ({ controller, calls, appEffect, blocked, release, settled }) => {
    const starting = controller.retry()
    await blocked()
    await appEffect() // an ordinary App effect, not a new user request
    release()
    await starting
    await settled(2)
    assert.deepEqual(calls, ['A:explicit', 'A:automatic'], 'one follow-up, without the older explicit request')
  })
})

await test('harden: a second user request during an explicit start is served once more', async () => {
  await blockedImport(async ({ controller, calls, appEffect, blocked, release, settled }) => {
    const starting = controller.retry()
    await blocked()
    await controller.retry()
    await appEffect()
    release()
    await starting
    await settled(2)
    assert.deepEqual(calls, ['A:explicit', 'A:explicit'])
  })
})

await test('harden: a user request that an automatic start still takes in is not served twice', async () => {
  await blockedImport(async ({ controller, calls, engine, blocked, release, settled }) => {
    let answer = null
    engine.vaultHasSyncHistory = () => new Promise((resolve) => { answer = resolve })
    const starting = controller.start()
    await until(() => answer !== null, 'the automatic start asks for the sync history')
    await controller.retry() // before the start decides which notes it includes
    engine.vaultHasSyncHistory = async () => false
    answer(false)
    await blocked()
    release()
    await starting
    await settled(2)
    assert.deepEqual(calls, ['A:explicit', 'A:automatic'])
  })
})

await test('harden: after a failed explicit start an automatic request waits, a newer user request does not', async () => {
  for (const newer of [false, true]) {
    await blockedImport(async ({ controller, calls, appEffect, blocked, failFirst, settled }) => {
      const starting = controller.retry()
      await blocked()
      await appEffect()
      if (newer) await controller.retry()
      failFirst()
      await starting
      await settled(newer ? 2 : 1)
      assert.deepEqual(calls, newer ? ['A:explicit', 'A:explicit'] : ['A:explicit'])
      assert.equal(controller.getState().phase, newer ? 'finished' : 'error')
    })
  }
})

await test('harden: A to B to A drops every older explicit request and honors a newer one once', async () => {
  // The older request is the running start itself, or was made while an automatic start ran.
  for (const running of ['explicit', 'automatic']) {
    for (const newer of [false, true]) {
      await blockedImport(async ({ controller, calls, blocked, release, switchTo, settled }) => {
        const starting = running === 'explicit' ? controller.retry() : controller.start()
        await blocked()
        if (running === 'automatic') await controller.retry()
        switchTo('B')
        switchTo('A')
        if (newer) await controller.retry()
        release()
        await starting
        await settled(2)
        assert.deepEqual(calls, [`A:${running}`, newer ? 'A:explicit' : 'A:automatic'], `${running} start, newer request: ${newer}`)
        await controller.retry()
        await settled(3)
        assert.deepEqual(calls.slice(2), ['A:explicit'], 'a request after the handoff is served once')
      })
    }
  }
})

await test('harden: an undo during the final refresh drops the older explicit request, whether it succeeds or fails', async () => {
  for (const trigger of ['automatic', 'retry']) {
    for (const undone of [true, false]) {
      let blockStatus = false, releaseStatus = null, finishUndo = null, revertPending = false
      const hostParts = {
        status: async () => {
          if (blockStatus) {
            blockStatus = false
            await new Promise((resolve) => { releaseStatus = resolve })
          }
          return { enabled: true, backups: [], revertPending }
        },
        revert: async () => {
          if (!undone) await new Promise((resolve) => { finishUndo = resolve })
          revertPending = !undone
          return { restored: 1, rewritten: 0, removedPaths: [], gone: [], failed: undone ? [] : [{ path: 'Offen.md' }] }
        },
      }
      await blockedImport(async ({ controller, calls, appEffect, blocked, release, settled }) => {
        const label = `${trigger}, undone: ${undone}`
        const starting = trigger === 'retry' ? controller.start() : controller.retry()
        await blocked()
        await (trigger === 'retry' ? controller.retry() : appEffect())
        blockStatus = true
        release()
        await until(() => releaseStatus !== null, 'the finished start is in its final refresh')
        const reverting = controller.revert()
        if (undone) assert.equal(await reverting, true) // finishes inside that refresh
        else await until(() => finishUndo !== null, 'the undo is still running at the handoff')
        releaseStatus()
        await starting
        finishUndo?.()
        assert.equal(await reverting, undone)
        await appEffect()
        await pause(40)
        assert.equal(calls.slice(1).includes('A:explicit'), false, `${label}: the undone notes are not requested again`)
        if (!undone) assert.equal(calls.length, 1, `${label}: nothing starts by itself after an unfinished undo`)
        const before = calls.length
        await controller.retry()
        await settled(before + 1)
        assert.deepEqual(calls.slice(before), ['A:explicit'], `${label}: a new request is served once`)
      }, hostParts)
    }
  }
})

await test('harden: a synced account that was converted back during the final refresh stays so until a new request', async () => {
  const state = { vault: 'V', account: 'A', vaultSync: true, history: true }
  const engine = overlapEngine(state)
  let view = { state: 'converted' }, revertFlow = false
  engine.fanoteFormatState = async () => view
  engine.fanoteFormatStep = async (step) => {
    if (step === 'revert') {
      revertFlow = true
      return (view = { state: 'reverting', youAreLeader: true, leaseActive: true, leaseMs: 60_000 })
    }
    if (step === 'claim') {
      revertFlow = false
      return (view = { state: 'leader-leased', youAreLeader: true, leaseActive: true, leaseMs: 60_000 })
    }
    if (step === 'progress' || step === 'heartbeat') return view
    if (step === 'done') {
      if (revertFlow) {
        revertFlow = false
        return (view = { state: 'none', enabled: true, ready: true, revertedAt: new Date().toISOString(), blocking: [] })
      }
      return (view = { state: 'converted' })
    }
    throw new Error(`unexpected format step ${step}`)
  }
  let releaseImport = null, releasePolicy = null, blockPolicy = false
  const importCalls = []
  const importHost = {
    pending: async () => ({ notes: 1, stamp: 'initial', unfinished: false }),
    run: async (options) => {
      importCalls.push(options.explicit)
      if (importCalls.length === 1) await new Promise((resolve) => { releaseImport = resolve })
      return retryResult()
    },
    removed: async () => ({ paths: [] }),
  }
  const importer = new OldNotesImporter()
  importer.attach(importHost, engine, { sharedRoots: async () => [], busyAgainMs: 60_000 })
  const conversionBatches = []
  const host = {
    status: async () => ({ enabled: true, backups: [], revertPending: false }),
    setNewNotePolicy: async () => {
      if (blockPolicy) {
        blockPolicy = false
        await new Promise((resolve) => { releasePolicy = resolve })
      }
      return {}
    },
    revert: async () => ({ restored: 1, rewritten: 0, failed: [], removedPaths: [], gone: [] }),
    archives: async () => ({ paths: [] }),
    batch: async (options) => {
      if (options.limit === 0) return { done: 0, total: 1, empty: false, finished: false, stopped: false, converted: 0, failed: 0, pending: 1, removedPaths: [] }
      conversionBatches.push(options.explicit)
      return { done: 1, total: 1, empty: true, finished: true, stopped: false, converted: 1, failed: 0, pending: 0, removedPaths: [] }
    },
  }
  const controller = new FanoteMigrationController()
  const options = { importer, sharedRoots: async () => [], sweepMs: 0, stragglerDelayMs: 5, retryMs: 10 }
  try {
    // Forced-format main is enabled even though the controller setting is off.
    controller.attach(host, engine, false, options)
    await until(() => controller.getState().status?.enabled === true, 'forced-enabled attach refreshed')
    const starting = controller.start()
    await until(() => importCalls.length === 1 && releaseImport !== null, 'the first import is running')
    await controller.retry() // coalesced; the running start is to hand it off
    blockPolicy = true // slow settings/policy message during start()'s final refresh
    releaseImport()
    await until(() => releasePolicy !== null, 'the old start is in its final refresh')
    const reverting = controller.revert()
    assert.equal(await reverting, true, 'revert finishes while the older final refresh is blocked')
    assert.equal(view.state, 'none')
    assert.ok(view.revertedAt)
    releasePolicy()
    await starting
    await pause(40)
    assert.equal(conversionBatches.length, 0, 'the reverted notes are not re-imported by the older saved explicit handoff')
    assert.equal(importCalls.length, 1)
    assert.equal(controller.getState().phase, 'idle', 'automatic handoff obeys the reverted-view gate')
    await controller.retry() // a genuinely new request after revert may be honored
    await until(() => conversionBatches.length === 1 && !controller.running, 'the new post-revert retry finished')
    assert.deepEqual(conversionBatches, [true])
    assert.equal(controller.getState().phase, 'finished')
  } finally {
    releaseImport?.()
    releasePolicy?.()
    controller.attach(undefined, null)
    importer.attach(undefined, null)
  }
})

await test('a damaged note is named once, stays on every device, and does not stop the others', async () => {
  const { A, B } = await pair('damaged')
  const damaged = Buffer.from('# Kaputt\n\nText\0mehr Text\n')
  loose(A)
  put(A.root, 'Kaputt.famd', damaged)
  const outcome = await A.importer.run()
  assert.deepEqual([outcome.imported, outcome.left], [6, [{ path: 'Kaputt.famd', reason: 'damaged' }]])
  assert.deepEqual(A.importer.getLeft(), outcome.left)
  await A.importer.run(); await A.importer.run(true)
  assert.equal(A.notices.length, 1)
  await settle(A, B, 'damaged')
  for (const device of [A, B]) assert.deepEqual(fs.readFileSync(path.join(device.root, 'Kaputt.famd')), damaged)
})

await test('a note with nothing but zeros is named by the sync, stays here, reaches no other device, and does not stop the others', async () => {
  const { A, B } = await pair('zeroed')
  loose(A)
  put(A.root, 'Kaputt.famd', Buffer.alloc(300))
  const outcome = await A.importer.run()
  assert.equal(outcome.imported, 6)
  for (let round = 0; round < 3; round += 1) { await A.engine.syncNow('manual'); await B.engine.syncNow('manual') }
  assert.deepEqual(A.engine.getState().failed.map(({ path: file }) => file), ['Kaputt.famd'])
  assert.deepEqual(B.engine.getState().failed, [])
  assert.deepEqual(fs.readFileSync(path.join(A.root, 'Kaputt.famd')), Buffer.alloc(300))
  assert.deepEqual(notes(B.root), notes(A.root).filter((file) => file !== 'Kaputt.famd'))
})

// Up to 2026.12.1 the desktop wrote the ink of a typed note beside its archive. What such a pair becomes on two devices.
const TYPED = '# Bio\n\nZellen\n\n<!-- fanotes-ink:ink-bio -->\n'
const drawn = (strokes, updatedAt, text = TYPED) => famd.serializeFamd(text, { updatedAt, ink: { id: 'ink-bio', updatedAt, strokes: strokes.map((id) => {
  const place = (id.charCodeAt(0) - 90) / 50
  return { id, tool: 'pen', points: [{ x: 0.1, y: place, t: 1000 * place }, { x: 0.3, y: place, t: 1000 * place + 90 }] }
}) } }, 'v2')
const typedArchive = async (held) => Buffer.from((await core.writeFanote({
  kind: 'markdown', title: 'Bio', created: '2026-01-01T00:00:00.000Z', modified: '2026-01-05T00:00:00.000Z', generator: { app: 'FaNotes', version: 'x', platform: 'linux' },
  entries: new Map([['note.md', Buffer.from(TYPED)], ...(held ? [['note.famd', Buffer.from(held)]] : []), ['preview.pdf', store.placeholderPreviewPdf()]]), preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE },
})).bytes)
const strokesIn = async (root, file) => {
  const archive = await openArchive(root, file)
  return famd.parseFamd(Buffer.from(await archive.read('note.famd')).toString('utf8')).payload.ink.strokes.map((item) => item.id)
}
/** The archives a device just got are older than the quiet time in real life. */
const age = (device) => { for (const file of notes(device.root)) fs.utimesSync(path.join(device.root, file), new Date(T0), new Date(T0)) }
const [EARLY, LATE] = ['2026-02-01T10:00:00.000Z', '2026-02-02T10:00:00.000Z']
const oldCopy = (files) => files.filter((file) => file.startsWith('Bio (Konflikt alte Datei '))

await test('ink beside the archive of a typed note: A puts it in, B gets the one note and the loose file goes there too', async () => {
  const { A, B } = await pair('typed-one')
  loose(A, { 'Bio.fanote': await typedArchive(null), 'Bio.famd': drawn(['a'], EARLY) })
  await settle(A, B, 'typed-one')
  assert.deepEqual(notes(B.root), ['Bio.famd', 'Bio.fanote'])
  await runImport(A, 'A')
  await settle(A, B, 'typed-one')
  for (const device of [A, B]) {
    assert.deepEqual(notes(device.root), ['Bio.fanote'], device.name)
    assert.deepEqual(await strokesIn(device.root, 'Bio.fanote'), ['a'])
  }
  assert.deepEqual(bytesOf(B.root), bytesOf(A.root))
})

for (const [label, held, left, kept, copied] of [
  ['the archive has no ink', null, drawn(['a'], EARLY), ['a'], null],
  ['drawn on from the archive', drawn(['a'], EARLY), drawn(['a', 'b'], LATE), ['a', 'b'], null],
  ['two drawings, the loose one newer', drawn(['a'], EARLY), drawn(['b'], LATE), ['a', 'b'], null],
  ['two drawings, the archive newer', drawn(['a'], LATE), drawn(['b'], EARLY), ['a', 'b'], null],
  ['a newer drawing with another text cannot be joined', drawn(['a'], EARLY), drawn(['b'], LATE, `${TYPED}\nAlt\n`), ['a'], ['b']],
]) {
  await test(`both devices repair the same pair before either syncs, in either order: ${label}`, async () => {
    for (const order of ['AB', 'BA']) {
      const { A, B } = await pair(`typed-both-${label.length}-${order}`)
      loose(A, { 'Bio.fanote': await typedArchive(held), 'Bio.famd': left })
      await settle(A, B, label)
      age(A); age(B)
      await importUnsynced(A)
      await importUnsynced(B)
      const [first, second] = order === 'AB' ? [A, B] : [B, A]
      await settle(first, second, label)
      assert.deepEqual(bytesOf(B.root), bytesOf(A.root), order)
      const files = notes(A.root)
      const copies = oldCopy(files)
      assert.deepEqual([files.length, copies.length], copied ? [2, 1] : [1, 0], `${order}: ${files.join(', ')}`)
      assert.deepEqual(await strokesIn(A.root, 'Bio.fanote'), kept)
      if (copied) assert.deepEqual(await strokesIn(A.root, copies[0]), copied)
    }
  })
}

await test('a tablet draws in the archive while the desktop repairs: no drawing is lost and no note of handwriting alone appears', async () => {
  const { A, B } = await pair('typed-tablet')
  loose(A, { 'Bio.fanote': await typedArchive(null), 'Bio.famd': drawn(['a'], EARLY) })
  await settle(A, B, 'typed-tablet')
  age(A)
  // The tablet knows nothing of the loose file's ink: it writes its own drawing into the archive.
  put(B.root, 'Bio.fanote', await typedArchive(drawn(['tablet'], LATE)))
  await importUnsynced(A)
  await settle(B, A, 'typed-tablet')
  const files = notes(A.root)
  assert.deepEqual(bytesOf(B.root), bytesOf(A.root))
  assert.ok(files.every((file) => file.endsWith('.fanote') && !file.includes('(Handschrift)')), files.join(', '))
  const all = (await Promise.all(files.map((file) => strokesIn(A.root, file)))).flat()
  assert.ok(all.includes('a') && all.includes('tablet'), `${files.join(', ')}: ${all}`)
})

await vite.close()
httpServer.close()
httpServer.closeAllConnections?.()
fs.rmSync(temporary, { recursive: true, force: true })
for (const [status, name, error] of results) console.log(`${status} ${name}${error ? `\n    ${String(error.stack || error).split('\n').slice(0, 24).join('\n    ')}` : ''}`)
const failed = results.filter(([status]) => status === 'FAIL').length
console.log(`\n${results.length - failed}/${results.length} passed`)
process.exit(failed ? 1 : 0)
