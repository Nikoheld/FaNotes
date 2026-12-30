import assert from 'node:assert/strict'
import fs, { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { listenLocal } from './lib/local-http.mjs'

import { changedName, changedPath, hiddenEntry, originalName, originalPath, WindowsNames, windowsName } from '../electron/windowsNames.mjs'
import { isWindowsUnsafePath, isWindowsUnsafeSegment, safeEntryName } from '../electron/entry-names.cjs'
import { retryWhileBusy } from '../electron/fs-retry.cjs'
import { entryNameBlocked, firstFreeName, lowerName, withOriginalNames } from '../electron/note-companions.cjs'
import { ownPdfName, conflictFamdName } from '../electron/famdOwner.mjs'
import { historyFolderName, listNoteHistory, readNoteHistory, recordNoteHistorySnapshot } from '../electron/note-history.cjs'

const appRoot = fileURLToPath(new URL('..', import.meta.url))
globalThis.window = Object.assign(Object.create(null), {
  setTimeout: (...args) => setTimeout(...args),
  clearTimeout: (...args) => clearTimeout(...args),
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  fanotes: { platform: 'test' },
  location: { origin: 'http://127.0.0.1' },
})

const log = console.log
console.log = (...args) => { if (!String(args[0]).startsWith('{"time"')) log(...args) }
const dataDirectory = mkdtempSync(join(tmpdir(), 'fanotes-win-names-'))
process.env.FANOTES_SYNC_DIR = dataDirectory
process.env.FANOTES_FANOTE_MIGRATION = '1'
const { httpServer, origin: ORIGIN } = await listenLocal()
process.env.FANOTES_PUBLIC_ORIGIN = ORIGIN
if (process.platform === 'win32') {
  // The server runs on Linux only. It flushes folders and read-only handles, which Windows refuses with EPERM.
  const handle = await fs.promises.open(fileURLToPath(import.meta.url))
  const files = Object.getPrototypeOf(handle)
  await handle.close()
  const flush = files.sync
  files.sync = function sync() { return flush.call(this).catch((error) => { if (error.code !== 'EPERM') throw error }) }
  // Nor does it wait for a virus scanner that has a file open. The app does; its folders stay as they are, so that is checked.
  const ofApp = ['vault', 'profile'].map((name) => join(dataDirectory, name))
  for (const name of ['rename', 'rm', 'unlink', 'link']) {
    const run = fs.promises[name]
    fs.promises[name] = (path, ...rest) => (ofApp.some((folder) => String(path).startsWith(folder)) ? run(path, ...rest) : retryWhileBusy(() => run(path, ...rest)))
  }
}
const { handleSyncRequest } = await import('../../fanotes-site/sync-api.mjs')
httpServer.on('request', async (request, response) => {
  const url = new URL(request.url, 'http://localhost')
  if (await handleSyncRequest(request, response, url)) return
  response.writeHead(404)
  response.end()
})
const vite = await createServer({ root: appRoot, appType: 'custom', logLevel: 'silent', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
const { SyncApi } = await vite.ssrLoadModule('/src/lib/sync/api.ts')
const { SyncEngine, conflictCopyPath, isSyncablePath } = await vite.ssrLoadModule('/src/lib/sync/engine.ts')
const { keptVersionPath, numberedVariant } = await vite.ssrLoadModule('/src/lib/sync/conflicts.ts')

const encoder = new TextEncoder()
const createHost = (id, { caseInsensitive = false, decomposed = false } = {}) => {
  const files = new Map()
  // `decomposed`: a disk that lists every name in its NFD form and finds it under both (HFS+, some network drives).
  const key = (path) => (caseInsensitive ? path.normalize('NFC').toLowerCase() : decomposed ? path.normalize('NFD') : path)
  const listed = (path) => (decomposed ? path.normalize('NFD') : path)
  let clock = 1_700_000_000_000
  const store = { state: new Map(), secrets: null }
  return {
    files,
    text(path) { const file = files.get(key(path)); return file ? Buffer.from(file.bytes).toString() : null },
    put(path, content) { clock += 1000; const old = files.get(key(path)); files.set(key(path), { name: old?.name ?? listed(path), bytes: encoder.encode(content), mtimeMs: clock }) },
    async vaultId() { return `vault-${id}` },
    async scan() { return [...files.values()].map((file) => ({ path: file.name, size: file.bytes.byteLength, mtimeMs: file.mtimeMs })) },
    async read(path) { return files.get(key(path)).bytes },
    async write(path, bytes, mtimeMs) { const old = files.get(key(path)); files.set(key(path), { name: old?.name ?? listed(path), bytes: new Uint8Array(bytes), mtimeMs: mtimeMs || (clock += 1000) }); return { path, size: bytes.byteLength, mtimeMs: files.get(key(path)).mtimeMs } },
    async remove(path) { files.delete(key(path)) },
    async readState(vault) { return store.state.get(vault) ?? null },
    async writeState(vault, json) { if (json === null) store.state.delete(vault); else store.state.set(vault, json) },
    async readSecrets() { return store.secrets },
    async writeSecrets(json) { store.secrets = json },
  }
}
const createEngine = (host, name, platform, excluded = []) => {
  const engine = new SyncEngine(new SyncApi(ORIGIN))
  engine.attach(host, { fanoteCapable: () => true, includeHistory: () => true, platform, deviceName: () => name, automatic: () => false, isPathBusy: () => false, excludedPrefixes: () => excluded, onApplied: () => undefined, onConflict: () => undefined, onSignedOut: () => undefined })
  return engine
}

// A second, real vault through the desktop host (also on NTFS in desktop-windows.yml).
const { createSyncHost } = await import('../electron/sync.cjs')
const { resolveNoteLinkPath } = await vite.ssrLoadModule('/src/lib/hyperlinks.ts')
const { writeFanote, openFanote } = await vite.ssrLoadModule('/src/lib/fanote/index.ts')
const archive = async (text) => (await writeFanote({
  kind: 'markdown', title: 'Mond', created: '2026-12-10T00:00:00Z', modified: '2026-12-10T00:00:00Z',
  generator: { app: 'FaNotes', version: '1', platform: 'linux' }, entries: { 'note.md': encoder.encode(text) },
})).bytes
const body = async (bytes) => new TextDecoder().decode(await openFanote(bytes).read('note.md'))
const password = 'correct horse battery staple'
const account = 'moon@example.com'
const vault = join(dataDirectory, 'vault')
fs.mkdirSync(vault)
const host = createSyncHost({ platform: 'win32', vaultRoot: async () => vault, userDataDirectory: join(dataDirectory, 'profile'), safeStorage: { isEncryptionAvailable: () => false } })
const source = createHost('source')
const sync = async (...devices) => {
  for (const device of devices) {
    await device.syncNow()
    assert.equal(device.getState().status, 'idle', device.getState().error)
  }
}
const moon = 'Mond?.fanote'
const local = '.fnw-Mond？.fanote'

// Parts for parallel runs: `names`, `md`, `fanote`, `pdf`, or the letters of single cases. Without one, everything.
const only = new Set((process.argv[2] ?? '').split(',').filter(Boolean))
const wants = (...parts) => !only.size || parts.some((part) => only.has(part))
const failures = []
if (wants('names')) {
  // Every name our functions make on Windows is one the tree and the sync know again: never hidden, always allowed.
  const stems = ['Plan', 'Plan~2', 'Plan~', 'A~1~2', 'CON', 'nul', 'COM¹', 'CON.Teil', 'End.', 'End..', 'End ', 'End. ', 'Wo?', 'Wo？?', 'a‛b?', '‛？', 'Key␠?', 'x．y:', 'Dr. Meier?', 'Prüfung?', 'Pru\u0308fung?', 'e\u0301.', '日本?', 'ß~7', `${'l'.repeat(170)}?`, `${'？'.repeat(50)}?`, `${'‛'.repeat(40)}?`, `${'w'.repeat(180)}~12`, ' ．?', '␠']
  const at = new Date(2026, 11, 29, 22, 5)
  let made = 0
  for (const stem of stems) for (const extension of ['', '.md', '.pdf', '.fanote', '.famd']) for (const slot of [0, 1, 12]) {
    const disk = windowsName(stem + extension, slot)
    const cut = disk.slice(0, disk.length - extension.length)
    const conflict = changedPath(`.fnw1-Bio/${disk}`, (name) => conflictCopyPath(name, 'PC: "Büro"', at)).slice('.fnw1-Bio/'.length)
    const names = [disk, conflict, changedName(conflict, (name) => numberedVariant(name, 2)), changedPath(conflict, keptVersionPath), changedName(disk, (name) => `${name} Kopie`)]
    for (const count of [1, 2, 11]) {
      const occupied = new Set()
      for (let taken = 1; taken < count; taken += 1) occupied.add(lowerName(firstFreeName(disk, occupied)))
      const free = firstFreeName(disk, withOriginalNames(occupied))
      if (count > 1) assert.notEqual(originalName(free), originalName(disk))
      names.push(free, firstFreeName(free, new Set([lowerName(free)])))
    }
    // What is only appended to the name on this disk (conversion, import, shares).
    for (const added of [' 2', ' (2)', ' Kopie', ' (Konflikt PC 2026-12-29 22-05)', ' (PDF 2)', ' (Archiv 2)']) names.push(`${cut}${added}${extension}`)
    if (extension === '.pdf') names.push(ownPdfName(disk, new Set()))
    if (extension) names.push(conflictFamdName(cut, 'abcdef0123456789'))
    for (const name of names) {
      made += 1
      assert.ok(!hiddenEntry(name), `${JSON.stringify(stem + extension)} became the hidden ${JSON.stringify(name)}`)
      assert.ok(!isWindowsUnsafeSegment(name), name)
      assert.ok(isSyncablePath(name, { windowsNames: true }), name)
      assert.ok(!originalPath(name).startsWith('.fnw'), name)
      // And its name on the server leads back to the same file.
      assert.equal(new WindowsNames([name]).local(originalName(name)), name)
    }
  }
  assert.equal(originalName('.fnw-End． 2'), 'End. 2')
  log(`names: ${made} made, all known again`)
}

/** Every kind of note: how one is written, and which files it has. `text` of a note is what tells its versions apart. */
const kinds = {
  md: { files: async (stem, text) => [[`${stem}.md`, encoder.encode(text)]], main: '.md', read: async (host, stem) => Buffer.from(await host.read(`${stem}.md`)).toString() },
  fanote: { files: async (stem, text) => [[`${stem}.fanote`, await archive(text)]], main: '.fanote', read: async (host, stem) => body(await host.read(`${stem}.fanote`)) },
  pdf: { files: async (stem, text) => [[`${stem}.pdf`, encoder.encode(`pdf ${text}`)], [`${stem}.famd`, encoder.encode(`famd ${text}`)]], main: '.pdf', read: async (host, stem) => {
    const [pdf, famd] = await Promise.all(['.pdf', '.famd'].map(async (extension) => Buffer.from(await host.read(stem + extension)).toString()))
    assert.equal(famd.replace(/^famd /u, ''), pdf.replace(/^pdf /u, ''), `${stem}: the PDF and its handwriting belong together`)
    return pdf.slice(4)
  } },
}
/** On Windows a virus scanner can have a file open for a moment. */
const move = (from, to) => {
  for (let left = 40; ; left -= 1) {
    try { return fs.renameSync(from, to) } catch (error) {
      if (process.platform !== 'win32' || !left || !['EPERM', 'EBUSY', 'EACCES'].includes(error.code)) throw error
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50)
    }
  }
}
let users = 0
/** One account, a real folder with Windows names, a Linux device, and as many fresh devices as asked for. */
const scene = async (kind, run) => {
  const number = (users += 1)
  const user = `case${number}-${process.pid}@example.com`
  const root = join(dataDirectory, `vault${number}`)
  fs.mkdirSync(root)
  const desktop = createSyncHost({ platform: 'win32', vaultRoot: async () => root, userDataDirectory: join(dataDirectory, `profile${number}`), safeStorage: { isEncryptionAvailable: () => false } })
  const phone = createHost(`linux${number}`)
  const [linux, windows] = [createEngine(phone, 'Linux', 'linux'), createEngine(desktop, 'Windows', 'win32')]
  const engines = [linux, windows]
  const notes = async (host) => {
    const stems = [...new Set((await host.scan()).map(({ path }) => path).filter((path) => !path.startsWith('.fanotes/')).map((path) => path.replace(/\.\w+$/u, '')))].sort()
    return Object.fromEntries(await Promise.all(stems.map(async (stem) => [stem, await kinds[kind].read(host, stem)])))
  }
  const family = async (stem) => (await kinds[kind].files(stem, '')).map(([path]) => path)
  const s = {
    kind, root, desktop, phone, linux, windows, sync, notes,
    /** Written in the app or the Explorer on Windows. */
    async put(stem, text) { for (const [path, bytes] of await kinds[kind].files(stem, text)) { fs.mkdirSync(join(root, path, '..'), { recursive: true }); fs.writeFileSync(join(root, path), bytes) } },
    async phonePut(stem, text) { for (const [path, bytes] of await kinds[kind].files(stem, text)) { phone.put(path, ''); Object.assign(phone.files.get(path), { bytes }) } },
    async phoneRename(from, to) { for (const [old, next] of (await family(from)).map((path, at) => [path, to + path.slice(from.length)])) { const { bytes } = phone.files.get(old); phone.files.delete(old); phone.put(next, ''); phone.files.get(next).bytes = bytes }; linux.markGone(from + kinds[kind].main, null) },
    async phoneDelete(stem) { for (const path of await family(stem)) phone.files.delete(path); linux.markGone(stem + kinds[kind].main, null) },
    /** Explorer: nobody tells the app. */
    async explorer(from, to) { for (const path of await family(from)) if (fs.existsSync(join(root, path))) { fs.mkdirSync(join(root, to, '..'), { recursive: true }); move(join(root, path), join(root, to + path.slice(from.length))) } },
    /** The app: files moved, then the old name marked, as App.tsx does. */
    async rename(from, to) { await s.explorer(from, to); windows.markGone(from + kinds[kind].main, null) },
    async trash(stem) { for (const path of await family(stem)) fs.rmSync(join(root, path), { force: true, maxRetries: 10 }); windows.markGone(stem + kinds[kind].main, null) },
    folder(from, to, { app = true } = {}) { move(join(root, from), join(root, to)); if (app) windows.markGone(from, null) },
    login: async () => { await windows.start(); await windows.login(user, password) },
    /** One more device of the account: a real folder, or `memory`, a made-up disk. Its files are handled as on `s`. */
    async device(platform, { memory = null, ...options } = {}) {
      const place = join(dataDirectory, `vault${number}-${engines.length}`)
      fs.mkdirSync(place)
      const disk = memory ?? createSyncHost({ platform, vaultRoot: async () => place, userDataDirectory: `${place}-profile`, safeStorage: { isEncryptionAvailable: () => false }, ...options })
      const engine = createEngine(disk, 'Other', platform)
      engines.push(engine)
      const mark = (stem) => engine.markGone(stem + kinds[kind].main, null)
      const d = {
        root: place, host: disk, engine, mark, notes: () => notes(disk),
        async put(stem, text) { for (const [path, bytes] of await kinds[kind].files(stem, text)) { if (memory) { memory.put(path, ''); await memory.write(path, bytes) } else { fs.mkdirSync(join(place, path, '..'), { recursive: true }); fs.writeFileSync(join(place, path), bytes) } } },
        async explorer(from, to) { for (const path of await family(from)) fs.renameSync(join(place, path), join(place, to + path.slice(from.length))) },
        async rename(from, to) { await d.explorer(from, to); mark(from) },
        async trash(stem) { for (const path of await family(stem)) { if (memory) await memory.remove(path); else fs.rmSync(join(place, path)) } mark(stem) },
      }
      await engine.start()
      await engine.login(user, password)
      await sync(engine)
      return d
    },
    /** What a new device gets: the truth of the server. Nothing from Windows helps it, as if that computer was off. */
    async fresh(expected) {
      const host = createHost(`fresh${number}-${engines.length}`)
      const engine = createEngine(host, 'Fresh', 'linux')
      engines.push(engine)
      await engine.start()
      await engine.login(user, password)
      await sync(engine)
      const found = await notes(host)
      if (expected) assert.deepEqual(found, expected, 'what the server holds')
      return found
    },
    /** All devices agree, Windows has nothing twice and nothing that does not sync. */
    async settled(expected) {
      await sync(windows, linux, windows, linux)
      assert.deepEqual(await notes(phone), expected, 'Linux')
      const here = await notes(desktop)
      assert.deepEqual(Object.fromEntries(Object.entries(here).map(([stem, text]) => [originalPath(stem), text])), expected, 'Windows')
      assert.equal(Object.keys(here).length, Object.keys(expected).length, `Windows: ${Object.keys(here)}`)
      assert.deepEqual(windows.getState().failed, [])
      await s.fresh(expected)
    },
  }
  try {
    await linux.start()
    await linux.register(user, password)
    if (kind === 'fanote') for (const step of [['claim'], ['progress', { done: 0, total: 1 }], ['done']]) await linux.fanoteFormatStep(...step)
    await run(s)
  } finally {
    for (const engine of engines) engine.dispose()
  }
}
const L = '.fnw-Plan～2'
const long = (text) => `${text}\n${Array.from({ length: 900 }, (_, i) => ((i * 7919) % 100003).toString(36)).join(' ')}`
const cases = {
  async 'a file: case renamed elsewhere, away and back here'(s) {
    await s.phonePut('plan', 'P'); await s.sync(s.linux); await s.login(); await s.sync(s.windows)
    await s.phoneRename('plan', 'Plan'); await s.sync(s.linux, s.windows, s.windows)
    const [here] = Object.keys(await s.notes(s.desktop))
    await s.rename(here, 'Foo'); await s.rename('Foo', 'Plan')
    await s.sync(s.windows)
    await s.fresh({ Plan: 'P' }); await s.settled({ Plan: 'P' })
  },
  async 'a folder: case renamed elsewhere, away and back here'(s) {
    for (const name of ['a', 'b']) await s.phonePut(`bio/${name}`, name)
    await s.sync(s.linux); await s.login(); await s.sync(s.windows)
    for (const name of ['a', 'b']) await s.phoneRename(`bio/${name}`, `Bio/${name}`)
    await s.sync(s.linux, s.windows, s.windows)
    if (fs.existsSync(join(s.root, '.fnw1-Bio'))) { fs.rmSync(join(s.root, 'bio'), { recursive: true, force: true, maxRetries: 10 }); s.folder('.fnw1-Bio', 'Biologie') } else s.folder('Bio', 'Biologie')
    s.folder('Biologie', 'Bio')
    await s.sync(s.windows)
    await s.fresh({ 'Bio/a': 'a', 'Bio/b': 'b' }); await s.settled({ 'Bio/a': 'a', 'Bio/b': 'b' })
  },
  async 'b file: Plan~2 away and back'(s) {
    await s.login(); await s.put('Plan~2', 'P'); await s.sync(s.windows, s.linux)
    await s.rename('Plan~2', 'Foo'); await s.rename('Foo', L)
    await s.sync(s.windows)
    await s.fresh({ 'Plan~2': 'P' }); await s.settled({ 'Plan~2': 'P' })
  },
  async 'b edited: Plan~2 away and back with an edit, and one from Linux'(s) {
    await s.login(); await s.put('Plan~2', 'P'); await s.sync(s.windows, s.linux)
    await s.rename('Plan~2', 'Foo'); await s.rename('Foo', L); await s.put(L, 'P from Windows')
    await s.phonePut('Plan~2', 'P from Linux'); await s.sync(s.linux, s.windows)
    assert.deepEqual(Object.values(await s.fresh()).sort(), ['P from Linux', 'P from Windows'])
  },
  async 'b folder: Teil~2 away and back'(s) {
    await s.login(); await s.put('Teil~2/A', 'A'); await s.put('Teil~2/B', 'B'); await s.sync(s.windows, s.linux)
    s.folder('Teil~2', 'Foo'); s.folder('Foo', '.fnw-Teil～2')
    await s.sync(s.windows)
    await s.fresh({ 'Teil~2/A': 'A', 'Teil~2/B': 'B' }); await s.settled({ 'Teil~2/A': 'A', 'Teil~2/B': 'B' })
  },
  async 'c: Plan~2 trashed, a new note of the name before the sync'(s) {
    await s.login(); await s.put('Plan~2', 'old'); await s.sync(s.windows, s.linux)
    await s.trash('Plan~2'); await s.put(L, 'another note')
    await s.sync(s.windows)
    await s.fresh({ 'Plan~2': 'another note' }); await s.settled({ 'Plan~2': 'another note' })
  },
  async 'd file: renamed in the Explorer, the other spelling trashed'(s) {
    await s.phonePut('Plan~2', 'P'); await s.sync(s.linux); await s.login(); await s.sync(s.windows)
    await s.explorer(L, 'Plan~2'); await s.sync(s.windows, s.windows)
    if (fs.existsSync(join(s.root, L + kinds[s.kind].main))) await s.trash(L)
    await s.sync(s.windows)
    await s.fresh({ 'Plan~2': 'P' }); await s.settled({ 'Plan~2': 'P' })
  },
  async 'd copy: copied in the Explorer, the synced one trashed'(s) {
    await s.phonePut('Plan~2', 'P'); await s.sync(s.linux); await s.login(); await s.sync(s.windows)
    await s.put('Plan~2', 'P'); await s.sync(s.windows)
    await s.trash(L); await s.sync(s.windows)
    await s.fresh({ 'Plan~2': 'P' }); await s.settled({ 'Plan~2': 'P' })
  },
  async 'd folder: Bio renamed in the Explorer, the other spelling trashed'(s) {
    for (const name of ['a', 'b']) await s.phonePut(`bio/${name}`, name)
    await s.sync(s.linux); await s.login(); await s.sync(s.windows)
    for (const name of ['a', 'b']) await s.phoneRename(`bio/${name}`, `Bio/${name}`)
    await s.sync(s.linux, s.windows, s.windows)
    fs.rmSync(join(s.root, 'bio'), { recursive: true, force: true, maxRetries: 10 })
    s.folder('.fnw1-Bio', 'Bio', { app: false }); await s.sync(s.windows, s.windows)
    if (fs.existsSync(join(s.root, '.fnw1-Bio'))) { fs.rmSync(join(s.root, '.fnw1-Bio'), { recursive: true, maxRetries: 10 }); s.windows.markGone('.fnw1-Bio', null) }
    await s.sync(s.windows)
    await s.fresh({ 'Bio/a': 'a', 'Bio/b': 'b' }); await s.settled({ 'Bio/a': 'a', 'Bio/b': 'b' })
  },
  async 'J: Linux edits while the note is here twice, the synced one is trashed'(s) {
    await s.phonePut('Plan~2', 'P'); await s.sync(s.linux); await s.login(); await s.sync(s.windows)
    await s.put('Plan~2', 'P'); await s.sync(s.windows)
    await s.phonePut('Plan~2', 'P and the Linux edit'); await s.sync(s.linux, s.windows)
    await s.trash(L); await s.sync(s.windows)
    assert.ok(Object.values(await s.fresh()).includes('P and the Linux edit'), 'the edit is on the server')
    await s.sync(s.linux, s.windows, s.linux)
    for (const host of [s.phone, s.desktop]) assert.deepEqual(Object.values(await s.notes(host)).sort(), ['P', 'P and the Linux edit'])
    assert.deepEqual(Object.values(await s.fresh()).sort(), ['P', 'P and the Linux edit'])
  },
  async 'J renamed: Linux edits after a rename in the Explorer'(s) {
    await s.phonePut('Plan~2', 'P'); await s.sync(s.linux); await s.login(); await s.sync(s.windows)
    await s.explorer(L, 'Plan~2'); await s.phonePut('Plan~2', 'P and the Linux edit')
    await s.sync(s.linux, s.windows)
    await s.fresh({ 'Plan~2': 'P and the Linux edit' }); await s.settled({ 'Plan~2': 'P and the Linux edit' })
  },
  async 'r: deleted elsewhere after a rename in the Explorer'(s) {
    await s.phonePut('Plan~2', 'P'); await s.phonePut('Wo~3', 'W'); await s.sync(s.linux); await s.login(); await s.sync(s.windows)
    await s.explorer(L, 'Plan~2'); await s.explorer('.fnw-Wo～3', 'Wo~3'); await s.put('Wo~3', 'W edited here')
    await s.phoneDelete('Plan~2'); await s.phoneDelete('Wo~3')
    await s.sync(s.linux, s.windows)
    await s.fresh({ 'Wo~3': 'W edited here' }); await s.settled({ 'Wo~3': 'W edited here' })
  },
  async 'f: a real delete still arrives'(s) {
    await s.phonePut('Plan~2', 'P'); await s.phonePut('Wo?', 'W'); await s.sync(s.linux); await s.login(); await s.sync(s.windows)
    await s.trash(L); await s.sync(s.windows)
    await s.fresh({ 'Wo?': 'W' }); await s.settled({ 'Wo?': 'W' })
  },
  async 'g now: a long Plan~2 trashed, a short new one'(s) {
    await s.login(); await s.put('Plan~2', long('old')); await s.sync(s.windows, s.linux)
    await s.trash('Plan~2'); await s.put(L, 'new')
    await s.sync(s.windows)
    await s.fresh({ 'Plan~2': 'new' }); await s.settled({ 'Plan~2': 'new' })
  },
  async 'g later: a long Plan~2 trashed and synced, then a short new one'(s) {
    await s.login(); await s.put('Plan~2', long('old')); await s.sync(s.windows, s.linux)
    await s.trash('Plan~2'); await s.sync(s.windows, s.linux)
    await s.put(L, 'new'); await s.sync(s.windows)
    await s.fresh({ 'Plan~2': 'new' }); await s.settled({ 'Plan~2': 'new' })
  },
  async 'g state: a name freed under the spelling an older state kept'(s) {
    await s.login(); await s.put(L, long('old')); await s.sync(s.windows, s.linux)
    await s.trash(L); await s.sync(s.windows, s.linux)
    const id = await s.desktop.vaultId()
    const state = JSON.parse(await s.desktop.readState(id))
    s.windows.dispose()
    state.freed = Object.fromEntries(Object.entries(state.freed).map(([name, revision]) => [windowsName(name), revision]))
    await s.desktop.writeState(id, JSON.stringify(state))
    const again = createEngine(s.desktop, 'Windows', 'win32')
    try {
      await again.start(); await s.put(L, 'new'); await s.sync(again)
      await s.fresh({ 'Plan~2': 'new' })
    } finally { again.dispose() }
  },
  async 'H: a folder "End." moved to where there is one'(s) {
    await s.phonePut('End./x', 'x'); await s.phonePut('Ziel/End./y', 'y'); await s.sync(s.linux); await s.login(); await s.sync(s.windows)
    const name = firstFreeName('.fnw-End．', new Set(fs.readdirSync(join(s.root, 'Ziel')).map(lowerName)))
    s.folder('.fnw-End．', `Ziel/${name}`)
    await s.sync(s.windows)
    const expected = { 'Ziel/End./y': 'y', [`Ziel/${originalName(name)}/x`]: 'x' }
    assert.ok(!name.startsWith('.fnw') || originalName(name) !== name, name)
    await s.fresh(expected); await s.settled(expected)
  },
  async 'm: a new note "Map" beside the mapped one'(s) {
    await s.phonePut('Map', 'M'); await s.phonePut('map', 'm'); await s.sync(s.linux); await s.login(); await s.sync(s.windows)
    const stems = Object.keys(await s.notes(s.desktop))
    const mapped = stems.find((stem) => stem.startsWith('.fnw'))
    await s.trash(stems.find((stem) => stem !== mapped)); await s.sync(s.windows)
    const occupied = withOriginalNames(new Set(fs.readdirSync(s.root).map(lowerName)))
    const extension = kinds[s.kind].main
    const free = firstFreeName(originalName(mapped) + extension, occupied, (candidate) => entryNameBlocked('', candidate, occupied))
    await s.put(free.slice(0, -extension.length), 'new')
    await s.sync(s.windows)
    const expected = { [originalName(mapped)]: originalName(mapped) === 'Map' ? 'M' : 'm', [`${originalName(mapped)} 2`]: 'new' }
    await s.fresh(expected); await s.settled(expected)
  },
  async 'l: the disk cannot be looked at, then it can'(s) {
    await s.phonePut('Plan~2', 'P'); await s.phonePut('Wo?', 'W'); await s.sync(s.linux); await s.login(); await s.sync(s.windows)
    const { scan } = s.windows.host
    s.windows.host.scan = (vault, complete) => (complete ? Promise.reject(new Error('EBUSY')) : scan(vault, complete))
    await s.trash('.fnw-Wo？'); await s.sync(s.windows, s.windows)
    await s.fresh({ 'Plan~2': 'P', 'Wo?': 'W' })
    s.windows.host.scan = scan
    await s.sync(s.windows)
    await s.fresh({ 'Plan~2': 'P' }); await s.settled({ 'Plan~2': 'P' })
  },
  async 'l renamed: the disk cannot be looked at after a rename in the Explorer'(s) {
    await s.phonePut('Wo?', 'W'); await s.sync(s.linux); await s.login(); await s.sync(s.windows)
    const { scan } = s.windows.host
    s.windows.host.scan = (vault, complete) => (complete ? Promise.reject(new Error('EBUSY')) : scan(vault, complete))
    await s.explorer('.fnw-Wo？', 'Da'); await s.sync(s.windows, s.windows, s.windows)
    assert.deepEqual(await s.notes(s.desktop), { Da: 'W' }, 'the old name does not come back')
    await s.fresh({ Da: 'W', 'Wo?': 'W' })
    s.windows.host.scan = scan
    await s.sync(s.windows)
    await s.fresh({ Da: 'W' }); await s.settled({ Da: 'W' })
  },
  async 'e: a folder whose files cannot be looked at'(s) {
    if (process.platform === 'win32' || process.getuid?.() === 0) return
    for (const name of ['A', 'B', 'C', 'Fremd/y']) await s.phonePut(name, name)
    await s.sync(s.linux)
    for (const platform of ['linux', 'win32', 'darwin']) {
      const d = await s.device(platform)
      await d.put('Fremd/x', 'x')
      fs.chmodSync(join(d.root, 'Fremd'), 0o444)
      try {
        await d.trash('A'); await d.rename('B', 'B2'); await d.explorer('C', 'C2')
        await s.sync(d.engine, d.engine, d.engine)
        await s.fresh({ B2: 'B', C2: 'C', 'Fremd/y': 'Fremd/y' })
        d.mark('Fremd/y'); await s.sync(d.engine, d.engine)
        await s.fresh({ B2: 'B', C2: 'C', 'Fremd/y': 'Fremd/y' })
      } finally { fs.chmodSync(join(d.root, 'Fremd'), 0o755) }
      await s.sync(d.engine, s.linux, d.engine)
      const all = { B2: 'B', C2: 'C', 'Fremd/x': 'x', 'Fremd/y': 'Fremd/y' }
      assert.deepEqual(await d.notes(), all); await s.fresh(all)
      // As it was, for the next platform.
      await d.trash('Fremd/x'); await d.put('A', 'A'); await d.rename('B2', 'B'); await d.rename('C2', 'C')
      await s.sync(d.engine, s.linux)
      await s.fresh({ A: 'A', B: 'B', C: 'C', 'Fremd/y': 'Fremd/y' })
    }
  },
  async 'e linked: a linked folder that is listed but closed'(s) {
    if (process.platform === 'win32' || process.getuid?.() === 0) return
    for (const name of ['A', 'C', 'Extern/e']) await s.phonePut(name, name)
    await s.sync(s.linux)
    const [one, two] = ['one', 'two'].map((name) => join(s.root, '..', `linked-${s.kind}-${name}`))
    for (const folder of [one, two]) fs.mkdirSync(folder)
    const d = await s.device('linux', { folderLocations: (root) => { fs.mkdirSync(join(root, 'Extern'), { recursive: true }); return { Extern: [one, two] } } })
    for (const [path, bytes] of await kinds[s.kind].files('z', 'z')) fs.writeFileSync(join(two, path), bytes)
    await s.sync(d.engine)
    await s.fresh({ A: 'A', C: 'C', 'Extern/e': 'Extern/e', 'Extern/z': 'z' })
    fs.chmodSync(two, 0o444)
    try {
      await d.trash('C'); await s.sync(d.engine, d.engine)
      await s.fresh({ A: 'A', 'Extern/e': 'Extern/e', 'Extern/z': 'z' })
    } finally { fs.chmodSync(two, 0o755) }
    await s.sync(d.engine)
    await s.fresh({ A: 'A', 'Extern/e': 'Extern/e', 'Extern/z': 'z' })
  },
  async 'e gone: something else always goes while the disk is looked at'(s) {
    await s.phonePut('Plan~2', 'P'); await s.phonePut('Wo?', 'W'); await s.sync(s.linux); await s.login(); await s.sync(s.windows)
    const { scan } = s.windows.host
    const during = (...paths) => { s.windows.host.scan = async (vault, complete) => [...await scan(vault, complete), ...(complete ? paths.map((path) => ({ path, size: 0, mtimeMs: 0, unexamined: 'gone' })) : [])] }
    during(...(await kinds[s.kind].files('.fnw-Wo？', '')).map(([path]) => path))
    await s.trash('.fnw-Wo？'); await s.trash(L); await s.sync(s.windows)
    await s.fresh({ 'Wo?': 'W' }) // the other note goes, its own place waits
    during('Anderer Ordner'); await s.sync(s.windows)
    s.windows.host.scan = scan
    await s.fresh({}); await s.settled({})
  },
  async 't: the other spelling appears while the push runs'(s) {
    await s.login(); await s.put('Plan~2', 'P'); await s.sync(s.windows, s.linux)
    await s.trash('Plan~2')
    const { scan } = s.windows.host
    s.windows.host.scan = async (vault, complete) => { if (complete) await s.put(L, 'P'); return scan(vault, complete) }
    await s.sync(s.windows)
    s.windows.host.scan = scan
    await s.fresh({ 'Plan~2': 'P' }); await s.settled({ 'Plan~2': 'P' })
  },
  async 'u: two Unicode forms on Linux'(s) {
    const [one, two] = ['Prüfung'.normalize('NFC'), 'Prüfung'.normalize('NFD')]
    await s.phonePut(one, 'P'); await s.sync(s.linux)
    await s.phoneRename(one, 'Foo'); await s.phoneRename('Foo', two)
    await s.sync(s.linux)
    assert.deepEqual(Object.values(await s.fresh()), ['P'])
    await s.sync(s.linux)
    assert.deepEqual(Object.values(await s.fresh()), ['P'])
  },
  async 'v: a disk that lists the other Unicode form'(s) {
    const [one, two] = ['Prüfung'.normalize('NFC'), 'Prüfung'.normalize('NFD')]
    await s.phonePut(one, 'P'); await s.sync(s.linux)
    const d = await s.device('darwin', { memory: createHost('decomposed', { decomposed: true }) })
    const both = async (text) => {
      await s.sync(d.engine, s.linux, d.engine, s.linux)
      assert.deepEqual(await d.notes(), { [two]: text }); assert.deepEqual(await s.notes(s.phone), { [one]: text })
      // A new device takes the form of the last upload: one note, whatever its form.
      assert.deepEqual(Object.entries(await s.fresh()).map(([name, found]) => [name.normalize('NFC'), found]), [[one, text]])
      assert.deepEqual(d.engine.getState().failed, []); assert.deepEqual(d.engine.getState().conflicts, [])
    }
    await both('P')
    for (const text of ['first edit elsewhere', 'second edit elsewhere']) { await s.phonePut(one, text); await s.sync(s.linux); await both(text) }
    await d.put(two, 'an edit here'); await both('an edit here')
    await d.trash(two); await s.sync(d.engine, d.engine, s.linux)
    await s.fresh({}); assert.deepEqual(await d.notes(), {})
  },
  async 'v new: a conflict copy discarded on such a disk before its first push'(s) {
    const [one, two] = ['Prüfung'.normalize('NFC'), 'Prüfung'.normalize('NFD')]
    const d = await s.device('darwin', { memory: createHost('decomposed', { decomposed: true }) })
    await s.phonePut(one, 'P'); await s.sync(s.linux, d.engine)
    // The record in the form the server has, the listing in the other one: as right after a download.
    const { files } = d.engine.state
    for (const path of Object.keys(files)) if (path !== path.normalize('NFC')) { files[path.normalize('NFC')] = files[path]; delete files[path] }
    for (const [path] of await kinds[s.kind].files(one, '')) assert.equal(await d.engine.discardCopy(path), true)
    assert.deepEqual(await d.notes(), {}, two)
    await s.sync(d.engine, d.engine, s.linux)
    await s.fresh({}); assert.deepEqual(await d.notes(), {})
  },
  async 'w: the other Unicode form from outside the app, then changed elsewhere'(s) {
    if (process.platform !== 'linux') return
    const [one, two] = ['Prüfung'.normalize('NFC'), 'Prüfung'.normalize('NFD')]
    for (const synced of [true, false]) {
      await s.phonePut(one, 'P'); await s.sync(s.linux)
      const d = await s.device('linux')
      await d.explorer(one, two); if (synced) await s.sync(d.engine)
      const both = async (text) => {
        await s.sync(d.engine, s.linux, d.engine, s.linux)
        assert.deepEqual(await d.notes(), { [two]: text }, synced ? 'synced before' : 'not synced before'); assert.deepEqual(await s.notes(s.phone), { [one]: text })
        assert.deepEqual(Object.entries(await s.fresh()).map(([name, found]) => [name.normalize('NFC'), found]), [[one, text]])
        assert.deepEqual(d.engine.getState().failed, []); assert.deepEqual(d.engine.getState().conflicts, [])
      }
      await s.phonePut(one, 'edited elsewhere'); await s.sync(s.linux); await both('edited elsewhere')
      await d.put(two, 'edited here'); await both('edited here')
      await d.explorer(two, one); await d.explorer(one, two)
      if (synced) { await s.phoneDelete(one); await s.sync(s.linux) } else await d.trash(two)
      await s.sync(d.engine, s.linux, d.engine)
      assert.deepEqual(await d.notes(), {}); assert.deepEqual(await s.notes(s.phone), {}); await s.fresh({})
      d.engine.dispose()
    }
  },
  async 'w deleted: the other Unicode form from outside the app, deleted elsewhere before a sync'(s) {
    if (process.platform !== 'linux') return
    const [one, two] = ['Prüfung'.normalize('NFC'), 'Prüfung'.normalize('NFD')]
    await s.phonePut(one, 'P'); await s.sync(s.linux)
    const d = await s.device('linux')
    await d.explorer(one, two); await s.phoneDelete(one)
    await s.sync(s.linux, d.engine, s.linux, d.engine)
    assert.deepEqual(await d.notes(), {}); assert.deepEqual(await s.notes(s.phone), {}); await s.fresh({})
  },
}
for (const kind of Object.keys(kinds)) {
  for (const [name, run] of Object.entries(cases)) {
    if (!wants(kind, name.split(/[: ]/u)[0], `${kind}:${name.split(/[: ]/u)[0]}`)) continue
    try {
      await scene(kind, run)
      log(`ok   ${kind} ${name}`)
    } catch (error) {
      failures.push(`${kind} ${name}`)
      log(`FAIL ${kind} ${name}\n     ${String(error?.message ?? error).split('\n').filter(Boolean).slice(0, 14).join('\n     ')}`)
    }
  }
}
if (!wants('names')) await finish()
const a = createEngine(source, 'Source', 'linux')
let b = createEngine(host, 'Desktop', 'win32')
try {
  source.files.set(moon, { name: moon, bytes: await archive('First night'), mtimeMs: Date.now() })
  const others = ['Mond？.md', 'Plan?/CON.md', 'Plan?/NUL.pdf', 'Plan?/NUL.famd', 'Plan?/CON.famd',
    'AUX./Star*<>:"|.md', 'End. /Space ', 'Key\t.md', 'Key␉.md', 'Why？?.md', 'Why??.md',
    'Camp?/Map.md', 'camp?/map.md', 'Camp?/Map.famd', 'camp?/map.famd']
  for (const name of others) source.put(name, '# ' + name + '\n')
  await a.start()
  await a.register(account, password)
  await a.fanoteFormatStep('claim')
  await a.fanoteFormatStep('progress', { done: 0, total: 1 })
  await a.fanoteFormatStep('done')
  await sync(a)
  await b.start()
  await b.login(account, password)
  await sync(b)
  assert.deepEqual(a.getState().failed, [])
  assert.ok(fs.existsSync(join(vault, local)), 'Windows receives the question-mark archive')
  assert.equal(await body(await host.read(local)), 'First night')
  assert.deepEqual(b.getState().failed, [])
  const pathPairs = async () => (await host.scan()).map(({ path }) => [originalPath(path), path])
  const paths = Object.fromEntries(await pathPairs())
  assert.deepEqual(Object.keys(paths).sort(), [moon, ...others].sort())
  for (const name of others) {
    assert.ok(!isWindowsUnsafePath(paths[name]), name)
    assert.equal(Buffer.from(await host.read(paths[name])).toString(), source.text(name), name)
  }
  for (const stem of ['Plan?/CON', 'Plan?/NUL', 'Camp?/Map', 'camp?/map']) {
    assert.equal(paths[stem + '.famd'].slice(0, -5), (paths[stem + '.md'] ?? paths[stem + '.pdf']).replace(/\.\w+$/u, ''))
  }
  for (const name of ['Mond？.md', 'Plan?/CON.md', 'Plan?/NUL.pdf', 'Camp?/Map.md', 'camp?/map.md']) {
    const tree = Object.values(paths).map((relativePath) => ({ kind: 'file', relativePath }))
    assert.equal(resolveNoteLinkPath(name, '', 'Start.md', tree), paths[name])
  }
  assert.equal(resolveNoteLinkPath('CON', '', paths['Plan?/NUL.pdf'], [{ kind: 'file', relativePath: paths['Plan?/CON.md'] }]), paths['Plan?/CON.md'])
  const here = paths['Camp?/Map.md']
  await recordNoteHistorySnapshot(vault, here, 'Earlier text', { force: true })
  const [previous] = await listNoteHistory(vault, here)
  // Desktop scans leave local history private. When a peer supplies a history
  // with the original path, Windows also finds it by the on-disk alias.
  const history = '.fanotes/history/' + historyFolderName('Camp?/Map.md')
  const index = fs.readFileSync(join(vault, history, 'index.json'), 'utf8')
  assert.equal(JSON.parse(index).path, 'Camp?/Map.md')
  for (const file of ['index.json', previous.id + '.md']) {
    const path = history + '/' + file
    source.put(path, fs.readFileSync(join(vault, path), 'utf8'))
    fs.unlinkSync(join(vault, path))
  }
  await sync(a, b)
  assert.equal((await readNoteHistory(vault, here, previous.id)).content, 'Earlier text')
  assert.equal((await readNoteHistory(vault, 'Camp?/Map.md', previous.id)).content, 'Earlier text')

  const put = async (name, text) => host.write(name, encoder.encode(text), Date.now())
  const names = () => [...source.files.keys()].filter((path) => !path.startsWith('.fanotes/history/')).sort()
  await host.write(local, await archive('Second night from Windows'), Date.now())
  await put(here, '# Map\n\nEdit on Windows')
  await sync(b, a, b)
  assert.equal(await body(await source.read(moon)), 'Second night from Windows')
  assert.equal(JSON.parse(source.text(history + '/index.json')).path, 'Camp?/Map.md')
  assert.equal(source.text(history + '/' + previous.id + '.md'), 'Earlier text')
  assert.equal(source.text('Camp?/Map.md'), '# Map\n\nEdit on Windows')
  assert.deepEqual(names(), [moon, ...others].sort())
  assert.deepEqual((await b.compareWithServer({ full: true })).rows, [])

  // Old builds drop dot names from the state and never scan them. Simulate their
  // state rewrite, then reopen with a server edit beyond the old cursor.
  const vaultId = await host.vaultId()
  const state = JSON.parse(await host.readState(vaultId))
  assert.equal(state.files[local].id, JSON.parse(await source.readState(await source.vaultId())).files[moon].id)
  b.dispose()
  delete state.windowsMapped
  for (const path in state.files) if (path.split('/').some((part) => part.startsWith('.'))) delete state.files[path]
  await host.writeState(vaultId, JSON.stringify(state))
  b = createEngine(host, 'Desktop', 'win32')
  await b.start()
  await sync(b, a)
  assert.deepEqual(names(), [moon, ...others].sort())
  assert.deepEqual(b.getState().failed, [])

  // `~2` is a valid Windows name that synced before: a file that has it keeps it, and there is no second copy.
  fs.mkdirSync(join(vault, 'Alt'))
  await put('Alt/Plan~2.md', '# Alt\n')
  await sync(b, a)
  assert.equal(source.text('Alt/Plan~2.md'), '# Alt\n')
  source.put('Alt/Plan~2.md', '# Von Linux\n')
  await sync(a, b)
  assert.equal(Buffer.from(await host.read('Alt/Plan~2.md')).toString(), '# Von Linux\n')
  await put('Alt/Plan~2.md', '# Von Windows\n')
  await sync(b, a)
  assert.equal(source.text('Alt/Plan~2.md'), '# Von Windows\n')
  assert.deepEqual((await host.scan()).map(({ path }) => path).filter((path) => path.startsWith('Alt/')), ['Alt/Plan~2.md'])

  // The empty pages of a PDF stay with it, also beside its case twin, whichever file comes first.
  source.put('.fanotes/pdf-side/Wald?/Karte.pdf.famd', 'big')
  source.put('.fanotes/pdf-side/wald?/karte.pdf.famd', 'small')
  await sync(a, b)
  source.put('wald?/karte.pdf', 'small pdf')
  source.put('Wald?/Karte.pdf', 'big pdf')
  await sync(a, b)
  const placed = Object.fromEntries(await pathPairs())
  for (const [name, text] of [['Wald?/Karte.pdf', 'big'], ['wald?/karte.pdf', 'small']]) {
    assert.equal(Buffer.from(await host.read(placed[name])).toString(), text + ' pdf')
    assert.equal(Buffer.from(await host.read('.fanotes/pdf-side/' + placed[name] + '.famd')).toString(), text)
  }

  const created = safeEntryName('Fern?.md', '', { windows: true })
  const folder = safeEntryName('Wald:', '', { windows: true })
  await put(created, '# Neu\n')
  await sync(b, a)
  assert.equal(source.text('Fern?.md'), '# Neu\n')
  const moved = folder + '/' + safeEntryName('Himmel*.md', '', { windows: true })
  fs.mkdirSync(join(vault, folder))
  fs.renameSync(join(vault, created), join(vault, moved))
  b.markGone(created, null)
  await sync(b, a)
  assert.equal(source.text('Fern?.md'), null)
  assert.equal(source.text('Wald:/Himmel*.md'), '# Neu\n')
  const trash = join(dataDirectory, 'trash')
  fs.renameSync(join(vault, moved), trash)
  b.markGone(moved, null)
  await sync(b, a)
  assert.equal(source.text('Wald:/Himmel*.md'), null)
  fs.renameSync(trash, join(vault, moved))
  await sync(b, a)
  assert.equal(source.text('Wald:/Himmel*.md'), '# Neu\n')
  source.put('Wald:/Himmel*.md', '# From Linux\n')
  await sync(a, b)
  assert.equal(fs.readFileSync(join(vault, moved), 'utf8'), '# From Linux\n')

  // Both devices change the same line offline.
  await put(moved, '# From Windows again\n')
  source.put('Wald:/Himmel*.md', '# Another Linux edit\n')
  await sync(a, b, a, b)
  const versions = names().filter((name) => name.startsWith('Wald:/Himmel*'))
  assert.equal(versions.length, 2)
  assert.deepEqual(versions.map(source.text).sort(), ['# Another Linux edit\n', '# From Windows again\n'])
  assert.ok(!names().some((name) => name.includes('.fnw')))
  const tooLong = 'x'.repeat(250) + '?.md'
  source.put(tooLong, 'Very long')
  await sync(a, b)
  assert.deepEqual(b.getState().failed.map((file) => file.path), [tooLong])
  assert.match(b.getState().failed[0].reason, /Kürze/u)
  source.files.delete(tooLong)
  a.markGone(tooLong, null)
  await sync(a, b)
  assert.deepEqual(b.getState().failed, [])
} catch (error) {
  failures.push('names')
  log(error)
} finally {
  a.dispose()
  b.dispose()
}
await finish()

async function finish() {
  await vite.close()
  httpServer.close()
  rmSync(dataDirectory, { recursive: true, force: true })
  if (failures.length) log(`Windows sync names: ${failures.length} failed: ${failures.join('; ')}`)
  else log(only.size ? `Windows sync names (${[...only]}): ok` : 'Windows sync names: ok')
  process.exit(failures.length ? 1 : 0)
}
