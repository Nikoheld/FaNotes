// Sync with the real desktop host (electron/sync.cjs) on a temp vault, the real engine and the real server module
// (fanotes-site/sync-api.mjs) on a local port with temp data. Covers the QA findings about notes that vanish from
// the scan without a delete (C-2/C-4: a linked folder on a drive that is unplugged), explicit deletes in both
// directions (C-1), a remote delete on a desktop without a trash (D-21), a local delete that a newer remote edit
// undoes (C-9), an unreadable folder-locations.json (D-19) and a sign-in with another account on a device that
// holds the previous account's notes (E-22); the web host's secrets at rest (C-8) and metadata stamps (C-11); a
// locked config.json (D-20) and a locked ink companion on rename (D-22). Synthetic data only.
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
const folderLocations = require('../electron/folder-locations.cjs')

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

const temporary = fs.mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), 'fanotes-sync-safety-'))
process.env.FANOTES_SYNC_DIR = path.join(temporary, 'server')
const PORT = 19_200 + Math.floor(Math.random() * 300)
const ORIGIN = `http://127.0.0.1:${PORT}`
process.env.FANOTES_PUBLIC_ORIGIN = ORIGIN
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
const { createBrowserSyncHost } = await vite.ssrLoadModule('/src/lib/sync/browserSyncHost.ts')

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const PASSWORD = 'korrektes pferd batterie'

/** In-memory second device (web or tablet stand-in). */
const createMemoryHost = (id) => {
  const files = new Map()
  const state = new Map()
  const secrets = { value: null }
  let clock = 1_700_000_000_000
  return {
    files,
    put(file, content) { clock += 1000; files.set(file, { bytes: encoder.encode(content), mtimeMs: clock }) },
    text(file) { return files.has(file) ? decoder.decode(files.get(file).bytes) : null },
    async vaultId() { return `vault-${id}` },
    async scan() { return [...files].map(([file, entry]) => ({ path: file, size: entry.bytes.byteLength, mtimeMs: entry.mtimeMs })) },
    async read(file) { if (!files.has(file)) throw new Error(`missing ${file}`); return files.get(file).bytes },
    async write(file, bytes, mtimeMs) { files.set(file, { bytes: new Uint8Array(bytes), mtimeMs: mtimeMs || (clock += 1000) }); return { path: file, size: bytes.byteLength, mtimeMs: files.get(file).mtimeMs } },
    async remove(file) { files.delete(file) },
    state,
    async readState(vaultId) { return state.get(vaultId) ?? null },
    async writeState(vaultId, json) { if (json === null) state.delete(vaultId); else state.set(vaultId, json) },
    async readSecrets() { return secrets.value },
    async writeSecrets(json) { secrets.value = json },
  }
}

const createEngine = (host, name) => {
  const engine = new SyncEngine(new SyncApi(ORIGIN))
  engine.attach(host, { platform: 'linux', deviceName: () => name, automatic: () => false, mergeBases: false })
  return engine
}
const syncOk = async (engine, label) => {
  await engine.syncNow()
  const state = engine.getState()
  assert.equal(state.status, 'idle', `${label}: ${state.error}`)
  return state
}
const logText = (engine) => engine.getState().log.map((entry) => entry.text).join('\n')

