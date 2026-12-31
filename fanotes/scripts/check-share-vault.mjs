// A share between accounts belongs to the vault it was made (or received) in. Another vault with a note or a folder of
// the same name must stay untouched, and nothing of it may reach the other person. The real server module and real share
// managers; one process per scene: `node scripts/check-share-vault.mjs [scene]`.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createServer as createHttpServer } from 'node:http'
import { cpSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { removeFolder, tempFolder } from './lib/temp-folder.cjs'

const PASSWORD = 'ein langes passwort 42'
const INBOX = 'Mit mir geteilt'
const NOTE = 'Vektoren.md'
const FRIEND_NOTE = `${INBOX}/Anna_F/Vektoren/Vektoren.md`
const A_TEXT = 'Vektoren aus Tresor A.\n'
const B_TEXT = 'GEHEIM: ganz andere Notiz in Tresor B.\n'
const encoder = new TextEncoder()
const decoder = new TextDecoder()
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const until = async (check, what, ms = 12_000) => {
  const end = Date.now() + ms
  for (;;) {
    const value = await check()
    if (value) return value
    if (Date.now() > end) throw new Error(`timed out: ${what}`)
    await sleep(25)
  }
}
const vaultIdOf = (root) => createHash('sha256').update(root).digest('hex').slice(0, 32)

/** The desktop host with several vault folders: state and secrets are the app's, files are the open vault's. */
const createHost = (roots) => {
  let clock = 1_700_000_000_000
  let root = roots[0]
  const vaults = new Map(roots.map((name) => [name, new Map()]))
  const state = new Map()
  const secrets = new Map()
  const folders = new Map(roots.map((name, index) => [name, index]))
  const files = (expected) => {
    if (expected && expected !== vaultIdOf(root)) throw new Error('The vault was switched.')
    return vaults.get(root)
  }
  const host = {
    vaults, state, offline: [],
    open(name) { root = name },
    /** The folder of the vault was renamed or moved on the computer. */
    moveVault(from, to) { vaults.set(to, vaults.get(from)); vaults.delete(from); folders.set(to, folders.get(from)); folders.delete(from); if (root === from) root = to },
    put(name, path, content) { clock += 1000; vaults.get(name).set(path, { bytes: typeof content === 'string' ? encoder.encode(content) : content, mtimeMs: clock }) },
    text(name, path) { const file = vaults.get(name).get(path); return file ? decoder.decode(file.bytes) : null },
    all(name) { return [...vaults.get(name)].map(([path, file]) => `${path}: ${decoder.decode(file.bytes)}`).sort() },
    secretsProtected: true,
    /** A pause in the middle of the start: `atVaultId` runs while the share manager waits for the vault id. */
    atVaultId: null,
    async vaultId() { const id = vaultIdOf(root); await host.atVaultId?.(); return id },
    /** 'stable', 'none' (the file system knows none) or 'new' (another one at every start, as on some drives). */
    marks: 'stable',
    starts: 0,
    async vaultMark(expected) { files(expected); return host.marks === 'none' ? '' : `${host.marks === 'new' ? host.starts : 'folder'}:${folders.get(root)}` },
    /** A new, empty vault folder. */
    create(name) { vaults.set(name, new Map()); folders.set(name, Math.random()) },
    async otherStateNames(name, except) { return [...state].some(([id, json]) => id !== except && id.length === 64 && json.includes(`"${name}":{`)) },
    async unavailable() { return [...host.offline] },
    async scan(expected) { return [...files(expected)].map(([path, file]) => ({ path, size: file.bytes.byteLength, mtimeMs: file.mtimeMs })) },
    async read(path, expected) { const file = files(expected).get(path); if (!file) throw new Error(`missing ${path}`); return file.bytes },
    async write(path, bytes, mtimeMs, expected) {
      const entry = { bytes: new Uint8Array(bytes), mtimeMs: mtimeMs || (clock += 1000) }
      files(expected).set(path, entry)
      return { path, size: bytes.byteLength, mtimeMs: entry.mtimeMs }
    },
    async remove(path, expected) { files(expected).delete(path) },
    async readState(id) { return state.get(id) ?? null },
    async writeState(id, json) { if (json === null) state.delete(id); else state.set(id, json) },
    async readSecrets(slot = 'account') { return secrets.get(slot) ?? null },
    async writeSecrets(json, slot = 'account') { if (json === null) secrets.delete(slot); else secrets.set(slot, json) },
  }
  return host
}

const boot = async () => {
  globalThis.window = Object.assign(Object.create(null), {
    setTimeout: (...args) => setTimeout(...args), clearTimeout: (...args) => clearTimeout(...args),
    setInterval: (...args) => setInterval(...args), clearInterval: (...args) => clearInterval(...args),
    addEventListener: () => undefined, removeEventListener: () => undefined,
    fanotes: { platform: 'test' }, location: { origin: 'http://127.0.0.1' },
  })
  const nodeFetch = globalThis.fetch
  globalThis.fetch = (input, init = {}) => {
    const headers = new Headers(init.headers)
    if (!headers.has('accept-language')) headers.set('Accept-Language', 'de-CH,de;q=0.9')
    return nodeFetch(input, { ...init, headers })
  }
  const log = console.log
  console.log = (...args) => { if (typeof args[0] === 'string' && args[0].startsWith('{"time"')) return; log(...args) }
  const dataDirectory = tempFolder('fanotes-share-vault-')
  process.env.FANOTES_SYNC_DIR = dataDirectory
  process.env.FANOTES_MCP_DIR = join(dataDirectory, 'mcp')
  process.env.FANOTES_SYNC_REGISTER_PER_HOUR = '1000'
  let handle = null
  const httpServer = createHttpServer(async (request, response) => {
    if (await handle(request, response, new URL(request.url, 'http://localhost'))) return
    response.writeHead(404)
    response.end()
  })
  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve))
  const ORIGIN = `http://127.0.0.1:${httpServer.address().port}`
  process.env.FANOTES_PUBLIC_ORIGIN = ORIGIN
  handle = (await import('../../fanotes-site/sync-api.mjs')).handleSyncRequest
  const { createServer } = await import('vite')
  const vite = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), cacheDir: join(dataDirectory, 'vite'), appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false, ws: false, watch: null } })
  const { SyncApi } = await vite.ssrLoadModule('/src/lib/sync/api.ts')
  const { SyncEngine } = await vite.ssrLoadModule('/src/lib/sync/engine.ts')
  const { UserShareManager } = await vite.ssrLoadModule('/src/lib/sync/userShares.ts')
  const running = []

  const launch = (device) => {
    device.host.starts += 1
    const settings = { vaultSync: false }
    device.engine = new SyncEngine(new SyncApi(ORIGIN))
    device.engine.attach(device.host, {
      platform: device.platform, deviceName: () => device.name, automatic: () => false,
      vaultSync: () => settings.vaultSync, setVaultSync: () => undefined, onApplied: () => undefined,
    })
    device.shares = new UserShareManager(device.engine, new SyncApi(ORIGIN))
    device.shares.attach(device.host, {
      onApplied: () => undefined,
      formerTexts: async (path) => device.history?.[path] ?? [],
      onGone: (share, why, kept) => device.gone.push({ name: share.name, peer: share.peer, why, kept: [...(kept ?? [])].sort() }),
      onResting: (shares) => device.told.push(...shares.map((share) => share.id)),
    })
    running.push(device.shares, device.engine)
  }
  const idle = async (device) => {
    await until(() => device.shares.getState().ready && device.shares.getState().live, `${device.name} is connected`)
    await device.shares.refresh()
    for (const share of device.shares.getState().shares) await device.shares.syncShare(share.id)
  }
  const device = async (name, username, roots = ['/a', '/b'], options = {}) => {
    const self = { name, platform: options.platform ?? 'linux', host: createHost(roots), told: [], gone: [] }
    self.settle = () => idle(self)
    /** Saved in the app: the share manager hears of it and pushes after its pause. */
    self.saved = async () => { self.engine.notifyLocalChange(); await sleep(1_700); await idle(self) }
    self.switchTo = async (root) => {
      self.host.open(root)
      await Promise.all([self.engine.switchVault(), self.shares.switchVault()])
      await idle(self)
    }
    /** The app is closed and started again. */
    self.restart = async () => {
      self.shares.dispose()
      self.engine.dispose()
      launch(self)
      await self.engine.start()
      self.shares.start()
      await idle(self)
    }
    self.share = (id) => self.shares.getState().shares.find((share) => share.id === id)
    for (const [root, files] of Object.entries(options.files ?? {})) for (const [path, text] of Object.entries(files)) self.host.put(root, path, text)
    launch(self)
    await self.engine.start()
    if (options.login) await self.engine.login(username, PASSWORD)
    else await self.engine.createAccount({ username, password: PASSWORD })
    self.shares.start()
    await idle(self)
    return self
  }
  const close = async () => {
    for (const item of running) { try { item.dispose() } catch { /* ended */ } }
    await vite.close()
    httpServer.closeAllConnections?.()
    httpServer.close()
    removeFolder(dataDirectory)
  }
  const { emptyFamdPayload, serializeFamd } = await vite.ssrLoadModule('/src/lib/famd.ts')
  /** A handwriting page as the app writes it. */
  const inkPage = (text, strokes, height = 1273) => serializeFamd(text, { ...emptyFamdPayload('2026-12-01T10:00:00.000Z'), ink: { schemaVersion: 1, sourceWidth: 1154, sourceHeight: height, strokes: strokes.map((points) => ({ points: points.map((point) => ({ ...point, y: point.y / height })), baseWidth: 2, color: '#111111' })) } }, 'v1')
  return { device, close, inkPage, writeFanote: (await vite.ssrLoadModule('/src/lib/fanote/index.ts')).writeFanote }
}

