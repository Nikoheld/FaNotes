// A share between accounts belongs to the vault it was made (or received) in. Another vault with a note or a folder of
// the same name must stay untouched, and nothing of it may reach the other person. The real server module and real share
// managers; one process per scene: `node scripts/check-share-vault.mjs [scene]`.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createServer as createHttpServer } from 'node:http'
import { cpSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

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
  const former = new Map()
  const files = (expected) => {
    if (expected && expected !== vaultIdOf(root)) throw new Error('The vault was switched.')
    return vaults.get(root)
  }
  const host = {
    vaults, state, offline: [],
    open(name) { root = name },
    /** The folder of the vault was renamed or moved on the computer. */
    moveVault(from, to) { vaults.set(to, vaults.get(from)); vaults.delete(from); folders.set(to, folders.get(from)); folders.delete(from); if (root === from) root = to },
    put(name, path, content) { clock += 1000; vaults.get(name).set(path, { bytes: encoder.encode(content), mtimeMs: clock }) },
    text(name, path) { const file = vaults.get(name).get(path); return file ? decoder.decode(file.bytes) : null },
    all(name) { return [...vaults.get(name)].map(([path, file]) => `${path}: ${decoder.decode(file.bytes)}`).sort() },
    secretsProtected: true,
    async vaultId() { former.set(vaultIdOf(root), folders.get(root)); return vaultIdOf(root) },
    async movedFrom(id) { return former.get(id) === folders.get(root) },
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
  const dataDirectory = mkdtempSync(join(tmpdir(), 'fanotes-share-vault-'))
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
  const vite = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false, ws: false, watch: null } })
  const { SyncApi } = await vite.ssrLoadModule('/src/lib/sync/api.ts')
  const { SyncEngine } = await vite.ssrLoadModule('/src/lib/sync/engine.ts')
  const { UserShareManager } = await vite.ssrLoadModule('/src/lib/sync/userShares.ts')
  const running = []

  const launch = (device) => {
    const settings = { vaultSync: false }
    device.engine = new SyncEngine(new SyncApi(ORIGIN))
    device.engine.attach(device.host, {
      platform: 'linux', deviceName: () => device.name, automatic: () => false,
      vaultSync: () => settings.vaultSync, setVaultSync: () => undefined, onApplied: () => undefined,
    })
    device.shares = new UserShareManager(device.engine, new SyncApi(ORIGIN))
    device.shares.attach(device.host, { onApplied: () => undefined })
    running.push(device.shares, device.engine)
  }
  const idle = async (device) => {
    await until(() => device.shares.getState().ready && device.shares.getState().live, `${device.name} is connected`)
    await device.shares.refresh()
    for (const share of device.shares.getState().shares) await device.shares.syncShare(share.id)
  }
  const device = async (name, username, roots = ['/a', '/b'], options = {}) => {
    const self = { name, host: createHost(roots) }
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
    rmSync(dataDirectory, { recursive: true, force: true })
  }
  return { device, close }
}

/** Anna's vault A holds the shared item, vault B something else at the same path. Ben has accepted. */
const setup = async ({ device }, { kind = 'note', permission = 'edit', a = { [NOTE]: A_TEXT }, b = { [NOTE]: B_TEXT }, path = kind === 'note' ? NOTE : 'Mathe' } = {}) => {
  const anna = await device('anna', 'Anna_F')
  const ben = await device('ben', 'Ben_K')
  for (const [file, text] of Object.entries(a)) anna.host.put('/a', file, text)
  for (const [file, text] of Object.entries(b)) anna.host.put('/b', file, text)
  const id = await anna.shares.share({ path, kind, username: 'Ben_K', permission })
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
    const { anna, ben } = await setup(app, { b: { [NOTE]: B_TEXT, 'Vektoren.famd': 'GEHEIM: Striche' } })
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
    const base = mkdtempSync(join(tmpdir(), 'fanotes-vault-folder-'))
    try {
      let root = join(base, 'A')
      const userDataDirectory = join(base, 'data')
      mkdirSync(root)
      mkdirSync(join(base, 'B'))
      const start = () => createSyncHost({ vaultRoot: async () => root, userDataDirectory, safeStorage: { isEncryptionAvailable: () => false } })
      let host = start()
      const first = await host.vaultId()
      root = join(base, 'B')
      await host.vaultId()
      assert.equal(await host.movedFrom(first), false, 'another folder')
      cpSync(join(base, 'A'), join(base, 'Copy'), { recursive: true })
      renameSync(join(base, 'A'), join(base, 'Neu'))
      host = start()
      root = join(base, 'Copy')
      assert.equal(await host.movedFrom(first), false, 'a copy')
      root = join(base, 'Neu')
      assert.equal(await host.movedFrom(first), true, 'the renamed folder')
      const [one, two] = ['1'.repeat(64), '2'.repeat(64)]
      await host.writeState(one, JSON.stringify({ shares: { 'share-1': { cursor: 0 } } }))
      assert.equal(await host.otherStateNames('share-1', two), true)
      assert.equal(await host.otherStateNames('share-1', one), false)
      assert.equal(await host.otherStateNames('share-2', two), false)
    } finally { rmSync(base, { recursive: true, force: true }) }
  },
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
