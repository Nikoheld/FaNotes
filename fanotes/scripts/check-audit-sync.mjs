// The comparison with the server that an agent can ask for (src/lib/sync/engine.ts compareWithServer, the tool
// check_sync): two devices against the real sync server module on 127.0.0.1. It finds every difference and leaves
// everything as it was: the sync state byte for byte, the files, the log and what the engine shows. Synthetic data only.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { createServer as createHttpServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

globalThis.window = Object.assign(Object.create(null), {
  setTimeout: (...args) => setTimeout(...args), clearTimeout: (...args) => clearTimeout(...args), addEventListener() {}, removeEventListener() {},
  fanotes: { platform: 'test' }, location: { origin: 'http://127.0.0.1' },
})
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'fanotes-audit-sync-'))
process.env.FANOTES_SYNC_DIR = path.join(temporary, 'server')
const httpServer = createHttpServer(async (request, response) => {
  if (await handleSyncRequest(request, response, new URL(request.url, 'http://localhost'))) return
  response.writeHead(404)
  response.end()
})
await new Promise((resolve) => { httpServer.listen(0, '127.0.0.1', resolve) })
const ORIGIN = `http://127.0.0.1:${httpServer.address().port}`
process.env.FANOTES_PUBLIC_ORIGIN = ORIGIN
const { handleSyncRequest } = await import('../../fanotes-site/sync-api.mjs')
const vite = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })

const bytes = (text) => new TextEncoder().encode(text)
const createHost = (id) => {
  const files = new Map()
  const state = new Map()
  let secrets = null
  let clock = 1_700_000_000_000
  const writes = []
  const put = (file, data, mtimeMs) => { clock += 1000; files.set(file, { bytes: new Uint8Array(data), mtimeMs: mtimeMs || clock }) }
  const row = (file) => ({ path: file, size: files.get(file).bytes.byteLength, mtimeMs: files.get(file).mtimeMs })
  return {
    files, state, writes, put: (file, text) => put(file, bytes(text)), drop: (file) => files.delete(file),
    vaultId: async () => `vault-${id}`, scan: async () => [...files.keys()].map(row),
    read: async (file) => { if (!files.has(file)) throw new Error('missing'); return files.get(file).bytes },
    write: async (file, data, mtimeMs) => { writes.push(file); put(file, data, mtimeMs); return row(file) },
    remove: async (file) => { writes.push(file); files.delete(file) },
    readState: async (vault) => state.get(vault) ?? null, writeState: async (vault, json) => { writes.push('state'); if (json === null) state.delete(vault); else state.set(vault, json) },
    readSecrets: async () => secrets, writeSecrets: async (json) => { writes.push('secrets'); secrets = json },
  }
}

