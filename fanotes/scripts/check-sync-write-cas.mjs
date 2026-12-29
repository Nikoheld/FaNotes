// Compare-and-swap on the sync host's write (an older version never replaces a newer one). The engine reads the
// local file, downloads, decides and writes. A save that lands after its last look (the window between
// `changedSince` and the write) used to be replaced. Now the write names the bytes the decision was made on and the
// host refuses it (SYNC_STALE, inside the per-file write queue) when the file holds something else.
//   - the real host (electron/sync.cjs): a matching write goes through; a mismatch, or "must not exist" on an existing
//     file, is refused and the file stays;
//   - the engine against the server with a host that plays a user save inside the window: the save survives, the next
//     cycle merges it with the server's version or keeps both, and nothing is lost.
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
const dataDirectory = mkdtempSync(join(tmpdir(), 'fanotes-sync-conflicts-'))
process.env.FANOTES_SYNC_DIR = dataDirectory
process.env.FANOTES_SYNC_REGISTER_PER_HOUR = '1000'
const { httpServer, origin: ORIGIN } = await listenLocal()
process.env.FANOTES_PUBLIC_ORIGIN = ORIGIN
const silence = console.log
console.log = (...args) => { if (typeof args[0] === 'string' && args[0].startsWith('{"time"')) return; silence(...args) }
console.warn = (...args) => { if (typeof args[0] === 'string' && args[0].startsWith('{"time"')) return; silence(...args) }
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
const decoder = new TextDecoder()
const nodeFetch = globalThis.fetch
const PASSWORD = 'korrektes pferd batterie'
let passed = 0
const check = async (name, run) => {
  try {
    await run()
    passed += 1
    console.log(`  ok  ${name}`)
  } catch (error) {
    console.error(`FAILED: ${name}`)
    throw error
  }
}

