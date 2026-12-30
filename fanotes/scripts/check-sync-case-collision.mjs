// Two notes whose paths differ only in case live side by side on a Linux device. A Windows or macOS device has one
// physical file for both names: it must not write one note over the other (and upload the result), and the other
// devices keep both notes unchanged. Real server module, in-memory vaults with a case-insensitive disk.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { listenLocal } from './lib/local-http.mjs'

const appRoot = fileURLToPath(new URL('..', import.meta.url))
globalThis.window = Object.assign(Object.create(null), {
  setTimeout: (...args) => setTimeout(...args),
  clearTimeout: (...args) => clearTimeout(...args),
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  fanotes: { platform: 'test' },
  location: { origin: 'http://127.0.0.1' },
})

const dataDirectory = mkdtempSync(join(tmpdir(), 'fanotes-sync-case-'))
process.env.FANOTES_SYNC_DIR = dataDirectory
const { httpServer, origin: ORIGIN } = await listenLocal()
process.env.FANOTES_PUBLIC_ORIGIN = ORIGIN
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
  engine.attach(host, { platform, deviceName: () => name, automatic: () => false, isPathBusy: () => false, excludedPrefixes: () => excluded, onApplied: () => undefined, onConflict: () => undefined, onSignedOut: () => undefined })
  return engine
}

