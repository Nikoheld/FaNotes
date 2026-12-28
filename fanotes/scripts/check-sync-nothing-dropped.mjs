// What the sync must never drop or undo without a word:
//  1. The keys of accounts without a password while the keyring is locked, and a sign-in that cannot be opened now.
//  2. The stored sign-in after a start with a locked keyring: tried again by itself and with a button.
//  3. More than 1,000 waiting files of a linked folder that is offline.
//  4. More than 500 deletes and renames made offline.
//  5. A note the user cut down in the editor. (A short file nobody typed still never replaces the note.)
//  6. The status of notes that wait, the message about two versions, and the devices an automatic key renewal signs out.
//  7. Files the vault holds, and conflict copies whose name is in another language.
// Real sync server (fanotes-site/sync-api.mjs, temp data, 127.0.0.1), real secret store (electron/sync.cjs), made-up notes.
import assert from 'node:assert/strict'
import { createServer as createHttpServer } from 'node:http'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const appRoot = fileURLToPath(new URL('..', import.meta.url))
// Minutes of waiting become milliseconds where a step needs the engine's own timers.
let timeScale = 1
globalThis.window = Object.assign(Object.create(null), {
  setTimeout: (callback, ms = 0, ...args) => setTimeout(callback, Math.ceil(ms * timeScale), ...args),
  clearTimeout: (...args) => clearTimeout(...args),
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  fanotes: { platform: 'test' },
  location: { origin: 'http://127.0.0.1' },
})
const base = mkdtempSync(join(tmpdir(), 'fanotes-sync-dropped-'))
process.env.FANOTES_SYNC_DIR = join(base, 'server')
process.env.FANOTES_SYNC_REGISTER_PER_HOUR = '1000'
const PORT = await new Promise((resolve) => { const probe = createHttpServer(); probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)) }) })
const ORIGIN = `http://127.0.0.1:${PORT}`
process.env.FANOTES_PUBLIC_ORIGIN = ORIGIN
const print = console.log
const quiet = (...args) => { if (!(typeof args[0] === 'string' && args[0].startsWith('{"time"'))) print(...args) }
console.log = quiet
console.warn = quiet
const { handleSyncRequest } = await import('../../fanotes-site/sync-api.mjs')
const httpServer = createHttpServer(async (request, response) => {
  if (await handleSyncRequest(request, response, new URL(request.url, 'http://localhost'))) return
  response.writeHead(404)
  response.end()
})
await new Promise((resolve) => httpServer.listen(PORT, '127.0.0.1', resolve))
const vite = await createServer({ root: appRoot, appType: 'custom', logLevel: 'silent', cacheDir: join(base, 'vite'), optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false } })
const { SyncApi } = await vite.ssrLoadModule('/src/lib/sync/api.ts')
const { SyncEngine, loadPersistedSyncState } = await vite.ssrLoadModule('/src/lib/sync/engine.ts')
const { syncStatusLabel } = await vite.ssrLoadModule('/src/lib/sync/status.ts')
const { translateSyncLogText } = await vite.ssrLoadModule('/src/lib/sync/logText.ts')
const crypto = await vite.ssrLoadModule('/src/lib/sync/crypto.ts')
const { createSyncHost } = createRequire(import.meta.url)('../electron/sync.cjs')

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const PASSWORD = 'korrektes pferd batterie'
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const until = async (test, what) => { for (let i = 0; i < 1000; i += 1) { if (test()) return; await sleep(10) } throw new Error(`timeout: ${what}`) }
// The server allows 1,200 requests a minute. When it asks for a pause, the clock moves on instead of the check waiting.
const realNow = Date.now.bind(Date)
let ahead = 0
Date.now = () => realNow() + ahead
let passed = 0
const failed = []
const only = process.env.ONLY
const check = async (name, run) => {
  if (only && !name.includes(only)) return
  try {
    await run()
    passed += 1
    print(`  ok  ${name}`)
  } catch (error) {
    failed.push(name)
    print(`FAILED: ${name}\n        ${String(error?.message ?? error).split('\n').slice(0, 6).join('\n        ')}`)
  }
}