// ── Engine against the server ───────────────────────────────────────────
const log = []
const makeDevice = (id, name, { mergeBases = true, vaultSync, apiOptions } = {}) => {
  const files = new Map()
  let clock = 1_700_000_000_000
  const store = { state: new Map(), secrets: new Map() }
  const device = { name, files, store, busy: new Set(), conflicts: [] }
  const host = {
    async vaultId() { return device.vaultName ?? `vault-conflicts-${id}` },
    async scan() { return [...files.entries()].map(([path, file]) => ({ path, size: file.bytes.byteLength, mtimeMs: file.mtimeMs })) },
    async read(path) { const file = files.get(path); if (!file) throw new Error('ENOENT'); return file.bytes },
    async write(path, bytes, mtimeMs) { clock += 1000; files.set(path, { bytes: new Uint8Array(bytes), mtimeMs: mtimeMs || clock }); return { path, size: bytes.byteLength, mtimeMs: files.get(path).mtimeMs } },
    async remove(path) { files.delete(path) },
    async readState(vault) { if (device.slowState?.(vault)) await new Promise((resolve) => setTimeout(resolve, 400)); return store.state.get(vault) ?? null },
    async writeState(vault, json) {
      // A slow disk under the merge-base writer: the write lands after the caller moved on.
      if (device.slowBases && typeof json === 'string' && json.includes('"kind":"merge-base"')) await new Promise((resolve) => setTimeout(resolve, 150))
      if (json === null) store.state.delete(vault); else store.state.set(vault, json)
    },
    async readSecrets(slot = 'account') { return store.secrets.get(slot) ?? null },
    async writeSecrets(json, slot = 'account') { if (json === null) store.secrets.delete(slot); else store.secrets.set(slot, json) },
  }
  const fetchImpl = async (input, init = {}) => {
    const url = String(input)
    // A server that accepts the connection and never answers. Only an abort ends the request.
    if (device.hang?.(url, init)) {
      log.push({ device: name, method: init.method ?? 'GET', file: /\/sync\/files\/[a-f0-9]{64}$/u.test(url), status: 'hung' })
      return new Promise((_resolve, reject) => {
        const abort = () => reject(Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' }))
        if (init.signal?.aborted) abort()
        init.signal?.addEventListener('abort', abort)
      })
    }
    if (device.expired?.(url, init)) return new Response(JSON.stringify({ error: 'Die Anmeldung ist abgelaufen.' }), { status: 401, headers: { 'Content-Type': 'application/json' } })
    if (device.slowPut && (init.method ?? 'GET') === 'PUT') await new Promise((resolve) => setTimeout(resolve, device.slowPut))
    const response = await nodeFetch(input, init)
    log.push({ device: name, method: init.method ?? 'GET', file: /\/sync\/files\/[a-f0-9]{64}$/u.test(url), status: response.status })
    // Something another device does after the server answered this request and before this device goes on.
    await device.afterResponse?.(url, init)
    // A stop (sign-out, sync switched off, quit) that arrives right after an upload landed.
    if ((init.method ?? 'GET') === 'PUT' && device.stopAfterPut) { device.stopAfterPut = false; device.engine.requestStop() }
    return response
  }
  device.engine = new SyncEngine(new SyncApi(ORIGIN, fetchImpl, apiOptions))
  device.engine.attach(host, { platform: 'linux', deviceName: () => name, automatic: () => false, mergeBases, ...(vaultSync ? { vaultSync } : {}), isPathBusy: (path) => device.busy.has(path), excludedPrefixes: () => device.excluded ?? [], onApplied: () => undefined, onConflict: (conflict) => device.conflicts.push(conflict), onSignedOut: () => undefined })
  device.put = (path, text) => { clock += 1000; files.set(path, { bytes: encoder.encode(text), mtimeMs: clock }) }
  device.text = (path) => (files.has(path) ? decoder.decode(files.get(path).bytes) : null)
  device.sync = async () => { await device.engine.syncNow('manual'); await device.engine.flushMergeBases(); const state = device.engine.getState(); assert.equal(state.status, 'idle', `${name}: ${state.error}`); return state }
  device.copies = () => [...files.keys()].filter((path) => path.includes('(Konflikt'))
  return device
}
let accounts = 0
const world = async (names, options = []) => {
  accounts += 1
  const devices = names.map((name, index) => makeDevice(`${accounts}-${index}`, name, options[index]))
  await devices[0].engine.start()
  await devices[0].engine.register(`conflicts${accounts}@example.com`, PASSWORD)
  for (const device of devices.slice(1)) {
    device.store.secrets.set('account', devices[0].store.secrets.get('account'))
    await device.engine.start()
  }
  return devices
}
const since = (mark, filter) => log.slice(mark).filter(filter).length
const refused = (mark, device) => since(mark, (item) => item.file && item.method === 'PUT' && item.status === 409 && (!device || item.device === device.name))
const puts = (mark, device) => since(mark, (item) => item.file && item.method === 'PUT' && (!device || item.device === device.name))


// ── The real host ──
{
  const fs = await import('node:fs')
  const { createRequire } = await import('node:module')
  const { createHash } = await import('node:crypto')
  const { createSyncHost } = createRequire(import.meta.url)('../electron/sync.cjs')
  const base = fs.mkdtempSync(join(tmpdir(), 'fanotes-sync-cas-'))
  const vault = join(base, 'vault')
  fs.mkdirSync(vault)
  const host = createSyncHost({ vaultRoot: async () => vault, userDataDirectory: join(base, 'user'), safeStorage: { isEncryptionAvailable: () => false }, trashItem: async (target) => { fs.rmSync(target) } })
  const sha = (text) => createHash('sha256').update(text).digest('hex')
  await check('host: a write that names the bytes it was decided on goes through', async () => {
    fs.writeFileSync(join(vault, 'N.md'), 'alt\n')
    await host.write('N.md', encoder.encode('neu\n'), Date.now(), undefined, { sha256: sha('alt\n') })
    assert.equal(fs.readFileSync(join(vault, 'N.md'), 'utf8'), 'neu\n')
    await host.write('Neu.md', encoder.encode('x\n'), Date.now(), undefined, { sha256: null })
    assert.equal(fs.readFileSync(join(vault, 'Neu.md'), 'utf8'), 'x\n')
  })
  await check('host: a file that changed, or appeared, since it was read is not replaced', async () => {
    fs.writeFileSync(join(vault, 'N.md'), 'vom Nutzer gespeichert\n')
    await assert.rejects(host.write('N.md', encoder.encode('vom Server\n'), Date.now(), undefined, { sha256: sha('alt\n') }), /SYNC_STALE/u)
    assert.equal(fs.readFileSync(join(vault, 'N.md'), 'utf8'), 'vom Nutzer gespeichert\n')
    await assert.rejects(host.write('N.md', encoder.encode('vom Server\n'), Date.now(), undefined, { sha256: null }), /SYNC_STALE/u)
    await assert.rejects(host.write('Weg.md', encoder.encode('vom Server\n'), Date.now(), undefined, { sha256: sha('alt\n') }), /SYNC_STALE/u)
    assert.equal(fs.existsSync(join(vault, 'Weg.md')), false)
    assert.deepEqual(fs.readdirSync(vault).filter((name) => name.endsWith('.tmp')), [])
  })
  fs.rmSync(base, { recursive: true, force: true })
}

// ── The engine on the real host ──
await check('a note that has just arrived is not read again, and an edit right after it that keeps size and time still goes up', async () => {
  const fs = await import('node:fs')
  const { createRequire } = await import('node:module')
  const { createSyncHost } = createRequire(import.meta.url)('../electron/sync.cjs')
  const base = fs.mkdtempSync(join(tmpdir(), 'fanotes-sync-arrived-'))
  const vault = join(base, 'vault')
  fs.mkdirSync(vault)
  const [a, b] = await world(['Laptop', 'Tablet'])
  const real = createSyncHost({ vaultRoot: async () => vault, userDataDirectory: join(base, 'user'), safeStorage: { isEncryptionAvailable: () => false }, trashItem: async (target) => { fs.rmSync(target) } })
  let events = []
  let afterWrite = null
  Object.assign(a.engine.host, {
    scan: () => real.scan(),
    stat: (path) => real.stat(path),
    async read(path) { events.push(`read ${path}`); return real.read(path) },
    async write(path, bytes, mtimeMs, _vault, expect) { const written = await real.write(path, bytes, mtimeMs, undefined, expect); events.push(`write ${path}`); await afterWrite?.(path); return written },
    remove: (path, _vault, expect) => real.remove(path, undefined, expect),
  })
  const target = join(vault, 'N.md')
  /** Another program writes the note and puts the old time back. */
  const editKeepingTime = async (text) => {
    const { mtime, size } = fs.statSync(target)
    await new Promise((resolve) => setTimeout(resolve, 20))
    fs.writeFileSync(target, text)
    fs.utimesSync(target, mtime, mtime)
    assert.equal(fs.statSync(target).size, size, 'the same size')
    assert.equal(Math.round(fs.statSync(target).mtimeMs), Math.round(mtime.getTime()), 'the same time')
  }
  try {
    b.put('N.md', 'eins\nzwei\n')
    await b.sync()
    await a.sync()
    await a.sync()
    for (const text of ['EINS\nzwei\n', 'EINS\nZWEI\n']) {
      events = []
      b.put('N.md', text)
      await b.sync()
      await a.sync()
      await a.sync()
      assert.equal(fs.readFileSync(target, 'utf8'), text)
      const at = events.lastIndexOf('write N.md')
      assert.ok(at >= 0, 'the new version was written')
      assert.deepEqual(events.slice(at + 1), [], 'nothing reads the file again after its own write')
    }
    // The user had cut the note down or cleared it here. That mark lets a much shorter version go up, so it must not outlive its version.
    for (const [round, mark] of [() => a.engine.markCleared('N.md'), () => a.engine.markEdited('N.md')].entries()) {
      b.put('N.md', `EINS\nzwei ${round}\n`)
      await b.sync()
      mark()
      await a.sync()
      assert.ok(!a.engine.cleared.has('N.md') && !a.engine.state.trimmed?.includes('N.md'), 'the mark is gone')
    }
    b.put('N.md', 'EINS\nZWEI\n')
    await b.sync()
    await a.sync()
    await editKeepingTime('eins\nZWEI\n')
    await a.sync()
    await b.sync()
    assert.equal(b.text('N.md'), 'eins\nZWEI\n', 'an edit some time later')
    // The same edit in the moment between the write and the push of the same cycle.
    afterWrite = async (path) => { if (path === 'N.md') { afterWrite = null; await editKeepingTime('eins\nVIER\n') } }
    b.put('N.md', 'eins\nDREI\n')
    await b.sync()
    await a.sync()
    assert.equal(afterWrite, null, 'the edit happened')
    await a.sync()
    await b.sync()
    assert.equal(b.text('N.md'), 'eins\nVIER\n', 'an edit right after the write')
    assert.deepEqual([a.copies(), b.copies()], [[], []])
  } finally {
    a.engine.dispose()
    fs.rmSync(base, { recursive: true, force: true })
  }
})

// ── The engine ──
await check('engine: a save inside the window is never replaced, the next cycle settles it', async () => {
  const [a, b] = await world(['Laptop', 'Tablet'])
  a.put('N.md', 'eins\nzwei\ndrei\nvier\nfuenf\n')
  await a.sync()
  await b.sync()
  b.put('N.md', 'EINS\nzwei\ndrei\nvier\nfuenf\n')
  await b.sync()
  // A's host: the user saves exactly between the engine's last look and the write, and the write honours `expect`.
  const real = a.engine.host.write
  let injected = 0
  a.engine.host.write = async (path, bytes, mtimeMs, vault, expect) => {
    if (path === 'N.md' && injected === 0) {
      injected += 1
      a.put('N.md', 'eins\nzwei\ndrei\nvier\nFUENF vom Nutzer\n')
    }
    if (expect) {
      const now = a.files.get(path)
      const nowSha = now ? Buffer.from(await crypto.subtle.digest('SHA-256', now.bytes)).toString('hex') : null
      const wantSha = expect.sha256
      if (nowSha !== wantSha) throw new Error('SYNC_STALE: changed')
    }
    return real(path, bytes, mtimeMs, vault, expect)
  }
  await a.sync()
  assert.equal(injected, 1, 'the save was injected into the window')
  assert.ok(a.text('N.md').includes('FUENF vom Nutzer') || a.copies().some((copy) => a.text(copy).includes('FUENF vom Nutzer')), 'the save is still here after the refused write')
  await a.sync()
  await b.sync()
  await a.sync()
  assert.equal(a.text('N.md'), 'EINS\nzwei\ndrei\nvier\nFUENF vom Nutzer\n', 'the next cycle merged both edits')
  assert.equal(a.text('N.md'), b.text('N.md'))
  assert.deepEqual(a.copies(), [])
})

// ── Sync's own deletes, restores and copies (legacy-sync review): the same window, other call sites ──
// A host that honours `expect` like electron/sync.cjs does, and plays one user save right before the named operation.
const sha256Of = async (bytes) => Buffer.from(await crypto.subtle.digest('SHA-256', bytes)).toString('hex')
const casHost = (device, { before }) => {
  const realWrite = device.engine.host.write
  const realRemove = device.engine.host.remove
  const stale = async (path, expect) => {
    if (!expect || !('sha256' in expect)) return
    const now = device.files.get(path)
    const nowSha = now ? await sha256Of(now.bytes) : null
    if (nowSha !== expect.sha256) throw new Error('SYNC_STALE: changed')
  }
  device.engine.host.write = async (path, bytes, mtimeMs, vault, expect) => {
    before('write', path)
    await stale(path, expect)
    return realWrite(path, bytes, mtimeMs, vault, expect)
  }
  device.engine.host.remove = async (path, vault, expect) => {
    before('remove', path)
    await stale(path, expect)
    return realRemove(path, vault, expect)
  }
}

{
  const fs = await import('node:fs')
  const { createRequire } = await import('node:module')
  const { createHash } = await import('node:crypto')
  const { createSyncHost } = createRequire(import.meta.url)('../electron/sync.cjs')
  const base = fs.mkdtempSync(join(tmpdir(), 'fanotes-sync-cas-rm-'))
  const vault = join(base, 'vault')
  fs.mkdirSync(vault)
  const host = createSyncHost({ vaultRoot: async () => vault, userDataDirectory: join(base, 'user'), safeStorage: { isEncryptionAvailable: () => false }, trashItem: async (target) => { fs.rmSync(target) } })
  const sha = (text) => createHash('sha256').update(text).digest('hex')
  await check('host: a remove that names the bytes it was decided on goes through, a changed file is kept', async () => {
    fs.writeFileSync(join(vault, 'R.md'), 'alt\n')
    await host.remove('R.md', undefined, { sha256: sha('alt\n') })
    assert.equal(fs.existsSync(join(vault, 'R.md')), false)
    fs.writeFileSync(join(vault, 'R.md'), 'vom Nutzer gespeichert\n')
    await assert.rejects(host.remove('R.md', undefined, { sha256: sha('alt\n') }), /SYNC_STALE/u)
    assert.equal(fs.readFileSync(join(vault, 'R.md'), 'utf8'), 'vom Nutzer gespeichert\n')
    // A file that is already gone is a finished removal, whatever it held.
    await host.remove('Nie-da.md', undefined, { sha256: sha('alt\n') })
  })
  fs.rmSync(base, { recursive: true, force: true })
}

await check('engine: a delete from another device does not remove a note saved inside the window', async () => {
  const [a, b] = await world(['Laptop', 'Tablet'])
  a.put('N.md', 'eins\nzwei\ndrei\n')
  await a.sync()
  await b.sync()
  b.files.delete('N.md')
  b.engine.markDeleted('N.md')
  await b.sync()
  let injected = 0
  casHost(a, { before: (op, path) => { if (op === 'remove' && path === 'N.md' && injected === 0) { injected += 1; a.put('N.md', 'eins\nzwei\ndrei\nneu vom Nutzer\n') } } })
  await a.sync()
  assert.equal(injected, 1, 'the save was injected into the window')
  assert.equal(a.text('N.md'), 'eins\nzwei\ndrei\nneu vom Nutzer\n', 'the save was not removed')
  await a.sync()
  await b.sync()
  assert.equal(b.text('N.md'), 'eins\nzwei\ndrei\nneu vom Nutzer\n', 'the note came back everywhere')
})

await check('engine: restoring a vanished note does not replace a file created inside the window', async () => {
  const [a] = await world(['Laptop'])
  a.put('N.md', 'eins\nzwei\ndrei\n')
  await a.sync()
  a.files.delete('N.md')
  let injected = 0
  casHost(a, { before: (op, path) => { if (op === 'write' && path === 'N.md' && injected === 0) { injected += 1; a.put('N.md', 'frisch angelegt\n') } } })
  await a.sync()
  assert.equal(injected, 1, 'the new file was injected into the window')
  assert.equal(a.text('N.md'), 'frisch angelegt\n', 'the new file was not replaced by the server copy')
})

await check('engine: putting the server copy back over a shrunk note does not replace a save from the download window', async () => {
  const [a, b] = await world(['Laptop', 'Tablet'])
  const big = `${'Zeile mit Inhalt, die lange genug ist.\n'.repeat(200)}`
  a.put('N.md', big)
  await a.sync()
  await b.sync()
  a.put('N.md', 'x\n')
  let injected = 0
  casHost(a, { before: (op, path) => { if (op === 'write' && /\(Konflikt/u.test(path) && injected === 0) { injected += 1; a.put('N.md', 'Nutzer tippt neu\n') } } })
  await a.sync()
  assert.equal(injected, 1, 'the save was injected into the window')
  assert.equal(a.text('N.md'), 'Nutzer tippt neu\n', 'the save was not replaced')
  assert.deepEqual(a.copies(), [], 'no copy of outdated bytes is left behind')
})

await check('engine: a conflict copy never replaces a file that appeared at its name, and its name is found without reading files', async () => {
  const [a, b] = await world(['Laptop', 'Tablet'])
  a.put('Bild.png', 'eins')
  await a.sync()
  await b.sync()
  b.put('Bild.png', 'vom Tablet')
  await b.sync()
  a.put('Bild.png', 'vom Laptop')
  // The host answers `stat`; a read of a conflict copy's name would be a whole-file read just to test for presence.
  a.engine.host.stat = async (path) => { const file = a.files.get(path); return file ? { size: file.bytes.byteLength, mtimeMs: file.mtimeMs } : null }
  const reads = []
  const realRead = a.engine.host.read
  let copiesWritten = false
  a.engine.host.read = async (path, vault) => { if (!copiesWritten && path.includes('(Konflikt')) reads.push(path); return realRead(path, vault) }
  let taken = ''
  casHost(a, { before: (op, path) => { if (op === 'write' && path.includes('(Konflikt')) { if (!taken) { taken = path; a.put(path, 'frueher da') } else copiesWritten = true } } })
  await a.sync()
  assert.ok(taken, 'a file appeared at the copy name inside the window')
  assert.equal(a.text(taken), 'frueher da', 'the file that was there first is untouched')
  assert.ok(a.copies().some((path) => path !== taken && a.text(path) === 'vom Laptop'), 'the local version is kept under the next name')
  assert.deepEqual(reads, [], 'no conflict copy name was tested by reading the file')
})

await check('engine: a state file that cannot be saved is reported once in the sync log', async () => {
  const [a] = await world(['Laptop'])
  a.put('N.md', 'eins\n')
  await a.sync()
  a.engine.host.writeState = async () => { throw new Error('disk full') }
  a.engine.markDeleted('N.md')
  a.engine.markDeleted('N.md')
  a.engine.clearConflicts()
  await new Promise((resolve) => setTimeout(resolve, 50))
  const lines = a.engine.getState().log.filter((entry) => entry.level === 'error' && /Sync-Zustand/u.test(entry.text))
  assert.equal(lines.length, 1, 'one error line, not one per failed save')
  assert.ok(lines[0].text.includes('disk full'), 'it names the cause')
})

// ── The reconcile after a start or an offline spell: a delete that lands between the pull and the reconcile ──
// The pull listed the changes, then another device deleted (or renamed away) a note, then the reconcile listed the
// server's table and found that note deleted there. It took that for "missing on the server", forgot the note's base
// and the push uploaded the unchanged local copy on top of the tombstone: the deleted note came back on every device.
await check('engine: a note deleted elsewhere between the pull and the reconcile is not put back on the server', async () => {
  const [a, b] = await world(['Laptop', 'Tablet'])
  a.put('Weg.md', 'geloescht auf dem Laptop\n')
  a.put('Bleibt.md', 'bleibt\n')
  await a.sync()
  await b.sync()
  assert.equal(b.text('Weg.md'), 'geloescht auf dem Laptop\n')
  // B's next cycle reconciles (as after every start and every offline spell). Right after its pull listed the
  // changes, A deletes the note.
  let injected = 0
  b.afterResponse = async (url, init) => {
    if (injected || (init.method ?? 'GET') !== 'GET' || !/\/changes\?since=/u.test(url)) return
    injected += 1
    a.files.delete('Weg.md')
    a.engine.markDeleted('Weg.md')
    await a.sync()
  }
  const mark = log.length
  await b.engine.retryFailed()
  await b.engine.flushMergeBases()
  b.afterResponse = null
  assert.equal(injected, 1, 'the delete landed between the pull and the reconcile')
  assert.equal(puts(mark, b), 0, 'B did not upload the deleted note again')
  await b.sync()
  await a.sync()
  await b.sync()
  assert.equal(a.text('Weg.md'), null, 'the note stays deleted on the device that deleted it')
  assert.equal(b.text('Weg.md'), null, 'the delete arrived on the other device')
  assert.equal(a.text('Bleibt.md'), 'bleibt\n')
  assert.equal(b.text('Bleibt.md'), 'bleibt\n')
  // An edit made here before the delete arrived still wins over it (unchanged behaviour).
  a.put('Edit.md', 'eins\n')
  await a.sync()
  await b.sync()
  b.put('Edit.md', 'eins\nzwei von B\n')
  injected = 0
  b.afterResponse = async (url, init) => {
    if (injected || (init.method ?? 'GET') !== 'GET' || !/\/changes\?since=/u.test(url)) return
    injected += 1
    a.files.delete('Edit.md')
    a.engine.markDeleted('Edit.md')
    await a.sync()
  }
  await b.engine.retryFailed()
  b.afterResponse = null
  assert.equal(injected, 1)
  await b.sync()
  await a.sync()
  assert.equal(b.text('Edit.md'), 'eins\nzwei von B\n', 'the edit is kept here')
  assert.equal(a.text('Edit.md'), 'eins\nzwei von B\n', 'and comes back to the device that deleted the older version')
})

await check('engine: a state file that cannot be saved does not become an unhandled rejection', async () => {
  const [a] = await world(['Laptop'])
  a.put('N.md', 'eins\n')
  await a.sync()
  const seen = []
  const listener = (reason) => seen.push(reason)
  process.on('unhandledRejection', listener)
  try {
    a.engine.host.writeState = async () => { throw new Error('disk full') }
    a.engine.markDeleted('N.md')
    a.engine.dismissConflict('none')
    a.engine.clearConflicts()
    await new Promise((resolve) => setTimeout(resolve, 50))
  } finally {
    process.off('unhandledRejection', listener)
  }
  assert.deepEqual(seen.map(String), [], 'no unhandled rejection')
})

console.log(`check-sync-write-cas: ok (${passed} checks)`)
await vite.close()
httpServer.close()
rmSync(dataDirectory, { recursive: true, force: true })
process.exit(0)