try {
  // ── Desktop device A: a vault with a subject folder linked to a folder on an external drive ──
  const vault = path.join(temporary, 'vault')
  const drive = path.join(temporary, 'usb')
  const unplugged = path.join(temporary, 'usb-unplugged')
  const userData = path.join(temporary, 'userData')
  // The vault keeps an empty folder for a linked folder; the files live in the linked location.
  fs.mkdirSync(path.join(vault, 'Fach'), { recursive: true })
  fs.mkdirSync(path.join(drive, 'Fach'), { recursive: true })
  fs.mkdirSync(userData, { recursive: true })
  fs.writeFileSync(path.join(vault, 'Root.md'), '# Root\n\nIm Vault.\n')
  fs.writeFileSync(path.join(vault, 'Weg.md'), '# Weg\n\nWird gelöscht.\n')
  fs.writeFileSync(path.join(drive, 'Fach', 'note.md'), '# Fach\n\nexternal v1\n')
  const linked = { Fach: [path.join(drive, 'Fach')] }
  const trash = { available: true, items: [] }
  const desktopHost = createSyncHost({
    vaultRoot: async () => vault,
    userDataDirectory: userData,
    safeStorage: { isEncryptionAvailable: () => false },
    trashItem: async (target) => {
      if (!trash.available) throw new Error('no trash on this desktop')
      const destination = path.join(temporary, 'os-trash', `${trash.items.length}-${path.basename(target)}`)
      fs.mkdirSync(path.dirname(destination), { recursive: true })
      fs.renameSync(target, destination)
      trash.items.push(destination)
    },
    folderLocations: () => linked,
  })
  const A = createEngine(desktopHost, 'Laptop')
  await A.start()
  await A.register('linked@example.com', PASSWORD)
  await syncOk(A, 'A first sync')
  assert.equal(A.getState().trackedFiles, 3)

  const hostB = createMemoryHost('b')
  const B = createEngine(hostB, 'Tablet')
  await B.start()
  await B.login('linked@example.com', PASSWORD)
  await syncOk(B, 'B first sync')
  assert.equal(hostB.text('Fach/note.md'), '# Fach\n\nexternal v1\n')

  // ── C-2 / C-4: the drive is unplugged. Nothing is deleted, nothing is put back inside the vault folder ──
  fs.renameSync(drive, unplugged)
  await syncOk(A, 'A sync while unplugged')
  assert.ok(!fs.existsSync(path.join(vault, 'Fach', 'note.md')), 'no shadow copy of the linked note inside the vault folder')
  assert.match(logText(A), /verknüpfte Ordner „Fach“ ist nicht erreichbar/u, 'the user is told why the folder does not sync')
  assert.ok(A.getState().failed.some((item) => item.path === 'Fach'), 'the offline folder is listed with the files that do not sync')
  await syncOk(B, 'B sync after A unplugged')
  assert.equal(hostB.text('Fach/note.md'), '# Fach\n\nexternal v1\n', 'an unplugged drive is never a delete')

  // B edits the note while A's drive is away. A must not write it beside the drive.
  hostB.put('Fach/note.md', '# Fach\n\nexternal v2 from B\n')
  await syncOk(B, 'B uploads v2')
  await syncOk(A, 'A sync while unplugged, remote edit waiting')
  assert.ok(!fs.existsSync(path.join(vault, 'Fach', 'note.md')), 'a remote edit is not written beside the unplugged drive')
  await assert.rejects(desktopHost.write('Fach/other.md', encoder.encode('x'), Date.now()), (error) => error.code === 'EUNAVAILABLE', 'the host refuses writes into an offline linked folder')
  await assert.rejects(desktopHost.remove('Fach/note.md'), (error) => error.code === 'EUNAVAILABLE')

  // The drive comes back: the newer remote version lands on it and is never overwritten by the older copy.
  fs.renameSync(unplugged, drive)
  await syncOk(A, 'A sync after replug')
  await syncOk(A, 'A second sync after replug')
  assert.equal(fs.readFileSync(path.join(drive, 'Fach', 'note.md'), 'utf8'), '# Fach\n\nexternal v2 from B\n', 'the held remote edit reaches the drive')
  await syncOk(B, 'B sync after A replug')
  assert.equal(hostB.text('Fach/note.md'), '# Fach\n\nexternal v2 from B\n', 'the older copy on the drive never replaces the newer version')
  assert.ok(!A.getState().failed.some((item) => item.path === 'Fach'))

  // A second location of a linked folder that is offline makes the whole folder wait as well.
  linked.Fach = [path.join(drive, 'Fach'), path.join(temporary, 'nas-offline')]
  assert.deepEqual(await desktopHost.unavailable(), ['Fach'])
  linked.Fach = [path.join(drive, 'Fach')]
  assert.deepEqual(await desktopHost.unavailable(), [])

  // ── C-1: an explicit delete on the desktop reaches the other device ──
  await desktopHost.remove('Weg.md')
  A.markDeleted('Weg.md')
  const deleted = await syncOk(A, 'A pushes the delete')
  assert.ok(!deleted.failed.length, JSON.stringify(deleted.failed))
  await syncOk(B, 'B receives the delete')
  assert.equal(hostB.text('Weg.md'), null, 'the delete propagates')

  // ── C-1 / D-21: a delete from the other device reaches the desktop; without a trash the file is kept, never unlinked ──
  hostB.put('Neu.md', '# Neu\n\nvon B\n')
  await syncOk(B, 'B uploads Neu.md')
  await syncOk(A, 'A pulls Neu.md')
  assert.ok(fs.existsSync(path.join(vault, 'Neu.md')))
  hostB.files.delete('Neu.md')
  B.markDeleted('Neu.md')
  await syncOk(B, 'B deletes Neu.md')
  trash.available = false
  await syncOk(A, 'A applies the remote delete without a trash')
  trash.available = true
  assert.ok(!fs.existsSync(path.join(vault, 'Neu.md')), 'the remote delete applies')
  const removedRoot = path.join(userData, 'sync', 'removed')
  const kept = fs.readdirSync(removedRoot, { recursive: true }).filter((name) => String(name).endsWith('Neu.md'))
  assert.equal(kept.length, 1, 'the removed file is kept under the user-data directory')
  assert.equal(fs.readFileSync(path.join(removedRoot, String(kept[0])), 'utf8'), '# Neu\n\nvon B\n')

  // With a trash the file goes there.
  hostB.put('Papierkorb.md', '# P\n\nvon B\n')
  await syncOk(B, 'B uploads Papierkorb.md')
  await syncOk(A, 'A pulls Papierkorb.md')
  hostB.files.delete('Papierkorb.md')
  B.markDeleted('Papierkorb.md')
  await syncOk(B, 'B deletes Papierkorb.md')
  await syncOk(A, 'A trashes Papierkorb.md')
  assert.ok(!fs.existsSync(path.join(vault, 'Papierkorb.md')))
  assert.ok(trash.items.some((item) => item.endsWith('Papierkorb.md')), 'a remote delete goes to the trash')

  // ── A remote delete for a note edited here after the delete: the edit wins and goes back up ──
  hostB.put('Edit.md', '# Edit\n\nv1\n')
  await syncOk(B, 'B uploads Edit.md')
  await syncOk(A, 'A pulls Edit.md')
  hostB.files.delete('Edit.md')
  B.markDeleted('Edit.md')
  await syncOk(B, 'B deletes Edit.md')
  fs.writeFileSync(path.join(vault, 'Edit.md'), '# Edit\n\nv2 edited on the laptop\n')
  await syncOk(A, 'A edited after the remote delete')
  assert.equal(fs.readFileSync(path.join(vault, 'Edit.md'), 'utf8'), '# Edit\n\nv2 edited on the laptop\n', 'the local edit is kept')
  await syncOk(B, 'B gets the edit back')
  assert.equal(hostB.text('Edit.md'), '# Edit\n\nv2 edited on the laptop\n', 'the edit wins over the older delete on every device')

  // ── C-9: deleted on the desktop, edited on the tablet first: the newer edit wins, with a notice ──
  hostB.put('Root.md', '# Root\n\nvon B geändert\n')
  await syncOk(B, 'B edits Root.md')
  await desktopHost.remove('Root.md')
  A.markDeleted('Root.md')
  await syncOk(A, 'A deletes Root.md after B edited it')
  assert.equal(fs.readFileSync(path.join(vault, 'Root.md'), 'utf8'), '# Root\n\nvon B geändert\n', 'the newer edit comes back')
  assert.match(logText(A), /„Root\.md“ wurde hier gelöscht, auf einem anderen Gerät aber inzwischen geändert/u, 'the user is told why the note came back')
  await syncOk(B, 'B after the race')
  assert.equal(hostB.text('Root.md'), '# Root\n\nvon B geändert\n')

  // ── D-19: folder-locations.json that cannot be read is never replaced ──
  {
    const dir = path.join(temporary, 'locations')
    fs.mkdirSync(dir)
    const file = path.join(dir, 'folder-locations.json')
    const good = { version: 1, vaults: { '/v1': { A: ['/x'] }, '/v2': { B: ['/y'] } } }
    fs.writeFileSync(file, JSON.stringify(good))
    assert.deepEqual(folderLocations.loadStore(dir).vaults, good.vaults)
    if (process.getuid?.() !== 0) {
      fs.chmodSync(file, 0o000)
      const waits = []
      const store = folderLocations.loadStore(dir, { wait: (ms) => waits.push(ms) })
      fs.chmodSync(file, 0o600)
      assert.ok(folderLocations.isUnreadableStore(store), 'a read error is not an empty store')
      assert.ok(waits.length >= 3, 'a locked file is read again before giving up')
      folderLocations.writeMap(store, '/v1', { C: ['/z'] })
      assert.throws(() => folderLocations.saveStore(dir, store), /nicht überschrieben/u)
      assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).vaults, good.vaults, 'the other folder links survive')
    }
    fs.writeFileSync(file, '{"version":1,"vaults":{"/v1"')
    const damaged = folderLocations.loadStore(dir, { now: () => Date.UTC(2026, 11, 2) })
    assert.ok(!folderLocations.isUnreadableStore(damaged))
    assert.ok(fs.readdirSync(dir).some((name) => name.startsWith('folder-locations.json.corrupt-')), 'a damaged file is kept as a copy')
    assert.deepEqual(folderLocations.loadStore(path.join(dir, 'missing')).vaults, {})
  }

  // ── E-22: one person signs out in a browser, another signs in. Nothing crosses between the two accounts ──
  {
    const own = createMemoryHost('own')
    own.put('Eigene.md', '# Eigene\n\nNotiz des zweiten Kontos\n')
    const ownEngine = createEngine(own, 'Eigenes Gerät')
    await ownEngine.start()
    await ownEngine.register('zweite@example.com', PASSWORD)
    await syncOk(ownEngine, 'second account uploads its note')

    const shared = createMemoryHost('shared')
    const W = createEngine(shared, 'Schulcomputer')
    await W.start()
    await W.login('linked@example.com', PASSWORD)
    await syncOk(W, 'first person syncs')
    assert.ok(shared.text('Fach/note.md'), 'the first account fills the browser vault')
    const firstFiles = [...shared.files.keys()].sort()
    await W.logout()
    await W.login('zweite@example.com', PASSWORD)
    await syncOk(W, 'second person signs in')
    assert.equal(W.getState().foreignVault, 'linked@example.com', 'the second person is told whose notes these are')
    assert.equal(W.getState().vaultSync, false, 'cloud sync is held for the other account')
    assert.match(logText(W), /zuletzt mit dem Konto „linked@example\.com“ synchronisiert/u)
    const usage = (await W.refreshAccount()).usage.files
    assert.equal(usage, 1, 'none of the first person\'s notes reached the second account')
    assert.deepEqual([...shared.files.keys()].sort(), firstFiles, 'nothing of the second account was mixed into the vault')
    // The hold survives a reload of the app.
    const reloaded = createEngine(shared, 'Schulcomputer')
    await reloaded.start()
    assert.equal(reloaded.getState().foreignVault, 'linked@example.com')
    await syncOk(reloaded, 'after a reload')
    assert.equal((await reloaded.refreshAccount()).usage.files, 1)
    reloaded.dispose()

    // The first person again: no question, the notes are theirs.
    await W.logout()
    await W.login('linked@example.com', PASSWORD)
    assert.equal(W.getState().foreignVault ?? null, null)
    await syncOk(W, 'first person again')
    assert.equal(W.getState().vaultSync, true)

    // Turned on on purpose for the other account: the notes go up there.
    await W.logout()
    await W.login('zweite@example.com', PASSWORD)
    assert.equal(W.getState().vaultSync, false)
    W.vaultSyncChanged()
    await syncOk(W, 'second account after the user turned sync on')
    assert.equal(W.getState().foreignVault ?? null, null)
    assert.ok((await W.refreshAccount()).usage.files > 1, 'the user chose to upload them')
    W.dispose()
    ownEngine.dispose()
  }

  // ── Signing in to an existing account turns cloud sync on (2026-12 cross-client sync) ──
  // A device where cloud sync was off (an account was made here once, or the switch was turned off) signs in to the
  // account the person uses on the phone or tablet: its notes must arrive without a hidden switch.
  {
    const phone = createMemoryHost('phone-like')
    phone.put('Vom Handy.md', '# Vom Handy\n')
    const phoneEngine = createEngine(phone, 'Kanti+')
    await phoneEngine.start()
    await phoneEngine.register('handy@example.com', PASSWORD)
    await syncOk(phoneEngine, 'the phone uploads its note')

    const laptop = createMemoryHost('laptop-off')
    const settings = { vaultSync: false }
    const engine = new SyncEngine(new SyncApi(ORIGIN))
    engine.attach(laptop, { platform: 'linux', deviceName: () => 'Laptop', automatic: () => false, mergeBases: false, vaultSync: () => settings.vaultSync, setVaultSync: (enabled) => { settings.vaultSync = enabled } })
    await engine.start()
    await engine.login('handy@example.com', PASSWORD)
    await syncOk(engine, 'the laptop signs in')
    assert.equal(settings.vaultSync, true, 'signing in to an account turns its cloud sync on')
    assert.equal(engine.getState().vaultSync, true)
    assert.equal(laptop.text('Vom Handy.md'), '# Vom Handy\n', 'the account\'s notes arrive on the laptop')
    engine.dispose()
    phoneEngine.dispose()
  }

  // ── C-8 / C-11: the web host ──
  {
    const meta = new Map()
    const folders = new Map([['Mathe', { path: 'Mathe', color: '#ff0000' }]])
    let books = []
    const web = createBrowserSyncHost({
      files: new Map(), folders, assets: new Map(), drawings: new Map(), worksheets: new Map(),
      getSubjectBooks: () => books,
      setSubjectBooks: async (next) => { books = next },
      putFile: async () => undefined, deleteFile: async () => undefined, putAsset: async () => undefined, deleteAsset: async () => undefined,
      putDrawing: async () => undefined, deleteDrawing: async () => undefined, putWorksheet: async () => undefined, deleteWorksheet: async () => undefined,
      putFolders: async (list) => { folders.clear(); for (const folder of list) folders.set(folder.path, folder) },
      readMeta: async (key) => meta.get(key),
      writeMeta: async (key, value) => { meta.set(key, value) },
      invalidateTree: () => undefined,
    })
    const secret = JSON.stringify({ v: 1, token: 'session-token-123', vaultSecret: 'dmF1bHQtc2VjcmV0' })
    await web.writeSecrets(secret)
    const stored = meta.get('syncSecrets')
    assert.ok(typeof stored === 'string' && stored.startsWith('webenc1:'), 'the web secrets are sealed')
    assert.ok(!stored.includes('session-token-123') && !stored.includes('dmF1bHQtc2VjcmV0'), 'no token or vault secret in the clear')
    assert.equal(meta.get('syncSecretsKey').extractable, false, 'the sealing key cannot be exported')
    assert.equal(await web.readSecrets(), secret)
    meta.set('syncSecrets', secret)
    assert.equal(await web.readSecrets(), secret, 'secrets of an older version still sign in')
    assert.ok(meta.get('syncSecrets').startsWith('webenc1:'), 'and are sealed from then on')
    await web.writeSecrets(null)
    assert.equal(await web.readSecrets(), null)

    const stampOf = async (file) => (await web.scan()).find((entry) => entry.path === file)?.mtimeMs
    const first = await stampOf('.fanotes/folder-colors.json')
    assert.ok(first > 0, 'generated metadata gets a modification time')
    assert.equal(await stampOf('.fanotes/folder-colors.json'), first, 'an unchanged file keeps its stamp (no re-hash every cycle)')
    folders.set('Physik', { path: 'Physik', color: '#00ff00' })
    assert.ok(await stampOf('.fanotes/folder-colors.json') > first, 'a change moves the stamp')
    const written = await web.write('.fanotes/folder-colors.json', encoder.encode(JSON.stringify({ version: 1, colors: { Mathe: '#0000ff' } })), Date.now())
    assert.equal(written.mtimeMs, await stampOf('.fanotes/folder-colors.json'), 'a pulled file reports the stamp the next scan sees')
  }

  // ── D-20 / D-22: desktop file handling ──
  {
    const { isTransientConfigReadError } = require('../electron/config-recovery.cjs')
    for (const code of ['EBUSY', 'EPERM', 'EACCES', 'EIO']) assert.ok(isTransientConfigReadError(Object.assign(new Error(code), { code })), `${code} is not a damaged config`)
    assert.ok(!isTransientConfigReadError(new SyntaxError('Unexpected end of JSON input')), 'a parse error is damage')
    assert.ok(!isTransientConfigReadError(new Error('Konfiguration hat ein ungültiges Format.')))
    const main = fs.readFileSync(path.join(appRoot, 'electron', 'main.cjs'), 'utf8')
    assert.match(main, /retryWhileBusy\(\(\) => fsp\.readFile\(configPath\(\), 'utf8'\)\)/u, 'config.json is read with the busy retry')
    assert.match(main, /if \(isTransientConfigReadError\(error\)\) \{\n\s+\/\/[^\n]*\n\s+configOverwriteBlocked = true/u, 'a locked config is never replaced by defaults')
    assert.equal((main.match(/await relocateNoteWithCompanions\(/gu) ?? []).length, 2, 'rename and move undo the note move when its ink stays behind')
    const relocate = main.slice(main.indexOf('async function relocateNoteCompanions'), main.indexOf('async function relocateNoteWithCompanions'))
    assert.match(relocate, /for \(const item of moved\.reverse\(\)\) await relocatePath\(item\.to, item\.from\)[^\n]*\n\s+throw error/u, 'a locked companion undoes the companions moved so far and is reported')
  }

  A.dispose()
  B.dispose()
  console.log('check-sync-data-safety: ok')
} finally {
  await vite.close()
  httpServer.close()
  fs.rmSync(temporary, { recursive: true, force: true })
}
