// The sync brings a PDF, a note and their `X.famd` one after the other. Until all of them are here nobody can say whose the
// handwriting is (docs/FANOTE_FORMAT.md 11.3, `pending`): the engine tells the host which files of such a name are still on
// their way, before it writes the first of them, and takes one off the list only when it is done with it. Real server module
// and engine, in-memory vaults, the app's own list on the disk (electron/sync-arriving.cjs). Made-up files only.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { listenLocal } from './lib/local-http.mjs'

const { createArrivingFiles } = createRequire(import.meta.url)('../electron/sync-arriving.cjs')
const appRoot = fileURLToPath(new URL('..', import.meta.url))
globalThis.window = Object.assign(Object.create(null), {
  setTimeout: (...args) => setTimeout(...args),
  clearTimeout: (...args) => clearTimeout(...args),
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  fanotes: { platform: 'test' },
  location: { origin: 'http://127.0.0.1' },
})
const dataDirectory = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'fanotes-sync-owner-'))
process.env.FANOTES_SYNC_DIR = join(dataDirectory, 'server')
const { httpServer, origin } = await listenLocal()
process.env.FANOTES_PUBLIC_ORIGIN = origin
const { handleSyncRequest } = await import('../../fanotes-site/sync-api.mjs')
// The server logs one JSON line per request.
const log = console.log
console.log = (...args) => { if (typeof args[0] === 'string' && args[0].startsWith('{"')) return; log(...args) }
httpServer.on('request', async (request, response) => {
  if (await handleSyncRequest(request, response, new URL(request.url, 'http://localhost'))) return
  response.writeHead(404)
  response.end()
})
const vite = await createServer({ root: appRoot, appType: 'custom', logLevel: 'silent', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
const { SyncApi } = await vite.ssrLoadModule('/src/lib/sync/api.ts')
const { SyncEngine } = await vite.ssrLoadModule('/src/lib/sync/engine.ts')
const { openNames } = await vite.ssrLoadModule('/src/lib/sync/arriving.ts')

const createHost = (id) => {
  const files = new Map(), state = new Map()
  let secrets = null, clock = 1_700_000_000_000
  const directory = join(dataDirectory, `device-${id}`), folder = () => host.folder
  const list = createArrivingFiles({ directory: () => directory })
  const vaultId = createHash('sha256').update(directory).digest('hex').slice(0, 32)
  const host = {
    files, list, folder: 'S',
    /** Another program gives the files of the folder the other spelling of their names. */
    respell: (form) => { for (const [path, file] of [...files]) { files.delete(path); files.set(path.normalize(form), file) } },
    onRefuse: () => undefined,
    /** What the app would be told about the folder at each write. */
    seen: [],
    refuse: null,
    full: false,
    text: (path) => (files.has(path) ? Buffer.from(files.get(path).bytes).toString() : null),
    put: (path, content) => { clock += 1000; files.set(path, { bytes: new TextEncoder().encode(content), mtimeMs: clock }) },
    vaultId: async () => vaultId,
    scan: async () => [...files].map(([path, file]) => ({ path, size: file.bytes.byteLength, mtimeMs: file.mtimeMs })),
    read: async (path) => files.get(path).bytes,
    write: async (path, bytes, mtimeMs) => {
      host.seen.push({ path, waits: list.namesIn(directory, folder()).sort() })
      if (host.refuse === path) host.onRefuse()
      if (host.refuse === path) throw new Error('EIO: the drive does not answer')
      files.set(path, { bytes: new Uint8Array(bytes), mtimeMs: mtimeMs || (clock += 1000) })
      return { path, size: bytes.byteLength, mtimeMs: files.get(path).mtimeMs }
    },
    remove: async (path) => { files.delete(path) },
    // An older, longer list takes longer: it must not be the one that is kept in the end.
    arriving: async (paths, vault) => { if (host.full) throw new Error('ENOSPC'); if (paths.length) await new Promise((resolve) => setTimeout(resolve, 40)); await list.set(vault, paths) },
    readState: async (vault) => state.get(vault) ?? null,
    writeState: async (vault, json) => { if (json === null) state.delete(vault); else state.set(vault, json) },
    readSecrets: async () => secrets,
    writeSecrets: async (json) => { secrets = json },
    waiting: () => list.namesIn(directory, folder()).sort(),
    afterRestart: () => createArrivingFiles({ directory: () => directory }).namesIn(directory, folder()).sort(),
  }
  return host
}
const createEngine = (host, name, platform = 'linux') => {
  const engine = new SyncEngine(new SyncApi(origin))
  engine.attach(host, { platform, deviceName: () => name, automatic: () => false, isPathBusy: () => false, excludedPrefixes: () => [], onApplied: () => undefined, onConflict: () => undefined, onRemoteNotice: () => undefined, vaultSync: () => true, setVaultSync: () => undefined })
  return engine
}

try {
  assert.deepEqual(openNames(['S/X.famd', 'S/Y.famd', 'S/Z.md', 'T/X.pdf'], ['S/x.PDF', 'S/X.md', 'S/Y.md', 'T/Q.md']), ['S/X.famd'], 'only a name that a PDF and a text note share')
  assert.deepEqual(openNames(['S/X.pdf', 'S/X.md'], []), ['S/X.md', 'S/X.pdf'], 'both on their way')

  const hostA = createHost('a')
  hostA.put('S/X.md', '# X\n\nText der Notiz.\n')
  hostA.put('S/X.pdf', '%PDF-1.4 made up')
  hostA.put('S/X.famd', 'Handschrift')
  hostA.put('S/Allein.md', '# Allein\n')
  const A = createEngine(hostA, 'A')
  await A.start()
  await A.register('owner@example.com', 'korrektes pferd batterie')
  await A.syncNow()
  assert.equal(A.getState().status, 'idle', A.getState().error)
  assert.deepEqual(hostA.waiting(), [], 'what is sent does not wait')

  const hostB = createHost('b')
  hostB.refuse = 'S/X.famd'
  const B = createEngine(hostB, 'B')
  await B.start()
  await B.login('owner@example.com', 'korrektes pferd batterie')
  await B.syncNow().catch(() => undefined)
  assert.ok(hostB.seen.length >= 3, 'the files were tried')
  for (const { path, waits } of hostB.seen) {
    assert.ok(waits.includes('X.famd'), `${path}: the handwriting is known to be on its way`)
    assert.ok(path === 'S/Allein.md' || waits.includes(path.slice(2)), `${path} is on the list while it is written`)
    assert.ok(!waits.includes('Allein.md'), 'a name nobody shares is not on it')
  }
  assert.equal(hostB.text('S/X.famd'), null)
  assert.ok(hostB.waiting().includes('X.famd'), 'a file that did not arrive stays on the list')
  assert.deepEqual(hostB.afterRestart(), hostB.waiting(), 'also after the app was closed')
  hostB.refuse = null
  await B.syncNow()
  await B.syncNow()
  assert.equal(hostB.text('S/X.famd'), 'Handschrift')
  assert.deepEqual(hostB.waiting(), [], 'everything is here: nothing waits any more')
  assert.deepEqual(hostB.afterRestart(), [])

  // A list that cannot be kept: nothing of such a name is written.
  hostA.put('S/X.famd', 'Handschrift, weiter geschrieben')
  hostA.put('S/X.md', '# X\n\nText der Notiz, laenger.\n')
  await A.syncNow()
  hostB.full = true
  hostB.seen.length = 0
  await B.syncNow().catch(() => undefined)
  assert.deepEqual(hostB.seen, [], 'nothing is written without the list')
  assert.equal(hostB.text('S/X.famd'), 'Handschrift')
  hostB.full = false
  await B.syncNow()
  await B.syncNow()
  assert.equal(hostB.text('S/X.famd'), 'Handschrift, weiter geschrieben')
  assert.deepEqual(hostB.waiting(), [])

  // Windows cannot hold "Wer?": the engine writes the three under a name of this disk, and the list has exactly that one.
  for (const extension of ['md', 'pdf', 'famd']) hostA.put(`S/Wer?.${extension}`, `Wer ${extension}`)
  await A.syncNow()
  const hostW = createHost('w')
  hostW.refuse = 'S/.fnw-Wer？.famd'
  const W = createEngine(hostW, 'W', 'win32')
  await W.start()
  await W.login('owner@example.com', 'korrektes pferd batterie')
  await W.syncNow().catch(() => undefined)
  const mapped = hostW.seen.filter(({ path }) => path.includes('Wer'))
  assert.deepEqual([...new Set(mapped.map(({ path }) => path))].sort(), ['S/.fnw-Wer？.famd', 'S/.fnw-Wer？.md', 'S/.fnw-Wer？.pdf'])
  for (const { path, waits } of mapped) {
    assert.ok(waits.includes('.fnw-Wer？.famd') && waits.includes(path.slice(2)), `${path}: on the list by its name on this disk`)
    assert.ok(!waits.some((name) => name.includes('?')), 'not by the name on the server')
  }
  assert.ok(hostW.waiting().includes('.fnw-Wer？.famd'))
  hostW.refuse = null
  await W.syncNow()
  await W.syncNow()
  assert.equal(hostW.text('S/.fnw-Wer？.famd'), 'Wer famd')
  assert.deepEqual(hostW.waiting(), [])
  // A new version for the file that is here: the known one, no second name.
  hostA.put('S/Wer?.famd', 'Wer famd, weiter')
  await A.syncNow()
  hostW.seen.length = 0
  await W.syncNow()
  assert.deepEqual(hostW.seen, [{ path: 'S/.fnw-Wer？.famd', waits: ['.fnw-Wer？.famd'] }])
  assert.deepEqual(hostW.waiting(), [])

  // The other Unicode form: the record follows the file during the pull, and the list names the file that is here. The folder
  // is found in both forms.
  const nfc = (name) => name.normalize('NFC'), nfd = (name) => name.normalize('NFD')
  for (const extension of ['md', 'pdf', 'famd']) hostA.put(nfc(`Fächer/Prüfung.${extension}`), `Prüfung ${extension}`)
  await A.syncNow()
  await B.syncNow()
  hostB.folder = nfc('Fächer')
  hostB.respell('NFD')
  hostA.put(nfc('Fächer/Prüfung.famd'), 'Prüfung famd, weiter')
  await A.syncNow()
  hostB.refuse = nfd('Fächer/Prüfung.famd')
  hostB.seen.length = 0
  await B.syncNow().catch(() => undefined)
  assert.ok(hostB.seen.length, 'the file was tried')
  for (const seen of hostB.seen) assert.deepEqual(seen, { path: nfd('Fächer/Prüfung.famd'), waits: [nfd('Prüfung.famd')] })
  assert.deepEqual(hostB.waiting(), [nfd('Prüfung.famd')])
  hostB.folder = nfd('Fächer')
  assert.deepEqual(hostB.waiting(), [nfd('Prüfung.famd')], 'the folder in its other form')
  // Its name changes back after the pull looked: the push finds it, and the list follows.
  hostB.onRefuse = () => hostB.respell('NFC')
  await B.syncNow().catch(() => undefined)
  assert.equal(hostB.text(nfc('Fächer/Prüfung.famd')), 'Prüfung famd')
  assert.deepEqual(hostB.waiting(), [nfc('Prüfung.famd')], 'the list follows the record')
  hostB.refuse = null
  await B.syncNow()
  await B.syncNow()
  assert.equal(hostB.text(nfc('Fächer/Prüfung.famd')), 'Prüfung famd, weiter')
  assert.equal(hostB.text(nfd('Fächer/Prüfung.famd')), null, 'no second file')
  assert.deepEqual(hostB.waiting(), [])
  // A new file from elsewhere for a folder that is here in the other form counts with the PDF and the note there.
  assert.deepEqual(openNames([nfc('Fächer/Prüfung.famd')], [nfd('Fächer/Prüfung.pdf'), nfd('Fächer/Prüfung.md')]), [nfc('Fächer/Prüfung.famd')])
  console.log('check-sync-famd-owner: ok')
} finally {
  await vite.close()
  httpServer.close()
  rmSync(dataDirectory, { recursive: true, force: true })
}
process.exit(0)