/** Anna's vault A holds the shared item, vault B something else at the same path. Ben has accepted. */
const setup = async ({ device }, { kind = 'note', permission = 'edit', a = { [NOTE]: A_TEXT }, b = { [NOTE]: B_TEXT }, path = kind === 'note' ? NOTE : 'Mathe', marks = 'stable', suffix = '', friend = `Ben_K${suffix}` } = {}) => {
  const anna = await device('anna', `Anna_F${suffix}`)
  const ben = await device('ben', `Ben_K${suffix}`)
  anna.host.marks = marks
  ben.host.marks = marks
  for (const [file, text] of Object.entries(a)) anna.host.put('/a', file, text)
  for (const [file, text] of Object.entries(b)) anna.host.put('/b', file, text)
  const id = await anna.shares.share({ path, kind, username: friend, permission })
  await ben.settle()
  await ben.shares.respond(id, true)
  await ben.settle()
  await anna.settle()
  return { anna, ben, id }
}
const noSecret = (ben, when) => {
  const leaked = ben.host.all('/a').filter((line) => line.includes('GEHEIM'))
  assert.deepEqual(leaked, [], `nothing of vault B reaches the friend (${when})`)
}

const FOLDER = {
  kind: 'folder',
  a: { 'Mathe/Vektoren.md': A_TEXT, 'Mathe/Matrizen.md': 'Matrizen aus A.\n' },
  b: { 'Mathe/Vektoren.md': B_TEXT, 'Mathe/Tagebuch.md': 'GEHEIM: Tagebuch.\n', 'Mathe/Skript.pdf': 'GEHEIM: pdf' },
}

