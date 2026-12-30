// A note, PDF or folder that is renamed, moved or trashed leaves nothing behind in the sync, and a new note of the old name
// is a new note: no old text, side pages or history in it, and no edit of another device is lost.
// Real sync server (fanotes-site/sync-api.mjs, temp data, 127.0.0.1), real vault folders and sync host, made-up notes. The
// file moves of main.cjs are done here in the same order; check-old-name-electron.mjs does them in the app.
import assert from 'node:assert/strict'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { listenLocal } from './lib/local-http.mjs'
import { removeFolder, tempFolder } from './lib/temp-folder.cjs'

const appRoot = fileURLToPath(new URL('..', import.meta.url))
// Minutes of waiting become milliseconds where a step needs the engine's own timers.
let timeScale = 1
globalThis.window = Object.assign(Object.create(null), {
  setTimeout: (callback, ms = 0, ...args) => setTimeout(callback, Math.ceil(ms * timeScale), ...args),
  clearTimeout: (...args) => clearTimeout(...args),
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  fanotes: { platform: 'test' },
  location: { origin: 'http://127.0.0.1' },
})
const base = tempFolder('fanotes-sync-dropped-')
process.env.FANOTES_SYNC_DIR = join(base, 'server')
process.env.FANOTES_SYNC_REGISTER_PER_HOUR = '1000'
process.env.FANOTES_FANOTE_MIGRATION = '1'
const { httpServer, origin: ORIGIN } = await listenLocal()
process.env.FANOTES_PUBLIC_ORIGIN = ORIGIN
const print = console.log
const quiet = (...args) => { if (!(typeof args[0] === 'string' && args[0].startsWith('{"time"'))) print(...args) }
console.log = quiet
console.warn = quiet
const { handleSyncRequest } = await import('../../fanotes-site/sync-api.mjs')
httpServer.on('request', async (request, response) => {
  if (await handleSyncRequest(request, response, new URL(request.url, 'http://localhost'))) return
  response.writeHead(404)
  response.end()
})
const vite = await createServer({ root: appRoot, appType: 'custom', logLevel: 'silent', cacheDir: join(base, 'vite'), optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false } })
const { SyncApi } = await vite.ssrLoadModule('/src/lib/sync/api.ts')
const { SyncEngine, loadPersistedSyncState } = await vite.ssrLoadModule('/src/lib/sync/engine.ts')
const { syncStatusLabel } = await vite.ssrLoadModule('/src/lib/sync/status.ts')
const { translateSyncLogText } = await vite.ssrLoadModule('/src/lib/sync/logText.ts')
const crypto = await vite.ssrLoadModule('/src/lib/sync/crypto.ts')
const { createSyncHost } = createRequire(import.meta.url)('../electron/sync.cjs')

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const PASSWORD = 'korrektes pferd batterie'
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const until = async (test, what) => { for (let i = 0; i < 1000; i += 1) { if (test()) return; await sleep(10) } throw new Error(`timeout: ${what}`) }
// The server allows 1,200 requests a minute. When it asks for a pause, the clock moves on instead of the check waiting.
const realNow = Date.now.bind(Date)
let ahead = 0
Date.now = () => realNow() + ahead
let passed = 0
const failed = []
const only = process.env.ONLY
const [part, parts] = (process.env.PART ?? '0/1').split('/').map(Number)
let number = 0
const check = async (name, run) => {
  number += 1
  if (number % parts !== part) return
  if (only && !name.includes(only)) return
  try {
    await run()
    passed += 1
    print(`  ok  ${name}`)
  } catch (error) {
    failed.push(name)
    print(`FAILED: ${name}\n        ${String(error?.message ?? error).split('\n').slice(0, 6).join('\n        ')}`)
  }
}

/** The app's own secret store over a keyring that can be locked. */
let stores = 0
const secretStore = () => {
  stores += 1
  const root = join(base, `computer-${stores}`)
  mkdirSync(join(root, 'vault'), { recursive: true })
  const keyring = { locked: false }
  const seal = (buffer) => Buffer.from(buffer.map((byte) => byte ^ 0x5a))
  const host = createSyncHost({
    vaultRoot: async () => join(root, 'vault'),
    userDataDirectory: join(root, 'data'),
    keyringReady: async () => !keyring.locked,
    safeStorage: {
      isEncryptionAvailable: () => !keyring.locked,
      encryptString: (text) => seal(Buffer.from(text, 'utf8')),
      decryptString: (bytes) => { if (keyring.locked) throw new Error('locked'); return seal(bytes).toString('utf8') },
    },
  })
  const directory = join(root, 'data', 'sync')
  return { host, keyring, directory, bytes: (name) => { try { return readFileSync(join(directory, name), 'utf8') } catch { return null } } }
}


const fsp = (await import('node:fs/promises')).default
const { existsSync } = await import('node:fs')
const { createHash, randomBytes } = await import('node:crypto')
const { dirname } = await import('node:path')
const nodeRequire = createRequire(import.meta.url)
const history = nodeRequire('../electron/note-history.cjs')
const goneFiles = nodeRequire('../electron/gone-files.cjs')
const { companionPaths } = nodeRequire('../electron/note-companions.cjs')
const { companionNotePath } = nodeRequire('../electron/famd.cjs')
const fanoteStore = nodeRequire('../electron/fanote-store.cjs')

