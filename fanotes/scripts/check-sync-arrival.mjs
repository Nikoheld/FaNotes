// How a change of one device reaches the desktop without waiting for the 60 s poll: the server's `vault` event over the
// open /events stream, the pull it starts, and the express lane that fetches new small files while a cycle still moves big
// ones. Real desktop engines (src/lib/sync) and the real server module (fanotes-site/sync-api.mjs) on 127.0.0.1 with
// temp data; synthetic files only. FANOTES_SITE_DIR=<checkout>/fanotes-site runs it against another server module.
import assert from 'node:assert/strict'
import { createServer as createHttpServer } from 'node:http'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createServer } from 'vite'

const appRoot = fileURLToPath(new URL('..', import.meta.url))
globalThis.window = Object.assign(Object.create(null), {
  setTimeout: (...args) => setTimeout(...args),
  clearTimeout: (...args) => clearTimeout(...args),
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  fanotes: { platform: 'test' },
  location: { origin: 'http://127.0.0.1' },
})
const MiB = 1024 * 1024
const temporary = fs.mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), 'fanotes-sync-arrival-'))
process.env.FANOTES_SYNC_DIR = path.join(temporary, 'server')
process.env.FANOTES_SYNC_REGISTER_PER_HOUR = '1000'
const siteDir = process.env.FANOTES_SITE_DIR ? path.resolve(process.env.FANOTES_SITE_DIR) : path.resolve(appRoot, '../fanotes-site')
const { handleSyncRequest } = await import(pathToFileURL(path.join(siteDir, 'sync-api.mjs')).href)
const httpServer = createHttpServer(async (request, response) => {
  if (await handleSyncRequest(request, response, new URL(request.url, 'http://localhost'))) return
  response.writeHead(404)
  response.end()
})
await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve))
const ORIGIN = `http://127.0.0.1:${httpServer.address().port}`
const log = console.log
console.log = (...args) => { if (!String(args[0]).startsWith('{"time"')) log(...args) }
const vite = await createServer({ root: appRoot, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
const { SyncApi } = await vite.ssrLoadModule('/src/lib/sync/api.ts')
const { SyncEngine } = await vite.ssrLoadModule('/src/lib/sync/engine.ts')
const { UserShareManager } = await vite.ssrLoadModule('/src/lib/sync/userShares.ts')

const PASSWORD = 'korrektes pferd batterie'
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const until = async (check, what, ms = 5000) => {
  const deadline = Date.now() + ms
  while (!await check()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${what}\n${devices.map((item) => `  ${item.name}: ${item.engine.getState().status} ${item.engine.getState().error ?? ''} events ${item.events}; ${item.requests.slice(-8).map((entry) => `${entry.method} ${entry.route.slice(0, 18)}`).join(', ')}`).join('\n')}`)
    await sleep(10)
  }
}
let seed = 0
const bytesOf = (size) => {
  const bytes = new Uint8Array(size)
  seed += 1
  for (let i = 0; i < size; i += 1) bytes[i] = (i * 2654435761 + (i >> 9) * 40503 + seed * 977) & 255
  return bytes
}

const devices = []
/** One desktop: engine, push channel, files in memory. `hold(method, size)` may return a promise the request waits for. */
const device = (name, { automatic = true, vaultSync = true } = {}) => {
  const files = new Map()
  const state = new Map()
  const secrets = new Map()
  const self = { name, files, applied: [], requests: [], hold: null, events: 0, settings: { automatic, vaultSync, attachments: true }, streams: [], busy: new Set(), dropEvents: false }
  const wire = async (url, init = {}) => {
    const route = new URL(url).pathname.replace('/api/v1/sync', '')
    const method = init.method ?? 'GET'
    const size = init.body?.size ?? init.body?.byteLength ?? init.body?.length ?? 0 // big uploads are a Blob
    self.requests.push({ method, route, size, at: Date.now() })
    if (route === '/events' && self.dropEvents) throw new TypeError('fetch failed')
    const gate = self.hold?.(method, route, size)
    if (gate) await gate
    const response = await fetch(url, init)
    if (route === '/events') self.streams.push(response)
    return response
  }
  const host = {
    async vaultId() { return `vault-${name}` },
    async scan() { return [...files.entries()].map(([file, item]) => ({ path: file, size: item.bytes.byteLength, mtimeMs: item.mtimeMs })) },
    async read(file) { const item = files.get(file); if (!item) throw new Error('ENOENT'); return item.bytes },
    async stat(file) { const item = files.get(file); return item ? { path: file, size: item.bytes.byteLength, mtimeMs: item.mtimeMs } : null },
    async write(file, bytes, mtimeMs, _options, expected) {
      if (expected && expected.sha256 === null && files.has(file)) throw new Error('SYNC_STALE')
      files.set(file, { bytes: new Uint8Array(bytes), mtimeMs: mtimeMs || Date.now() })
      return { path: file, size: bytes.byteLength, mtimeMs: files.get(file).mtimeMs }
    },
    async remove(file) { files.delete(file) },
    async readState(id) { return state.get(id) ?? null },
    async writeState(id, json) { if (json === null) state.delete(id); else state.set(id, json) },
    async readSecrets(slot = 'account') { return secrets.get(slot) ?? null },
    async writeSecrets(json, slot = 'account') { if (json === null) secrets.delete(slot); else secrets.set(slot, json) },
  }
  const api = new SyncApi(ORIGIN, wire)
  const engine = new SyncEngine(api)
  engine.attach(host, {
    platform: 'linux', deviceName: () => name, mergeBases: true,
    automatic: () => self.settings.automatic, vaultSync: () => self.settings.vaultSync, includeAttachments: () => self.settings.attachments,
    isPathBusy: (file) => self.busy.has(file),
    onApplied: (change) => self.applied.push({ ...change, at: Date.now() }), onConflict: () => undefined, onSignedOut: () => undefined,
  })
  const shares = new UserShareManager(engine, api)
  shares.attach(host, {})
  const remoteChanged = engine.remoteChanged.bind(engine)
  engine.remoteChanged = (revision) => { self.events += 1; remoteChanged(revision) }
  let clock = Date.now()
  devices.push(self)
  return Object.assign(self, {
    engine, shares,
    put(file, bytes) { clock = Math.max(clock + 1, Date.now()); files.set(file, { bytes: typeof bytes === 'string' ? new TextEncoder().encode(bytes) : bytes, mtimeMs: clock }) },
    async sync() { await engine.syncNow('manual'); const { status, error } = engine.getState(); assert.equal(status, 'idle', `${name}: ${error}`) },
    cycles: () => self.requests.filter((item) => item.route === '/changes').length,
    stop() { shares.dispose(); engine.dispose() },
  })
}
/** Two signed-in desktops of one account with their push channels open and nothing left to do. */
const pair = async (id, { mail = false } = {}) => {
  const phone = device(`${id}-phone`, { automatic: false })
  const laptop = device(`${id}-laptop`)
  if (mail) await phone.engine.register(`${id}@example.com`, PASSWORD)
  else await phone.engine.createAccount({ username: id, password: PASSWORD })
  // A new account starts with cloud sync off; the user turns it on.
  phone.engine.vaultSyncChanged()
  await phone.sync()
  laptop.shares.start()
  await laptop.engine.login(mail ? `${id}@example.com` : id, PASSWORD)
  await laptop.sync()
  await until(() => laptop.streams.length > 0, 'the push channel opens')
  await sleep(700)
  await until(() => laptop.engine.getState().status === 'idle', 'laptop idle')
  return { phone, laptop }
}
const test = async (name, run) => { await run(); console.log(`ok: ${name}`); for (const item of devices.splice(0)) item.stop() }

try {
  await test('a new file is on the other desktop about a second after the upload, without a poll', async () => {
    const { phone, laptop } = await pair('push_a')
    for (const [file, size] of [['Physik/Semester 1/Optik.pdf', 5 * MiB], ['LIESMICH', 900], ['Foto.heic', 2 * MiB]]) {
      phone.put(file, bytesOf(size))
      await phone.sync()
      const uploaded = Date.now()
      await until(() => laptop.applied.some((change) => change.written.includes(file)), `${file} arrives`, 4000)
      assert.ok(Date.now() - uploaded < 2500, `${file}: ${Date.now() - uploaded} ms after the upload`)
      assert.deepEqual(laptop.files.get(file).bytes, phone.files.get(file).bytes)
    }
    // A delete and an edit travel the same way.
    phone.put('Notiz.md', '# Notiz\n\nEins\n')
    await phone.sync()
    await until(() => laptop.files.has('Notiz.md'), 'the note arrives')
    phone.files.delete('LIESMICH')
    phone.engine.markDeleted('LIESMICH')
    phone.put('Notiz.md', '# Notiz\n\nEins und zwei\n')
    await phone.sync()
    await until(() => !laptop.files.has('LIESMICH') && new TextDecoder().decode(laptop.files.get('Notiz.md').bytes).includes('zwei'), 'the delete and the edit arrive')
  })

  await test('an account without a username gets the event too', async () => {
    const { phone, laptop } = await pair('push-mail', { mail: true })
    phone.put('Blatt.pdf', bytesOf(1000))
    await phone.sync()
    await until(() => laptop.files.has('Blatt.pdf'), 'the file arrives', 4000)
  })

  await test('automatic sync off and cloud sync off: the event starts nothing', async () => {
    const { phone, laptop } = await pair('push_off')
    for (const setting of ['automatic', 'vaultSync']) {
      laptop.settings[setting] = false
      const before = laptop.cycles()
      const events = laptop.events
      phone.put(`${setting}.pdf`, bytesOf(1000))
      await phone.sync()
      await until(() => laptop.events > events, 'the event arrives')
      await sleep(900)
      assert.equal(laptop.cycles(), before, `${setting} off`)
      assert.ok(!laptop.files.has(`${setting}.pdf`))
      laptop.settings[setting] = true
    }
  })

  await test('a burst of uploads is pulled in a few cycles', async () => {
    const { phone, laptop } = await pair('push_burst')
    const before = laptop.cycles()
    for (let index = 0; index < 60; index += 1) phone.put(`Serie/Bild ${index}.jpg`, bytesOf(2000))
    const started = Date.now()
    await phone.sync()
    await until(() => [...laptop.files.keys()].filter((file) => file.startsWith('Serie/')).length === 60, 'all files arrive', 8000)
    const seconds = (Date.now() - started) / 1000
    assert.ok(laptop.cycles() - before <= Math.ceil(seconds) * 3 + 3, `${laptop.cycles() - before} listings in ${seconds.toFixed(1)} s`)
  })

  await test('a note that is being written in is left alone and follows once it is free', async () => {
    const { phone, laptop } = await pair('push_busy')
    phone.put('Offen.md', '# Offen\n\nA\n')
    await phone.sync()
    await until(() => laptop.files.has('Offen.md'), 'the note arrives')
    laptop.busy.add('Offen.md')
    phone.put('Offen.md', '# Offen\n\nA und B\n')
    phone.put('Daneben.md', '# Daneben\n')
    await phone.sync()
    await until(() => laptop.files.has('Daneben.md'), 'the other note arrives')
    assert.ok(!new TextDecoder().decode(laptop.files.get('Offen.md').bytes).includes('B'))
    laptop.busy.delete('Offen.md')
    await laptop.sync()
    assert.ok(new TextDecoder().decode(laptop.files.get('Offen.md').bytes).includes('A und B'))
  })

  await test('the channel was down: what happened meanwhile is pulled when it is back', async () => {
    const { phone, laptop } = await pair('push_gap')
    laptop.dropEvents = true
    laptop.shares.abort?.abort()
    await sleep(100)
    laptop.shares.abort = null
    phone.put('Inzwischen.pdf', bytesOf(1000))
    await phone.sync()
    await sleep(1200)
    assert.ok(!laptop.files.has('Inzwischen.pdf'), 'no event while the channel is down')
    laptop.dropEvents = false
    laptop.shares.connect()
    await until(() => laptop.files.has('Inzwischen.pdf'), 'pulled on reconnect', 4000)
    // A reconnect with nothing new costs no cycle.
    await sleep(800)
    const before = laptop.cycles()
    laptop.shares.abort?.abort()
    laptop.shares.connect()
    await sleep(900)
    assert.equal(laptop.cycles(), before, 'nothing to pull, nothing asked')
  })

  await test('new small files arrive while this desktop still uploads a big one', async () => {
    const { phone, laptop } = await pair('lane_push')
    let release
    const gate = new Promise((resolve) => { release = resolve })
    let big = false
    laptop.hold = (method, route, size) => { if ((method === 'PUT' || method === 'PATCH') && size > 5 * MiB) { big = true; return gate } return null }
    laptop.put('Film.mp4', bytesOf(12 * MiB))
    const cycle = laptop.engine.syncNow('manual')
    await until(() => big, 'the big upload runs')
    phone.put('Blatt.pdf', bytesOf(5000))
    phone.put('Neuer Ordner/Zettel.txt', bytesOf(500))
    await phone.sync()
    await until(() => laptop.applied.some((change) => change.written.includes('Blatt.pdf')) && laptop.files.has('Neuer Ordner/Zettel.txt'), 'the small files arrive beside it', 4000)
    assert.equal(laptop.engine.getState().status, 'syncing', 'the big upload is still running')
    release()
    await cycle
    await phone.sync()
    assert.deepEqual(phone.files.get('Film.mp4').bytes, laptop.files.get('Film.mp4').bytes)
    await laptop.sync()
    assert.equal([...laptop.files.keys()].filter((file) => file.includes('Konflikt')).length, 0)
    assert.equal(laptop.requests.filter((item) => item.method === 'PUT').length, 1, 'nothing that arrived is sent back')
  })

  await test('small files pass a big download, are shown at once, and later ones pass it too', async () => {
    const { phone, laptop } = await pair('lane_pull')
    laptop.settings.automatic = false
    phone.put('Film.mp4', bytesOf(12 * MiB))
    await phone.sync()
    const filmId = phone.requests.findLast((item) => item.method === 'PUT').route
    for (let index = 0; index < 8; index += 1) phone.put(`Blatt ${index}.pdf`, bytesOf(2000))
    await phone.sync()
    let release
    const gate = new Promise((resolve) => { release = resolve })
    laptop.hold = (method, route) => (method === 'GET' && route === filmId ? gate : null)
    laptop.settings.automatic = true
    const cycle = laptop.engine.syncNow('manual')
    await until(() => laptop.applied.flatMap((change) => change.written).filter((file) => file.startsWith('Blatt')).length === 8, 'the small files are shown while the film loads', 3000)
    phone.put('Später.pdf', bytesOf(3000))
    await phone.sync()
    await until(() => laptop.applied.some((change) => change.written.includes('Später.pdf')), 'a file added meanwhile arrives too', 4000)
    assert.ok(!laptop.files.has('Film.mp4'))
    release()
    await cycle
    assert.deepEqual(laptop.files.get('Film.mp4').bytes, phone.files.get('Film.mp4').bytes)
    const shown = laptop.applied.flatMap((change) => change.written)
    assert.equal(new Set(shown).size, shown.length, 'every file is told once')
  })

  await test('the express lane decides nothing: an edit, a delete and a name that is taken wait for the cycle', async () => {
    const { phone, laptop } = await pair('lane_safe')
    phone.put('Bekannt.md', '# Bekannt\n\nAlt\n')
    phone.put('Weg.md', '# Weg\n')
    await phone.sync()
    await until(() => laptop.files.has('Weg.md') && laptop.files.has('Bekannt.md'), 'the notes arrive')
    let release
    const gate = new Promise((resolve) => { release = resolve })
    let big = false
    laptop.hold = (method, route, size) => { if ((method === 'PUT' || method === 'PATCH') && size > 5 * MiB) { big = true; return gate } return null }
    laptop.put('Film.mp4', bytesOf(12 * MiB))
    const cycle = laptop.engine.syncNow('manual')
    await until(() => big, 'the big upload runs')
    // Saved here while the cycle runs, under a name the phone takes too.
    laptop.put('Gleich.md', '# Gleich\n\nvom Laptop\n')
    phone.put('Gleich.md', '# Gleich\n\nvom Handy\n')
    phone.put('Bekannt.md', '# Bekannt\n\nNeu\n')
    phone.files.delete('Weg.md')
    phone.engine.markDeleted('Weg.md')
    phone.put('Probe.pdf', bytesOf(1000))
    await phone.sync()
    await until(() => laptop.files.has('Probe.pdf'), 'the new file arrives')
    const text = (file) => new TextDecoder().decode(laptop.files.get(file).bytes)
    assert.ok(text('Gleich.md').includes('vom Laptop'))
    assert.ok(text('Bekannt.md').includes('Alt') && laptop.files.has('Weg.md'))
    release()
    await cycle
    await laptop.sync()
    assert.ok(text('Bekannt.md').includes('Neu') && !laptop.files.has('Weg.md'))
    const both = [...laptop.files.keys()].filter((file) => file.startsWith('Gleich')).map(text).join('\n')
    assert.ok(both.includes('vom Laptop') && both.includes('vom Handy'), 'both versions are there')
  })

  await test('attachments turned on again: every file arrives, also the ones the skip list had no room for', async () => {
    const { phone, laptop } = await pair('attach')
    laptop.settings.attachments = false
    for (let index = 0; index < 30; index += 1) phone.put(`Fotos/${index}.jpg`, bytesOf(60))
    phone.put('Notiz.md', '# Notiz\n')
    await phone.sync()
    await until(() => laptop.files.has('Notiz.md'), 'the note arrives', 20_000)
    await laptop.sync()
    assert.equal(laptop.files.size, 1)
    // The list holds 1,000 entries and drops the oldest beyond that (that many uploads would meet the rate limit here).
    laptop.engine.state.skipped.splice(0, 12)
    laptop.settings.attachments = true
    await laptop.sync()
    assert.equal(laptop.files.size, 31)
  })

  await test('a push sends new small files first', async () => {
    const { phone } = await pair('order')
    phone.put('Alt.md', '# Alt\n')
    await phone.sync()
    phone.requests.length = 0
    phone.put('Alt.md', `# Alt\n\n${'geändert '.repeat(30)}\n`)
    phone.put('Film.mp4', bytesOf(10 * MiB))
    for (let index = 0; index < 20; index += 1) phone.put(`Neu ${index}.jpg`, bytesOf(4000 + index))
    await phone.sync()
    const sizes = phone.requests.filter((item) => item.method === 'PUT').map((item) => item.size)
    // Six uploads run side by side, so the newest is among the first ones on the wire, not always the very first.
    assert.ok(sizes.slice(0, 6).includes(4019 + 28), `the newest first: ${sizes.join(', ')}`)
    assert.ok(sizes.slice(0, 15).every((size) => size >= 4028 && size <= 4047), sizes.join(', '))
    assert.ok(sizes.at(-1) > 10 * MiB)
  })
  console.log('sync arrival: ok')
} finally {
  for (const item of devices) item.stop()
  await vite.close()
  httpServer.closeAllConnections?.()
  httpServer.close()
  fs.rmSync(temporary, { recursive: true, force: true })
}
process.exit(0)