const scenes = {
  async 'Windows aliases in a two-way share'({ device }) {
    const anna = await device('anna', 'Anna_F')
    const ben = await device('ben', 'Ben_K', ['/a'], { platform: 'win32' })
    const name = 'Plan?/Mond?.md'
    anna.host.put('/a', name, 'Nacht am See')
    const id = await anna.shares.share({ path: 'Plan?', kind: 'folder', username: 'Ben_K', permission: 'edit' })
    await ben.settle()
    await ben.shares.respond(id, true)
    await anna.settle()
    await ben.settle()
    const received = ben.shares.firstNotePath(id)
    assert.ok(received?.endsWith('/.fnw-Mond？.md'), received)
    assert.equal(ben.host.text('/a', received), 'Nacht am See')
    const saved = [...ben.host.state.values()].map((raw) => JSON.parse(raw)).find((value) => value.shares?.[id]?.windowsFiles)
    assert.deepEqual(saved.shares[id].files, {}, 'a downgrade cannot take a hidden alias for a deletion')
    await ben.restart()
    ben.host.put('/a', received, 'Nacht am See, Vollmond')
    await ben.settle()
    await anna.settle()
    assert.deepEqual(anna.host.all('/a'), [name + ': Nacht am See, Vollmond'])
  },
  async 'Windows shares an original note name and receives edits'({ device }) {
    const anna = await device('anna', 'Anna_F', ['/a'], { platform: 'win32' })
    const ben = await device('ben', 'Ben_K')
    const name = '.fnw-Plan？/.fnw-Mond？.md'
    anna.host.put('/a', name, 'Nacht am See')
    const id = await anna.shares.share({ path: name, kind: 'note', username: 'Ben_K', permission: 'edit' })
    await ben.settle()
    await ben.shares.respond(id, true)
    await anna.settle()
    await ben.settle()
    const received = ben.shares.firstNotePath(id)
    assert.ok(received?.endsWith('/Mond?.md'), received)
    assert.equal(ben.host.text('/a', received), 'Nacht am See')
    await anna.restart()
    ben.host.put('/a', received, 'Nacht am See, Halbmond')
    await ben.settle()
    await anna.settle()
    assert.deepEqual(anna.host.all('/a'), [name + ': Nacht am See, Halbmond'])
  },
  async 'note: opening B leaves B alone'(app) {
    const { anna } = await setup(app)
    const before = anna.host.all('/b')
    await anna.switchTo('/b')
    assert.deepEqual(anna.host.all('/b'), before)
  },
  async 'note: B without the note gets no file'(app) {
    const { anna } = await setup(app, { b: { 'Andere.md': 'x' } })
    await anna.switchTo('/b')
    assert.deepEqual(anna.host.all('/b'), ['Andere.md: x'])
  },
  async 'note: ink of B stays private'(app) {
    const { anna, ben } = await setup(app, { b: { [NOTE]: B_TEXT, 'Vektoren.famd': app.inkPage(B_TEXT, [[{ x: 0.1, y: 100, pressure: 0.5 }, { x: 0.3, y: 140, pressure: 0.5 }]]) } })
    await anna.switchTo('/b')
    await ben.settle()
    noSecret(ben, 'opened')
  },
  async 'note: an edit in B stays private'(app) {
    const { anna, ben, id } = await setup(app)
    await anna.switchTo('/b')
    anna.host.put('/b', NOTE, `${B_TEXT}Weiter geschrieben.\n`)
    await anna.saved()
    await ben.settle()
    noSecret(ben, 'edited')
    assert.equal(ben.host.text('/a', FRIEND_NOTE), A_TEXT)
    assert.equal(anna.shares.liveInfoFor(NOTE), null, 'the note of B is not joined live')
    assert.equal(anna.share(id).status, 'accepted')
  },
  async 'note: an edit in B before the first look (offline, restart) stays private'(app) {
    const { anna, ben } = await setup(app)
    const online = globalThis.fetch
    globalThis.fetch = () => Promise.reject(new TypeError('network down'))
    anna.host.open('/b')
    await Promise.all([anna.engine.switchVault(), anna.shares.switchVault()])
    anna.host.put('/b', NOTE, `${B_TEXT}Offline.\n`)
    anna.engine.notifyLocalChange()
    await sleep(1_700)
    globalThis.fetch = online
    await anna.restart()
    anna.host.put('/b', NOTE, `${B_TEXT}Nach dem Neustart.\n`)
    await anna.saved()
    await ben.settle()
    noSecret(ben, 'offline and restarted')
    assert.equal(ben.host.text('/a', FRIEND_NOTE), A_TEXT)
  },
  async 'folder: notes and PDFs of B stay private'(app) {
    const { anna, ben } = await setup(app, FOLDER)
    const before = anna.host.all('/b')
    await anna.switchTo('/b')
    await ben.settle()
    noSecret(ben, 'folder opened')
    assert.deepEqual(anna.host.all('/b'), before)
  },
  async 'folder: deleting and renaming in B takes nothing from the friend'(app) {
    const { anna, ben } = await setup(app, FOLDER)
    const friend = ben.host.all('/a')
    await anna.switchTo('/b')
    const files = anna.host.vaults.get('/b')
    files.delete('Mathe/Vektoren.md')
    files.delete('Mathe/Matrizen.md')
    anna.host.put('/b', 'Mathe/Neu.md', 'GEHEIM: umbenannt')
    await anna.saved()
    await ben.settle()
    assert.deepEqual(ben.host.all('/a'), friend)
  },
  async 'received: another vault gets no copy and sends nothing'(app) {
    const { anna, ben } = await setup(app)
    ben.host.put('/b', FRIEND_NOTE, 'GEHEIM: eigene Notiz im gleichnamigen Ordner')
    const before = ben.host.all('/b')
    await ben.switchTo('/b')
    assert.deepEqual(ben.host.all('/b'), before)
    ben.host.put('/b', FRIEND_NOTE, 'GEHEIM: weiter')
    await ben.saved()
    await anna.settle()
    assert.equal(anna.host.text('/a', NOTE), A_TEXT)
    assert.equal(ben.shares.liveInfoFor(FRIEND_NOTE), null)
  },
  async 'received: a revoke seen in B deletes nothing in B'(app) {
    const { anna, ben, id } = await setup(app)
    await ben.switchTo('/b')
    ben.host.put('/b', FRIEND_NOTE, 'GEHEIM: eigene Notiz')
    await ben.saved()
    await anna.shares.remove(id)
    await until(() => !ben.share(id), 'the revoke arrived')
    await sleep(200)
    assert.equal(ben.host.text('/b', FRIEND_NOTE), 'GEHEIM: eigene Notiz')
  },
  async 'the share goes on in its own vault'(app) {
    const { anna, ben, id } = await setup(app)
    await anna.switchTo('/b')
    assert.equal(anna.share(id).vault, 'other')
    ben.host.put('/a', FRIEND_NOTE, `${A_TEXT}Von Ben.\n`)
    await ben.saved()
    assert.equal(anna.host.text('/b', NOTE), B_TEXT)
    await anna.switchTo('/a')
    assert.equal(anna.share(id).vault, 'here')
    assert.deepEqual(anna.host.all('/a'), [`${NOTE}: ${A_TEXT}Von Ben.\n`])
    anna.host.put('/a', NOTE, `${A_TEXT}Von Anna.\n`)
    await anna.saved()
    await ben.settle()
    assert.equal(ben.host.text('/a', FRIEND_NOTE), `${A_TEXT}Von Anna.\n`)
  },
  async 'a vault folder that was renamed keeps its shares, edits and deletes included'(app) {
    const { anna, ben, id } = await setup(app, { ...FOLDER, b: {} })
    anna.host.moveVault('/a', '/renamed')
    anna.host.put('/renamed', 'Mathe/Vektoren.md', `${A_TEXT}Nach dem Umbenennen.\n`)
    anna.host.vaults.get('/renamed').delete('Mathe/Matrizen.md')
    await anna.restart()
    assert.equal(anna.share(id).vault, 'here')
    await ben.settle()
    assert.deepEqual(ben.host.all('/a'), [`${INBOX}/Anna_F/Mathe/Vektoren.md: ${A_TEXT}Nach dem Umbenennen.\n`])
    // The received side the same way.
    ben.host.moveVault('/a', '/ben-renamed')
    await ben.restart()
    assert.equal(ben.share(id).vault, 'here')
    assert.equal(ben.host.all('/ben-renamed').length, 1)
  },
  async 'a new vault folder at the old path rests, the renamed one goes on'(app) {
    const { anna, ben, id } = await setup(app, { ...FOLDER, b: {} })
    const friend = ben.host.all('/a')
    anna.host.moveVault('/a', '/renamed')
    anna.host.create('/a')
    // One of the notes was copied over: still not the vault.
    for (const [path, text] of Object.entries({ ...FOLDER.b, 'Mathe/Matrizen.md': 'Matrizen aus A.\n' })) anna.host.put('/a', path, text)
    const before = anna.host.all('/a')
    anna.host.open('/a')
    await anna.restart()
    assert.equal(anna.share(id).vault, 'ask')
    await anna.saved()
    await ben.settle()
    assert.deepEqual(ben.host.all('/a'), friend)
    assert.deepEqual(anna.host.all('/a'), before)
    anna.host.put('/renamed', 'Mathe/Vektoren.md', `${A_TEXT}Weiter.\n`)
    await anna.switchTo('/renamed')
    assert.equal(anna.share(id).vault, 'here')
    await ben.settle()
    assert.equal(ben.host.text('/a', `${INBOX}/Anna_F/Mathe/Vektoren.md`), `${A_TEXT}Weiter.\n`)
    noSecret(ben, 'renamed and replaced')
  },
  async 'another vault at the old path with a note from the same template rests'(app) {
    const cases = {
      'filled template': [`${TEMPLATE}Vektoren haben Betrag und Richtung.\n`, `${TEMPLATE}GEHEIM: ganz privat.\n`],
      'bare template': [TEMPLATE, `${TEMPLATE}GEHEIM: ganz privat.\n`],
      'both bare': [TEMPLATE, TEMPLATE],
      'handwriting with template text': [famdOf(TEMPLATE, 'a'), famdOf(`${TEMPLATE}GEHEIM: ganz privat.\n`, 'b')],
    }
    // Without marks: with them the other folder is told apart at once.
    const { anna, ben } = await setup(app, { a: { 'Erste.md': 'x' }, path: 'Erste.md', b: {}, marks: 'none' })
    const ids = {}
    const paths = {}
    for (const [name, [shared]] of Object.entries(cases)) {
      paths[name] = `${name}.${name.startsWith('hand') ? 'famd' : 'md'}`
      anna.host.put('/a', paths[name], shared)
      ids[name] = await anna.shares.share({ path: paths[name], kind: 'note', username: 'Ben_K', permission: 'edit' })
    }
    await ben.settle()
    const friend = ben.host.all('/a')
    anna.host.moveVault('/a', '/renamed')
    anna.host.create('/a')
    anna.host.put('/a', 'Vorlagen/Stunde.md', TEMPLATE)
    for (const [name, [, here]] of Object.entries(cases)) anna.host.put('/a', paths[name], here)
    // Copied from the template with its time in both vaults.
    anna.host.vaults.get('/a').set(paths['both bare'], { ...anna.host.vaults.get('/renamed').get(paths['both bare']) })
    anna.host.open('/a')
    await anna.restart()
    for (const name of Object.keys(cases)) assert.equal(anna.share(ids[name]).vault, 'ask', name)
    anna.host.put('/a', paths['both bare'], `${TEMPLATE}GEHEIM: später.\n`)
    await anna.saved()
    await ben.settle()
    assert.deepEqual(ben.host.all('/a'), friend)
  },
  async 'an update with one vault: template text alone is no proof, a line of its own is'(app) {
    const own = `${TEMPLATE}Vektoren haben Betrag und Richtung.\n`
    const { anna, id } = await setup(app, { a: { [NOTE]: own, 'Vorlagen/Stunde.md': TEMPLATE } })
    await closedEdit(anna, NOTE, `${TEMPLATE}Etwas ganz anderes steht jetzt hier.\n`)
    assert.equal(anna.share(id).vault, 'ask', 'only the template is left')
    await anna.shares.continueHere(id)
    await anna.settle()
    await closedEdit(anna, NOTE, `${own}Ergänzt.\n`)
    assert.equal(anna.share(id).vault, 'here')
  },
  async 'a drive without folder marks asks nothing after an edit, and asks for a file nobody knows'(app) {
    const { anna, ben, id } = await setup(app, { ...FOLDER, a: { ...FOLDER.a, 'Mathe/Vektoren.md': LONG }, b: {} })
    for (const [round, marks] of ['none', 'none', 'stable', 'none', 'stable'].entries()) {
      anna.host.marks = marks
      const text = `${LONG}Runde ${round}.\n`
      anna.shares.dispose()
      anna.host.put('/a', 'Mathe/Vektoren.md', text)
      await anna.restart()
      // Half of the files unchanged is no majority; the changed note is not taken for it by likeness: its history knows it.
      if (anna.share(id).vault !== 'here') {
        anna.history = { 'Mathe/Vektoren.md': [ben.host.text('/a', `${INBOX}/Anna_F/Mathe/Vektoren.md`)] }
        await anna.restart()
      }
      assert.equal(anna.share(id).vault, 'here', marks)
      await ben.settle()
      assert.equal(ben.host.text('/a', `${INBOX}/Anna_F/Mathe/Vektoren.md`), text)
    }
    anna.host.marks = 'none'
    anna.shares.dispose()
    anna.host.put('/a', 'Mathe/Neu.md', LONG)
    await anna.restart()
    assert.equal(anna.share(id).vault, 'ask', 'the accepted cost')
  },
  async 'another folder mark always asks, once'(app) {
    const { anna, id } = await setup(app, { a: { [NOTE]: LONG } })
    anna.host.marks = 'new'
    await anna.restart()
    assert.equal(anna.share(id).vault, 'ask')
    await anna.shares.continueHere(id)
    await anna.settle()
    anna.host.starts -= 1
    await anna.restart()
    assert.equal(anna.share(id).vault, 'here')
    assert.equal(anna.host.all('/a').length, 1)
  },
  ...Object.fromEntries(['stable', 'none'].flatMap((marks) => ['owner', 'friend'].map((who) => [`copied into another vault at the old path (${who}, marks: ${marks}): nothing private is sent, nothing is deleted`, async (app) => {
    const files = { 'Mathe/Vektoren.md': LONG, 'Mathe/Matrizen.md': `${LONG}Matrizen.\n`, 'Mathe/Kurz.md': 'kurz' }
    for (const change of ['private file', 'missing file']) {
      const people = await setup({ device: (name, user, ...rest) => app.device(`${name}-${change}`, `${user}_${change.slice(0, 4)}`, ...rest) }, { kind: 'folder', a: files, b: {}, marks, friend: `Ben_K_${change.slice(0, 4)}` })
      const [self, other] = who === 'owner' ? [people.anna, people.ben] : [people.ben, people.anna]
      const before = other.host.all('/a')
      const old = [...self.host.vaults.get('/a')]
      self.host.moveVault('/a', '/renamed')
      self.host.create('/a')
      // Copied with their times, as some file managers do.
      for (const [path, file] of old) if (change === 'private file' || !path.endsWith('Matrizen.md')) self.host.vaults.get('/a').set(path, { ...file })
      if (change === 'private file') self.host.put('/a', old[0][0].replace(/[^/]+$/u, 'Tagebuch.md'), 'GEHEIM: Tagebuch')
      self.host.open('/a')
      await self.restart()
      assert.equal(self.share(people.id).vault, 'ask', change)
      await self.saved()
      await other.settle()
      assert.deepEqual(other.host.all('/a'), before, change)
    }
  }]))),
  async 'a second device with a private file in the folder of that name asks'(app) {
    const { ben, id } = await setup(app, { kind: 'folder', a: { 'Mathe/Vektoren.md': LONG }, b: {} })
    const second = await app.device('laptop', 'Anna_F', ['/elsewhere'], { login: true, files: { '/elsewhere': { 'Mathe/Vektoren.md': LONG, 'Mathe/Tagebuch.md': 'GEHEIM: Tagebuch' } } })
    assert.equal(second.share(id).vault, 'ask')
    await ben.settle()
    noSecret(ben, 'second device')
  },
  async 'a refresh while the switch begins: nothing of B goes out or changes'(app) {
    const { anna, ben } = await setup(app, FOLDER)
    const before = anna.host.all('/b')
    const friend = ben.host.all('/a')
    // The server answers that refresh only when the new vault is known.
    const changes = anna.shares.api.shareChanges.bind(anna.shares.api)
    anna.shares.api.shareChanges = async (...args) => {
      const page = await changes(...args)
      for (let round = 0; round < 60 && anna.shares.vaultId !== vaultIdOf('/b'); round += 1) await sleep(10)
      return page
    }
    anna.host.atVaultId = async () => {
      if (new Error().stack.includes('SyncEngine')) return
      void anna.shares.refresh()
      // Long enough for a refresh that runs now to have judged the shares, and no longer.
      for (let round = 0; round < 60 && !anna.shares.opened.size; round += 1) await sleep(10)
    }
    await anna.switchTo('/b')
    anna.host.atVaultId = null
    await ben.settle()
    assert.deepEqual(ben.host.all('/a'), friend)
    assert.deepEqual(anna.host.all('/b'), before)
  },
  async 'an update with one vault: an empty note goes on, a share that was left or declined asks nothing'(app) {
    const { anna, ben, id } = await setup(app, { a: { [NOTE]: '', 'Zwei.md': LONG } })
    const second = await anna.shares.share({ path: 'Zwei.md', kind: 'note', username: 'Ben_K', permission: 'edit' })
    await ben.settle()
    await ben.shares.remove(second)
    await until(() => anna.share(second)?.status === 'left', 'the friend left the second share')
    forgetVaults(anna)
    await anna.restart()
    assert.equal(anna.share(id).vault, 'here')
    const now = Date.now
    Date.now = () => now() + 61_000
    await anna.settle()
    await sleep(200)
    assert.deepEqual(anna.told, [])
  },
  async 'a drive without folder marks: a share received or edited while the app runs does not rest'(app) {
    const { anna, ben, id } = await setup(app, { marks: 'none' })
    assert.equal(ben.host.text('/a', FRIEND_NOTE), A_TEXT)
    // A look at the shares between the save and the upload.
    anna.host.put('/a', NOTE, 'Neu.\n')
    await anna.shares.refresh()
    assert.equal(anna.share(id).vault, 'here')
    await anna.saved()
    await ben.settle()
    assert.equal(ben.host.text('/a', FRIEND_NOTE), 'Neu.\n')
    await anna.restart()
    assert.equal(anna.share(id).vault, 'here', 'a short note, untouched since the last sync, asks nothing after a restart')
    // Closed before the first download: the copy arrives after the restart.
    ben.host.vaults.get('/a').clear()
    for (const [state, json] of ben.host.state) if (json.includes('"localRoot"')) ben.host.state.set(state, JSON.stringify({ ...JSON.parse(json), shares: { [id]: { cursor: 0, files: {}, localRoot: `${INBOX}/Anna_F/Vektoren` } } }))
    ben.shares.persisted.shares[id] = { cursor: 0, files: {}, localRoot: `${INBOX}/Anna_F/Vektoren` }
    await ben.restart()
    assert.equal(ben.host.text('/a', FRIEND_NOTE), 'Neu.\n')
  },
  async 'switched during a download: the note of B stays'(app) {
    const { anna, ben } = await setup(app)
    ben.host.put('/a', FRIEND_NOTE, `${A_TEXT}Von Ben.\n`)
    const before = anna.host.all('/b')
    await switchDuring(anna, (request) => request.method === 'GET' && /\/shares\/[^/]+\/files\//u.test(request.url), () => ben.saved())
    assert.deepEqual(anna.host.all('/b'), before)
    await anna.switchTo('/a')
    assert.deepEqual(anna.host.all('/a'), [`${NOTE}: ${A_TEXT}Von Ben.\n`], 'and the change arrives in its own vault, without a copy')
  },
  async 'switched during the answer to an upload that was behind: the note of B stays'(app) {
    const { anna, ben } = await setup(app)
    const before = anna.host.all('/b')
    // Ben's version is on the server, and Anna's pull did not see it yet when hers goes up.
    const fetchNow = globalThis.fetch
    let hold = true
    globalThis.fetch = async (input, init) => {
      const response = await fetchNow(input, init)
      if (hold && init?.method === 'PUT' && response.status === 409) {
        hold = false
        anna.host.open('/b')
        void anna.engine.switchVault()
        await anna.shares.switchVault()
      }
      return response
    }
    const changes = anna.shares.api.shareChanges.bind(anna.shares.api)
    anna.shares.api.shareChanges = async (...args) => (hold ? { rev: 0, entries: [] } : changes(...args))
    ben.host.put('/a', FRIEND_NOTE, `${A_TEXT}Von Ben.\n`)
    await ben.saved()
    anna.host.put('/a', NOTE, `${A_TEXT}Von Anna.\n`)
    anna.engine.notifyLocalChange()
    await until(() => !hold, 'the upload was refused')
    await anna.settle()
    assert.deepEqual(anna.host.all('/b'), before)
    await anna.switchTo('/a')
    assert.equal(anna.host.all('/a').length, 2, 'both versions are kept in the vault of the share')
  },
  // FN-25: what the friend wrote and could not send yet is the only copy of it.
  async 'ended with unsent changes: the changed note stays and the friend is told, the other goes'(app) {
    const { anna, ben, id } = await setup(app, FOLDER)
    const [changed, same] = ['Vektoren.md', 'Matrizen.md'].map((name) => `${INBOX}/Anna_F/Mathe/${name}`)
    assert.ok(ben.host.text('/a', same), 'the copy is there')
    ben.host.put('/a', changed, 'Von Ben, noch nicht gesendet')
    await anna.shares.remove(id)
    await until(() => ben.gone.length, 'the friend is told')
    assert.equal(ben.host.text('/a', changed), 'Von Ben, noch nicht gesendet')
    assert.equal(ben.host.text('/a', same) ?? null, null)
    assert.deepEqual(ben.gone, [{ name: 'Mathe', peer: 'Anna_F', why: 'revoked', kept: [changed] }])
  },
  // FN-67
  async 'ended while the app was closed: the unchanged copy goes, a changed note stays, and the friend is told'(app) {
    const { anna, ben, id } = await setup(app, FOLDER)
    const [changed, same] = ['Vektoren.md', 'Matrizen.md'].map((name) => `${INBOX}/Anna_F/Mathe/${name}`)
    ben.shares.dispose()
    ben.host.put('/a', changed, 'Von Ben, noch nicht gesendet')
    ben.host.put('/a', `${INBOX}/Anna_F/Eigenes.md`, 'eigen')
    await anna.shares.remove(id)
    await ben.restart()
    await until(() => ben.gone.length, 'the friend is told')
    assert.equal(ben.host.text('/a', changed), 'Von Ben, noch nicht gesendet')
    assert.equal(ben.host.text('/a', same) ?? null, null)
    assert.equal(ben.host.text('/a', `${INBOX}/Anna_F/Eigenes.md`), 'eigen')
    assert.deepEqual(ben.gone, [{ name: 'Mathe', peer: 'Anna_F', why: 'revoked', kept: [changed] }])
    await ben.restart()
    assert.equal(ben.gone.length, 1, 'told once')
    assert.equal(ben.host.text('/a', changed), 'Von Ben, noch nicht gesendet')
  },
  async 'ended while the app was closed, on a drive that gives no folder mark: nothing is deleted'(app) {
    const { anna, ben, id } = await setup(app, { ...FOLDER, marks: 'none' })
    const before = ben.host.all('/a')
    ben.shares.dispose()
    await anna.shares.remove(id)
    await ben.restart()
    await sleep(300)
    assert.deepEqual(ben.host.all('/a'), before)
  },
  // FN-22
  async 'the server gets the checksum of the encrypted file, not of the readable one'(app) {
    const { anna, ben, id } = await setup(app)
    ben.host.put('/a', FRIEND_NOTE, `${A_TEXT}Von Ben.\n`)
    await ben.saved()
    await anna.settle()
    assert.equal(anna.host.text('/a', NOTE), `${A_TEXT}Von Ben.\n`)
    const directory = join(process.env.FANOTES_SYNC_DIR, 'user-shares', id)
    const table = JSON.parse(readFileSync(join(directory, 'files.json'), 'utf8'))
    const rows = Object.entries(table.entries).filter(([, row]) => !row.deleted)
    assert.ok(rows.length)
    for (const [fileId, row] of rows) {
      assert.equal(row.sha256, createHash('sha256').update(readFileSync(join(directory, 'blobs', row.blob ?? fileId))).digest('hex'))
      assert.notEqual(row.sha256, createHash('sha256').update(`${A_TEXT}Von Ben.\n`).digest('hex'))
    }
  },
  async 'switched while a revoked copy is removed: the files of B stay'(app) {
    const { anna, ben, id } = await setup(app, FOLDER)
    for (const path of ['Vektoren.md', 'Matrizen.md']) ben.host.put('/b', `${INBOX}/Anna_F/Mathe/${path}`, `eigene ${path}`)
    const before = ben.host.all('/b')
    const remove = ben.host.remove
    let switched = null
    ben.host.remove = async (...args) => {
      await remove(...args)
      if (switched) return
      ben.host.open('/b')
      switched = Promise.all([ben.engine.switchVault(), ben.shares.switchVault()])
      await until(() => ben.shares.vaultId === vaultIdOf('/b'), 'the new vault is known')
    }
    await anna.shares.remove(id)
    await until(() => switched, 'the copy is being removed')
    await switched
    await ben.settle()
    assert.deepEqual(ben.host.all('/b'), before)
  },
  async 'an update: a share without a note of its vault is bound by its known content only'(app) {
    const { anna, ben, id } = await setup(app)
    forgetVaults(anna)
    await anna.restart()
    assert.equal(anna.share(id).vault, 'here', 'one vault, known content')
    forgetVaults(anna)
    anna.host.put('/a', NOTE, B_TEXT)
    await anna.restart()
    assert.equal(anna.share(id).vault, 'ask', 'other content')
    await ben.settle()
    noSecret(ben, 'not sure')
    // Said by the user: it goes on, and neither text is lost.
    await anna.shares.continueHere(id)
    await anna.settle()
    assert.equal(anna.share(id).vault, 'here')
    assert.equal(anna.host.text('/a', NOTE), A_TEXT)
    assert.equal(anna.host.all('/a').filter((line) => line.includes('GEHEIM')).length, 1)
  },
  async 'an update with one vault: a note edited since the last sync goes on by itself and is sent'(app) {
    const { anna, ben, id } = await setup(app, { a: { [NOTE]: LONG } })
    await closedEdit(anna, NOTE, `${LONG}Offline ergänzt.\n`)
    assert.equal(anna.share(id).vault, 'here')
    await ben.settle()
    assert.deepEqual(ben.host.all('/a'), [`${FRIEND_NOTE}: ${LONG}Offline ergänzt.\n`])
    assert.deepEqual(anna.host.all('/a'), [`${NOTE}: ${LONG}Offline ergänzt.\n`])
    // The friend's own edit, the same way.
    await closedEdit(ben, FRIEND_NOTE, `${LONG}Von Ben, offline.\n`)
    assert.equal(ben.share(id).vault, 'here')
    await anna.settle()
    assert.deepEqual(anna.host.all('/a'), [`${NOTE}: ${LONG}Von Ben, offline.\n`])
  },
  async 'an update with one vault: a folder whose only file was edited goes on'(app) {
    const { anna, ben, id } = await setup(app, { kind: 'folder', a: { 'Mathe/Vektoren.md': LONG }, b: {} })
    await closedEdit(anna, 'Mathe/Vektoren.md', `${LONG}Offline ergänzt.\n`)
    assert.equal(anna.share(id).vault, 'here')
    await ben.settle()
    assert.deepEqual(ben.host.all('/a'), [`${INBOX}/Anna_F/Mathe/Vektoren.md: ${LONG}Offline ergänzt.\n`])
  },
  async 'an update with one vault: a note converted to an archive since goes on, the friend keeps it'(app) {
    const { anna, ben, id } = await setup(app)
    const archive = async (text, created = '2026-12-01T10:00:00.123Z') => (await app.writeFanote({ kind: 'markdown', title: 'Vektoren', created, modified: '2026-12-02T10:00:00.000Z', generator: { app: 'test', version: '1', platform: 'test' }, entries: new Map([['note.md', encoder.encode(text)]]) })).bytes
    anna.host.vaults.get('/a').delete(NOTE)
    await closedEdit(anna, 'Vektoren.fanote', await archive(A_TEXT))
    assert.equal(anna.share(id).vault, 'here')
    await ben.settle()
    assert.deepEqual(ben.host.all('/a'), [`${FRIEND_NOTE}: ${A_TEXT}`])
    // Shared as an archive and rewritten from top to bottom: its creation time says that it is this note.
    anna.host.put('/a', 'Neu.fanote', await archive(A_TEXT, '2026-12-02T08:00:00.456Z'))
    const second = await anna.shares.share({ path: 'Neu.md', archivePath: 'Neu.fanote', kind: 'note', username: 'Ben_K', permission: 'edit' })
    const rewritten = await archive('Alles neu.\n', '2026-12-02T08:00:00.456Z')
    // Without the first share, which would already prove the vault.
    await anna.shares.remove(id)
    await closedEdit(anna, 'Neu.fanote', rewritten)
    assert.equal(anna.share(second).vault, 'here')
    await ben.settle()
    await until(() => ben.share(second)?.status === 'accepted', 'the second share needs no question')
    await ben.settle()
    assert.deepEqual(Buffer.from(ben.host.vaults.get('/a').get(`${INBOX}/Anna_F/Neu/Neu.fanote`).bytes), Buffer.from(rewritten))
  },
  async 'an update with one vault: a rewritten short note is known by the vault or by its history'(app) {
    const { anna, ben, id } = await setup(app)
    // The account sync recorded another note of this vault, untouched since.
    anna.host.put('/a', 'Andere.md', LONG)
    const other = anna.host.vaults.get('/a').get('Andere.md')
    anna.host.state.set(vaultIdOf('/a'), JSON.stringify({ version: 1, accountId: 'x', files: { 'Andere.md': { sha256: createHash('sha256').update(other.bytes).digest('hex'), size: other.bytes.length, mtimeMs: other.mtimeMs } } }))
    await closedEdit(anna, NOTE, 'Neu.\n')
    assert.equal(anna.share(id).vault, 'here')
    await ben.settle()
    assert.equal(ben.host.text('/a', FRIEND_NOTE), 'Neu.\n')
    anna.host.state.delete(vaultIdOf('/a'))
    anna.history = { [NOTE]: ['Neu.\n'] }
    await closedEdit(anna, NOTE, 'Noch einmal neu.\n')
    assert.equal(anna.share(id).vault, 'here')
    await ben.settle()
    assert.equal(ben.host.text('/a', FRIEND_NOTE), 'Noch einmal neu.\n')
  },
  async 'an update with one vault: handwriting with hardly any words goes on, written before and after'(app) {
    const page = (...strokes) => app.inkPage('# Heft\n\nWort\n', strokes)
    const first = pen(1, 20)
    for (const [name, wrap] of [['Heft.famd', null], ['Heft.md', '# Heft\n\nWort\n']]) {
      const files = wrap ? { 'Heft.md': wrap, 'Heft.famd': page(...first) } : { 'Heft.famd': page(...first) }
      const { anna, ben, id } = await setup(app, { a: files, b: {}, path: name, suffix: wrap ? '2' : '' })
      const there = `${INBOX}/${wrap ? 'Anna_F2' : 'Anna_F'}/Heft/Heft.famd`
      assert.equal(ben.host.text('/a', there), page(...first), `${name}: arrived`)
      // The friend wrote before the update, nobody else did: sent as it is.
      await closedEdit(ben, there, page(...first, ...pen(2, 3)))
      assert.equal(ben.share(id).vault, 'here', `${name}: the friend wrote`)
      await anna.settle()
      assert.equal(anna.host.text('/a', 'Heft.famd'), page(...first, ...pen(2, 3)), `${name}: the strokes arrive`)
      assert.equal(ben.told.length, 0)
      // The owner, the same way.
      await closedEdit(anna, 'Heft.famd', page(...first, ...pen(2, 3), ...pen(3, 4)))
      assert.equal(anna.share(id).vault, 'here', `${name}: the owner wrote`)
      await ben.settle()
      assert.equal(ben.host.text('/a', there), page(...first, ...pen(2, 3), ...pen(3, 4)))
      // Both wrote since: neither version is lost.
      ben.shares.dispose()
      const own = page(...first, ...pen(4, 9))
      ben.host.put('/a', there, own)
      anna.host.put('/a', 'Heft.famd', page(...first, ...pen(2, 3), ...pen(3, 4), ...pen(5, 30)))
      await anna.saved()
      forgetVaults(ben)
      await ben.restart()
      assert.equal(ben.share(id).vault, 'here', `${name}: both wrote`)
      assert.equal(ben.host.text('/a', there), page(...first, ...pen(2, 3), ...pen(3, 4), ...pen(5, 30)))
      assert.ok([...ben.host.vaults.get('/a').values()].some((file) => decoder.decode(file.bytes) === own), `${name}: the friend's version is kept`)
      await ben.settle()
      assert.equal(ben.shares.firstNotePath(id), wrap ? there.replace('.famd', '.md') : there, `${name}: the sidebar opens the note, not the copy`)
      // And the next strokes of the friend arrive.
      const next = page(...first, ...pen(2, 3), ...pen(3, 4), ...pen(5, 30), ...pen(6, 1))
      ben.host.put('/a', there, next)
      await ben.saved()
      await anna.settle()
      assert.equal(anna.host.text('/a', 'Heft.famd'), next)
    }
  },
  async 'an update with one vault: handwriting converted to an archive and written in since goes on'(app) {
    const first = pen(1, 20)
    const { anna, id } = await setup(app, { a: { 'Heft.famd': app.inkPage('# Heft\n', first) }, b: {}, path: 'Heft.famd' })
    const archive = async (strokes) => (await app.writeFanote({ kind: 'famd', title: 'Heft', created: '2026-12-01T10:00:00.123Z', modified: '2026-12-02T10:00:00.000Z', generator: { app: 'test', version: '1', platform: 'test' }, entries: new Map([['note.famd', encoder.encode(app.inkPage('# Heft\n', strokes))]]) })).bytes
    anna.host.vaults.get('/a').delete('Heft.famd')
    await closedEdit(anna, 'Heft.fanote', await archive(pen(2, 20)))
    assert.equal(anna.share(id).vault, 'ask', 'other strokes')
    await closedEdit(anna, 'Heft.fanote', await archive([...first, ...pen(2, 3)]))
    assert.equal(anna.share(id).vault, 'here')
  },
  async 'an update with one vault: handwriting that moved down on a longer page is the same, a changed one is not'(app) {
    const first = pen(1, 20)
    const { anna, id } = await setup(app, { a: { 'Heft.famd': app.inkPage('# Heft\n', first) }, b: {}, path: 'Heft.famd' })
    await closedEdit(anna, 'Heft.famd', app.inkPage('# Heft\n\nWort\n', first.map((stroke) => stroke.map((point) => ({ ...point, y: point.y + 288 }))), 1561))
    assert.equal(anna.share(id).vault, 'here')
    await closedEdit(anna, 'Heft.famd', app.inkPage('# Heft\n', first.map((stroke) => stroke.map((point) => ({ ...point, y: point.y * 1.5 })))))
    assert.equal(anna.share(id).vault, 'ask')
  },
  async 'an update with one vault: other handwriting, a few strokes or a pasted drawing is no proof'(app) {
    // Every note has strokes of its own: what another note holds too would not count anyway.
    const page = (seed) => pen(seed, 20)
    const cases = {
      'another note of that name': [page(10), page(11)],
      'one stroke': [pen(12, 1), [...pen(12, 1), ...pen(13, 1)]],
      'two strokes': [pen(14, 2), [...pen(14, 2), ...pen(15, 1)]],
      'dots only': [pen(16, 20, 3), [...pen(16, 20, 3), ...pen(17, 1)]],
      'the same stroke again and again': [Array(20).fill(pen(18, 1)[0]), Array(21).fill(pen(18, 1)[0])],
      'an old state with most strokes missing': [page(20), page(20).slice(0, 8)],
      'empty, now written': [[], page(21)],
      'written, now empty': [page(22), []],
      'another note with a drawing out of this one': [page(23), [...page(23).slice(0, 8), ...pen(24, 30)]],
      'strokes that another note holds too': [page(25), [...page(25), ...pen(26, 5)]],
      'words that differ': [page(27), [...page(27), ...pen(28, 1)], LONG, 'GEHEIM: ganz andere Worte in dieser Notiz.\n'],
    }
    const { anna, ben, id } = await setup(app, { a: { 'Erste.md': 'x' }, path: 'Erste.md', b: {} })
    const ids = {}
    for (const [name, [shared,, text = '']] of Object.entries(cases)) {
      anna.host.put('/a', `${name}.famd`, app.inkPage(`# Heft\n${text}`, shared))
      ids[name] = await anna.shares.share({ path: `${name}.famd`, kind: 'note', username: 'Ben_K', permission: 'edit' })
    }
    await ben.settle()
    await anna.shares.remove(id)
    const friend = ben.host.all('/a')
    anna.shares.dispose()
    // (Each note rewritten, so that no other share proves the vault.)
    for (const [name, [, here, , text = '']] of Object.entries(cases)) anna.host.put('/a', `${name}.famd`, app.inkPage(`# Heft\n${text}`, here))
    anna.host.put('/a', 'Vorlage.famd', app.inkPage('# Vorlage\n', page(25)))
    forgetVaults(anna)
    await anna.restart()
    assert.deepEqual(Object.keys(cases).filter((name) => anna.share(ids[name]).vault !== 'ask'), [], 'these rest')
    await ben.settle()
    assert.deepEqual(ben.host.all('/a').filter((line) => !line.includes('/Erste')), friend.filter((line) => !line.includes('/Erste')), 'nothing reaches the friend')
  },
  async 'handwriting is no weaker than text: copied vaults and folders without a mark'(app) {
    const page = (...strokes) => app.inkPage('# Heft\n\nWort\n', strokes)
    const first = pen(1, 20)
    // Both folders hold the same note, ink or text, and are treated the same.
    const { anna, id } = await setup(app, { a: { 'Heft.famd': page(...first) }, b: {}, path: 'Heft.famd' })
    anna.host.put('/a', 'Text.md', LONG)
    const text = await anna.shares.share({ path: 'Text.md', kind: 'note', username: 'Ben_K', permission: 'edit' })
    const both = (what, wanted) => assert.deepEqual([id, text].map((share) => anna.share(share).vault), [wanted, wanted], what)
    // The vault is noted: a copy at another path.
    for (const [path, file] of anna.host.vaults.get('/a')) anna.host.vaults.get('/b').set(path, { ...file })
    anna.host.put('/b', 'Heft.famd', page(...first, ...pen(2, 1)))
    anna.host.put('/b', 'Text.md', `${LONG}Kopie.\n`)
    await anna.switchTo('/b')
    both('a copy is another vault', 'other')
    // Not noted, and the original synced the share: nobody can tell which was meant.
    anna.shares.dispose()
    forgetVaults(anna)
    await anna.restart()
    both('a copy after the update', 'ask')
    // A copy in the original's place: its mark differs.
    await anna.switchTo('/a')
    both('the original, only it ever synced', 'here')
    anna.host.moveVault('/a', '/alt')
    anna.host.create('/a')
    anna.host.put('/a', 'Heft.famd', page(...first, ...pen(2, 1)))
    anna.host.put('/a', 'Text.md', `${LONG}Kopie.\n`)
    anna.host.open('/a')
    await anna.restart()
    both('a copy at the old path', 'ask')
    // The drive gives no mark: only exact content counts, for ink as for text.
    anna.host.marks = 'none'
    await anna.restart()
    both('a copy at the old path of a drive without marks', 'ask')
  },
  async 'a share that rests for no known vault says so once'(app) {
    const { anna, id } = await setup(app)
    await closedEdit(anna, NOTE, B_TEXT)
    assert.equal(anna.share(id).vault, 'ask')
    assert.deepEqual(anna.told, [], 'not at the first look')
    const now = Date.now
    Date.now = () => now() + 61_000
    await anna.settle()
    await until(() => anna.told.length === 1, 'the resting is said')
    await anna.restart()
    Date.now = () => now() + 200_000
    await anna.settle()
    await sleep(200)
    assert.deepEqual(anna.told, [id])
  },
  async 'an update: a share that an older version synced in two vaults asks'(app) {
    const { anna, ben, id } = await setup(app)
    // What the older version left behind for vault B: the shared text at the path and a state that knows it.
    const stateOf = (root) => createHash('sha256').update(`shares:${vaultIdOf(root)}`).digest('hex')
    anna.host.state.set(stateOf('/b'), anna.host.state.get(stateOf('/a')))
    anna.host.put('/b', NOTE, A_TEXT)
    forgetVaults(anna)
    anna.host.open('/b')
    await anna.restart()
    assert.equal(anna.share(id).vault, 'ask')
    anna.host.put('/b', NOTE, B_TEXT)
    await anna.saved()
    await ben.settle()
    noSecret(ben, 'two vaults')
    await anna.switchTo('/a')
    assert.equal(anna.share(id).vault, 'ask')
    await anna.shares.continueHere(id)
    await anna.settle()
    assert.deepEqual(anna.host.all('/a'), [`${NOTE}: ${A_TEXT}`], 'nothing is copied when the content is the same')
  },
  async 'a second device with the same vault in another place goes on, one with another vault rests'(app) {
    const long = `${A_TEXT}${'Ein Satz, der nur in dieser Notiz steht.\n'.repeat(3)}`
    const { ben, id } = await setup(app, { a: { [NOTE]: long } })
    const tablet = await app.device('laptop', 'Anna_F', ['/elsewhere', '/other'], { login: true, files: { '/elsewhere': { [NOTE]: long }, '/other': { [NOTE]: B_TEXT } } })
    assert.equal(tablet.share(id).vault, 'here')
    tablet.host.put('/elsewhere', NOTE, `${long}Vom zweiten Gerät.\n`)
    await tablet.saved()
    await ben.settle()
    assert.equal(ben.host.text('/a', FRIEND_NOTE), `${long}Vom zweiten Gerät.\n`)
    const other = await app.device('desktop', 'Anna_F', ['/other', '/x'], { login: true, files: { '/other': { [NOTE]: B_TEXT } } })
    assert.equal(other.share(id).vault, 'ask')
    assert.deepEqual(other.host.all('/other'), [`${NOTE}: ${B_TEXT}`])
    // A received share is taken up on the friend's second device too.
    const second = await app.device('ben2', 'Ben_K', ['/ben2', '/y'], { login: true })
    assert.equal(second.share(id).vault, 'here')
    assert.equal(second.host.text('/ben2', FRIEND_NOTE), `${long}Vom zweiten Gerät.\n`)
  },
  async 'received: a folder of that name with own files is left alone'(app) {
    const anna = await app.device('anna', 'Anna_F')
    const ben = await app.device('ben', 'Ben_K')
    anna.host.put('/a', NOTE, A_TEXT)
    ben.host.put('/a', FRIEND_NOTE, 'GEHEIM: eigene Notiz')
    const id = await anna.shares.share({ path: NOTE, kind: 'note', username: 'Ben_K', permission: 'edit' })
    await ben.settle()
    await ben.shares.respond(id, true)
    await ben.settle()
    await anna.settle()
    assert.deepEqual(anna.host.all('/a'), [`${NOTE}: ${A_TEXT}`])
    assert.equal(ben.host.text('/a', FRIEND_NOTE), 'GEHEIM: eigene Notiz')
    assert.equal(ben.host.text('/a', `${INBOX}/Anna_F/Vektoren (2)/Vektoren.md`), A_TEXT)
  },
  async 'desktop host: a renamed vault folder is recognised, a copy or another folder is not'() {
    const { createSyncHost } = createRequire(import.meta.url)('../electron/sync.cjs')
    const base = tempFolder('fanotes-vault-folder-')
    try {
      let root = join(base, 'A')
      const userDataDirectory = join(base, 'data')
      mkdirSync(root)
      const start = () => createSyncHost({ vaultRoot: async () => root, userDataDirectory, safeStorage: { isEncryptionAvailable: () => false } })
      const host = start()
      await sleep(20)
      writeFileSync(join(root, 'x.md'), 'x')
      const first = await host.vaultMark(await host.vaultId())
      if (!first) console.log('no creation time on this drive: the mark is empty')
      const expected = await host.vaultId()
      cpSync(root, join(base, 'Copy'), { recursive: true })
      renameSync(root, join(base, 'Neu'))
      mkdirSync(root)
      await sleep(20)
      writeFileSync(join(root, 'y.md'), 'y')
      if (first) assert.notEqual(await host.vaultMark(), first, 'a new folder at the same path')
      root = join(base, 'Copy')
      await assert.rejects(() => host.vaultMark(expected), 'another vault is open')
      if (first) assert.notEqual(await host.vaultMark(), first, 'a copy')
      root = join(base, 'Neu')
      assert.equal(await host.vaultMark(), first, 'the renamed folder')
      const [one, two] = ['1'.repeat(64), '2'.repeat(64)]
      await host.writeState(one, JSON.stringify({ shares: { 'share-1': { cursor: 0 } } }))
      assert.equal(await host.otherStateNames('share-1', two), true)
      assert.equal(await host.otherStateNames('share-1', one), false)
      assert.equal(await host.otherStateNames('share-2', two), false)
    } finally { removeFolder(base) }
  },
}

const LONG = `${A_TEXT}${['Betrag', 'Richtung', 'Skalarprodukt'].map((word) => `${word}: ein Satz dazu, der lang genug ist.\n`).join('')}`
const TEMPLATE = `# Stunde\n\n## Ziel der heutigen Stunde\n\nWas soll am Ende der Stunde klar sein?\n\n## Stoff\n\nBegriffe und Beispiele aus dem Unterricht:\n\n## Aufgaben\n\nHausaufgaben bis zur nächsten Stunde:\n\n## Fragen\n\nWas ist noch offen geblieben?\n\n## Datum\n\n`
/** A handwriting page in the old plain form: the note's text and one line of strokes. */
const famdOf = (text, stroke) => `${text}\n<!-- fanotes:drawing {"v":1,"strokes":["${stroke.repeat(40)}"]} -->\n`
/** Strokes of a pen: `seed` tells one page from another, `y` in page units. */
const pen = (seed, count, points = 12) => Array.from({ length: count }, (_, stroke) => Array.from({ length: points }, (_, index) => ({
  x: ((seed * 7919 + stroke * 613 + index * 37) % 9973) / 10007, y: 100 + ((seed * 104729 + stroke * 911 + index * index * 53) % 1000), t: seed * 100000 + stroke * 700.5 + index * 8.3, pressure: 0.5,
})))
/** Edited while the upload could not run, the app closed, the update installed (no vault noted), the app started. */
const closedEdit = async (device, path, content) => {
  device.shares.dispose()
  device.host.put('/a', path, content)
  forgetVaults(device)
  await device.restart()
}

/** Anna opens vault B while one request of hers is on its way; `start` makes it happen. */
const switchDuring = async (device, matches, start) => {
  const before = globalThis.fetch
  let done = false
  // The friend's pushes run through the same fetch: only a request of this device's share manager counts.
  const { api } = device.shares
  const download = api.shareDownload.bind(api)
  let mine = false
  api.shareDownload = async (...args) => { mine = true; try { return await download(...args) } finally { mine = false } }
  globalThis.fetch = async (input, init) => {
    const response = await before(input, init)
    if (mine && !done && matches({ url: String(input), method: init?.method ?? 'GET' })) {
      done = true
      device.host.open('/b')
      void device.engine.switchVault()
      await device.shares.switchVault()
    }
    return response
  }
  await start()
  await until(() => done, 'the vault was switched meanwhile')
  globalThis.fetch = before
  await device.settle()
}

/** As after an update from a version that did not note the vault of a share. */
const forgetVaults = (device) => {
  for (const [id, json] of device.host.state) if (json.startsWith('{"v":1') && !json.includes('"files"')) device.host.state.delete(id)
}

const chosen = process.argv[2]
if (chosen) {
  const app = await boot()
  let failed = null
  try { await scenes[chosen](app) } catch (error) { failed = error }
  await app.close().catch(() => undefined)
  if (failed) console.error(failed.message)
  process.exit(failed ? 1 : 0)
}
const names = Object.keys(scenes)
let failures = 0
const worker = async () => {
  for (let name = names.shift(); name; name = names.shift()) {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), name], { stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    child.stdout.on('data', (chunk) => { output += chunk })
    child.stderr.on('data', (chunk) => { output += chunk })
    const timer = setTimeout(() => child.kill('SIGKILL'), 90_000)
    const code = await new Promise((resolve) => child.on('close', resolve))
    clearTimeout(timer)
    if (code !== 0) failures += 1
    console.log(`${code === 0 ? 'ok  ' : 'FAIL'} ${name}${code === 0 ? '' : `\n${output.trim().replace(/^/gmu, '     ')}`}`)
  }
}
await Promise.all([worker(), worker(), worker(), worker()])
if (failures) { console.error(`${failures} scenes failed`); process.exit(1) }
console.log('share vault checks passed')