// Before a restart, wait for the state to be on the disk (`engine.persistChain`), not for a fixed time: a busy runner needs longer.
/** A computer with a real vault folder and the app's sync host. */
const computer = async (name, account) => {
  const { host, directory } = secretStore()
  const root = join(directory, '..', '..', 'vault')
  if (account) await host.writeSecrets(account)
  const d = { root, host, name, downloads: 0, uploads: 0 }
  let clock = Date.now() - 1e6
  const fetchImpl = async (input, init) => {
    if (/\/files\//u.test(String(input)) && (init?.method ?? 'GET') === 'GET') {
      d.downloads += 1
      await d.whileDownloading?.()
    }
    if (/\/files\//u.test(String(input)) && (init?.method ?? 'GET') !== 'GET') d.uploads += 1
    return globalThis.fetch(input, init)
  }
  d.launch = async () => {
    d.engine?.dispose()
    d.engine = new SyncEngine(new SyncApi(ORIGIN, fetchImpl))
    d.engine.attach(host, { platform: 'linux', deviceName: () => name, automatic: () => false, mergeBases: true, vaultSync: () => true, isPathBusy: (path) => path === d.busy, excludedPrefixes: () => [], includeHistory: () => true, onApplied: () => undefined, onConflict: () => undefined, onSignedOut: () => undefined })
    await d.engine.start()
  }
  d.put = async (path, data) => {
    const target = join(root, path)
    await fsp.mkdir(dirname(target), { recursive: true })
    await fsp.writeFile(target, data)
    clock += 1000
    await fsp.utimes(target, clock / 1000, clock / 1000)
  }
  d.sync = async () => {
    for (let turn = 0; turn < 5; turn += 1) {
      await d.engine.syncNow('manual')
      if (d.engine.getState().status !== 'paused') break
      ahead += 61_000
    }
    await d.engine.flushMergeBases()
    assert.equal(d.engine.getState().status, 'idle', d.engine.getState().error)
  }
  d.files = async () => (await host.scan()).map((entry) => entry.path).sort()
  d.text = (path) => fsp.readFile(join(root, path), 'utf8').catch(() => null)
  return d
}
let accounts = 0
const pair = async (fill, converted = false) => {
  accounts += 1
  // A minute goes by: the server limits sign-ups and requests.
  ahead += 61_000
  const one = await computer('Laptop')
  await one.launch()
  await one.engine.register(`oldname${accounts}@example.com`, PASSWORD)
  if (converted) for (const step of [['claim'], ['progress', { done: 0, total: 0 }], ['done']]) await one.engine.fanoteFormatStep(...step)
  await fill(one)
  await one.sync()
  const two = await computer('Tower', await one.host.readSecrets())
  await two.launch()
  await two.sync()
  await one.sync()
  return [one, two]
}
const settle = async (one, two) => { for (let round = 0; round < 2; round += 1) { await one.sync(); await two.sync() } await one.sync() }

// `between`: runs after every single file that went, while the rest is still there and nothing is marked. `ends`: how the
// app ends it (`killed`: not at all).
// The same steps as App.tsx and main.cjs: the entry, its companion, its side pages, its page text, its history. `to` null: the trash.
const change = async (d, from, to, { folder = false, away = (path) => d.engine.markGone(path, goneFiles.take(path)), between = null, killed = false } = {}) => {
  const moved = async (path, next) => {
    if (!existsSync(join(d.root, path))) return false
    if (next === null) await fsp.rm(join(d.root, path), { recursive: true })
    else { await fsp.mkdir(dirname(join(d.root, next)), { recursive: true }); await fsp.rename(join(d.root, path), join(d.root, next)) }
    await between?.()
    return true
  }
  const left = await d.engine.beginLeaving(from)
  await goneFiles.during(from, async () => {
    await moved(from, to)
    const owned = folder ? [] : companionPaths(from)
    for (const own of owned) if (await moved(own, to && companionNotePath(to, own.slice(own.lastIndexOf('.'))))) goneFiles.note(own)
    const side = (path) => `.fanotes/pdf-side/${path}${folder ? '' : '.famd'}`
    if ((folder || from.endsWith('.pdf')) && await moved(side(from), to && side(to))) goneFiles.note(side(from))
    for (const pdf of ['Blatt.pdf', 'Fach/Blatt.pdf']) if ((pdf === from || pdf.startsWith(`${from}/`)) && await moved(pageText(pdf), to && pageText(`neu/${pdf}`))) goneFiles.note(pageText(pdf))
    if (to) for (const own of [from, ...owned]) await history.relocateNoteHistory(d.root, own, own === from ? to : companionNotePath(to, own.slice(own.lastIndexOf('.'))), folder)
  })
  if (killed) return
  away(from)
  left()
}
const pageText = (path) => `.fanotes/page-text/${createHash('sha256').update(path).digest('hex').slice(0, 32)}.json`
const longNote = (title) => `# ${title}\n\n${Array.from({ length: 160 }, (_, line) => `Zeile ${line} über ein Thema, das erklärt wird.`).join('\n\n')}\n`
const ink = (word) => {
  const payload = JSON.stringify({ schema: 'fanotes-famd-v1', updatedAt: '2026-01-01T00:00:00.000Z', ink: { version: 1, width: 800, height: 600, strokes: [{ id: word, color: '#000', width: 2, points: Array.from({ length: 40 }, (_, at) => ({ x: at, y: at * 2, t: at })) }] }, worksheets: [] })
  return `# ${word}\n\n<!-- fanotes-famd:v1 chars=${payload.length} -->\n${payload}\n`
}
const pdf = (word) => `%PDF-1.4\n% ${word} ${'x'.repeat(300)}\n%%EOF\n`
const fillNote = (path) => async (d) => { await d.put(path, longNote('Alt')); await d.put(path.replace(/md$/u, 'famd'), ink('Tinte alt')) }
const fillPdf = (path) => async (d) => { await d.put(path, pdf('alt')); await d.put(path.replace(/pdf$/u, 'famd'), ink('Tinte alt')); await d.put(`.fanotes/pdf-side/${path}.famd`, ink('Seite alt')); await d.put(pageText(path), JSON.stringify({ path, pages: ['alt'] })) }
let born = Date.now() - 1e9
/** An archive made now is a later note than every one before it. */
const archive = async (body, created = new Date(born += 60_000).toISOString(), file = null, now = new Date().toISOString()) => {
  const text = new TextEncoder().encode(body)
  const attached = file === null ? null : new TextEncoder().encode(file)
  const facts = (bytes) => ({ sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length })
  const source = await fanoteStore.core.fanoteContentHash({ 'note.md': facts(text), ...(attached ? { 'assets/daten.txt': facts(attached) } : {}) })
  return Buffer.from((await fanoteStore.core.writeFanote({ kind: 'markdown', title: 'Heft', created, modified: now, generator: fanoteStore.generatorFor('0.0.0'), entries: new Map([['note.md', text], ...(attached ? [['assets/daten.txt', attached]] : []), ['preview.pdf', fanoteStore.placeholderPreviewPdf()]]), preview: { source } })).bytes)
}
const archiveText = async (d, path) => Buffer.from(await fanoteStore.core.openFanote(new Uint8Array(await fsp.readFile(join(d.root, path)))).read('note.md')).toString()
/** An edit of the note at `path`: the archive keeps its moment of creation. */
const sameNote = async (d, path, body) => archive(body, fanoteStore.core.openFanote(new Uint8Array(await fsp.readFile(join(d.root, path)))).manifest.created)

const archiveDate = async (d, path) => fanoteStore.core.openFanote(new Uint8Array(await fsp.readFile(join(d.root, path)))).manifest.created
/**
 * The note at `path` was converted here as well: the same text with a date of its own, which an older version left as it is. That
 * version records no date (`created`, `dates`). `trashed`: instead it closed right after the user trashed the note and something put this
 * one there, with the size and time of the old one.
 */
const convertedTwice = async (d, path, created, trashed = false) => {
  d.engine.dispose()
  await d.engine.persistChain
  await d.put(path, await archive(await archiveText(d, path), created))
  const vaultId = await d.host.vaultId()
  const state = JSON.parse(await d.host.readState(vaultId))
  const { created: _created, dates: _dates, ...record } = state.files[path]
  const { size, mtimeMs } = (await d.host.scan()).find((entry) => entry.path === path)
  state.files[path] = { ...record, size, mtimeMs }
  delete state.ctimes
  if (trashed) Object.assign(state, { pendingDeletes: [path], gone: [path] })
  await d.host.writeState(vaultId, JSON.stringify(state))
  await d.launch()
}

/** The state as an older version left it: no dates. */
const withoutDates = async (d) => {
  d.engine.dispose()
  await d.engine.persistChain
  const vaultId = await d.host.vaultId()
  const state = JSON.parse(await d.host.readState(vaultId))
  for (const record of Object.values(state.files)) { delete record.created; delete record.dates }
  await d.host.writeState(vaultId, JSON.stringify(state))
}
const datedNotes = async (d) => Object.values(JSON.parse(await d.host.readState(await d.host.vaultId())).files).filter((record) => record.created).length

const OLD_TEXT = `# Heft\n\n${randomBytes(3000).toString('base64')}\n`
const NEW_NOTE = '# Heft\n\nNeu.\n'
try {
  const kinds = [
    ['a note', 'Heft.md', 'Neu.md', false, ['Heft.md'], fillNote('Heft.md')],
    ['a PDF', 'Blatt.pdf', 'Neu.pdf', false, ['Blatt.pdf'], fillPdf('Blatt.pdf')],
    ['a folder', 'Fach', 'Neu', true, ['Fach/Heft.md', 'Fach/Blatt.pdf'], async (d) => { await fillNote('Fach/Heft.md')(d); await fillPdf('Fach/Blatt.pdf')(d) }],
  ]
  for (const [kind, from, to, folder, paths, fill] of kinds) for (const next of [to, null]) for (const again of [false, true]) {
    await check(`${kind}: ${next ? 'renamed' : 'trashed'}${again ? ', then a new one of the old name before the sync' : ''}: nothing old comes back`, async () => {
      const [one, two] = await pair(fill)
      await change(one, from, next, { folder })
      if (again) for (const path of paths) await one.put(path, path.endsWith('.pdf') ? pdf('neu') : NEW_NOTE)
      const wanted = await one.files()
      await settle(one, two)
      for (const d of [one, two]) {
        // Another PDF has the name of a trashed one: nobody else has the old handwriting here, so it is kept as one conflict copy
        // (docs/FANOTE_FORMAT.md 11.6), never on the new PDF. Renamed, it is with the new name already, and there is no copy.
        const copies = (await d.files()).filter((path) => /Blatt \(Konflikt [0-9a-f]{8}\)\.famd$/u.test(path))
        assert.equal(copies.length, again && !next && kind !== 'a note' ? 1 : 0, d.name)
        for (const copy of copies) assert.ok((await d.text(copy)).includes('Tinte alt'), d.name)
        assert.deepEqual((await d.files()).filter((path) => !copies.includes(path)), wanted, d.name)
        if (again) for (const path of paths) assert.equal(await d.text(path), path.endsWith('.pdf') ? pdf('neu') : NEW_NOTE)
      }
      assert.equal(one.engine.state.gone, undefined, 'the mark ends with the upload')
      assert.equal(one.engine.state.replaced, undefined)
    })
  }
  // The files go one after the other, and main says which only at the end. A sync at any moment in between must neither put
  // one back nor take it for deleted elsewhere.
  for (const [kind, from, to, folder, , fill] of kinds) for (const [how, next] of [['renamed', to], ['moved', `Archiv/${from.split('/').at(-1)}`], ['trashed', null]]) for (const end of ['', ', then the app is killed']) {
    await check(`${kind}: ${how} with a sync after every single file${end}: nothing old comes back`, async () => {
      const [one, two] = await pair(fill)
      let syncs = 0
      await change(one, from, next, { folder, killed: Boolean(end), between: async () => { syncs += 1; await one.sync() } })
      assert.ok(syncs >= (folder ? 1 : 2), 'the sync ran in between')
      const wanted = await one.files()
      assert.ok(!wanted.some((file) => file === from || file.startsWith(`${from}/`)), wanted.join(', '))
      if (end) { await one.engine.persistChain; await one.launch() }
      await settle(one, two)
      for (const d of [one, two]) assert.deepEqual(await d.files(), wanted, d.name)
      assert.deepEqual([one.engine.state.leaving, one.engine.state.gone], [undefined, undefined])
    })
  }
  // The delete of the old note is on the server before the new one comes. The server guards the deleted note against a much
  // shorter one, so this device has to say that the name is free.
  for (const [how, away] of [
    ['renamed', (d) => change(d, 'Heft.md', 'Neu.md')],
    ['trashed', (d) => change(d, 'Heft.md', null)],
    ['renamed with a sync in the middle', (d) => change(d, 'Heft.md', 'Neu.md', { between: () => d.sync() })],
    ['renamed outside the app', async (d) => { await fsp.rename(join(d.root, 'Heft.md'), join(d.root, 'Neu.md')); await fsp.rename(join(d.root, 'Heft.famd'), join(d.root, 'Neu.famd')) }],
  ]) await check(`a note: ${how} and synced, then a short one of the old name: it reaches the other device`, async () => {
    for (const restart of [false, true]) {
      const [one, two] = await pair(async (d) => { await fillNote('Heft.md')(d); await d.put('Heft.md', longNote('Alt').repeat(3)) })
      await away(one)
      await settle(one, two)
      assert.equal(await two.text('Heft.md'), null)
      if (restart) { await one.engine.persistChain; await one.launch() }
      // Empty for its first seconds, as a new note is.
      await one.put('Heft.md', '')
      await settle(one, two)
      await one.put('Heft.md', NEW_NOTE)
      await settle(one, two)
      for (const d of [one, two]) { assert.equal(await d.text('Heft.md'), NEW_NOTE, d.name); assert.deepEqual(d.engine.getState().failed, [], d.name) }
      assert.deepEqual(await two.files(), await one.files())
      // From then on it is guarded like every note: a damaged file does not replace it.
      await one.put('Heft.md', longNote('Neu').repeat(3))
      await settle(one, two)
      await one.put('Heft.md', '# He')
      await settle(one, two)
      for (const d of [one, two]) assert.equal(await d.text('Heft.md'), longNote('Neu').repeat(3), d.name)
    }
  })
  // The listing of the vault began before the files went and looked at them afterwards: it has neither the old names nor the
  // new ones, and nobody could tell a rename from files that are lost. What brought the ink of a renamed PDF back in the app.
  for (const [kind, from, to, folder, paths, fill] of kinds) for (const next of [to, null]) {
    await check(`${kind}: ${next ? 'renamed' : 'trashed'} while the sync lists the vault: nothing old comes back`, async () => {
      const [one, two] = await pair(fill)
      const { scan } = one.host
      let open, reached, done
      const old = [...paths, ...paths.map((path) => path.replace(/\.(?:md|pdf)$/u, '.famd'))]
      const gate = new Promise((resolve) => { open = resolve })
      const allWent = new Promise((resolve) => { reached = resolve })
      one.host.scan = async (...args) => {
        one.host.scan = scan
        const before = await scan(...args)
        done = change(one, from, next, { folder, between: async () => {
          if (old.some((path) => existsSync(join(one.root, path)))) return
          reached()
          await gate
        } })
        await allWent
        const now = new Set((await scan(...args)).map((entry) => entry.path))
        return before.filter((entry) => now.has(entry.path))
      }
      await one.sync()
      open()
      await done
      const wanted = await one.files()
      assert.ok(!wanted.some((file) => old.includes(file)), wanted.join(', '))
      await settle(one, two)
      for (const d of [one, two]) assert.deepEqual(await d.files(), wanted, d.name)
    })
  }
  await check('killed before the first file went, or the move fails: nothing is deleted', async () => {
    for (const killed of [true, false]) {
      const [one, two] = await pair(fillPdf('Blatt.pdf'))
      const all = await one.files()
      const left = await one.engine.beginLeaving('Blatt.pdf')
      await one.sync()
      if (killed) { await one.engine.persistChain; await one.launch() } else left()
      await settle(one, two)
      for (const d of [one, two]) assert.deepEqual(await d.files(), all, d.name)
      assert.equal(one.engine.state.leaving, undefined)
      // Later a file goes missing without the user: it comes back as ever.
      await fsp.rm(join(one.root, 'Blatt.famd'))
      await settle(one, two)
      for (const d of [one, two]) assert.deepEqual(await d.files(), all, d.name)
    }
  })
  await check('another vault is opened before the first file went: the change is refused and leaves nothing in the state of the first', async () => {
    for (const refused of [true, false]) {
      const [one] = await pair(fillPdf('Blatt.pdf'))
      const [{ vaultId }, { syncNow }] = [one.engine.host, one.engine]
      const first = await vaultId()
      const saved = async () => JSON.parse(await one.host.readState(first)).leaving
      const left = await one.engine.beginLeaving('Blatt.pdf')
      assert.ok((await saved()).includes('Blatt.famd'))
      one.engine.syncNow = async () => undefined
      one.engine.host.vaultId = async () => 'b'.repeat(32)
      await one.engine.switchVault()
      left(refused)
      await one.engine.persistChain
      // Not refused: the files went in the first vault, and its next push settles it.
      assert.equal((await saved())?.includes('Blatt.famd') ?? false, !refused)
      Object.assign(one.engine.host, { vaultId })
      Object.assign(one.engine, { syncNow })
    }
  })
  await check('killed after the PDF went and before its ink: the ink stays, the PDF is gone', async () => {
    const [one, two] = await pair(fillPdf('Blatt.pdf'))
    await one.engine.beginLeaving('Blatt.pdf')
    await fsp.rm(join(one.root, 'Blatt.pdf'))
    await one.engine.persistChain
    await one.launch()
    await settle(one, two)
    for (const d of [one, two]) { assert.equal(await d.text('Blatt.pdf'), null, d.name); assert.equal(await d.text('Blatt.famd'), ink('Tinte alt'), d.name) }
  })
  await check('an edit from the other device arrives in the middle of a rename: it is kept', async () => {
    const [one, two] = await pair(fillNote('Heft.md'))
    const edited = `${longNote('Alt')}\nNachtrag vom Tower.\n`
    await two.put('Heft.md', edited)
    await two.sync()
    await change(one, 'Heft.md', 'Neu.md', { between: () => one.sync() })
    await settle(one, two)
    for (const d of [one, two]) assert.deepEqual([await d.text('Heft.md'), await d.text('Neu.md')], [edited, longNote('Alt')], d.name)
  })
  await check('an edit from the other device arrives while a rename fails and is undone: the undo does not go over it', async () => {
    const [one, two] = await pair(fillNote('Heft.md'))
    const edited = `${longNote('Alt')}\nNachtrag vom Tower.\n`
    await two.put('Heft.md', edited)
    await two.sync()
    const left = await one.engine.beginLeaving('Heft.md')
    await fsp.rename(join(one.root, 'Heft.md'), join(one.root, 'Neu.md'))
    await one.sync()
    await fsp.rename(join(one.root, 'Neu.md'), join(one.root, 'Heft.md'))
    left()
    await settle(one, two)
    // (The sync in the middle uploaded the new name; that copy stays.)
    for (const d of [one, two]) assert.equal(await d.text('Heft.md'), edited, d.name)
  })
  await check('the user trashes the note while the sync is just fetching a missing file: it is not written back', async () => {
    const [one, two] = await pair(fillNote('Heft.md'))
    await fsp.rm(join(one.root, 'Heft.md'))
    one.whileDownloading = async () => {
      one.whileDownloading = null
      one.engine.markGone('Heft.md', ['Heft.famd'])
      await fsp.rm(join(one.root, 'Heft.famd'))
    }
    await settle(one, two)
    for (const d of [one, two]) assert.deepEqual(await d.files(), [], d.name)
  })
    await check('a converted account: a new, much smaller note of the old name stays what it is', async () => {
      const old = longNote('Alt') + randomBytes(30_000).toString('base64')
      const [one, two] = await pair(async (d) => d.put('Heft.fanote', await archive(old)), true)
      await change(one, 'Heft.fanote', 'Neu.fanote')
      await one.put('Heft.fanote', await archive(NEW_NOTE))
      await settle(one, two)
      for (const d of [one, two]) {
        assert.deepEqual(await d.files(), ['Heft.fanote', 'Neu.fanote'], d.name)
        assert.equal(await archiveText(d, 'Heft.fanote'), NEW_NOTE)
        assert.equal(await archiveText(d, 'Neu.fanote'), old)
      }
    })
    await check('the app is closed before the sync: the new note of the old name still goes up as it is', async () => {
      const [one, two] = await pair(fillNote('Heft.md'))
      await change(one, 'Heft.md', null)
      await one.put('Heft.md', NEW_NOTE)
      await one.engine.persistChain
      await one.launch()
      await settle(one, two)
      for (const d of [one, two]) { assert.deepEqual(await d.files(), ['Heft.md'], d.name); assert.equal(await d.text('Heft.md'), NEW_NOTE) }
    })
    await check('a mark the user did not set (a conversion, an import) lets no short file through', async () => {
      const [one, two] = await pair(fillNote('Heft.md'))
      await change(one, 'Heft.md', null, { away: (path) => { goneFiles.take(path); one.engine.markDeleted(path) } })
      await one.put('Heft.md', '# He')
      await settle(one, two)
      for (const d of [one, two]) assert.equal(await d.text('Heft.md'), longNote('Alt'), d.name)
    })
    for (const form of ['md', 'fanote']) {
      const path = `Heft.${form}`
      const old = longNote('Alt') + randomBytes(30_000).toString('base64')
      const bytes = async (text) => (form === 'md' ? text : archive(text))
      const text = (d, at) => (form === 'md' ? d.text(at) : archiveText(d, at))
      const start = () => pair(async (d) => d.put(path, await bytes(old)), form === 'fanote')
      await check(`${path}: empty at the first sync, written in afterwards, also while it is open`, async () => {
        const [one, two] = await start()
        await change(one, path, null)
        await one.put(path, await bytes(''))
        one.busy = path
        await settle(one, two)
        assert.equal(await text(one, path), '', 'the old text is not put into the new note')
        await one.put(path, form === 'md' ? NEW_NOTE : await sameNote(one, path, NEW_NOTE))
        await settle(one, two)
        for (const d of [one, two]) { assert.deepEqual(await d.files(), [path], d.name); assert.equal(await text(d, path), NEW_NOTE) }
      })
      for (const first of ['Laptop', 'Tower']) for (const word of ['', NEW_NOTE]) for (const closed of [false, true]) {
        await check(`${path}: edited on the other device meanwhile, ${first} syncs first, new note ${word ? 'written' : 'empty'}${closed ? ', app restarted' : ''}: never mixed, nothing lost`, async () => {
          const [one, two] = await start()
          const edited = `${old}\nNachtrag vom Tower.\n`
          await two.put(path, form === 'md' ? edited : await sameNote(two, path, edited))
          await change(one, path, `Neu.${form}`)
          await one.put(path, await bytes(word))
          if (closed) { await one.engine.persistChain; await one.launch() }
          if (first === 'Tower') await two.sync()
          await settle(one, two)
          await settle(one, two)
          for (const d of [one, two]) {
            const files = await d.files()
            assert.equal(await text(d, path), word, `${d.name}: ${files.join(', ')}`)
            assert.equal(await text(d, `Neu.${form}`), old)
            const copies = files.filter((file) => file.includes('(Konflikt'))
            assert.equal(copies.length, 1, files.join(', '))
            assert.equal(await text(d, copies[0]), edited)
          }
        })
      }
    }
    // Loose .md, Laptop first: the file does not say that it is another note, so the Tower still merges its edit into it.
    for (const [form, first] of [['fanote', 'Laptop'], ['fanote', 'Tower'], ['md', 'Tower']]) {
      const path = `Heft.${form}`
      await check(`${path}: both notes come from the same template, ${first} syncs first: the edit of the old one does not get into the new one`, async () => {
        const bytes = async (text) => (form === 'md' ? text : archive(text))
        const text = (d, at) => (form === 'md' ? d.text(at) : archiveText(d, at))
        const template = (day, body) => `# Heft\n\nDatum: ${day}\n\n## Aufgaben\n\n${body}`
        const old = template('?', randomBytes(30_000).toString('base64'))
        const [one, two] = await pair(async (d) => d.put(path, await bytes(old)), form === 'fanote')
        const edited = old.replace('Datum: ?', 'Datum: 5. Januar')
        await two.put(path, form === 'md' ? edited : await sameNote(two, path, edited))
        await change(one, path, null)
        await one.put(path, await bytes(template('?', 'Neu.\n')))
        if (first === 'Tower') await two.sync()
        await settle(one, two)
        await settle(one, two)
        for (const d of [one, two]) {
          assert.equal(await text(d, path), template('?', 'Neu.\n'), d.name)
          const copies = (await d.files()).filter((file) => file.includes('(Konflikt'))
          assert.equal(copies.length, 1)
          assert.equal(await text(d, copies[0]), edited)
        }
      })
    }
    // No entry was changed on both sides: entry by entry the two would mix without any clash.
    for (const first of ['Laptop', 'Tower']) {
      await check(`Heft.fanote: a new note under the old name, ${first} syncs first, only an attachment of the old one was edited elsewhere: never mixed`, async () => {
        const open = async (d, path) => fanoteStore.core.openFanote(new Uint8Array(await fsp.readFile(join(d.root, path))))
        const file = async (d, path) => Buffer.from(await (await open(d, path)).read('assets/daten.txt')).toString()
        const [one, two] = await pair(async (d) => d.put('Heft.fanote', await archive(OLD_TEXT, undefined, 'eins')), true)
        await two.put('Heft.fanote', await archive(OLD_TEXT, (await open(two, 'Heft.fanote')).manifest.created, 'zwei'))
        await change(one, 'Heft.fanote', 'Neu.fanote')
        await one.put('Heft.fanote', await archive(NEW_NOTE, undefined, 'eins'))
        if (first === 'Tower') await two.sync()
        await settle(one, two)
        await settle(one, two)
        for (const d of [one, two]) {
          assert.deepEqual([await archiveText(d, 'Heft.fanote'), await file(d, 'Heft.fanote')], [NEW_NOTE, 'eins'], d.name)
          const copies = (await d.files()).filter((name) => name.includes('(Konflikt'))
          assert.equal(copies.length, 1)
          assert.deepEqual([await archiveText(d, copies[0]), await file(d, copies[0])], [OLD_TEXT, 'zwei'])
        }
      })
    }
    // The new note is still word for word the old one: a template nobody has written in yet.
    for (const first of ['Laptop', 'Tower']) for (const act of ['edited', 'trashed']) {
      await check(`Heft.fanote: an untouched template under the old name, ${first} syncs first, the other computer ${act} the old note: both are kept`, async () => {
        const old = `# Heft\n\n${randomBytes(3000).toString('base64')}\n`
        const created = async (d, path) => fanoteStore.core.openFanote(new Uint8Array(await fsp.readFile(join(d.root, path)))).manifest.created
        const [one, two] = await pair(async (d) => d.put('Heft.fanote', await archive(old)), true)
        const edited = `${old}\nNoch ein Satz.\n`
        if (act === 'edited') await two.put('Heft.fanote', await sameNote(two, 'Heft.fanote', edited))
        else await change(two, 'Heft.fanote', null)
        await change(one, 'Heft.fanote', 'Neu.fanote')
        const fresh = await archive(old)
        await one.put('Heft.fanote', fresh)
        const born = await created(one, 'Heft.fanote')
        if (first === 'Tower') await two.sync()
        await settle(one, two)
        await settle(one, two)
        for (const d of [one, two]) {
          assert.equal(await archiveText(d, 'Heft.fanote'), old, d.name)
          assert.equal(await created(d, 'Heft.fanote'), born, `${d.name}: the new note became the old one`)
          assert.equal(await archiveText(d, 'Neu.fanote'), old)
          const copies = (await d.files()).filter((file) => file.includes('(Konflikt'))
          assert.equal(copies.length, act === 'edited' ? 1 : 0)
          if (copies.length) assert.equal(await archiveText(d, copies[0]), edited)
        }
      })
    }
    await check('the record of an older version: an older note put where the user trashed one is another note, also with its size and time', async () => {
      const [body, common] = [`# Heft\n\n${randomBytes(3000).toString('base64')}\n`, '2026-11-01T10:00:00.000Z']
      const [one, two] = await pair(async (d) => d.put('Heft.fanote', await archive(body, common)), true)
      const edited = `${body}\nNachtrag vom Tower.\n`
      await two.put('Heft.fanote', await sameNote(two, 'Heft.fanote', edited))
      await two.sync()
      await convertedTwice(one, 'Heft.fanote', '2026-10-01T10:00:00.000Z', true)
      const other = await fsp.readFile(join(one.root, 'Heft.fanote'))
      await settle(one, two)
      for (const d of [one, two]) {
        assert.deepEqual(await fsp.readFile(join(d.root, 'Heft.fanote')), other, d.name)
        const copies = (await d.files()).filter((file) => file !== 'Heft.fanote')
        assert.equal(copies.length, 1, copies.join(', '))
        assert.equal(await archiveText(d, copies[0]), edited)
      }
    })
    for (const saved of ['notifyLocalChange', 'notifyInkSaved']) {
      await check(`adding the dates an older version did not record ends when the user writes (${saved}), and goes on later`, async () => {
        const [one] = await pair(async (d) => { for (let at = 0; at < 6; at += 1) await d.put(`Heft ${at}.fanote`, await archive(`# Heft\n\n${at}\n`)) }, true)
        await withoutDates(one)
        // Every sync lists the vault first: the reads in between belong to one.
        const { read, scan } = one.host
        const reads = []
        let [round, written] = [0, 0]
        one.host.scan = async () => { round += 1; return scan() }
        one.host.read = async (path) => {
          reads.push({ path, round })
          if (reads.length === 2) { written = round; one.engine[saved]() }
          return read(path)
        }
        await one.launch()
        await one.sync()
        await one.sync()
        await one.sync()
        assert.ok(written, 'the archives are read')
        assert.equal(reads.findLastIndex((item) => item.round === written), 1, 'the file in hand is finished, no other is begun')
        assert.deepEqual([reads.length, new Set(reads.map((item) => item.path)).size, await datedNotes(one)], [6, 6, 6], 'every archive is read once')
      })
    }
    // What the app puts back is the note it was: the archive keeps its date.
    for (const synced of [true, false]) {
      await check(`a note back from the trash ${synced ? 'after' : 'before'} a sync is the same note, and edits on both computers are merged afterwards`, async () => {
        const body = `# Heft\n\n${['eins', 'zwei', 'drei'].map((word) => `${word} ${randomBytes(600).toString('base64')}`).join('\n\n')}\n`
        const [one, two] = await pair(async (d) => d.put('Heft.fanote', await archive(body)), true)
        const [file, date] = [await fsp.readFile(join(one.root, 'Heft.fanote')), await archiveDate(one, 'Heft.fanote')]
        await change(one, 'Heft.fanote', null)
        if (synced) { await settle(one, two); assert.deepEqual(await two.files(), []) }
        await one.put('Heft.fanote', file)
        await settle(one, two)
        for (const d of [one, two]) { assert.deepEqual(await d.files(), ['Heft.fanote'], d.name); assert.deepEqual([await archiveText(d, 'Heft.fanote'), await archiveDate(d, 'Heft.fanote')], [body, date]) }
        await one.put('Heft.fanote', await sameNote(one, 'Heft.fanote', body.replace('eins', 'EINS')))
        await two.put('Heft.fanote', await sameNote(two, 'Heft.fanote', body.replace('drei', 'DREI')))
        await settle(one, two)
        for (const d of [one, two]) { assert.deepEqual(await d.files(), ['Heft.fanote'], d.name); assert.equal(await archiveText(d, 'Heft.fanote'), body.replace('eins', 'EINS').replace('drei', 'DREI')) }
      })
    }
    await check('an earlier version from the history is the same note: it goes to the other computer and is merged with its edit', async () => {
      const lines = ['eins', 'zwei', 'drei', 'vier'].map((word) => `${word} ${randomBytes(600).toString('base64')}`)
      const text = (...items) => `# Heft\n\n${items.join('\n\n')}\n`
      const [first, second] = [text(...lines), text(lines[0], 'ZWEI', lines[2], lines[3])]
      const [one, two] = await pair(async (d) => d.put('Heft.fanote', await archive(first)), true)
      await one.put('Heft.fanote', await sameNote(one, 'Heft.fanote', second))
      await settle(one, two)
      await one.put('Heft.fanote', await sameNote(one, 'Heft.fanote', first))
      await two.put('Heft.fanote', await sameNote(two, 'Heft.fanote', text(lines[0], 'ZWEI', lines[2], 'VIER')))
      await settle(one, two)
      for (const d of [one, two]) { assert.deepEqual(await d.files(), ['Heft.fanote'], d.name); assert.equal(await archiveText(d, 'Heft.fanote'), text(lines[0], lines[1], lines[2], 'VIER')) }
    })
    // One note, converted on both computers: one text, two dates. `at once`: the first the new version hears of is the other's change.
    const lines = ['eins', 'zwei', 'drei', 'vier', 'fuenf'].map((word) => `${word} ${randomBytes(600).toString('base64')}`)
    const note = (edits = {}) => `# Heft\n\n${lines.map((line, at) => edits[at] ?? line).join('\n\n')}\n`
    const COMMON = '2026-11-01T10:00:00.000Z'
    for (const [word, own] of [['later', '2026-12-08T09:00:00.000Z'], ['earlier', '2026-10-01T10:00:00.000Z']]) {
      // The engine syncs when it starts, so what the other computer does `first` is there before.
      const twice = async (known, first = async () => undefined) => {
        const [one, two] = await pair(async (d) => d.put('Heft.fanote', await archive(note(), COMMON)), true)
        if (!known) { await first(two); await two.sync() }
        await convertedTwice(one, 'Heft.fanote', own)
        if (known) {
          const sent = one.uploads
          await one.sync()
          assert.equal(one.uploads, sent, 'nothing to send')
          assert.equal(await archiveDate(one, 'Heft.fanote'), own, 'the file is left as it is')
          await first(two)
          await two.sync()
        }
        return [one, two]
      }
      const same = async (one, two, body) => { for (const d of [one, two]) { assert.deepEqual(await d.files(), ['Heft.fanote'], d.name); assert.equal(await archiveText(d, 'Heft.fanote'), body, d.name) } }
      await check(`converted twice, ${word} here: an edit goes up once, with the common date`, async () => {
        const [one, two] = await twice(true)
        for (const edits of [{ 0: 'EINS' }, { 0: 'EINS', 1: 'ZWEI' }]) {
          await one.put('Heft.fanote', await sameNote(one, 'Heft.fanote', note(edits)))
          const [file, sent] = [await fsp.readFile(join(one.root, 'Heft.fanote')), one.uploads]
          await one.sync()
          assert.equal(one.uploads, sent + 1)
          await two.sync()
          const before = [one.uploads, one.downloads, two.uploads, two.downloads]
          await settle(one, two)
          assert.deepEqual([one.uploads, one.downloads, two.uploads, two.downloads], before, 'nothing goes to and fro')
          assert.deepEqual(await fsp.readFile(join(one.root, 'Heft.fanote')), file, 'the file here is not written')
          assert.deepEqual([await archiveDate(one, 'Heft.fanote'), await archiveDate(two, 'Heft.fanote')], [own, COMMON])
          await same(one, two, note(edits))
        }
      })
      for (const known of [true, false]) {
        const when = known ? '' : ', at once after the update'
        await check(`converted twice, ${word} here${when}: the other computer edits, one note`, async () => {
          const [one, two] = await twice(known, async (d) => d.put('Heft.fanote', await sameNote(d, 'Heft.fanote', note({ 4: 'FUENF' }))))
          await settle(one, two)
          await same(one, two, note({ 4: 'FUENF' }))
          // The file is the server's now. A save of an app that still had the old one brings its date back: the same note.
          await one.put('Heft.fanote', await archive(note({ 0: 'EINS', 4: 'FUENF' }), own))
          await two.put('Heft.fanote', await sameNote(two, 'Heft.fanote', note({ 2: 'DREI', 4: 'FUENF' })))
          await settle(one, two)
          await same(one, two, note({ 0: 'EINS', 2: 'DREI', 4: 'FUENF' }))
        })
        await check(`converted twice, ${word} here${when}: the other computer trashes it, it is gone on both`, async () => {
          const [one, two] = await twice(known, (d) => change(d, 'Heft.fanote', null))
          await settle(one, two)
          for (const d of [one, two]) assert.deepEqual(await d.files(), [], d.name)
        })
      }
      await check(`converted twice, ${word} here: trashed here, it is gone on both`, async () => {
        const [one, two] = await twice(true)
        await change(one, 'Heft.fanote', null)
        await settle(one, two)
        for (const d of [one, two]) assert.deepEqual(await d.files(), [], d.name)
      })
      for (const first of ['Laptop', 'Tower']) {
        await check(`converted twice, ${word} here, ${first} syncs first: edits on both are merged, twice in a row`, async () => {
          const [one, two] = await twice(true)
          await one.put('Heft.fanote', await sameNote(one, 'Heft.fanote', note({ 0: 'A0' })))
          await two.put('Heft.fanote', await sameNote(two, 'Heft.fanote', note({ 4: 'B0' })))
          if (first === 'Tower') await two.sync()
          await settle(one, two)
          await same(one, two, note({ 0: 'A0', 4: 'B0' }))
          await one.put('Heft.fanote', await sameNote(one, 'Heft.fanote', note({ 0: 'A0', 1: 'A1', 4: 'B0' })))
          await two.put('Heft.fanote', await sameNote(two, 'Heft.fanote', note({ 0: 'A0', 3: 'B1', 4: 'B0' })))
          if (first === 'Tower') await two.sync()
          await settle(one, two)
          await same(one, two, note({ 0: 'A0', 1: 'A1', 3: 'B1', 4: 'B0' }))
        })
      }
      // Another note of the same template takes the name: with the app's rename (a mark) or by another program (none).
      for (const marked of [true, false]) for (const act of ['edited', 'trashed']) for (const first of ['Laptop', 'Tower']) {
        await check(`a note made ${word}, of the same template, takes the name ${marked ? 'in the app' : 'by another program'}, ${first} syncs first, the other computer ${act} the old one: both are kept`, async () => {
          const [one, two] = await pair(async (d) => d.put('Heft.fanote', await archive(note(), COMMON)), true)
          if (act === 'edited') await two.put('Heft.fanote', await sameNote(two, 'Heft.fanote', note({ 0: 'EINS' })))
          else await change(two, 'Heft.fanote', null)
          if (marked) await change(one, 'Heft.fanote', null)
          await one.put('Heft.fanote', await archive(note(), own))
          if (first === 'Tower') await two.sync()
          await settle(one, two)
          await settle(one, two)
          for (const d of [one, two]) {
            assert.equal(await archiveDate(d, 'Heft.fanote'), own, `${d.name}: the new note became the old one`)
            assert.equal(await archiveText(d, 'Heft.fanote'), note(), d.name)
            const copies = (await d.files()).filter((file) => file !== 'Heft.fanote')
            assert.equal(copies.length, act === 'edited' ? 1 : 0, copies.join(', '))
            if (copies.length) assert.equal(await archiveText(d, copies[0]), note({ 0: 'EINS' }))
          }
        })
      }
    }
    await check('an unreadable file of the old name waits: not sent, and not replaced by the old note', async () => {
      const [one, two] = await pair(fillNote('Heft.md'))
      await change(one, 'Heft.md', null)
      const half = '<!-- fanotes-famd:v1 chars=20 -->\n{"truncated":'
      await one.put('Heft.famd', half)
      await settle(one, two)
      assert.equal(await one.text('Heft.famd'), half)
      assert.equal(await two.text('Heft.famd'), ink('Tinte alt'))
      await one.put('Heft.famd', ink('Tinte neu'))
      await settle(one, two)
      for (const d of [one, two]) assert.equal(await d.text('Heft.famd'), ink('Tinte neu'))
    })
    await check('a companion that is missing for another reason comes back', async () => {
      const [one, two] = await pair(fillPdf('Blatt.pdf'))
      await fsp.rm(join(one.root, 'Blatt.famd'))
      await fsp.rm(join(one.root, '.fanotes/pdf-side/Blatt.pdf.famd'))
      await change(one, 'Blatt.pdf', 'Neu.pdf')
      await settle(one, two)
      for (const d of [one, two]) {
        assert.equal(await d.text('Blatt.famd'), ink('Tinte alt'), d.name)
        assert.equal(await d.text('.fanotes/pdf-side/Blatt.pdf.famd'), ink('Seite alt'))
        assert.equal(await d.text('Blatt.pdf'), null)
      }
    })
    await check('version history from a tablet is loaded once, and stays with a renamed note', async () => {
      const folder = `.fanotes/history/${createHash('sha1').update('Heft.md').digest('hex')}`
      const [one, two] = await pair(fillNote('Heft.md'))
      // The desktop does not list its history; a tablet does.
      const scan = one.host.scan
      one.host.scan = async () => [...await scan(), ...await Promise.all(['index.json', '1.md'].map(async (name) => { const info = await fsp.stat(join(one.root, folder, name)); return { path: `${folder}/${name}`, size: info.size, mtimeMs: info.mtimeMs } }))]
      await one.put(`${folder}/index.json`, JSON.stringify({ path: 'Heft.md', entries: [] }))
      await one.put(`${folder}/1.md`, '# Alte Fassung\n')
      await one.sync()
      await two.sync()
      assert.equal(await two.text(`${folder}/1.md`), '# Alte Fassung\n')
      two.downloads = 0
      await two.sync()
      await two.sync()
      assert.equal(two.downloads, 0, `${two.downloads} files were downloaded again`)
      await change(two, 'Heft.md', 'Neu.md')
      await two.sync()
      await two.sync()
      assert.equal(existsSync(join(two.root, folder)), false, 'the old history folder is back')
      assert.ok(existsSync(join(two.root, `.fanotes/history/${createHash('sha1').update('Neu.md').digest('hex')}/1.md`)))
    })
    await check('the list of files that went along: only of an action that worked, and only once', async () => {
      await assert.rejects(goneFiles.during('Eins.pdf', async () => { goneFiles.note('Eins.famd'); throw new Error('locked') }))
      assert.equal(goneFiles.take('Eins.pdf'), null)
      await Promise.all(['Zwei.pdf', 'Drei.pdf'].map((path) => goneFiles.during(path, async () => { await sleep(5); goneFiles.note(path.replace('pdf', 'famd')) })))
      assert.deepEqual([goneFiles.take('Zwei.pdf'), goneFiles.take('Drei.pdf'), goneFiles.take('Zwei.pdf')], [['Zwei.famd'], ['Drei.famd'], null])
    })
  // Two notes of one size and time change names on a drive without a change time (it then says the same as the time of the file).
  const DATES = ['2026-12-01T08:00:00.000Z', '2026-11-01T08:00:00.000Z']
  const ONE = 'eins\n\nMilch und Brot\n'
  const sameSize = async (date) => {
    // Written at a moment of its own: a date that stands in the manifest twice takes less room.
    const now = '2026-12-05T09:17:43.216Z'
    const first = await archive(ONE, DATES[0], null, now)
    for (let number = 1; number < 1e9; number = Math.ceil(number * 1.01)) {
      const text = `eins\n\nBrot ${number.toString(36)}\n`
      const second = await archive(text, date, null, now)
      if (second.length === first.length) return { first, second, text }
    }
    throw new Error('no two notes of one size')
  }
  const withoutChangeTime = (d) => {
    d.reads = []
    const cut = (entry) => (entry && 'ctimeMs' in entry ? { ...entry, ctimeMs: entry.mtimeMs } : entry)
    for (const name of ['scan', 'stat', 'write']) {
      const real = d.host[name].bind(d.host)
      d.host[name] = async (...args) => { const got = await real(...args); return Array.isArray(got) ? got.map(cut) : cut(got) }
    }
    const read = d.host.read.bind(d.host)
    d.host.read = async (path, ...args) => { d.reads.push(path); if (path === d.locked) throw new Error('EBUSY'); return read(path, ...args) }
  }
  const twoOfOneSize = async (date) => {
    const { first, second, text } = await sameSize(date)
    const devices = await pair(async (d) => {
      withoutChangeTime(d)
      await d.put('Heft.fanote', first)
      await d.put('Alt.fanote', second)
      const time = Math.floor(Date.now() / 2000) * 2 - 600
      for (const name of ['Heft.fanote', 'Alt.fanote']) await fsp.utimes(join(d.root, name), time, time)
    }, true)
    return [...devices, text]
  }
  const swapNames = async (d, full) => { await change(d, 'Heft.fanote', 'Weg.fanote'); await change(d, 'Alt.fanote', 'Heft.fanote'); if (full) await change(d, 'Weg.fanote', 'Alt.fanote') }
  const notesOf = async (d) => Object.fromEntries(await Promise.all((await d.files()).filter((path) => path.endsWith('.fanote')).map(async (path) => [path, await archiveText(d, path)])))
  for (const date of DATES) for (const full of [false, true]) for (const editor of ['nobody', 'here', 'there']) {
    await check(`two notes of the same size and time ${full ? 'swap names' : 'move up one name'}, no change time, ${date === DATES[0] ? 'same' : 'other'} date, edited ${editor}: each text under its name`, async () => {
      const [one, two, text] = await twoOfOneSize(date)
      await swapNames(one, full)
      await one.sync()
      await two.sync()
      const other = full ? 'Alt.fanote' : 'Weg.fanote'
      assert.deepEqual(await notesOf(two), { [other]: ONE, 'Heft.fanote': text }, 'the other device after the swap')
      const edited = text.replace('eins', 'eins neu')
      if (editor !== 'nobody') { const d = editor === 'here' ? one : two; await d.put('Heft.fanote', await sameNote(d, 'Heft.fanote', edited)) }
      await settle(one, two)
      for (const d of [one, two]) assert.deepEqual(await notesOf(d), { [other]: ONE, 'Heft.fanote': editor === 'nobody' ? text : edited }, d.name)
      assert.equal(one.engine.state.replaced, undefined)
      one.reads.length = 0
      await one.sync()
      assert.deepEqual(one.reads.filter((path) => !path.startsWith('.fanotes/')), [], 'nothing changed: no file is read')
    })
  }
  await check('a note that took the name cannot be read just now: nothing is overwritten, and it goes up later', async () => {
    const [one, two, text] = await twoOfOneSize(DATES[1])
    await swapNames(one, true)
    one.locked = 'Heft.fanote'
    await one.sync()
    await two.sync()
    await one.sync()
    assert.equal(await archiveText(one, 'Heft.fanote'), text)
    one.locked = null
    await settle(one, two)
    for (const d of [one, two]) assert.deepEqual(await notesOf(d), { 'Alt.fanote': ONE, 'Heft.fanote': text }, d.name)
    assert.deepEqual([one.engine.state.gone, one.engine.state.replaced], [undefined, undefined])
  })
  await check('a note taken away and put back as it was, no change time: read once, nothing is sent', async () => {
    const [one] = await twoOfOneSize(DATES[1])
    await change(one, 'Heft.fanote', 'Weg.fanote')
    await change(one, 'Weg.fanote', 'Heft.fanote')
    const sent = one.uploads
    await one.sync()
    assert.equal(one.uploads, sent)
    assert.deepEqual([one.engine.state.gone, one.engine.state.replaced], [undefined, undefined])
  })
} finally {
  await vite.close()
  httpServer.closeAllConnections?.()
  httpServer.close()
  removeFolder(base)
}
print(`${passed} checks passed${failed.length ? `, ${failed.length} failed:\n - ${failed.join('\n - ')}` : ''}`)
process.exit(failed.length ? 1 : 0)