try {
  const { SyncApi } = await vite.ssrLoadModule('/src/lib/sync/api.ts')
  const { SyncEngine } = await vite.ssrLoadModule('/src/lib/sync/engine.ts')
  const device = (name, attachments = false) => {
    const own = { host: createHost(name), requests: [], change: null, answer: null, beside: null }
    const send = async (input, init = {}) => {
      const url = new URL(typeof input === 'string' ? input : input.url)
      own.requests.push(`${init.method ?? 'GET'} ${url.pathname.split('/').at(-1)}`)
      if (own.answer) return own.answer()
      const response = await fetch(input, { ...init, headers: { 'Accept-Language': 'de-CH', ...Object.fromEntries(new Headers(init.headers)) } })
      if (own.beside && url.pathname.endsWith('/changes')) {
        // The list is as it was when it was asked for, and it arrives after what happens beside it.
        const [beside, text] = [own.beside, await response.text()]
        own.beside = null
        await beside()
        return new Response(text, { status: response.status, headers: { 'Content-Type': 'application/json' } })
      }
      if (!own.change || !url.pathname.endsWith('/changes')) return response
      return new Response(JSON.stringify(own.change(await response.json())), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    own.engine = new SyncEngine(new SyncApi(ORIGIN, send))
    own.engine.attach(own.host, { platform: 'linux', deviceName: () => name, automatic: () => false, mergeBases: true, includeAttachments: () => attachments, isPathBusy: () => false, appVersion: () => '2026.12.1' })
    own.sync = async () => { await own.engine.syncNow('manual'); assert.equal(own.engine.getState().status, 'idle', own.engine.getState().error) }
    return own
  }
  const serverFiles = () => {
    const walk = (folder) => fs.readdirSync(folder, { withFileTypes: true }).flatMap((item) => (item.isDirectory() ? walk(path.join(folder, item.name)) : [path.join(folder, item.name)]))
    return walk(process.env.FANOTES_SYNC_DIR).sort().map((file) => `${file} ${createHash('sha256').update(fs.readFileSync(file)).digest('hex')}`)
  }
  const A = device('A')
  const B = device('B', true)
  assert.deepEqual(await A.engine.compareWithServer(), { ok: false, why: 'signed-out' })

  for (const name of ['Bleibt', 'Neuer dort', 'Dort weg', 'Fehlt dort', 'Älter dort', 'Wartet', 'Umbenannt']) A.host.put(`Mathe/${name}.md`, `# ${name}\n`)
  await A.engine.register('audit-sync@example.com', 'korrektes pferd batterie')
  await A.sync()
  await B.engine.login('audit-sync@example.com', 'korrektes pferd batterie')
  await B.sync()
  assert.equal(B.host.files.size, 7)

  /** Compares, and proves that nothing moved. */
  const compare = async (wish) => {
    const seen = () => JSON.stringify([[...A.host.state], [...A.host.files].map(([file, entry]) => [file, entry.mtimeMs, Buffer.from(entry.bytes).toString('hex')]), A.engine.getState(), A.engine.state, A.host.writes.length, serverFiles()])
    const before = seen()
    A.requests.length = 0
    const found = await A.engine.compareWithServer(wish)
    assert.equal(seen(), before, 'state, files, log and server are as they were')
    assert.deepEqual(A.requests.filter((line) => line !== 'GET changes'), [], 'only the list is asked for')
    return found
  }
  const states = ({ rows }) => Object.fromEntries(rows.map((row) => [row.path ?? '?', row.state]))

  const calm = await compare({ full: true })
  assert.deepEqual([calm.ok, calm.complete, calm.tracked, calm.same, calm.rows, calm.cursor === calm.newest], [true, true, 7, 7, [], true])
  assert.deepEqual((await compare()).rows, [])

  B.host.put('Mathe/Neuer dort.md', '# Neuer dort\n\nMehr.\n')
  B.host.put('Bio/Zelle.md', '# Zelle\n')
  B.host.put('Bio/Bild.png', 'png')
  B.host.drop('Mathe/Dort weg.md')
  B.engine.markDeleted('Mathe/Dort weg.md')
  await B.sync()
  const idOf = (name) => A.engine.state.files[`Mathe/${name}.md`].id
  const [gone, older] = [idOf('Fehlt dort'), idOf('Älter dort')]
  A.change = (list) => ({ ...list, entries: list.entries.filter((entry) => entry.id !== gone).map((entry) => (entry.id === older ? { ...entry, revision: 0 } : entry)) })
  A.engine.state.pendingDeletes.push('Mathe/Wartet.md')
  const found = await compare()
  assert.deepEqual(states(found), {
    'Mathe/Neuer dort.md': 'newer-there', 'Mathe/Dort weg.md': 'deleted-there', 'Mathe/Fehlt dort.md': 'missing-there', 'Mathe/Älter dort.md': 'older-there', 'Mathe/Wartet.md': 'delete-waiting', 'Bio/Zelle.md': 'missing-here', 'Bio/Bild.png': 'kept-away',
  })
  assert.deepEqual([found.tracked, found.same], [7, 2])
  const newer = found.rows.find((row) => row.state === 'newer-there')
  assert.ok(newer.there > newer.here && newer.deviceId && newer.deviceId !== found.ownDevice)
  A.engine.state.pendingDeletes.length = 0

  // Only a full one looks at the names of files that are the same otherwise.
  const { files } = A.engine.state
  A.engine.state.files = Object.fromEntries(Object.entries(files).map(([name, base]) => [name === 'Mathe/Umbenannt.md' ? 'Mathe/Anders.md' : name, base]))
  assert.equal(states(await compare())['Mathe/Anders.md'], undefined)
  const full = await compare({ full: true })
  const { here, there, ...renamed } = full.rows.find((row) => row.state === 'other-name')
  assert.deepEqual(renamed, { path: 'Mathe/Anders.md', deviceId: full.ownDevice, state: 'other-name', name: 'Mathe/Umbenannt.md' })
  assert.equal(here, there)
  A.engine.state.files = files
  // The name of one entry on another one does not open.
  A.change = (list) => { const other = list.entries.find((entry) => entry.id === gone); return { ...list, entries: list.entries.map((entry) => (entry.id === older ? { ...entry, meta: other.meta } : entry)) } }
  assert.equal(states(await compare({ full: true }))['Mathe/Älter dort.md'], 'name-unreadable')

  // In parts, and one that never ends.
  A.change = (list) => list
  let part = 0
  A.answer = async () => { part += 1; return new Response(JSON.stringify({ entries: [], nextSince: part, more: true }), { status: 200, headers: { 'Content-Type': 'application/json' } }) }
  const endless = await compare()
  assert.deepEqual([endless.complete, part, endless.rows], [false, 500, []], 'what was not seen is not called missing')
  A.answer = () => { throw new TypeError('fetch failed') }
  assert.deepEqual(await compare(), { ok: false, why: 'offline' })
  A.answer = async () => new Response('{"error":"voll"}', { status: 507, headers: { 'Content-Type': 'application/json' } })
  assert.deepEqual(await compare(), { ok: false, why: 'server', status: 507 })
  A.answer = null
  assert.deepEqual(await compare({ signal: AbortSignal.abort() }), { ok: false, why: 'stopped' })

  // The sync itself goes on from where it was.
  A.change = null
  await A.sync()
  await B.sync()
  assert.deepEqual((await compare({ full: true })).rows.map((row) => row.state), ['kept-away'])
  assert.ok(A.host.files.has('Bio/Zelle.md') && !A.host.files.has('Mathe/Dort weg.md'))

  // A whole sync while the list is on its way: what it settled is no difference, and what differs is still said.
  B.host.put('Mathe/Bleibt.md', '# Bleibt\n\nVon B.\n')
  B.host.put('Bio/Neu von B.md', '# Neu\n')
  B.host.put('Bio/Kurz da.md', '# Kurz da\n')
  await B.sync()
  A.host.put('Mathe/Umbenannt.md', '# Umbenannt\n\nVon A.\n')
  A.host.put('Bio/Neu von A.md', '# Neu von A\n')
  A.host.drop('Mathe/Neuer dort.md')
  A.engine.markDeleted('Mathe/Neuer dort.md')
  A.beside = async () => {
    await A.sync()
    A.host.drop('Bio/Kurz da.md')
    A.engine.markDeleted('Bio/Kurz da.md')
    await A.sync()
    B.host.put('Mathe/Wartet.md', '# Wartet\n\nNoch nicht hier.\n')
    await B.sync()
  }
  const beside = await A.engine.compareWithServer()
  assert.deepEqual([beside.ok, beside.complete, beside.during, beside.rows.map((row) => row.state)], [true, true, 'idle', ['kept-away']], JSON.stringify(beside.rows))
  assert.equal(beside.moved, 4, 'changed, new, deleted, and one that came and went')
  assert.deepEqual(beside.movedPaths.sort(), ['Bio/Kurz da.md', 'Bio/Neu von A.md', 'Mathe/Neuer dort.md', 'Mathe/Umbenannt.md'])
  assert.deepEqual(states(await compare()), { 'Mathe/Wartet.md': 'newer-there', 'Bio/Bild.png': 'kept-away' })
  A.engine.dispose()
  B.engine.dispose()
  console.log('check-audit-sync: ok')
} finally {
  await vite.close()
  httpServer.close()
  httpServer.closeAllConnections()
  fs.rmSync(temporary, { recursive: true, force: true })
}
