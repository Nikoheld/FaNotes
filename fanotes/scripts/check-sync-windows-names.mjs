import assert from 'node:assert/strict'
import fs, { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { listenLocal } from './lib/local-http.mjs'

import { originalPath } from '../electron/windowsNames.mjs'
import { isWindowsUnsafePath, safeEntryName } from '../electron/entry-names.cjs'
import { retryWhileBusy } from '../electron/fs-retry.cjs'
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
const { SyncEngine } = await vite.ssrLoadModule('/src/lib/sync/engine.ts')

const encoder = new TextEncoder()
const createHost = (id, { caseInsensitive = false } = {}) => {
  const files = new Map()
  const key = (path) => (caseInsensitive ? path.normalize('NFC').toLowerCase() : path)
  let clock = 1_700_000_000_000
  const store = { state: new Map(), secrets: null }
  return {
    files,
    text(path) { const file = files.get(key(path)); return file ? Buffer.from(file.bytes).toString() : null },
    put(path, content) { clock += 1000; const old = files.get(key(path)); files.set(key(path), { name: old?.name ?? path, bytes: encoder.encode(content), mtimeMs: clock }) },
    async vaultId() { return `vault-${id}` },
    async scan() { return [...files.values()].map((file) => ({ path: file.name, size: file.bytes.byteLength, mtimeMs: file.mtimeMs })) },
    async read(path) { return files.get(key(path)).bytes },
    async write(path, bytes, mtimeMs) { const old = files.get(key(path)); files.set(key(path), { name: old?.name ?? path, bytes: new Uint8Array(bytes), mtimeMs: mtimeMs || (clock += 1000) }); return { path, size: bytes.byteLength, mtimeMs: files.get(key(path)).mtimeMs } },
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
  console.log('Windows sync names: ok')
} finally {
  a.dispose()
  b.dispose()
  await vite.close()
  httpServer.close()
  rmSync(dataDirectory, { recursive: true, force: true })
}
process.exit(0)