try {
  const hostL = createHost('l')
  hostL.put('Mathe/Algebra.md', '# Algebra\n\nGross geschrieben.\n')
  hostL.put('Mathe/algebra.md', '# algebra\n\nKlein geschrieben, andere Notiz.\n')
  const L = createEngine(hostL, 'Linux', 'linux')
  await L.start()
  await L.register('case@example.com', 'korrektes pferd batterie')
  await L.syncNow()
  assert.equal(L.getState().status, 'idle', L.getState().error)

  for (const platform of ['win32', 'darwin']) {
    const hostW = createHost(`w-${platform}`, { caseInsensitive: true })
    const W = createEngine(hostW, platform, platform)
    await W.start()
    await W.login('case@example.com', 'korrektes pferd batterie')
    await W.syncNow()
    assert.equal(hostW.files.size, platform === 'win32' ? 2 : 1, `${platform}: one physical file per supported name`)
    if (platform === 'win32') assert.deepEqual([...hostW.files.values()].map((file) => Buffer.from(file.bytes).toString()).sort(), [hostL.text('Mathe/Algebra.md'), hostL.text('Mathe/algebra.md')].sort())
    const first = hostW.text('Mathe/Algebra.md')
    for (let round = 0; round < 3; round += 1) {
      await W.syncNow()
      await L.syncNow()
      await W.syncNow()
    }
    assert.equal(hostW.text('Mathe/Algebra.md'), first, `${platform}: the file is not rewritten with the other note`)
    assert.equal(hostW.files.size, platform === 'win32' ? 2 : 1, `${platform}: no conflict copies pile up`)
    assert.equal(hostL.text('Mathe/Algebra.md'), '# Algebra\n\nGross geschrieben.\n', `${platform}: the first note is unchanged elsewhere`)
    assert.equal(hostL.text('Mathe/algebra.md'), '# algebra\n\nKlein geschrieben, andere Notiz.\n', `${platform}: the second note is unchanged elsewhere`)
    // A third Linux device still gets both notes as they were.
    const hostL2 = createHost(`l2-${platform}`)
    const L2 = createEngine(hostL2, 'Linux 2', 'linux')
    await L2.start()
    await L2.login('case@example.com', 'korrektes pferd batterie')
    await L2.syncNow()
    assert.equal(hostL2.text('Mathe/Algebra.md'), '# Algebra\n\nGross geschrieben.\n', `${platform}: server copy of the first note`)
    assert.equal(hostL2.text('Mathe/algebra.md'), '# algebra\n\nKlein geschrieben, andere Notiz.\n', `${platform}: server copy of the second note`)
    assert.equal(W.getState().failed.length, platform === 'win32' ? 0 : 1, `${platform}: the clashing name is reported`)
  }
  // A folder kept on this device is named in any case the user typed: Windows and macOS hold one folder for both.
  for (const platform of ['win32', 'darwin']) {
    const hostK = createHost(`k-${platform}`, { caseInsensitive: true })
    hostK.put('Privat/Geheim.md', '# Geheim\n\nnur hier\n')
    hostK.put('Offen.md', '# Offen\n')
    const K = createEngine(hostK, platform, platform, ['privat'])
    await K.start()
    await K.register(`fold-${platform}@example.com`, 'korrektes pferd batterie')
    await K.syncNow()
    assert.equal(K.getState().status, 'idle', K.getState().error)
    const hostO = createHost(`o-${platform}`)
    const O = createEngine(hostO, 'Linux', 'linux')
    await O.start()
    await O.login(`fold-${platform}@example.com`, 'korrektes pferd batterie')
    await O.syncNow()
    assert.equal(hostO.text('Offen.md'), '# Offen\n', `${platform}: the note outside the kept folder syncs`)
    assert.equal(hostO.text('Privat/Geheim.md'), null, `${platform}: a folder kept on this device never leaves it, whatever its case in the setting`)
    // The other way: a Linux folder spelled differently must not land in the kept folder here.
    hostO.put('PRIVAT/Fremd.md', '# Fremd\n')
    await O.syncNow()
    await K.syncNow()
    assert.equal(hostK.text('Privat/Fremd.md'), null, `${platform}: nothing is written into the kept folder`)
  }
  // Two local files whose names differ only in Unicode form (NFC/NFD, e.g. from a macOS zip) share one server id.
  // The first syncs; the second stays local, is listed with a reason and is never uploaded, changed or deleted.
  for (const platform of ['linux', 'win32']) {
    const nfc = 'Übung/Größe.md'.normalize('NFC')
    const forms = [nfc, nfc.normalize('NFD')]
    assert.notEqual(forms[0], forms[1])
    // Neither is tracked yet: the first in sort order wins.
    const [first, second] = [...forms].sort()
    const hostU = createHost('u')
    hostU.put(first, '# Erste\n')
    hostU.put(second, '# Zweite\n')
    const U = createEngine(hostU, platform, platform)
    await U.start()
    await U.register('twin-' + platform + '@example.com', 'korrektes pferd batterie')
    for (let round = 0; round < 3; round += 1) await U.syncNow()
    assert.equal(U.getState().status, 'idle', U.getState().error)
    const listed = U.getState().failed.find((item) => item.path === second)
    assert.ok(listed, 'the second file is listed as local only')
    assert.match(listed.reason, /Benenne eine der Dateien um/)
    assert.ok(listed.reason.includes(first), 'the reason names the file that is synced')
    assert.equal(U.getState().failed.some((item) => item.path === first), false, 'the first file is not listed')
    assert.equal(hostU.text(first), '# Erste\n')
    assert.equal(hostU.text(second), '# Zweite\n', 'the twin is never changed')
    const hostV = createHost('v')
    const V = createEngine(hostV, 'Linux 2', 'linux')
    await V.start()
    await V.login('twin-' + platform + '@example.com', 'korrektes pferd batterie')
    await V.syncNow()
    assert.equal(hostV.text(first), '# Erste\n', 'the first file syncs')
    assert.equal(hostV.files.size, 1, 'the twin is not uploaded')
    // Renaming the twin clears the entry and syncs it.
    hostU.files.set('Übung/Größe 2.md', { ...hostU.files.get(second), name: 'Übung/Größe 2.md' })
    hostU.files.delete(second)
    await U.syncNow()
    assert.equal(U.getState().failed.length, 0, 'the list clears after a rename')
    await V.syncNow()
    assert.equal(hostV.text('Übung/Größe 2.md'), '# Zweite\n', 'the renamed file syncs')
  }
  console.log('check-sync-case-collision: ok')
} finally {
  await vite.close()
  httpServer.close()
  rmSync(dataDirectory, { recursive: true, force: true })
}
process.exit(0)