/** The app's own secret store over a keyring that can be locked. */
let stores = 0
const secretStore = () => {
  stores += 1
  const root = join(base, `computer-${stores}`)
  mkdirSync(join(root, 'vault'), { recursive: true })
  const keyring = { locked: false }
  const seal = (buffer) => Buffer.from(buffer.map((byte) => byte ^ 0x5a))
  const host = createSyncHost({
    vaultRoot: async () => join(root, 'vault'),
    userDataDirectory: join(root, 'data'),
    keyringReady: async () => !keyring.locked,
    safeStorage: {
      isEncryptionAvailable: () => !keyring.locked,
      encryptString: (text) => seal(Buffer.from(text, 'utf8')),
      decryptString: (bytes) => { if (keyring.locked) throw new Error('locked'); return seal(bytes).toString('utf8') },
    },
  })
  const directory = join(root, 'data', 'sync')
  return { host, keyring, directory, bytes: (name) => { try { return readFileSync(join(directory, name), 'utf8') } catch { return null } } }
}

let ids = 0
const makeDevice = (name, { secrets, account } = {}) => {
  ids += 1
  const id = ids
  const files = new Map()
  let clock = 1_700_000_000_000 + id
  const store = { state: new Map(), secrets: new Map(account ? [['account', account]] : []) }
  const device = { name, files, store, requests: [], messages: [], notices: [], saved: [], records: [], offline: [], intercept: null }
  const host = {
    ...(secrets ? { secretsProtected: true } : {}),
    async vaultId() { return `vault-${id}` },
    // A linked folder that is offline is not listed, like in the app.
    async scan() { return [...files.entries()].filter(([path]) => !device.offline.some((folder) => path.startsWith(`${folder}/`))).map(([path, file]) => ({ path, size: file.bytes.byteLength, mtimeMs: file.mtimeMs })) },
    async unavailable() { return device.offline },
    async read(path) { const file = files.get(path); if (!file) throw new Error('ENOENT'); return file.bytes },
    async write(path, bytes, mtimeMs) { clock += 1000; files.set(path, { bytes: new Uint8Array(bytes), mtimeMs: mtimeMs || clock }); return { path, size: bytes.byteLength, mtimeMs: files.get(path).mtimeMs } },
    async remove(path) { files.delete(path) },
    async readState(vault) { return store.state.get(vault) ?? null },
    async writeState(vault, json) {
      // The small record of an upload on its way (`rememberSent`) is no state: counted on its own, with its removal.
      if (json?.includes('"kind":"sent"') || store.state.get(vault)?.includes('"kind":"sent"')) device.records.push(json)
      else if (json && !json.includes('"kind":"merge-base"')) device.saved.push(json)
      if (json === null) store.state.delete(vault); else { store.state.set(vault, json) }
    },
    async readSecrets(slot = 'account') { return secrets ? secrets.host.readSecrets(slot === 'account' ? undefined : slot) : store.secrets.get(slot) ?? null },
    async writeSecrets(json, slot = 'account') { if (secrets) return secrets.host.writeSecrets(json, slot === 'account' ? undefined : slot); if (json === null) store.secrets.delete(slot); else store.secrets.set(slot, json); return undefined },
  }
  const fetchImpl = async (input, init = {}) => {
    const route = String(input).replace(/^.*\/api\/v1\/sync/u, '')
    device.requests.push({ method: init.method ?? 'GET', route, body: typeof init.body === 'string' ? init.body : null })
    if (device.down) throw new TypeError('offline')
    return await device.intercept?.(route, input, init) ?? globalThis.fetch(input, init)
  }
  device.launch = () => {
    device.engine?.dispose()
    device.engine = new SyncEngine(new SyncApi(ORIGIN, fetchImpl))
    device.engine.attach(host, { platform: 'linux', deviceName: () => name, automatic: () => device.automatic === true, mergeBases: true, vaultSync: () => true, isPathBusy: () => false, excludedPrefixes: () => [], onApplied: () => undefined, onConflict: () => undefined, onSignedOut: () => undefined, onNewConflicts: (groups) => device.messages.push(groups.map((group) => group.title)), onNotice: (text) => device.notices.push(text) })
    return device.engine.start()
  }
  device.put = (path, text) => { clock += 1000; files.set(path, { bytes: encoder.encode(text), mtimeMs: clock }) }
  device.text = (path) => (files.has(path) ? decoder.decode(files.get(path).bytes) : null)
  device.run = async () => { await device.engine.syncNow('manual'); await device.engine.flushMergeBases(); return device.engine.getState() }
  device.sync = async () => {
    let state = await device.run()
    for (let pause = 0; pause < 6 && state.status === 'paused'; pause += 1) { ahead += 61_000; state = await device.run() }
    assert.equal(state.status, 'idle', `${name}: ${state.error}`)
    return state
  }
  device.copies = () => [...files.keys()].filter((path) => path.includes('(Konflikt'))
  device.puts = () => device.requests.filter((request) => request.method === 'PUT').length
  return device
}
let accounts = 0
const pair = async () => {
  accounts += 1
  const one = makeDevice('Laptop')
  await one.launch()
  await one.engine.register(`dropped${accounts}@example.com`, PASSWORD)
  const two = makeDevice('Tower', { account: one.store.secrets.get('account') })
  await two.launch()
  return [one, two]
}
const longNote = (title) => `# ${title}\n\n${Array.from({ length: 160 }, (_, line) => `Zeile ${line} über ein Thema, das erklärt wird.`).join('\n\n')}\n`

try {
  // ── 1. Keys ──────────────────────────────────────────────────────────────────────────────────────────────────
  await check('keys: a locked keyring stops a new account without a password, and the old key stays', async () => {
    const secrets = secretStore()
    const first = makeDevice('Laptop', { secrets })
    await first.launch()
    await first.engine.createAccount({ username: 'anna.eins' })
    const accountId = first.engine.getSession().accountId
    const before = secrets.bytes('device-keys.secret')
    assert.match(before, /^safe1:/u)
    secrets.keyring.locked = true
    const second = makeDevice('Laptop', { secrets })
    await second.launch()
    await assert.rejects(second.engine.createAccount({ username: 'anna.zwei' }), /Schlüsselbund|Schlüssel/u)
    // The name of the first account is taken: this refusal used to empty the file.
    await assert.rejects(second.engine.createAccount({ username: 'anna.eins' }))
    assert.equal(secrets.bytes('device-keys.secret'), before, 'the file with the old key is untouched')
    assert.ok(!second.requests.some((request) => request.route === '/register'), 'no account was made whose key could not be kept')
    secrets.keyring.locked = false
    assert.deepEqual((await second.engine.deviceKeyAccounts()).map((entry) => entry.accountId), [accountId])
    await second.engine.loginWithDeviceKey(accountId)
    assert.equal(second.engine.getSession().accountId, accountId, 'the old account still opens')
    first.engine.dispose()
    second.engine.dispose()
  })
  await check('keys: the secret store itself neither replaces nor removes keys it cannot open', async () => {
    const secrets = secretStore()
    await secrets.host.writeSecrets('{"v":1}', 'device-keys')
    const before = secrets.bytes('device-keys.secret')
    secrets.keyring.locked = true
    await assert.rejects(secrets.host.writeSecrets('{"v":1,"keys":{}}', 'device-keys'))
    await assert.rejects(secrets.host.writeSecrets(null, 'device-keys'))
    assert.equal(secrets.bytes('device-keys.secret'), before)
    // A form this version does not know is there as well, not missing.
    secrets.keyring.locked = false
    writeFileSync(join(secrets.directory, 'device-keys.secret'), 'safe9:unknown')
    await assert.rejects(secrets.host.readSecrets('device-keys'))
    await assert.rejects(secrets.host.writeSecrets('{"v":1}', 'device-keys'))
    assert.equal(secrets.bytes('device-keys.secret'), 'safe9:unknown')
  })
  await check('keys: signing in while the keyring is locked keeps a copy of the sign-in it replaces', async () => {
    const secrets = secretStore()
    await secrets.host.writeSecrets('{"old":true}')
    const before = secrets.bytes('account.secret')
    secrets.keyring.locked = true
    await secrets.host.writeSecrets('{"new":true}')
    assert.equal(await secrets.host.readSecrets(), '{"new":true}', 'the new sign-in is stored')
    const copies = readdirSync(secrets.directory).filter((name) => name.startsWith('account.secret.unreadable-'))
    assert.equal(copies.length, 1)
    assert.equal(secrets.bytes(copies[0]), before)
    await secrets.host.writeSecrets('{"newer":true}')
    assert.equal(readdirSync(secrets.directory).filter((name) => name.includes('unreadable')).length, 1, 'a sign-in that opens is replaced without a copy')
    await secrets.host.writeSecrets(null)
    assert.equal(secrets.bytes('account.secret'), null, 'signing out removes the sign-in')
  })
  await check('keys: an account can be deleted, and leaves this device, while its key cannot be read', async () => {
    const secrets = secretStore()
    const device = makeDevice('Laptop', { secrets })
    await device.launch()
    await device.engine.createAccount({ username: 'bert.eins', password: PASSWORD })
    secrets.keyring.locked = true
    await device.engine.deleteAccount(PASSWORD)
    assert.equal(device.engine.getState().status, 'signed-out')
    device.engine.dispose()
  })

  // ── 2. A locked keyring at the start ─────────────────────────────────────────────────────────────────────────
  for (const way of ['by itself', 'with the button']) {
    await check(`start: the sign-in comes back ${way} once the keyring is open`, async () => {
      const secrets = secretStore()
      const device = makeDevice('Laptop', { secrets })
      await device.launch()
      await device.engine.createAccount({ username: way === 'by itself' ? 'cora.eins' : 'cora.zwei', password: PASSWORD })
      secrets.keyring.locked = true
      timeScale = way === 'by itself' ? 1 / 200 : 1
      await device.launch()
      assert.equal(device.engine.getState().status, 'error')
      assert.match(device.engine.getState().error, /Schlüsselbund/u)
      // Two tries more while it is still locked.
      if (way === 'by itself') await sleep(150)
      assert.equal(device.engine.getSession(), null)
      secrets.keyring.locked = false
      if (way === 'by itself') await until(() => device.engine.getSession(), 'the engine tries again')
      else await device.engine.restoreSession()
      timeScale = 1
      assert.equal(device.engine.getState().error, null)
      assert.equal(device.engine.getState().account?.username, way === 'by itself' ? 'cora.eins' : 'cora.zwei')
      device.engine.dispose()
    })
  }
  await check('start: signing in by hand while the keyring is locked is not undone by a later try', async () => {
    const secrets = secretStore()
    const device = makeDevice('Laptop', { secrets })
    await device.launch()
    await device.engine.createAccount({ username: 'dora.eins', password: PASSWORD })
    await device.engine.logout()
    await device.engine.createAccount({ username: 'dora.zwei', password: PASSWORD })
    secrets.keyring.locked = true
    timeScale = 1 / 200
    await device.launch()
    await device.engine.login('dora.eins', PASSWORD)
    secrets.keyring.locked = false
    await sleep(500)
    timeScale = 1
    assert.equal(device.engine.getState().account?.username, 'dora.eins')
    device.engine.dispose()
  })

  // ── 3. An offline linked folder ──────────────────────────────────────────────────────────────────────────────
  await check('waiting: all 1,030 files of an offline linked folder arrive once it is back', async () => {
    const [one, two] = await pair()
    await two.sync()
    two.offline = ['NAS']
    for (let i = 0; i < 1030; i += 1) one.put(`NAS/Notiz ${i}.md`, `# Notiz ${i}\n`)
    await one.sync()
    await two.sync()
    await two.sync()
    assert.equal(two.files.size, 0, 'nothing is written into a folder that is offline')
    // Also over a restart: what was dropped is remembered on the disk.
    await two.launch()
    two.offline = []
    await two.sync()
    assert.equal(two.files.size, 1030, `${two.files.size} of 1030 arrived`)
    const listings = two.requests.length
    await two.sync()
    assert.ok(two.requests.slice(listings).filter((request) => request.route.startsWith('/changes?since=0')).length === 0, 'the list is not read from the start again')
    assert.equal(two.puts(), 0, 'nothing goes back up')
  })
  await check('waiting: files an older version had dropped arrive after the update', async () => {
    const [one, two] = await pair()
    for (let i = 0; i < 3; i += 1) one.put(`Notiz ${i}.md`, `# Notiz ${i}\n`)
    await one.sync()
    await two.sync()
    // The state as beta.5 leaves it: past the entry, and on no list.
    const [vault, json] = [...two.store.state.entries()].find(([, value]) => JSON.parse(value).files)
    const state = JSON.parse(json)
    delete state.files['Notiz 1.md']
    delete state.skipsCounted
    two.files.delete('Notiz 1.md')
    two.engine.dispose()
    two.store.state.set(vault, JSON.stringify(state))
    await two.launch()
    await two.sync()
    assert.equal(two.text('Notiz 1.md'), '# Notiz 1\n')
    assert.equal(two.puts(), 0)
  })

  // ── 4. Deletes and renames made offline ──────────────────────────────────────────────────────────────────────
  await check('deletes: more than 500 deletes made offline all count after a restart, one note edited elsewhere stays', async () => {
    const [one, two] = await pair()
    for (let i = 0; i < 12; i += 1) one.put(`Alt/Notiz ${i}.md`, `# Notiz ${i}\n`)
    one.put('Bleibt.md', '# Bleibt\n')
    await one.sync()
    await two.sync()
    assert.equal(two.files.size, 13)
    one.down = true
    await one.run()
    // The first deletes are the ones that used to fall off the list; 510 more follow (notes never uploaded).
    for (let i = 0; i < 12; i += 1) { one.files.delete(`Alt/Notiz ${i}.md`); one.engine.markDeleted(`Alt/Notiz ${i}.md`) }
    for (let i = 0; i < 510; i += 1) one.engine.markDeleted(`Entwurf/Notiz ${i}.md`)
    two.put('Alt/Notiz 3.md', '# Notiz 3\n\nAuf dem anderen Gerät geändert.\n')
    await two.sync()
    await sleep(50)
    one.down = false
    await one.launch()
    await one.sync()
    await two.sync()
    await one.sync()
    const left = (device) => [...device.files.keys()].filter((path) => path.startsWith('Alt/')).sort()
    assert.deepEqual(left(one), ['Alt/Notiz 3.md'], `${left(one).length} notes are back on the device that deleted them`)
    assert.deepEqual(left(two), ['Alt/Notiz 3.md'])
    assert.match(two.text('Alt/Notiz 3.md'), /anderen Gerät geändert/u)
    assert.equal(one.text('Bleibt.md'), '# Bleibt\n')
  })
  await check('deletes and renames: no mark is cut off a stored state, however many there are', () => {
    const many = Array.from({ length: 1700 }, (_, index) => `Ordner/Notiz ${index}.md`)
    const loaded = loadPersistedSyncState(JSON.stringify({ version: 1, accountId: 'a', cursor: 9, files: {}, conflicts: [], skipped: [], pendingDeletes: many, pendingRenames: many.map((path) => ({ from: path, to: `Neu/${path}` })) }), 'a')
    assert.equal(loaded.pendingDeletes.length, 1700)
    assert.equal(loaded.pendingRenames.length, 1700)
  })
  await check('restart: the preview mark of an archive stays, so an unchanged note is not sent again', () => {
    const file = { id: 'b'.repeat(64), revision: 4, sha256: 'c'.repeat(64), size: 9000, mtimeMs: 5, contentSha256: 'd'.repeat(64), previewCrc: 0 }
    const loaded = loadPersistedSyncState(JSON.stringify({ version: 1, accountId: 'a', cursor: 9, files: { 'Notiz.fanote': file, 'Zwei.fanote': { ...file, previewCrc: 123456 } }, conflicts: [], skipped: [], pendingDeletes: [] }), 'a')
    assert.equal(loaded.files['Notiz.fanote'].previewCrc, 0)
    assert.equal(loaded.files['Zwei.fanote'].previewCrc, 123456)
  })

  // ── 5. A real cut ────────────────────────────────────────────────────────────────────────────────────────────
  for (const restart of [false, true]) {
    await check(`cut: a note cut down in the editor goes up as it is${restart ? ', also when it was cut offline and the app restarted' : ''}`, async () => {
      const [one, two] = await pair()
      one.put('Lang.md', longNote('Lang'))
      await one.sync()
      await two.sync()
      if (restart) { one.down = true; await one.run() }
      const short = '# Lang\n\nNur noch das Fazit.\n'
      one.put('Lang.md', short)
      one.engine.markEdited('Lang.md')
      if (restart) { await one.run(); one.down = false; await one.launch() }
      await one.sync()
      await two.sync()
      await one.sync()
      assert.deepEqual([one.text('Lang.md'), two.text('Lang.md')], [short, short])
      assert.deepEqual([...one.copies(), ...two.copies()], [], 'no conflict copy')
      // The mark ends with the upload: a short file nobody typed is stopped as before.
      one.put('Lang.md', longNote('Lang wieder'))
      await one.sync()
      one.put('Lang.md', '# La')
      await one.sync()
      assert.equal(one.text('Lang.md'), longNote('Lang wieder'))
      assert.equal(one.copies().length, 1)
    })
  }
  await check('cut: a short file nobody typed never replaces the note, and the log says "shorter", not "empty"', async () => {
    const [one, two] = await pair()
    one.put('Lang.md', longNote('Lang'))
    await one.sync()
    await two.sync()
    one.put('Lang.md', '# Lang\n\nAbgebrochen gel')
    await one.sync()
    await two.sync()
    assert.equal(one.text('Lang.md'), longNote('Lang'))
    assert.equal(two.text('Lang.md'), longNote('Lang'))
    assert.equal(one.copies().length, 1)
    const log = one.engine.getState().log.map((entry) => entry.text).filter((text) => text.includes('Lang.md'))
    assert.ok(log.length >= 2 && log.every((text) => !/leer/iu.test(text)), log.join('\n'))
    assert.ok(log.some((text) => /viel kürzer/u.test(text)) && log.some((text) => /Stark gekürzte/u.test(text)))
    for (const text of log) assert.ok(translateSyncLogText(text))
  })
  await check('cut: the mark of an edited note costs no extra write of the sync state while someone types', async () => {
    const [one] = await pair()
    one.put('Lang.md', longNote('Lang'))
    one.automatic = true
    await one.sync()
    await one.sync()
    await one.engine.sentChain
    one.records.length = 0
    for (let save = 1; save <= 4; save += 1) {
      one.saved.length = 0
      one.put('Lang.md', `${longNote('Lang')}Satz ${save}\n`)
      one.engine.markEdited('Lang.md')
      // This cycle also lists the upload of the one before.
      await one.sync()
      assert.equal(one.saved.length, 1, `save ${save}: ${one.saved.length} writes`)
      assert.equal(JSON.parse(one.saved[0]).trimmed, undefined, 'the mark ended with the upload')
      // Beside it one small record per upload, written before it and removed after the state knows the answer.
      await one.engine.sentChain
      const [record, removed, ...more] = one.records.splice(0)
      assert.ok(record && removed === null && !more.length, `save ${save}: one record and its removal, not ${2 + more.length} writes`)
      assert.equal(JSON.parse(record).uploads.length, 1)
      assert.ok(record.length < 1024, `the record has ${record.length} bytes`)
      if (process.env.VERBOSE) console.log(`      save ${save}: state ${one.saved[0].length} bytes, record ${record.length} bytes`)
    }
    // The upload can be faster than the mark: the next cycle finds the note as the server has it, and the mark ends.
    one.engine.markEdited('Lang.md')
    one.saved.length = 0
    await one.sync()
    assert.equal(one.saved.length, 0, `${one.saved.length} writes`)
    assert.equal(one.records.length, 0, 'nothing was sent, so no record')
    one.put('Lang.md', '# La')
    await one.sync()
    assert.equal(one.copies().length, 1, 'a short file nobody typed is stopped again')
  })
  await check('cut: offline the mark is written once, not with every save, and it leaves the disk with the upload', async () => {
    const [one] = await pair()
    one.automatic = true
    one.put('Lang.md', longNote('Lang'))
    one.put('Zwei.md', longNote('Zwei'))
    await one.sync()
    const marks = () => JSON.parse(one.saved.at(-1)).trimmed
    // Marked while everything seemed fine; the cycle then finds no network.
    one.saved.length = 0
    one.down = true
    for (let save = 1; save <= 5; save += 1) {
      one.put('Lang.md', `# Lang\n\nFazit ${save}\n`)
      one.engine.markEdited('Lang.md')
      await one.run()
    }
    assert.equal(one.saved.length, 1, `${one.saved.length} writes`)
    assert.deepEqual(marks(), ['Lang.md'])
    one.put('Zwei.md', '# Zwei\n\nFazit\n')
    one.engine.markEdited('Zwei.md')
    await until(() => one.saved.length === 2, 'the second note is written')
    assert.deepEqual(marks(), ['Lang.md', 'Zwei.md'])
    one.engine.markEdited('Zwei.md')
    await one.run()
    assert.equal(one.saved.length, 2)
    one.down = false
    await one.sync()
    assert.equal(marks(), undefined, 'no mark is left on the disk')
  })
  await check('cut: with sync by hand the mark is on the disk before the next sync', async () => {
    const [one, two] = await pair()
    one.put('Lang.md', longNote('Lang'))
    await one.sync()
    await two.sync()
    one.put('Lang.md', '# Lang\n\nNur noch das Fazit.\n')
    one.engine.markEdited('Lang.md')
    await until(() => JSON.parse(one.saved.at(-1)).trimmed?.includes('Lang.md'), 'the mark')
    await one.launch()
    await one.sync()
    await two.sync()
    assert.equal(two.text('Lang.md'), '# Lang\n\nNur noch das Fazit.\n')
    assert.deepEqual([...one.copies(), ...two.copies()], [])
  })
  await check('cut: an emptied file with the mark of an edit still needs the clear', async () => {
    const [one] = await pair()
    one.put('Lang.md', longNote('Lang'))
    await one.sync()
    one.put('Lang.md', '')
    one.engine.markEdited('Lang.md')
    await one.sync()
    assert.equal(one.text('Lang.md'), longNote('Lang'))
  })

  // ── 6. What the user is told ─────────────────────────────────────────────────────────────────────────────────
  await check('status: notes that wait are never called in sync', () => {
    const state = { status: 'idle', heldRemote: 0, failed: [], account: {}, vaultSync: true }
    assert.equal(syncStatusLabel(state), 'Synchron')
    assert.equal(syncStatusLabel({ ...state, formatHeld: 62 }), '62 Notizen im neuen Format warten')
    assert.equal(syncStatusLabel({ ...state, heldRemote: 1 }), '1 Änderung von einem anderen Gerät wartet')
    assert.equal(syncStatusLabel({ ...state, heldRemote: 2, formatHeld: 1 }), '2 Änderungen von anderen Geräten warten · 1 Notiz im neuen Format wartet')
  })
  await check('two versions: both devices say so once, and an old copy is not announced at the start', async () => {
    const [one, two] = await pair()
    one.put('Plan.md', '# Plan\n\nA\n')
    await one.sync()
    await two.sync()
    one.put('Plan.md', '# Plan\n\nB auf dem Laptop\n')
    two.put('Plan.md', '# Plan\n\nC auf dem Tower\n')
    // Without the common version the two edits cannot be merged.
    for (const device of [one, two]) for (const [vault, json] of [...device.store.state]) if (json.includes('"kind":"merge-base"')) device.store.state.delete(vault)
    await one.sync()
    await two.sync()
    for (let round = 0; round < 2; round += 1) { await one.sync(); await two.sync() }
    assert.equal(one.copies().length, 1)
    assert.equal(two.copies().length, 1)
    assert.deepEqual(two.messages, [['Plan']], 'the device that made the copy')
    assert.deepEqual(one.messages, [['Plan']], 'the device that received it')
    await one.launch()
    one.messages.length = 0
    await one.sync()
    await one.sync()
    assert.deepEqual(one.messages, [])
  })
  for (const server of ['old', 'new']) {
    await check(`key renewal: with ${server === 'old' ? 'an old server the other devices are signed out, and the app says so' : 'a new server nobody is signed out, and nothing is said'}`, async () => {
      const kdf = { ...crypto.newKdf(), iterations: 300_000 }
      const derived = await crypto.deriveFromPassword(PASSWORD, kdf)
      const email = `renewal-${server}@example.com`
      await new SyncApi(ORIGIN).register({ email, authKey: derived.authKey, kdf, vaultKeyWrap: await crypto.wrapVaultSecret(crypto.newVaultSecret(), derived.wrappingKey), device: { name: 'Tablet', platform: 'android' } })
      const device = makeDevice('Laptop')
      device.intercept = (route, input, init) => {
        if (route !== '/password') return null
        const body = JSON.parse(init.body)
        if (body.keepSessions !== true) return null
        // The new server keeps the sessions (its own test proves it); here only the answer counts.
        if (server === 'new') return new Response(null, { status: 204 })
        delete body.keepSessions
        return globalThis.fetch(input, { ...init, body: JSON.stringify(body) })
      }
      await device.launch()
      await device.engine.login(email, PASSWORD)
      await device.engine.kdfUpgradeSettled()
      const sent = device.requests.filter((request) => request.route === '/password')
      assert.equal(sent.length, 1)
      assert.equal(JSON.parse(sent[0].body).keepSessions, true)
      assert.equal(device.notices.length, server === 'old' ? 1 : 0)
      if (server === 'old') {
        assert.match(device.notices[0], /anderen Geräte/u)
        // A real password change signs the other devices out and never carries the field.
        await device.engine.changePassword(PASSWORD, `${PASSWORD} neu`)
        const change = device.requests.filter((request) => request.route === '/password').at(-1)
        assert.ok(!('keepSessions' in JSON.parse(change.body)))
        assert.equal(device.notices.length, 1)
      }
      device.engine.dispose()
    })
  }

  // ── 7. The list of files, and the names of copies ────────────────────────────────────────────────────────────
  await check('scan: the vault is listed beside the main process, complete, and an unreadable folder is an error', async () => {
    const secrets = secretStore()
    const vault = join(secrets.directory, '..', '..', 'vault')
    for (const folder of ['Mathe/Woche 1', '.fanotes/assets', '.fanotes/history', '.git']) mkdirSync(join(vault, folder), { recursive: true })
    for (const file of ['Start.md', 'Mathe/Eins.fanote', 'Mathe/Woche 1/Zwei.md', 'Mathe/halb.tmp', '.fanotes/assets/a.json', '.fanotes/history/b.json', '.git/config', '.versteckt']) writeFileSync(join(vault, file), file)
    const wanted = ['.fanotes/assets/a.json', 'Mathe/Eins.fanote', 'Mathe/Woche 1/Zwei.md', 'Start.md']
    const listed = await secrets.host.scan()
    assert.deepEqual(listed.map((entry) => entry.path).sort(), wanted)
    assert.ok(listed.every((entry) => entry.size > 0 && entry.mtimeMs > 0 && entry.ctimeMs > 0))
    for (let folder = 0; folder < 60; folder += 1) {
      mkdirSync(join(vault, `Fach ${folder}`))
      for (let note = 0; note < 60; note += 1) writeFileSync(join(vault, `Fach ${folder}`, `Notiz ${note}.md`), 'x')
    }
    await secrets.host.scan()
    const before = performance.eventLoopUtilization()
    const start = performance.now()
    assert.equal((await secrets.host.scan()).length, 3604)
    const busy = performance.eventLoopUtilization(before).active
    // Listing 3,600 files here keeps this thread busy for about 90 ms; waiting for the answer takes about 5.
    assert.ok(busy < 45, `the main thread was busy for ${Math.round(busy)} of ${Math.round(performance.now() - start)} ms`)
    rmSync(vault, { recursive: true })
    await assert.rejects(secrets.host.scan(), { code: 'EINCOMPLETE' })
    // Without the worker the list is made here.
    mkdirSync(vault)
    writeFileSync(join(vault, 'Start.md'), 'x')
    const waiting = secrets.host.scan()
    await sleep(0)
    await createRequire(import.meta.url)('../electron/sync-scan.cjs').stopScanWorker()
    assert.equal((await waiting).length, 1)
    assert.equal((await secrets.host.scan()).length, 1)
  })
  await check('names: a copy is known by the word of every interface language, and is written as before', async () => {
    const { parseConflictCopyPath, keptVersionPath, groupConflicts } = await vite.ssrLoadModule('/src/lib/sync/conflicts.ts')
    const { metaSyncPolicy } = await vite.ssrLoadModule('/src/lib/sync/metaMerge.ts')
    const { conflictCopyPath } = await vite.ssrLoadModule('/src/lib/sync/engine.ts')
    assert.equal(conflictCopyPath('Fach/Plan.fanote', 'Laptop', new Date(2026, 11, 25, 9, 5)), 'Fach/Plan (Konflikt Laptop 2026-12-25 09-05).fanote', 'installed versions look for this word')
    const { CONFLICT_COPY } = createRequire(import.meta.url)('../electron/share-source.cjs')
    for (const own of ['War (Conflict in Asia)', 'Plan (Conflit)', 'Plan (Conflitto 2026)', 'Konflikt']) {
      assert.equal(CONFLICT_COPY.test(`${own}.fanote`), false, `${own}: a note of the user`)
      assert.equal(parseConflictCopyPath(`${own}.fanote`), null)
    }
    assert.ok(CONFLICT_COPY.test('Plan (Konflikt importiert).fanote'), 'as before')
    for (const word of ['Konflikt', 'Conflict', 'Conflit', 'Conflitto']) {
      assert.ok(CONFLICT_COPY.test(`Plan (${word} Laptop 2026-12-25 09-05).fanote`))
      const copy = `Fach/Plan (${word} Laptop 2026-12-25 09-05).fanote`
      assert.equal(parseConflictCopyPath(copy)?.originalPath, 'Fach/Plan.fanote', word)
      assert.equal(parseConflictCopyPath(copy).device, 'Laptop')
      assert.equal(keptVersionPath(copy), 'Fach/Plan (Fassung Laptop 2026-12-25 09-05).fanote')
      assert.equal(groupConflicts(new Set([copy, 'Fach/Plan.fanote'])).length, 1)
      assert.equal(metaSyncPolicy(`.fanotes/assets/a (${word} Laptop 2026-12-25 09-05).json`), null)
    }
    assert.equal(parseConflictCopyPath('Fach/Konflikte (Conflict 1914).md'), null)
  })
} finally {
  await vite.close()
  httpServer.closeAllConnections?.()
  httpServer.close()
  rmSync(base, { recursive: true, force: true })
}
print(`${passed} checks passed${failed.length ? `, ${failed.length} failed:\n - ${failed.join('\n - ')}` : ''}`)
process.exit(failed.length ? 1 : 0)
