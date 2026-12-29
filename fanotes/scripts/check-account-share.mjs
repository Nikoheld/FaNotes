// Accounts without e-mail or password, device-key sign-in, cloud sync off by default,
// and end-to-end encrypted shares to a username that appear instantly through the push
// channel. The real server module runs on a local port; two fake devices drive it.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer as createHttpServer } from 'node:http'
import { createRequire } from 'node:module'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const appRoot = fileURLToPath(new URL('..', import.meta.url))
const { core, generatorFor, placeholderPreviewPdf, PLACEHOLDER_PREVIEW_SOURCE } = createRequire(import.meta.url)('../electron/fanote-store.cjs')
/** Real archives by their text: one that is cut off or damaged is never sent. */
const made = new Map()
for (const text of ['MEIN FANOTE', 'FREUND FANOTE', 'Archiv Text', 'Konf', 'Kraft', 'Kraft, Ben', 'Kraft, Ben, Anna', 'Kraft, Ben, getippt', 'Mathe', 'Offline des Freundes', 'Zweite Kopie']) {
  const { bytes } = await core.writeFanote({
    kind: 'markdown', title: 'Physik', created: '2026-03-02T08:00:00.000Z', modified: '2026-03-02T08:00:00.000Z', generator: generatorFor('test'),
    entries: new Map([['note.md', new TextEncoder().encode(text)], ['preview.pdf', placeholderPreviewPdf()]]), preview: { source: PLACEHOLDER_PREVIEW_SOURCE },
  })
  made.set(text, bytes)
}
const archive = (text) => made.get(text)
/** Real handwriting, one stroke for each name: a `.famd` without any is damaged and never sent. */
const { emptyFamdPayload, serializeFamd } = createRequire(import.meta.url)('../electron/famd.cjs')
const drawing = (...strokes) => serializeFamd('', {
  ...emptyFamdPayload('2026-12-01T10:00:00.000Z'),
  ink: { schemaVersion: 1, sourceWidth: 1154, sourceHeight: 1273, strokes: strokes.map((name) => ({ id: name, baseWidth: 2, color: '#111111', points: Array.from({ length: 6 }, (_, at) => ({ x: 0.1 + at / 20, y: ([...name].reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) % 89, 7) + at) / 100, pressure: 0.5 })) })) },
}, 'v1')
const read = (relative) => readFileSync(join(appRoot, relative), 'utf8')

globalThis.window = Object.assign(Object.create(null), {
  setTimeout: (...args) => setTimeout(...args),
  clearTimeout: (...args) => clearTimeout(...args),
  setInterval: (...args) => setInterval(...args),
  clearInterval: (...args) => clearInterval(...args),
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

// The server logs one JSON line per request; keep the check output readable.
const log = console.log
console.log = (...args) => { if (typeof args[0] === 'string' && args[0].startsWith('{"time"')) return; log(...args) }

const dataDirectory = mkdtempSync(join(tmpdir(), 'fanotes-account-share-'))
process.env.FANOTES_SYNC_DIR = dataDirectory
process.env.FANOTES_MCP_DIR = join(dataDirectory, 'mcp')
process.env.FANOTES_SYNC_REGISTER_PER_HOUR = '1000'
// The scenes of a join run next to this one, so the server takes its port from the system and keeps it: a port that was only
// looked up and let go again could be taken by another scene while the server's code was still loading.
let handleSyncRequest = null
const httpServer = createHttpServer(async (request, response) => {
  const url = new URL(request.url, 'http://localhost')
  if (await handleSyncRequest(request, response, url)) return
  response.writeHead(404)
  response.end()
})
await new Promise((resolve, reject) => { httpServer.once('error', reject); httpServer.listen(0, '127.0.0.1', resolve) })
const ORIGIN = `http://127.0.0.1:${httpServer.address().port}`
// Read by the server's code when it loads.
process.env.FANOTES_PUBLIC_ORIGIN = ORIGIN
;({ handleSyncRequest } = await import('../../fanotes-site/sync-api.mjs'))

const vite = await createServer({ root: appRoot, cacheDir: join(dataDirectory, 'vite'), appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false, ws: false } })
const crypto = await vite.ssrLoadModule('/src/lib/sync/crypto.ts')
const { SyncApi, SyncApiError } = await vite.ssrLoadModule('/src/lib/sync/api.ts')
const { SyncEngine, isSyncablePath } = await vite.ssrLoadModule('/src/lib/sync/engine.ts')
const { UserShareManager } = await vite.ssrLoadModule('/src/lib/sync/userShares.ts')
const { logicalPathOfArchive } = await vite.ssrLoadModule('/src/lib/sync/archivePaths.ts')

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const until = async (check, what, ms = 12000) => {
  const end = Date.now() + ms
  for (;;) {
    const value = await check()
    if (value) return value
    if (Date.now() > end) throw new Error(`timed out: ${what}`)
    await sleep(25)
  }
}

/** In-memory vault, state and keychain (with the separate device-key slot) standing in for Electron main. */
const createFakeHost = (id, { protectedSecrets = true } = {}) => {
  const files = new Map()
  let clock = 1_700_000_000_000
  const store = { state: new Map(), secrets: new Map() }
  const self = {
    files,
    store,
    /** Folders that are linked but not reachable right now (an unplugged drive). */
    offlineFolders: [],
    async unavailable() { return [...self.offlineFolders] },
    put(path, content) {
      clock += 1000
      files.set(path, { bytes: typeof content === 'string' ? encoder.encode(content) : content, mtimeMs: clock })
    },
    text(path) { return files.has(path) ? decoder.decode(files.get(path).bytes) : null },
    secretsProtected: protectedSecrets,
    async vaultId() { return `vault-${id}` },
    async scan() { return [...files.entries()].map(([path, file]) => ({ path, size: file.bytes.byteLength, mtimeMs: file.mtimeMs })) },
    async read(path) { if (!files.has(path)) throw new Error(`missing ${path}`); return files.get(path).bytes },
    /** Test switches: names a system refuses (trailing dot or space), and writes that fail a given number of times (a full disk). */
    refuseOddNames: false,
    /** A path that cannot be written while set (a file open in another program, read-only). */
    lockedPath: '',
    lockedTries: 0,
    failWrites: 0,
    async write(path, bytes, mtimeMs) {
      if (self.lockedPath && path === self.lockedPath) { self.lockedTries += 1; throw new Error(`EBUSY: ${path} is locked`) }
      if (self.refuseOddNames && /[. ]$/u.test(path)) throw new Error(`EINVAL: invalid name ${path}`)
      if (self.failWrites > 0) { self.failWrites -= 1; throw new Error('ENOSPC: no space left on device') }
      files.set(path, { bytes: new Uint8Array(bytes), mtimeMs: mtimeMs || (clock += 1000) })
      return { path, size: bytes.byteLength, mtimeMs: files.get(path).mtimeMs }
    },
    async remove(path) { files.delete(path) },
    async readState(vaultId) { return store.state.get(vaultId) ?? null },
    async writeState(vaultId, json) { if (json === null) store.state.delete(vaultId); else store.state.set(vaultId, json) },
    async readSecrets(slot = 'account') { return store.secrets.get(slot) ?? null },
    async writeSecrets(json, slot = 'account') { if (json === null) store.secrets.delete(slot); else store.secrets.set(slot, json) },
  }
  return self
}

// The scenes of a slow join run in a process each (`--scene D`): their gates and slow requests must not reach another scene.
const JOIN_SCENES = ['A', 'C', 'D', 'E', 'after', 'after-delete', 'after-late', 'after-old', 'ink', 'leave', 'slow', 'together', 'wait']
const scene = process.argv.includes('--scene') ? process.argv[process.argv.indexOf('--scene') + 1] : null
const runScene = (name) => new Promise((resolve) => {
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '--scene', name], { stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { output += chunk })
  child.on('close', (code) => resolve({ name, code, output }))
})

/**
 * Anna opens a note she had live before; nobody is in the session. Ben's changed file reaches the server without a session.
 * A: the room request is slow. C: he saved while Anna was offline. D: the live fetch is slow. E: as D, and Anna saves meanwhile.
 * leave: he leaves the session while his last save and Anna's newer file are still on their way.
 * after, after-delete, after-late: Anna left and changes her file outside the session while he goes on in it, or he after her.
 * after-old: she has his line in the session, leaves, and then her file is written from the text before it.
 * wait: his last file stays away from what Anna's file has, so the sync waits: it must not ask the server again and again.
 * ink: his ink file. slow: he does nothing. together: he is in the session too.
 */
const joinScene = async (name, anna, ben) => {
  const apath = 'Neu/Eins.md'
  const bpath = 'Mit mir geteilt/Anna_F/Eins/Eins.md'
  anna.host.put(apath, 'eins')
  if (name === 'ink') anna.host.put('Neu/Eins.famd', drawing('alt'))
  const id = await anna.shares.share({ path: apath, kind: 'note', username: 'ben.k', permission: 'edit' })
  await until(() => ben.shares.getState().pending.length === 1, 'the share is offered')
  await ben.shares.respond(id, true)
  await until(() => ben.host.text(bpath) === 'eins', 'the note arrives')
  await until(() => anna.shares.getState().shares[0]?.status === 'accepted', 'the owner sees the acceptance')
  if (name === 'ink') await until(() => ben.host.text(bpath.replace('.md', '.famd')), 'the ink arrives')
  const copies = () => [...anna.host.files.keys(), ...ben.host.files.keys()].filter((path) => /Konflikt/u.test(path))
  /** The editor: every change of the session's text is saved a moment later, also after the note was left. */
  const edit = (device, path, note, saveMs = 150) => {
    let timer = null
    const save = () => { timer = null; device.host.put(path, note.ytext.toString()); device.engine.notifyLocalChange() }
    // What was saved here after the join had read the text is merged in, as the editor does it when it takes over.
    note.mergeLateTyping(device.host.text(path))
    if (device.host.text(path) !== note.ytext.toString()) save()
    note.ytext.observe(() => { timer ??= setTimeout(save, saveMs) })
    return note
  }
  const open = (device, path) => device.shares.openLive(path, () => device.host.text(path))
  await (await open(anna, apath)).note.close()
  await sleep(600)
  const saved = (path, text) => async () => {
    const revision = () => Object.values(ben.shares.persisted.shares[id].files).find((file) => path.endsWith(file.rel))?.revision
    const before = revision()
    ben.host.put(path, text)
    ben.engine.notifyLocalChange()
    await until(() => revision() !== before, 'the other person\'s file is on the server')
  }
  const benSaves = saved(bpath, 'eins\nBEN')
  const api = anna.shares.api
  const slow = (method, ms) => { const real = api[method].bind(api); api[method] = async (...args) => { await sleep(ms); return real(...args) } }
  const both = async (...parts) => {
    const good = (text) => parts.every((part) => text?.split(part).length === 2)
    await until(() => good(anna.host.text(apath)) && anna.host.text(apath) === ben.host.text(bpath), `${parts} on both sides`, 15_000)
      .catch((error) => { throw new Error(`${error.message}: Anna ${JSON.stringify(anna.host.text(apath))}, Ben ${JSON.stringify(ben.host.text(bpath))}, copies ${copies()}`) })
  }

  if (name === 'together') {
    const benNote = edit(ben, bpath, (await open(ben, bpath)).note)
    const annaNote = edit(anna, apath, (await open(anna, apath)).note)
    const typing = async (note, word) => { for (const letter of word) { note.ytext.insert(note.ytext.length, letter); await sleep(60) } }
    await typing(annaNote, ' Anna schreibt hier einen Satz.')
    await typing(benNote, ' Ben schreibt weiter an derselben Zeile.')
    await Promise.all([typing(annaNote, ' abc'.repeat(6)), typing(benNote, ' XYZ'.repeat(6))])
    await benNote.close()
    await typing(annaNote, ' Ende')
    await annaNote.close()
    await until(() => anna.host.text(apath) === ben.host.text(bpath) && anna.host.text(apath) === annaNote.ytext.toString(), 'both files hold the session\'s text', 15_000)
    assert.ok(!anna.host.text(apath).includes('\n'), `no line twice: ${anna.host.text(apath)}`)
    assert.equal(anna.host.text(apath).length, 'eins Anna schreibt hier einen Satz. Ben schreibt weiter an derselben Zeile. Ende'.length + 48)
    assert.deepEqual(copies(), [])
    return
  }
  if (name.startsWith('after') || name === 'wait') {
    const annaNote = edit(anna, apath, (await open(anna, apath)).note)
    const benNote = edit(ben, bpath, (await open(ben, bpath)).note)
    const late = name === 'after-late'
    annaNote.ytext.insert(4, late ? ' und noch ein langer Satz' : ' Anna')
    const text = late ? 'eins und noch ein langer Satz' : 'eins Anna'
    await until(() => ben.host.text(bpath) === text && anna.host.text(apath) === text, 'the first save')
    await sleep(1_500)
    // Anna's file sync hangs while she leaves, so both changes meet in one pull.
    let go = () => undefined
    const gate = new Promise((resolve) => { go = resolve })
    let requests = 0
    for (const method of ['shareChanges', 'shareUpload', 'shareDownload']) {
      const real = anna.shares.api[method].bind(anna.shares.api)
      anna.shares.api[method] = async (...args) => { await gate; requests += 1; return real(...args) }
    }
    const old = name === 'after-old'
    if (!old) await annaNote.close()
    const revision = () => Object.values(ben.shares.persisted.shares[id].files)[0].revision
    const before = revision()
    // Every letter of the one text is in the other, in that order: that does not make them the same edit.
    const benAdds = late ? '\nno' : old ? '\nTee um acht' : '\nBen schreibt noch einen langen Satz zu Ende.'
    benNote.ytext.insert(benNote.ytext.length, benAdds)
    await until(() => revision() > before, 'Ben\'s file is on the server')
    if (old) {
      await until(() => anna.host.text(apath).includes(benAdds), 'Anna has his line')
      await annaNote.close()
    }
    // Nobody is left in the session who would bring his text back.
    if (late) { await benNote.close(); await sleep(500) }
    const annaText = { after: `${text}\nno`, 'after-delete': 'ens Anna', 'after-late': `${text}\nnicht so`, wait: `${text}\nanders`, 'after-old': `${text}\nTheo kommt spaeter und um Mitternacht machen acht Leute Schluss` }[name]
    anna.host.put(apath, annaText)
    anna.engine.notifyLocalChange()
    go()
    const all = () => [...anna.host.files.keys()].map((path) => anna.host.text(path))
    await sleep(8_000)
    assert.ok(requests <= 12, `${requests} requests while the sync waits`)
    await until(() => all().some((content) => content.split('\n').includes(benAdds.slice(1))) && all().includes(annaText), 'both texts are on Anna\'s side', 12_000)
      .catch((error) => { throw new Error(`${error.message}: ${JSON.stringify(all())}`) })
    await sleep(1_500)
    assert.ok(all().includes(annaText) && all().some((content) => content.split('\n').includes(benAdds.slice(1))), JSON.stringify(all()))
    assert.ok([...ben.host.files.keys()].some((path) => ben.host.text(path).split('\n').includes(benAdds.slice(1))), 'and his on his own')
    assert.ok(requests <= 25, `${requests} requests in all`)
    console.log(`${requests} requests, copies ${copies().length}`)
    await benNote.close()
    return
  }
  if (name === 'leave') {
    const annaNote = edit(anna, apath, (await open(anna, apath)).note)
    const benNote = edit(ben, bpath, (await open(ben, bpath)).note, 1_200)
    annaNote.ytext.insert(4, ' Anna')
    await until(() => ben.host.text(bpath) === 'eins Anna', 'the first save')
    await sleep(1_500)
    // Ben's file sync hangs: his next save is on his disk only, and Anna's next file is on the server.
    let go = () => undefined
    const wait = new Promise((resolve) => { go = resolve })
    for (const method of ['shareChanges', 'shareUpload']) { const real = ben.shares.api[method].bind(ben.shares.api); ben.shares.api[method] = async (...args) => { await wait; return real(...args) } }
    const revision = () => Object.values(anna.shares.persisted.shares[id].files)[0].revision
    const before = revision()
    annaNote.ytext.insert(9, ' A2')
    await until(() => revision() > before, 'Anna\'s file is on the server')
    benNote.ytext.delete(0, 1)
    benNote.ytext.insert(benNote.ytext.length, ' B1')
    await until(() => ben.host.text(bpath).includes('B1'), 'the save before the last')
    benNote.ytext.insert(benNote.ytext.length, ' B2')
    await benNote.close()
    go()
    await until(() => anna.host.text(apath) === 'ins Anna A2 B1 B2' && ben.host.text(bpath) === 'ins Anna A2 B1 B2', 'both files hold the session\'s text', 15_000)
    await sleep(2_500)
    assert.deepEqual(copies(), [], 'no conflict copy')
    await annaNote.close()
    return
  }
  if (name === 'ink') {
    const note = edit(anna, apath, (await open(anna, apath)).note)
    await saved(bpath.replace('.md', '.famd'), drawing('alt', 'Ben'))()
    anna.host.put('Neu/Eins.famd', drawing('alt', 'Anna'))
    anna.engine.notifyLocalChange()
    await until(() => ben.host.text(bpath.replace('.md', '.famd')) === drawing('alt', 'Anna'), 'the ink of the session arrives')
    assert.deepEqual(copies().filter((path) => path.startsWith('Neu/')).map((path) => anna.host.text(path)), [drawing('alt', 'Ben')], 'ink nobody has read is kept')
    await note.close()
    return
  }

  let gate = () => undefined
  if (name === 'A') {
    const real = api.liveRoom.bind(api)
    const wait = new Promise((resolve) => { gate = resolve })
    api.liveRoom = async (...args) => { await wait; return real(...args) }
  } else slow('liveFetch', 2_500)
  if (name === 'C') {
    const real = api.shareChanges.bind(api)
    api.shareChanges = async () => { throw new SyncApiError(0, 'offline') }
    await benSaves()
    setTimeout(() => { api.shareChanges = real; anna.engine.notifyLocalChange() }, 2_200)
  }
  const joining = open(anna, apath)
  await sleep(100)
  if (name !== 'C' && name !== 'slow') await benSaves()
  if (name === 'E' || name === 'slow') { anna.host.put(apath, 'ANNA\neins'); anna.engine.notifyLocalChange() }
  if (name === 'A') { await sleep(500); gate() }
  const { note } = await joining
  assert.ok(note, 'joined')
  edit(anna, apath, note)
  note.ytext.insert(0, 'x')
  const parts = name === 'slow' ? ['xANNA', 'eins'] : name === 'E' ? ['xANNA', 'eins', 'BEN'] : ['xeins', 'BEN']
  await both(...parts)
  assert.deepEqual(copies(), [], 'no conflict copy')
  // Leaving right after a letter changes nothing about that.
  note.ytext.insert(note.ytext.length, '!')
  await note.close()
  await sleep(1_500)
  await both(...parts, '!')
  assert.deepEqual(copies(), [], 'no conflict copy after leaving')
}

const devices = []
const annaNotes = []
const createDevice = (name, hostOptions) => {
  const host = createFakeHost(name, hostOptions)
  const settings = { vaultSync: true }
  const engine = new SyncEngine(new SyncApi(ORIGIN))
  engine.attach(host, {
    platform: 'linux',
    deviceName: () => name,
    automatic: () => false,
    vaultSync: () => settings.vaultSync,
    setVaultSync: (value) => { settings.vaultSync = value },
    onApplied: () => undefined,
  })
  const shares = new UserShareManager(engine, new SyncApi(ORIGIN))
  const events = { incoming: [], gone: [], applied: [], declined: [] }
  // What the app's tree and editor tell the share manager: logical path -> archive, open unsaved notes, saving + packing.
  const app = { archives: new Map(), busy: new Set(), prepare: async () => undefined }
  const hooks = {
    archiveOf: (logical) => app.archives.get(logical) ?? null,
    isPathBusy: (path) => app.busy.has(path),
    prepareFiles: (paths) => app.prepare(paths),
    onIncoming: (share) => events.incoming.push(share),
    onGone: (share, why) => events.gone.push({ share, why }),
    onDeclined: (share) => events.declined.push(share),
    onApplied: (change) => events.applied.push(change),
  }
  shares.attach(host, hooks)
  const device = { name, host, settings, engine, shares, events, app, hooks }
  devices.push(device)
  return device
}

const serverFiles = (directory) => {
  const out = []
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const full = join(directory, entry.name)
    if (entry.isDirectory()) out.push(...serverFiles(full))
    else out.push(full)
  }
  return out
}

const scenes = scene ? [] : JOIN_SCENES.map(runScene)
run: try {
  // ── Pure rules ──────────────────────────────────────────────────────
  assert.equal(isSyncablePath('Mit mir geteilt/anna/Notiz/Notiz.md'), false, 'received shares never enter the cloud vault')
  assert.equal(isSyncablePath('Schule/Notiz.md'), true)
  assert.equal(crypto.usernameProblem('ab'), 'Der Benutzername braucht 3 bis 32 Zeichen.')
  assert.equal(crypto.usernameProblem('anna_f'), null)
  assert.ok(crypto.usernameProblem('a b c'))
  assert.ok(crypto.usernameProblem('a..b'))

  // ── Key wrapping: only the holder of the private key opens a share key ──
  {
    const vault = await crypto.importVaultSecret(crypto.newVaultSecret())
    const alice = await crypto.createUserKeyPair(vault)
    const bob = await crypto.createUserKeyPair(vault)
    const shareKey = crypto.newShareKey()
    const wrapped = await crypto.wrapShareKey(shareKey, bob.publicKey)
    assert.deepEqual(await crypto.unwrapShareKey(wrapped, bob.privateKey), shareKey)
    await assert.rejects(() => crypto.unwrapShareKey(wrapped, alice.privateKey), /Freigabe-Schlüssel/u)
    const reopened = await crypto.openUserPrivateKey(bob.publicKey, bob.wrap, vault)
    assert.deepEqual(await crypto.unwrapShareKey(wrapped, reopened), shareKey)
    await assert.rejects(() => crypto.openUserPrivateKey(alice.publicKey, bob.wrap, vault), /Freigabe-Schlüssel/u, 'the wrap is bound to its public key')
    const keys = await crypto.deriveShareKeys(shareKey)
    const title = await crypto.encryptShareTitle(keys, { name: 'Mathe', kind: 'note', rootPath: 'Schule/Mathe.md' })
    assert.equal((await crypto.decryptShareTitle(keys, title)).name, 'Mathe')
  }

  // ── Account with only a username: no e-mail, no password ──────────────
  const anna = createDevice('anna-laptop')
  await anna.engine.start()
  await anna.engine.createAccount({ username: 'Anna_F' })
  let state = anna.engine.getState()
  assert.equal(state.account.username, 'Anna_F')
  assert.equal(state.account.email, '')
  assert.equal(state.account.credential, 'device-key')
  assert.equal(anna.settings.vaultSync, false, 'cloud sync is off for a new account')
  assert.equal(state.vaultSync, false)
  assert.equal((await anna.engine.deviceKeyAccounts()).length, 1)
  assert.ok(anna.host.store.secrets.has('device-keys'), 'the device key is kept in its own protected slot')
  assert.ok(!anna.host.store.secrets.get('account').includes('device-keys'))

  // With cloud sync off nothing from the vault reaches the server.
  anna.host.put('Schule/Mathe.md', 'Geheimer Satz im Heft.')
  await anna.engine.syncNow('manual')
  assert.equal(anna.engine.getState().status, 'idle')
  assert.equal((await anna.engine.refreshAccount()).usage.files, 0)
  // Turning it on is an explicit step and then syncs.
  anna.settings.vaultSync = true
  anna.engine.vaultSyncChanged()
  await until(async () => (await anna.engine.refreshAccount()).usage.files > 0, 'vault sync after the explicit toggle')

  // Signed out, the device key still signs in again; another device without it cannot.
  await anna.engine.logout()
  assert.equal(anna.engine.getState().account, null)
  const [stored] = await anna.engine.deviceKeyAccounts()
  assert.equal(stored.username, 'Anna_F')
  await anna.engine.loginWithDeviceKey(stored.accountId)
  assert.equal(anna.engine.getState().account.username, 'Anna_F')
  const stranger = createDevice('thief')
  await assert.rejects(() => stranger.engine.login('Anna_F', 'wrong guess 12345'), (error) => error instanceof SyncApiError && error.status === 401)
  await assert.rejects(() => stranger.engine.loginWithDeviceKey(stored.accountId), /Schlüssel/u)
  await assert.rejects(() => createDevice('web', { protectedSecrets: false }).engine.createAccount({ username: 'no_keychain' }), /Desktop-App/u)
  await assert.rejects(() => stranger.engine.createAccount({ username: 'anna_f' }), (error) => error instanceof SyncApiError && error.status === 409, 'usernames are unique ignoring case')

  // E-mail is optional and can be added later; a password can be added later too.
  await anna.engine.setEmail('Anna@Example.org')
  assert.equal(anna.engine.getState().account.email, 'anna@example.org')

  // ── A second account, with password, and instant sharing ──────────────
  const ben = createDevice('ben-laptop')
  await ben.engine.start()
  await ben.engine.createAccount({ username: 'Ben.K', password: 'ein langes passwort 42' })
  assert.equal(ben.engine.getState().account.credential, 'password')
  assert.equal((await ben.engine.deviceKeyAccounts()).length, 0)
  anna.shares.start()
  ben.shares.start()
  await until(() => anna.shares.getState().ready && ben.shares.getState().ready, 'both share managers ready')
  await until(() => anna.shares.getState().live && ben.shares.getState().live, 'push channels open')

  // Exact username only.
  await assert.rejects(() => anna.shares.lookup('Ben'), (error) => error instanceof SyncApiError && error.status === 404)
  await assert.rejects(() => anna.shares.lookup('ben'), (error) => error instanceof SyncApiError && error.status === 404)
  const found = await anna.shares.lookup('ben.k')
  assert.equal(found.username, 'Ben.K')
  assert.match(found.fingerprint, /^[0-9a-f]{4}( [0-9a-f]{4}){4}$/u)
  if (scene) { await joinScene(scene, anna, ben); console.log(`scene ${scene} passed`); break run }

  anna.host.put('Schule/Mathe.md', 'Geheimer Satz im Heft.')
  anna.host.put('Schule/Mathe.famd', drawing('striche'))
  const shareId = await anna.shares.share({ path: 'Schule/Mathe.md', kind: 'note', username: 'ben.k', permission: 'read' })

  // It shows up for Ben through the open channel, without anything polling.
  await until(() => ben.shares.getState().pending.length === 1, 'pending share pushed to the recipient')
  assert.equal(ben.events.incoming.length, 1)
  assert.equal(ben.events.incoming[0].peer, 'Anna_F')
  assert.equal(ben.events.incoming[0].name, 'Mathe')
  assert.equal(ben.host.text('Mit mir geteilt/Anna_F/Mathe/Mathe.md'), null, 'nothing is copied before the recipient accepts')

  await ben.shares.respond(shareId, true)
  await until(() => ben.host.text('Mit mir geteilt/Anna_F/Mathe/Mathe.md') === 'Geheimer Satz im Heft.', 'accepted share appears as a file')
  // The files of a share are pulled one after another, so the ink companion can land a moment after the note.
  await until(() => ben.host.text('Mit mir geteilt/Anna_F/Mathe/Mathe.famd') === drawing('striche'), 'ink companion appears next to the note')
  assert.equal(ben.host.text('Mit mir geteilt/Anna_F/Mathe/Mathe.famd'), drawing('striche'))
  // QA-010: the sidebar entry of a shared note opens this file.
  assert.equal(ben.shares.firstNotePath(shareId), 'Mit mir geteilt/Anna_F/Mathe/Mathe.md')
  assert.ok(ben.events.applied.some((change) => change.written.includes('Mit mir geteilt/Anna_F/Mathe/Mathe.md')))
  await until(() => anna.shares.getState().shares[0]?.status === 'accepted', 'the owner sees the acceptance at once')

  // The server only holds ciphertext.
  for (const file of serverFiles(join(dataDirectory, 'user-shares'))) {
    const bytes = readFileSync(file).toString('latin1')
    assert.ok(!bytes.includes('Geheimer Satz'), `plaintext leaked into ${file}`)
    assert.ok(!bytes.includes('Mathe'), `a name leaked into ${file}`)
  }

  // Later edits by the owner arrive without polling.
  anna.host.put('Schule/Mathe.md', 'Neuer Satz, sofort da.')
  anna.engine.notifyLocalChange()
  await until(() => ben.host.text('Mit mir geteilt/Anna_F/Mathe/Mathe.md') === 'Neuer Satz, sofort da.', 'owner edit pushed to the recipient')

  // Read-only: Ben's local edit does not reach Anna.
  ben.host.put('Mit mir geteilt/Anna_F/Mathe/Mathe.md', 'Ben schreibt, darf aber nicht.')
  ben.engine.notifyLocalChange()
  await sleep(2300)
  assert.equal(anna.host.text('Schule/Mathe.md'), 'Neuer Satz, sofort da.')
  // With edit permission it goes both ways.
  await anna.shares.setPermission(shareId, 'edit')
  await until(() => ben.shares.getState().shares[0]?.permission === 'edit', 'permission change pushed')
  ben.host.put('Mit mir geteilt/Anna_F/Mathe/Mathe.md', 'Ben bearbeitet jetzt mit.')
  ben.engine.notifyLocalChange()
  await until(() => anna.host.text('Schule/Mathe.md') === 'Ben bearbeitet jetzt mit.', 'recipient edit reaches the owner')

  // QA-013: an edit made while the network is down must upload after reconnect ("Jetzt synchronisieren"), not stay stuck
  // behind the error the failed attempt left on the share.
  const onlineFetch = globalThis.fetch
  globalThis.fetch = () => Promise.reject(new TypeError('network down'))
  ben.host.put('Mit mir geteilt/Anna_F/Mathe/Mathe.md', 'Offline bearbeitet.')
  ben.engine.notifyLocalChange()
  await until(() => ben.shares.getState().shares[0]?.problem, 'the failed offline attempt is shown on the share')
  assert.equal(anna.host.text('Schule/Mathe.md'), 'Ben bearbeitet jetzt mit.')
  globalThis.fetch = onlineFetch
  await ben.engine.syncNow('manual')
  await until(() => anna.host.text('Schule/Mathe.md') === 'Offline bearbeitet.', 'offline edit reaches the owner after reconnect')
  await until(() => !ben.shares.getState().shares[0]?.problem, 'the error clears once the upload worked')

  // The received folder never goes into Ben's own cloud vault.
  ben.settings.vaultSync = true
  ben.engine.vaultSyncChanged()
  await ben.engine.syncNow('manual')
  assert.equal((await ben.engine.refreshAccount()).usage.files, 0)

  // ── .fanote (review 1, blocker 3): shares stay legacy. A recipient whose copy became an archive (X.md and X.famd
  // replaced by X.fanote) must not delete the owner's note through the share. ──
  {
    const dir = 'Mit mir geteilt/Anna_F/Mathe'
    const kept = { md: ben.host.files.get(`${dir}/Mathe.md`), famd: ben.host.files.get(`${dir}/Mathe.famd`) }
    ben.host.put(`${dir}/Mathe.fanote`, archive('Mathe'))
    ben.host.files.delete(`${dir}/Mathe.md`)
    ben.host.files.delete(`${dir}/Mathe.famd`)
    ben.engine.notifyLocalChange()
    await sleep(2300)
    await ben.shares.syncShare(shareId)
    assert.equal(anna.host.text('Schule/Mathe.md'), 'Offline bearbeitet.', "the owner's note is not deleted through the share")
    assert.equal(anna.host.text('Schule/Mathe.famd'), drawing('striche'), 'nor its ink companion')
    ben.host.files.set(`${dir}/Mathe.md`, kept.md)
    ben.host.files.set(`${dir}/Mathe.famd`, kept.famd)
    ben.host.files.delete(`${dir}/Mathe.fanote`)
    ben.engine.notifyLocalChange()
    await ben.shares.syncShare(shareId)
  }

  // ── Revoking is instant ────────────────────────────────────────────
  await anna.shares.remove(shareId)
  await until(() => ben.host.text('Mit mir geteilt/Anna_F/Mathe/Mathe.md') === null, 'revoked share disappears from the recipient')
  assert.equal(ben.shares.getState().shares.length, 0)
  // The files go first; that the share ended is told once they are gone.
  await until(() => ben.events.gone.length > 0, 'the recipient is told that the share ended')
  assert.equal(ben.events.gone.length, 1)
  assert.equal(ben.events.gone[0].why, 'revoked')
  assert.equal(anna.host.text('Schule/Mathe.md'), 'Offline bearbeitet.', 'the owner keeps their own note')

  // People Ben accepted before are trusted: their next share needs no prompt. Anna sees it arrive as accepted at once.
  anna.host.put('Schule/Extra.md', 'zweiter Ordner')
  const trustedId = await anna.shares.share({ path: 'Schule', kind: 'folder', username: 'Ben.K', permission: 'read' })
  await until(() => ben.host.text('Mit mir geteilt/Anna_F/Schule/Extra.md') === 'zweiter Ordner', 'a trusted sender needs no approval')
  assert.equal(ben.shares.getState().pending.length, 0)
  assert.equal(ben.host.text('Mit mir geteilt/Anna_F/Schule/Mathe.md'), 'Offline bearbeitet.')
  await anna.shares.remove(trustedId)
  await until(() => ben.host.text('Mit mir geteilt/Anna_F/Schule/Extra.md') === null, 'second revoke is instant too')

  // ── A folder share where one note vanished since the tree was read: the others are still shared (the toast used to
  // say "Die Datei wurde nicht gefunden." and nothing was shared); other read errors still fail. ──
  {
    const { loadShareEntries, isMissingFileError } = await vite.ssrLoadModule('/src/lib/sync/share.ts')
    const skipped = []
    const nodes = [{ relativePath: 'Ordner/Da.md', kind: 'file', extension: 'md' }, { relativePath: 'Ordner/Weg.md', kind: 'file', extension: 'md' }]
    const tolerant = await loadShareEntries(nodes, async (path) => {
      if (path.endsWith('Weg.md')) throw Object.assign(new Error('ENOENT: no such file or directory'), { code: 'ENOENT' })
      return '# Da'
    }, undefined, undefined, undefined, (path) => skipped.push(path))
    assert.deepEqual(tolerant.map((entry) => entry.path), ['Ordner/Da.md'])
    assert.deepEqual(skipped, ['Ordner/Weg.md'])
    await assert.rejects(() => loadShareEntries(nodes, async () => { throw new Error('EACCES: permission denied') }), /EACCES/u)
    // A refresh of a published share passes no onSkip: any read error fails it, so the friend's copy keeps every note.
    await assert.rejects(() => loadShareEntries(nodes, async (path) => { if (path.endsWith('Weg.md')) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); return '# Da' }), /ENOENT/u)
    // Sharing one note reads that note only: a note elsewhere in the vault that cannot be read no longer fails every share.
    {
      const { shareScopeNodes } = await vite.ssrLoadModule('/src/lib/sync/share.ts')
      const tree = [
        { relativePath: 'Ordner', kind: 'folder', children: [{ relativePath: 'Ordner/Da.md', kind: 'file', extension: 'md' }, { relativePath: 'Ordner/Unter', kind: 'folder', children: [{ relativePath: 'Ordner/Unter/Tief.md', kind: 'file', extension: 'md' }] }] },
        { relativePath: 'Anders/Weg.md', kind: 'file', extension: 'md' },
      ]
      const reading = async (path) => { if (path.startsWith('Anders/')) throw Object.assign(new Error('ENOENT: no such file or directory'), { code: 'ENOENT' }); return '# ok' }
      await assert.rejects(() => loadShareEntries(tree, reading), /ENOENT/u, 'the whole vault read fails on the unreadable note (old behaviour)')
      assert.deepEqual((await loadShareEntries(shareScopeNodes(tree, 'Ordner/Da.md'), reading)).map((entry) => entry.path), ['Ordner/Da.md'])
      assert.deepEqual((await loadShareEntries(shareScopeNodes(tree, 'Ordner/Unter/Tief.md'), reading)).map((entry) => entry.path), ['Ordner/Unter/Tief.md'])
      assert.deepEqual((await loadShareEntries(shareScopeNodes(tree, 'Ordner'), reading)).map((entry) => entry.path).sort(), ['Ordner', 'Ordner/Da.md', 'Ordner/Unter', 'Ordner/Unter/Tief.md'])
    }
    assert.equal(isMissingFileError(new Error('Die Datei wurde nicht gefunden.')), true)
    assert.equal(isMissingFileError(new Error('Error: ENOENT: no such file or directory, open x')), true)
    assert.equal(isMissingFileError(new Error('EACCES')), false)
    assert.equal(isMissingFileError(Object.assign(new Error('Der verknüpfte Ordner dieser Datei ist gerade nicht erreichbar.'), { code: 'EUNAVAILABLE' })), false, 'an unplugged drive is not a vanished note')
    assert.equal(isMissingFileError(new Error('Das Bild wurde nicht gefunden, bitte erneut versuchen.')), false, 'only the exact text counts')
  }

  // ── A converted note (only X.fanote on disk, the tree names it X.md) is shared with its archive; it used to share
  // nothing (the share looked for X.md, which no longer exists). Both sides edit; the recipient opens it by its logical path. ──
  {
    anna.host.put('Schule/Physik.fanote', archive('Kraft'))
    // X.pdf is another note with the same stem: sharing the archive of X.md must not hand it over.
    anna.host.put('Schule/Physik.pdf', 'ANDERE NOTIZ')
    anna.app.archives.set('Schule/Physik.md', 'Schule/Physik.fanote')
    const archiveId = await anna.shares.share({ path: 'Schule/Physik.md', archivePath: 'Schule/Physik.fanote', kind: 'note', username: '@Ben.K ', permission: 'edit' })
    await until(() => ben.host.files.has('Mit mir geteilt/Anna_F/Physik/Physik.fanote'), 'the archive of a converted note arrives')
    // The importer asks which paths take part in a share: a shared converted note stays known (its logical path and its archive).
    const roots = await anna.shares.sharedRoots()
    assert.ok(roots?.includes('Schule/Physik.md') && roots.includes('Schule/Physik.fanote'), `shared roots of a converted note: ${JSON.stringify(roots)}`)
    assert.deepEqual([...ben.host.files.get('Mit mir geteilt/Anna_F/Physik/Physik.fanote').bytes], [...archive('Kraft')])
    await sleep(1500)
    assert.equal(ben.host.files.has('Mit mir geteilt/Anna_F/Physik/Physik.pdf'), false, 'the PDF note with the same name stays with its owner')
    ben.app.archives.set('Mit mir geteilt/Anna_F/Physik/Physik.md', 'Mit mir geteilt/Anna_F/Physik/Physik.fanote')
    assert.equal(ben.shares.firstNotePath(archiveId), 'Mit mir geteilt/Anna_F/Physik/Physik.fanote')
    const tree = [{ kind: 'folder', relativePath: 'Mit mir geteilt', children: [{ kind: 'folder', relativePath: 'Mit mir geteilt/Anna_F/Physik', children: [{ kind: 'file', relativePath: 'Mit mir geteilt/Anna_F/Physik/Physik.md', archivePath: 'Mit mir geteilt/Anna_F/Physik/Physik.fanote' }] }] }]
    assert.equal(logicalPathOfArchive(tree, 'Mit mir geteilt/Anna_F/Physik/Physik.fanote'), 'Mit mir geteilt/Anna_F/Physik/Physik.md')
    assert.equal(logicalPathOfArchive(tree, 'Other/X.fanote'), 'Other/X.fanote', 'unknown archives stay as they are')
    // Opening the note live asks whether it was edited here: not so while the archive is the one the share delivered
    // (it used to say "yes" for every converted note, so every open left a conflict copy of the text).
    const ownerInfo = anna.shares.liveInfoFor('Schule/Physik.md')
    assert.ok(ownerInfo)
    assert.equal(await anna.shares.isLocallyModified('Schule/Physik.md', ownerInfo), false, 'the owner\'s own upload of an archive is not an edit either')
    const liveInfo = ben.shares.liveInfoFor('Mit mir geteilt/Anna_F/Physik/Physik.md')
    assert.ok(liveInfo, 'a converted shared note can be opened live by its logical path')
    assert.equal(await ben.shares.isLocallyModified('Mit mir geteilt/Anna_F/Physik/Physik.md', liveInfo), false, 'the delivered archive is not an edit made here')
    ben.host.put('Mit mir geteilt/Anna_F/Physik/Physik.fanote', archive('Kraft, Ben'))
    assert.equal(await ben.shares.isLocallyModified('Mit mir geteilt/Anna_F/Physik/Physik.md', liveInfo), true, 'a changed archive is')
    ben.engine.notifyLocalChange()
    await until(() => anna.host.files.has('Schule/Physik.fanote') && [...anna.host.files.get('Schule/Physik.fanote').bytes].join() === [...archive('Kraft, Ben')].join(), 'the recipient edit reaches the owner archive')
    // Typed text that is not packed yet is an edit made here, whatever the archive on disk says (fail-before: it said "unchanged").
    const logical = 'Mit mir geteilt/Anna_F/Physik/Physik.md'
    const archivePath = 'Mit mir geteilt/Anna_F/Physik/Physik.fanote'
    await until(async () => await ben.shares.isLocallyModified(logical, liveInfo) === false, 'the synced archive is unchanged again')
    ben.app.busy.add(archivePath)
    assert.equal(await ben.shares.isLocallyModified(logical, liveInfo), true, 'an open note with unsaved text is edited here')
    ben.app.busy.delete(archivePath)
    const unpacked = ben.host.files.get(archivePath).bytes
    ben.app.prepare = async () => { ben.host.put(archivePath, archive('Kraft, Ben, getippt')) }
    assert.equal(await ben.shares.isLocallyModified(logical, liveInfo), true, 'text that the pack before the check brings to disk is an edit')
    ben.host.put(archivePath, unpacked)
    ben.app.prepare = async () => { throw new Error('not packed') }
    assert.equal(await ben.shares.isLocallyModified(logical, liveInfo), true, 'when the pack fails the note counts as edited')
    ben.app.prepare = async () => undefined
    ben.host.put(archivePath, archive('Kraft, Ben'))
    anna.host.put('Schule/Physik.fanote', archive('Kraft, Ben, Anna'))
    anna.engine.notifyLocalChange()
    await until(() => [...ben.host.files.get('Mit mir geteilt/Anna_F/Physik/Physik.fanote').bytes].join() === [...archive('Kraft, Ben, Anna')].join(), 'the owner edit reaches the recipient archive')
    await anna.shares.remove(archiveId)
    await until(() => !ben.host.files.has('Mit mir geteilt/Anna_F/Physik/Physik.fanote'), 'revoking removes the archive')
    // The other direction: sharing the plain PDF note does not hand over the archive of Physik.md.
    const pdfId = await anna.shares.share({ path: 'Schule/Physik.pdf', kind: 'note', username: 'ben.k', permission: 'read' })
    await until(() => ben.host.files.has('Mit mir geteilt/Anna_F/Physik/Physik.pdf'), 'the PDF note arrives')
    await sleep(1500)
    assert.equal(ben.host.files.has('Mit mir geteilt/Anna_F/Physik/Physik.fanote'), false, 'the archive of the other note stays with its owner')
    // The right covers the PDF note as well, but it joins no live text session.
    const pdfPath = 'Mit mir geteilt/Anna_F/Physik/Physik.pdf'
    assert.equal(ben.shares.canWriteAt(pdfPath), false, 'a PDF note shared for reading cannot be edited')
    assert.equal(ben.shares.liveInfoFor(pdfPath), null)
    assert.equal(ben.shares.canWriteAt('Schule/Eigene.md'), null, 'a note of ones own is in no share')
    assert.equal(anna.shares.canWriteAt('Schule/Physik.pdf'), true, 'the owner may always write')
    // A start without a connection: the shares cannot be listed, the last known right counts.
    const offlineStart = async (host) => {
      const { engine } = ben
      const manager = new UserShareManager({
        getState: engine.getState, subscribe: engine.subscribe, getSession: () => engine.getSession(), onLocalChange: () => () => undefined, onSyncRequest: () => () => undefined,
        sharingIdentity: async () => { throw new Error('offline') },
      }, new SyncApi('http://127.0.0.1:9'))
      manager.attach(host, {})
      manager.start()
      await until(() => manager.getState().error, 'the start without a connection fails')
      const right = manager.canWriteAt(pdfPath)
      manager.dispose()
      return right
    }
    assert.equal(await offlineStart(ben.host), false, 'offline: read-only as before')
    // Another vault is chosen while the stored shares of the first are still being read: they never get into its state.
    {
      const { engine } = ben
      let vault = await ben.host.vaultId()
      const first = vault
      let answer = null
      const written = new Map()
      const manager = new UserShareManager({
        getState: engine.getState, subscribe: engine.subscribe, getSession: () => engine.getSession(), onLocalChange: () => () => undefined, onSyncRequest: () => () => undefined,
        sharingIdentity: () => engine.sharingIdentity(),
      }, new SyncApi('http://127.0.0.1:9'))
      let reads = 0
      manager.attach({
        ...ben.host, vaultId: async () => vault, writeState: async (id, json) => { written.set(id, json) },
        readState: async (id) => {
          reads += 1
          if (reads === 1) { await new Promise((resolve) => { answer = resolve }); return ben.host.readState(id) }
          return null
        },
      }, {})
      manager.start()
      await until(() => answer, 'the start reads the stored shares')
      assert.equal(vault, first)
      vault = 'vault-other'
      await manager.switchVault()
      answer()
      await sleep(50)
      const cycle = manager.cycle()
      assert.ok(cycle, 'the start for the other vault went through')
      await manager.save(cycle)
      assert.deepEqual([[...written.values()].map((json) => Object.keys(JSON.parse(json).shares).length), manager.canWriteAt(pdfPath)], [[0], null], 'the state of the other vault holds no share of the first')
      manager.dispose()
    }
    // Another vault is chosen while the start still waits for the server: the shares follow, the rights of the first vault stay there.
    {
      const { engine } = ben
      let vault = await ben.host.vaultId()
      let answer = null
      let asked = 0
      const used = []
      const manager = new UserShareManager({
        getState: engine.getState, subscribe: engine.subscribe, getSession: () => engine.getSession(), onLocalChange: () => () => undefined, onSyncRequest: () => () => undefined,
        sharingIdentity: async () => { asked += 1; if (asked === 1) await new Promise((resolve) => { answer = resolve }); return engine.sharingIdentity() },
      }, new SyncApi('http://127.0.0.1:9'))
      manager.attach({ ...ben.host, vaultId: async () => vault, scan: async (id) => { used.push(id); return [] } }, {})
      manager.start()
      await until(() => answer, 'the start waits for the identity')
      vault = 'vault-other'
      const switching = manager.switchVault()
      await sleep(50)
      answer()
      await switching
      await until(() => manager.getState().ready, 'the shares start for the new vault')
      await manager.cycle().host.scan()
      assert.deepEqual([manager.canWriteAt(pdfPath), used.at(-1)], [null, 'vault-other'], 'no right and no file call of the vault before')
      manager.dispose()
    }
    await anna.shares.setPermission(pdfId, 'edit')
    await until(() => ben.shares.canWriteAt(pdfPath) === true, 'the right to edit arrives')
    await until(async () => await offlineStart(ben.host) === true, 'offline: the newest right')
    // A state from before the right was kept: not known, so nothing is locked.
    const older = async (id) => { const raw = await ben.host.readState(id); return raw?.includes('canWrite') ? raw.replace(/"canWrite":(?:true|false),?/gu, '').replace(/,\}/gu, '}') : raw }
    assert.equal(await offlineStart({ ...ben.host, readState: older }), null, 'a right that was never known')
    await anna.shares.remove(pdfId)
    await until(() => ben.shares.canWriteAt(pdfPath) === null, 'no share, no right')
  }

  // ── Opening a shared note live: what is typed while it is joined is never lost ──
  // The editor hands the join a getter (read after the file is saved and packed), and when it takes the shared text over
  // it merges what was typed since (an editable retry, the join itself) into the shared text, or keeps it as a copy.
  {
    anna.host.put('Live/Satz.md', 'Erste Zeile\nZweite Zeile\nDritte Zeile')
    const liveIds = []
    liveIds.push(await anna.shares.share({ path: 'Live/Satz.md', kind: 'note', username: 'ben.k', permission: 'edit' }))
    const bpath = 'Mit mir geteilt/Anna_F/Satz/Satz.md'
    await until(() => ben.host.text(bpath) === 'Erste Zeile\nZweite Zeile\nDritte Zeile', 'the live-open note arrives')
    const annaOpen = await anna.shares.openLive('Live/Satz.md', () => anna.host.text('Live/Satz.md'))
    assert.ok(annaOpen.note, 'the owner joins the note')
    const start = 'Erste Zeile\nZweite Zeile\nDritte Zeile'

    // Typing during the save/pack that the join waits for: the getter sees it (a snapshot taken before did not).
    let typed = start
    ben.app.prepare = async () => { typed = `${start}\nGetippt beim Packen`; ben.host.put(bpath, typed) }
    const packing = await ben.shares.openLive(bpath, () => typed)
    ben.app.prepare = async () => undefined
    assert.ok(packing.note)
    assert.equal(packing.note.ytext.toString(), typed, 'text typed while the file was packed is in the shared text')
    assert.equal(packing.note.diverged, null, 'and needs no copy')
    await packing.note.close()
    ben.host.put(bpath, start)

    // Typing after the text was read (during the join, or an editable retry): the editor's takeover merges it in.
    const joined = (await ben.shares.openLive(bpath, () => start)).note
    assert.ok(joined)
    assert.equal(joined.openedWith, start)
    annaOpen.note.ytext.insert(0, 'Anna: ')
    await until(() => joined.ytext.toString().startsWith('Anna: '), 'the owner edit reaches the recipient live')
    const late = joined.mergeLateTyping(`${start}\nNoch getippt`)
    assert.ok(late && 'merged' in late, 'late typing is merged')
    assert.ok(late.merged.startsWith('Anna: ') && late.merged.includes('Noch getippt'), 'both the owner edit and the late typing are in the shared text')
    await until(() => annaOpen.note.ytext.toString().includes('Noch getippt'), 'the late typing reaches the owner')
    assert.equal(joined.mergeLateTyping(`${start}\nNoch getippt`), null, 'the takeover happens once')
    await joined.close()

    // A reader cannot add to the shared text: what was typed is handed back to be kept as a copy.
    anna.host.put('Live/Nur.md', 'Nur lesen')
    liveIds.push(await anna.shares.share({ path: 'Live/Nur.md', kind: 'note', username: 'ben.k', permission: 'read' }))
    await until(() => ben.host.text('Mit mir geteilt/Anna_F/Nur/Nur.md') === 'Nur lesen', 'the read-only note arrives')
    await anna.shares.openLive('Live/Nur.md', () => 'Nur lesen').then((open) => open.note?.close())
    const reader = (await ben.shares.openLive('Mit mir geteilt/Anna_F/Nur/Nur.md', () => 'Nur lesen')).note
    if (reader) {
      assert.deepEqual(reader.mergeLateTyping('Nur lesen, aber getippt'), { aside: 'Nur lesen, aber getippt' })
      await reader.close()
    }

    // An open that fails (offline, nothing cached) and is retried: typing during the retry's join is merged, not replaced.
    anna.host.put('Live/Neu.md', 'Neu eins\nNeu zwei')
    liveIds.push(await anna.shares.share({ path: 'Live/Neu.md', kind: 'note', username: 'ben.k', permission: 'edit' }))
    const npath = 'Mit mir geteilt/Anna_F/Neu/Neu.md'
    await until(() => ben.host.text(npath) === 'Neu eins\nNeu zwei', 'the retry note arrives')
    await anna.shares.openLive('Live/Neu.md', () => anna.host.text('Live/Neu.md')).then((open) => annaNotes.push(open.note))
    const realFetch = ben.shares.api.liveFetch.bind(ben.shares.api)
    ben.shares.api.liveFetch = async () => { throw new SyncApiError(0, 'Zeitüberschreitung') }
    const offline = await ben.shares.openLive(npath, () => 'Neu eins\nNeu zwei')
    assert.equal(offline.note, null)
    assert.equal(offline.reason, 'offline')
    // Retry: the editor is editable meanwhile, the text read for the join is older than what is typed during it.
    let release
    const gate = new Promise((resolve) => { release = resolve })
    ben.shares.api.liveFetch = async (...args) => { await gate; return realFetch(...args) }
    const retry = ben.shares.openLive(npath, () => 'Neu eins\nNeu zwei')
    await sleep(100)
    release()
    const retried = (await retry).note
    assert.ok(retried, 'the retry joins')
    ben.shares.api.liveFetch = realFetch
    const typedAfter = 'Neu eins\nNeu zwei\nWährend des Beitritts'
    const merged = retried.mergeLateTyping(typedAfter)
    assert.ok(merged && 'merged' in merged && merged.merged.includes('Während des Beitritts'), 'typing during the join of a retry joins the shared text')
    await retried.close()
    for (const note of annaNotes) await note?.close()
    await annaOpen.note.close()
    for (const id of liveIds) await anna.shares.remove(id)
    await until(() => ben.shares.getState().shares.length === 0, 'the live-open shares are removed')
  }

  // ── A join that is given up (a switch to another note, the last tab closed, the note converted) writes nothing ──
  // The app's getter gives the text of exactly the note being joined (null when it is not open). The join is aborted by the
  // hook's cleanup. Nothing of the other note, and no empty text, reaches the room, the outbox or the cached state.
  {
    const SECRET = 'GEHEIMER TEXT DER ANDEREN NOTIZ'
    const liveIds = []
    const tabs = new Map()
    let active = null
    // What App passes: the text of this path only, null when no tab holds it. (The old getter read the active tab, whichever it was.)
    const read = (path) => (tabs.has(path) ? tabs.get(path) : null)
    const storeSnapshot = () => JSON.stringify([...ben.host.store.state.entries()].filter(([key]) => key !== 'sync'))
    const serverText = async (note) => { await sleep(700); return note.ytext.toString() }
    // One folder share holds all the notes (the sender's hourly share limit is small); every note has its own room.
    for (const name of ['Wechsel1', 'Wechsel2', 'Wechsel3', 'Wechsel4', 'Zu1', 'Zu2', 'Wandel1']) anna.host.put(`GabeA/${name}.md`, `${name} eins\n${name} zwei`)
    liveIds.push(await anna.shares.share({ path: 'GabeA', kind: 'folder', username: 'ben.k', permission: 'edit' }))
    const made = async (name, text, { annaJoins }) => {
      const bpath = `Mit mir geteilt/Anna_F/GabeA/${name}.md`
      await until(() => ben.host.text(bpath) === text, `${name} arrives`)
      const annaNote = annaJoins ? (await anna.shares.openLive(`GabeA/${name}.md`, () => text)).note : null
      tabs.clear()
      tabs.set(bpath, text)
      tabs.set('Privat/B.md', SECRET)
      active = bpath
      return { bpath, annaNote, text, name }
    }
    const joinAfterwards = async (setup) => {
      // The note is joined correctly afterwards: its own text, the other note's text nowhere.
      active = setup.bpath
      tabs.set(setup.bpath, setup.text)
      tabs.set('Privat/B.md', SECRET)
      const again = await ben.shares.openLive(setup.bpath, read, new AbortController().signal)
      assert.ok(again.note, `${setup.name}: joins again`)
      const finalText = again.note.ytext.toString()
      assert.ok(finalText.includes(setup.text.split('\n')[0]), `${setup.name}: its own text is in the room`)
      assert.ok(!finalText.includes(SECRET), `${setup.name}: nothing of the other note`)
      assert.notEqual(finalText, '', `${setup.name}: not empty`)
      await again.note.close()
    }
    const realFetch = ben.shares.api.liveFetch.bind(ben.shares.api)
    const cases = [
      { name: 'Wechsel1', history: true, when: 'pack', change: () => { active = 'Privat/B.md' } },
      { name: 'Wechsel2', history: false, when: 'pack', change: () => { active = 'Privat/B.md' } },
      { name: 'Wechsel3', history: true, when: 'join', change: () => { active = 'Privat/B.md' } },
      { name: 'Wechsel4', history: false, when: 'join', change: () => { active = 'Privat/B.md' } },
      { name: 'Zu1', history: true, when: 'pack', change: () => { active = null; tabs.clear() } },
      { name: 'Zu2', history: false, when: 'join', change: () => { active = null; tabs.clear() } },
      { name: 'Wandel1', history: true, when: 'pack', change: (setup) => { ben.app.archives.set(setup.bpath, `${setup.bpath.replace(/\.md$/u, '')}.fanote`) } },
    ]
    for (const spec of cases) {
      const text = `${spec.name} eins\n${spec.name} zwei`
      const setup = await made(spec.name, text, { annaJoins: spec.history })
      const before = storeSnapshot()
      const controller = new AbortController()
      let gate
      if (spec.when === 'pack') {
        ben.app.prepare = async () => { spec.change(setup); controller.abort() }
      } else {
        const wait = new Promise((resolve) => { gate = resolve })
        ben.shares.api.liveFetch = async (...args) => { await wait; return realFetch(...args) }
      }
      const joining = ben.shares.openLive(setup.bpath, read, controller.signal)
      if (spec.when === 'join') {
        await sleep(150)
        spec.change(setup)
        controller.abort()
        gate()
      }
      const outcome = await joining
      ben.app.prepare = async () => undefined
      ben.shares.api.liveFetch = realFetch
      ben.app.archives.delete(setup.bpath)
      assert.equal(outcome.note, null, `${spec.name}: the join is given up`)
      assert.equal(outcome.reason, 'aborted', `${spec.name}: and says so`)
      assert.equal(storeSnapshot(), before, `${spec.name}: the cached state is untouched`)
      if (setup.annaNote) {
        const shared = await serverText(setup.annaNote)
        assert.equal(shared, text, `${spec.name}: the room still holds the note's own text`)
      }
      await joinAfterwards(setup)
      if (setup.annaNote) {
        const shared = await serverText(setup.annaNote)
        assert.ok(!shared.includes(SECRET) && shared.startsWith(spec.name), `${spec.name}: nothing of the other note reached the owner`)
        await setup.annaNote.close()
      }
    }
    for (const id of liveIds) await anna.shares.remove(id)
    await until(() => ben.shares.getState().shares.length === 0, 'the given-up-join shares are removed')
    ben.app.archives.clear()
  }

  // ── A slow (re)join: the file sync leaves the note alone until the session is there. Neither a conflict copy, nor the local
  // file written over what the other person saved meanwhile. When the join is given up, the sync takes over again at once. ──
  {
    anna.host.put('Neu/Eins.md', 'eins')
    const id = await anna.shares.share({ path: 'Neu/Eins.md', kind: 'note', username: 'ben.k', permission: 'edit' })
    const bpath = 'Mit mir geteilt/Anna_F/Eins/Eins.md'
    await until(() => ben.host.text(bpath) === 'eins', 'the note to join again arrives')
    const copies = () => [...anna.host.files.keys()].filter((path) => path.startsWith('Neu/') && /Konflikt/u.test(path))
    const base = () => Object.values(ben.shares.persisted.shares[id].files)[0].sha256
    const first = (await anna.shares.openLive('Neu/Eins.md', () => 'eins')).note
    assert.ok(first)
    await first.close()
    await sleep(500)
    // Held at its first request: nothing in the join cuts that one short.
    const realRoom = anna.shares.api.liveRoom.bind(anna.shares.api)
    const rejoin = async (annaText, benText, fails) => {
      let gate
      const wait = new Promise((resolve) => { gate = resolve })
      anna.shares.api.liveRoom = async (...args) => { await wait; return realRoom(...args) }
      const controller = new AbortController()
      const joining = anna.shares.openLive('Neu/Eins.md', () => anna.host.text('Neu/Eins.md'), controller.signal)
      await sleep(100)
      // Both sides save while the join runs.
      const before = base()
      ben.host.put(bpath, benText)
      ben.engine.notifyLocalChange()
      await until(() => base() !== before, 'the other person\'s file is on the server')
      anna.host.put('Neu/Eins.md', annaText)
      anna.engine.notifyLocalChange()
      await sleep(900)
      assert.deepEqual(copies(), [], 'no conflict copy while the note is being joined')
      assert.equal(anna.host.text('Neu/Eins.md'), annaText, 'the file stays as it is meanwhile')
      assert.equal(ben.host.text(bpath), benText, 'and is not written over the other one')
      if (fails) controller.abort()
      gate()
      const outcome = await joining
      anna.shares.api.liveRoom = realRoom
      return outcome
    }
    const again = (await rejoin('eins\nAnna', 'eins\nBen', false)).note
    assert.ok(again, 'joined')
    // The session's text goes into the file, as the editor does it: it holds what the other person saved meanwhile.
    assert.deepEqual(again.ytext.toString().split('\n').sort(), ['Anna', 'Ben', 'eins'])
    const both = again.ytext.toString()
    anna.host.put('Neu/Eins.md', both)
    anna.engine.notifyLocalChange()
    await until(() => ben.host.text(bpath) === both, 'the session\'s text reaches the other file')
    await again.close()
    await sleep(500)
    assert.deepEqual(copies(), [], 'no conflict copy after a join')
    const failed = await rejoin('zwei\nAnna', 'zwei\nBen', true)
    assert.equal(failed.note, null)
    await until(() => copies().length === 1, 'after a join that was given up the file sync goes on by itself')
    assert.deepEqual([anna.host.text('Neu/Eins.md'), anna.host.text(copies()[0])].sort(), ['zwei\nAnna', 'zwei\nBen'], 'and keeps both texts')
    await anna.shares.remove(id)
    await until(() => ben.shares.getState().shares.length === 0, 'the join-again share is removed')
  }

  // ── A share made by an older version also carried X.pdf next to X.md (another note). The friend's copy of it must
  // never overwrite the owner's own X.pdf, and the owner deleting or renaming X.pdf must not remove the friend's copy. ──
  {
    anna.host.put('Alt/Heft.md', 'Heft Text')
    anna.host.put('Alt/Heft.pdf', 'MEIN EIGENES PDF')
    const oldId = await anna.shares.share({ path: 'Alt/Heft.md', kind: 'note', username: 'ben.k', permission: 'edit' })
    const friendDir = 'Mit mir geteilt/Anna_F/Heft'
    await until(() => ben.host.text(`${friendDir}/Heft.md`) === 'Heft Text', 'the old-share note arrives')
    // The friend's side still holds the wider set from the old version: X.pdf is uploaded from there.
    ben.host.put(`${friendDir}/Heft.pdf`, 'ALTES PDF DES FREUNDES')
    ben.engine.notifyLocalChange()
    const friendLocal = () => ben.shares.persisted.shares[oldId].files
    await until(() => Object.values(friendLocal()).some((file) => file.rel === 'Heft.pdf' && file.own), 'the friend uploaded the leftover PDF')
    await sleep(800)
    await anna.shares.syncShare?.(oldId)
    await sleep(800)
    assert.equal(anna.host.text('Alt/Heft.pdf'), 'MEIN EIGENES PDF', 'the friend\'s old copy never overwrites the owner\'s other note')
    assert.deepEqual([...anna.host.files.keys()].filter((path) => path.startsWith('Alt/')).sort(), ['Alt/Heft.md', 'Alt/Heft.pdf'], 'no conflict copy of the owner\'s PDF')
    // The owner's state as the old version left it: it had uploaded Heft.pdf itself.
    const [pdfId, pdfFile] = Object.entries(friendLocal()).find(([, file]) => file.rel === 'Heft.pdf')
    anna.shares.persisted.shares[oldId].files[pdfId] = { ...pdfFile }
    // The owner deletes (or renames) her own PDF: the share refresh must not turn that into a delete of the friend's copy.
    anna.host.files.delete('Alt/Heft.pdf')
    anna.host.put('Alt/Heft.md', 'Heft Text, neu')
    anna.engine.notifyLocalChange()
    await until(() => ben.host.text(`${friendDir}/Heft.md`) === 'Heft Text, neu', 'the owner refresh arrives')
    await sleep(800)
    assert.equal(ben.host.text(`${friendDir}/Heft.pdf`), 'ALTES PDF DES FREUNDES', 'the friend keeps the leftover PDF when the owner deletes hers')
    await anna.shares.remove(oldId)
    await until(() => ben.shares.getState().shares.length === 0, 'the old-share test share is removed')
  }

  // ── What the friend puts into a note share arrives at the owner as ever: conflict copies in all their forms, "typed aside"
  // copies and new files. Only the owner's own other note with the same name (X.pdf next to X.md) is never written over. ──
  {
    const friendDir = 'Mit mir geteilt/Anna_F/Konf'
    anna.host.put('Ordner/Konf.md', 'Konf Text')
    const id = await anna.shares.share({ path: 'Ordner/Konf.md', kind: 'note', username: 'ben.k', permission: 'edit' })
    await until(() => ben.host.text(`${friendDir}/Konf.md`) === 'Konf Text', 'the note arrives')
    const copies = {
      'Konf (Konflikt 2026-12-19 03-49).md': 'Offline-Text des Freundes',
      'Konf (Konflikt 2026-12-19 03-49 2).md': 'Zweite Kopie',
      'Konf (Konflikt 2026-12-19 03-49).famd': drawing('kopie'),
      'Notizen.txt': 'Neue Datei des Freundes',
    }
    for (const [name, text] of Object.entries(copies)) ben.host.put(`${friendDir}/${name}`, text)
    // The owner has her own PDF with the same name as the note; the friend has an old, different one, and one that the owner has none of.
    anna.host.put('Ordner/Konf.pdf', 'MEIN PDF')
    ben.host.put(`${friendDir}/Konf.pdf`, 'ALTES PDF')
    ben.engine.notifyLocalChange()
    for (const [name, text] of Object.entries(copies)) await until(() => anna.host.text(`Ordner/${name}`) === text, `${name} arrives at the owner`)
    await sleep(600)
    assert.equal(anna.host.text('Ordner/Konf.pdf'), 'MEIN PDF', 'the owner\'s own PDF is never written over')
    assert.ok(ben.host.text(`${friendDir}/Konf.pdf`) === 'ALTES PDF', 'and the friend keeps theirs')
    // A friend file with no counterpart on the owner's disk arrives, even with the name of another note.
    ben.host.put(`${friendDir}/Konf.markdown`, 'Eigene Datei mit dem Namen einer Notiz')
    ben.engine.notifyLocalChange()
    await until(() => anna.host.text('Ordner/Konf.markdown') === 'Eigene Datei mit dem Namen einer Notiz', 'a new file with a note name arrives')
    // Deleting a copy goes both ways, as for any file of the share: the owner after merging it, the friend when it is unchanged.
    anna.host.files.delete('Ordner/Konf (Konflikt 2026-12-19 03-49).md')
    anna.engine.notifyLocalChange()
    await until(() => !ben.host.files.has(`${friendDir}/Konf (Konflikt 2026-12-19 03-49).md`), 'the owner deleting a copy removes it at the friend')
    ben.host.files.delete(`${friendDir}/Konf (Konflikt 2026-12-19 03-49 2).md`)
    ben.engine.notifyLocalChange()
    await until(() => !anna.host.files.has('Ordner/Konf (Konflikt 2026-12-19 03-49 2).md'), 'the friend deleting an unchanged copy removes it at the owner')
    // The owner converts the note while the friend still edits the old X.md: that text is not lost either.
    anna.host.files.delete('Ordner/Konf.md')
    anna.host.put('Ordner/Konf.fanote', archive('Konf'))
    anna.engine.notifyLocalChange()
    await sleep(1200)
    assert.ok(ben.host.files.has(`${friendDir}/Konf.md`), 'converting the note does not delete the friend copy')
    ben.host.put(`${friendDir}/Konf.md`, 'Konf Text, vom Freund bearbeitet')
    ben.engine.notifyLocalChange()
    await until(() => [...anna.host.files.keys()].some((path) => path.startsWith('Ordner/') && anna.host.text(path) === 'Konf Text, vom Freund bearbeitet'), 'the friend edit of the old X.md reaches the owner')
    await anna.shares.remove(id)
    await until(() => ben.shares.getState().shares.length === 0, 'the conflict-copy test share is removed')
  }

  // The same for a converted note: its archive is the family, copies of it and its aside copies arrive.
  {
    const friendDir = 'Mit mir geteilt/Anna_F/Archiv'
    anna.host.put('Ordner/Archiv.fanote', archive('Archiv Text'))
    anna.host.put('Ordner/Archiv.pdf', 'MEIN ANDERES PDF')
    anna.app.archives.set('Ordner/Archiv.md', 'Ordner/Archiv.fanote')
    const id = await anna.shares.share({ path: 'Ordner/Archiv.md', archivePath: 'Ordner/Archiv.fanote', kind: 'note', username: 'ben.k', permission: 'edit' })
    await until(() => ben.host.files.has(`${friendDir}/Archiv.fanote`), 'the archive arrives')
    ben.host.put(`${friendDir}/Archiv (Konflikt 2026-12-19 03-49).fanote`, archive('Offline des Freundes'))
    ben.host.put(`${friendDir}/Archiv (Konflikt 2026-12-19 03-49 2).fanote`, archive('Zweite Kopie'))
    ben.host.put(`${friendDir}/Archiv.pdf`, 'ALTES PDF')
    ben.engine.notifyLocalChange()
    await until(() => anna.host.files.has('Ordner/Archiv (Konflikt 2026-12-19 03-49).fanote') && anna.host.files.has('Ordner/Archiv (Konflikt 2026-12-19 03-49 2).fanote'), 'the conflict copies of an archive arrive')
    await sleep(600)
    assert.equal(anna.host.text('Ordner/Archiv.pdf'), 'MEIN ANDERES PDF')
    await anna.shares.remove(id)
    await until(() => ben.shares.getState().shares.length === 0, 'the archive copy test share is removed')
    anna.app.archives.clear()
  }

  // ── Names that differ only in case or Unicode form are the same name: nothing is written over a file of the owner under
  // another spelling; another note of that name is held back and comes later, when the name is free. ──
  {
    const NFC = (text) => text.normalize('NFC')
    const NFD = (text) => text.normalize('NFD')
    const dirB = `Mit mir geteilt/Anna_F/${NFC('Prüfung')}`
    anna.host.put(`Pr/${NFC('Prüfung')}.md`, 'Prüfung Text')
    anna.host.put(`Pr/${NFC('Prüfung')}.pdf`, 'MEIN PDF')
    anna.host.put(`Pr/${NFC('Café')}.txt`, 'MEIN CAFE')
    const id = await anna.shares.share({ path: `Pr/${NFC('Prüfung')}.md`, kind: 'note', username: 'ben.k', permission: 'edit' })
    await until(() => ben.host.text(`${dirB}/${NFC('Prüfung')}.md`) === 'Prüfung Text', 'the note arrives')
    const held = () => anna.shares.getState().shares.find((view) => view.id === id)?.held
    const ownerFiles = () => [...anna.host.files.keys()].filter((path) => path.startsWith('Pr/')).map(NFC)
    const keysBefore = ownerFiles().sort().join('|')
    // A case variant and an NFD variant of another note with the note's name: held back, never written (on Windows or a
    // case-ignoring share they would replace the owner's own file).
    ben.host.put(`${dirB}/PRÜFUNG.pdf`, 'FREUND GROSS')
    ben.host.put(`${dirB}/${NFD('Prüfung')}.PDF`, 'FREUND NFD')
    // A file that is no note, with the name of an owner file in another Unicode form: a conflict copy, the owner's file untouched.
    ben.host.put(`${dirB}/${NFD('Café')}.txt`, 'FREUND CAFE')
    ben.engine.notifyLocalChange()
    await until(() => ownerFiles().some((path) => path.startsWith(`Pr/${NFC('Café')} (Konflikt`)), 'a differently spelled file becomes a conflict copy')
    await until(() => held() === 2, 'two files are held back')
    await sleep(500)
    assert.equal(anna.host.text(`Pr/${NFC('Café')}.txt`), 'MEIN CAFE', 'the owner file is untouched')
    assert.equal(anna.host.text(`Pr/${NFC('Prüfung')}.pdf`), 'MEIN PDF')
    assert.deepEqual(ownerFiles().filter((path) => !path.includes('Konflikt')).sort().join('|'), keysBefore, 'no other file appeared at the owner')
    // Held, then deleted by the friend: gone from the list, nothing arrives.
    ben.host.files.delete(`${dirB}/PRÜFUNG.pdf`)
    ben.engine.notifyLocalChange()
    await until(() => held() === 1, 'a file deleted by the friend is no longer held')
    // The other direction: the friend has a file of the name of one the owner shares later (a case variant): a conflict copy, theirs untouched.
    ben.host.put(`${dirB}/${NFC('Prüfung')}.FAMD`, drawing('Freund'))
    anna.host.put(`Pr/${NFC('Prüfung')}.famd`, drawing('Besitzer'))
    anna.engine.notifyLocalChange()
    await until(() => [...ben.host.files.keys()].some((path) => path.includes('Konflikt') && ben.host.text(path) === drawing('Besitzer')), 'the owner file arrives as a conflict copy next to the differently spelled one')
    assert.equal(ben.host.text(`${dirB}/${NFC('Prüfung')}.FAMD`), drawing('Freund'), 'the friend file is untouched')
    // The copy the friend got for a differently spelled own file is not sent back to the owner as a duplicate of their own ink.
    await sleep(1500)
    assert.deepEqual(ownerFiles().filter((path) => path.startsWith(`Pr/${NFC('Prüfung')} (Konflikt`) && path.endsWith('.famd')), [], 'the copy is not pushed back while unchanged')
    const friendCopy = [...ben.host.files.keys()].find((path) => path.includes('Konflikt') && ben.host.text(path) === drawing('Besitzer'))
    ben.host.put(friendCopy, drawing('Besitzer', 'Freund weiter'))
    ben.engine.notifyLocalChange()
    await until(() => ownerFiles().some((path) => path.endsWith('.famd') && path.includes('Konflikt')), 'once the friend changed the copy it is their file and is sent')
    // (That friend file is itself held back at the owner's, being another note of the name; the friend removes it again.)
    await until(() => held() === 2, 'the friend FAMD is held back at the owner')
    ben.host.files.delete(`${dirB}/${NFC('Prüfung')}.FAMD`)
    ben.engine.notifyLocalChange()
    await until(() => held() === 1, 'and no longer held once the friend deleted it')
    // Held, then free: the owner deletes her PDF; the friend's file arrives (it needs no new change on the friend's side).
    anna.host.files.delete(`Pr/${NFC('Prüfung')}.pdf`)
    anna.engine.notifyLocalChange()
    await until(() => [...anna.host.files.keys()].some((path) => anna.host.text(path) === 'FREUND NFD'), 'the held file arrives once its name is free')
    await until(() => held() === 0, 'nothing is held any more')
    // Held, then free after a restart: a new held file, the app restarts, then the name is freed.
    ben.host.put(`${dirB}/${NFC('Prüfung')}.Pdf`, 'FREUND SPAETER')
    ben.engine.notifyLocalChange()
    await until(() => held() === 1, 'the later file is held')
    anna.shares.dispose()
    const restarted = new (anna.shares.constructor)(anna.engine, new SyncApi(ORIGIN))
    restarted.attach(anna.host, anna.hooks)
    anna.shares = restarted
    restarted.start()
    await until(() => restarted.getState().shares.some((view) => view.id === id && view.held === 1), 'the held file is remembered after a restart')
    const arrived = [...anna.host.files.keys()].find((path) => anna.host.text(path) === 'FREUND NFD')
    anna.host.files.delete(arrived)
    anna.engine.notifyLocalChange()
    await until(() => [...anna.host.files.keys()].some((path) => anna.host.text(path) === 'FREUND SPAETER'), 'the held file arrives after the restart once the name is free')
    // A held file stays held until it is really written: a write that fails once (a full disk) loses nothing.
    anna.host.put(`Pr/${NFC('Prüfung')}.fanote`, archive('MEIN FANOTE'))
    ben.host.put(`${dirB}/${NFC('Prüfung')}.fanote`, archive('FREUND FANOTE'))
    ben.engine.notifyLocalChange()
    await until(() => restarted.getState().shares.find((view) => view.id === id)?.held === 1, 'the friend archive of the name is held')
    anna.host.files.delete(`Pr/${NFC('Prüfung')}.fanote`)
    anna.host.failWrites = 1
    anna.engine.notifyLocalChange()
    await until(() => anna.host.failWrites === 0, 'the write was tried and failed')
    await sleep(2500)
    assert.equal(anna.host.text(`Pr/${NFC('Prüfung')}.fanote`), null, 'the first write failed')
    assert.equal(restarted.getState().shares.find((view) => view.id === id)?.held, 1, 'and the file is still held')
    ben.engine.notifyLocalChange()
    anna.engine.notifyLocalChange()
    await until(() => anna.host.files.get(`Pr/${NFC('Prüfung')}.fanote`)?.bytes.join() === archive('FREUND FANOTE').join(), 'the held file arrives with the next pull')
    // A copy for a file whose name is taken under another spelling is written once: not again while a page is read again
    // (another file of the page waits because it is open), not once more for every edit of the friend.
    anna.host.put('Pr/Bild.PNG', 'MEIN BILD')
    anna.app.busy.add('Pr/Zweit.md')
    ben.host.put(`${dirB}/bild.png`, 'BILD V1')
    ben.host.put(`${dirB}/Zweit.md`, 'Zweite Notiz')
    ben.engine.notifyLocalChange()
    const bildCopies = () => [...anna.host.files.keys()].filter((path) => path.toLowerCase().startsWith('pr/bild (konflikt'))
    await until(() => bildCopies().length === 1, 'the differently spelled file arrives as one copy')
    for (let again = 0; again < 4; again += 1) { anna.engine.notifyLocalChange(); await sleep(400) }
    assert.equal(bildCopies().length, 1, 'a page that is read again does not write the copy again')
    for (const version of [2, 3, 4]) {
      ben.host.put(`${dirB}/bild.png`, `BILD V${version}`)
      ben.engine.notifyLocalChange()
      await until(() => bildCopies().length >= 1 && anna.host.text(bildCopies()[0]) === `BILD V${version}`, `edit ${version} replaces the untouched copy`)
    }
    assert.equal(bildCopies().length, 1, 'five edits do not give five copies')
    assert.equal(anna.host.text('Pr/Bild.PNG'), 'MEIN BILD')
    // The person worked on the copy: it is left alone and the next edit becomes a new copy.
    anna.host.put(bildCopies()[0], 'BILD V4, vom Besitzer bearbeitet')
    ben.host.put(`${dirB}/bild.png`, 'BILD V5')
    ben.engine.notifyLocalChange()
    await until(() => bildCopies().length === 2, 'a copy somebody worked on is not replaced')
    assert.ok(bildCopies().some((path) => anna.host.text(path) === 'BILD V4, vom Besitzer bearbeitet') && bildCopies().some((path) => anna.host.text(path) === 'BILD V5'))
    anna.app.busy.delete('Pr/Zweit.md')
    anna.engine.notifyLocalChange()
    await until(() => anna.host.text('Pr/Zweit.md') === 'Zweite Notiz', 'the file that waited arrives')
    // dotless i, long s: the same name as the plain letters; sharp s stays a different name (Windows keeps it apart).
    anna.host.put('Pr/Kisa.txt', 'MEIN KISA')
    anna.host.put('Pr/Musik.txt', 'MEIN MUSIK')
    anna.host.put('Pr/Strasse.txt', 'MEIN STRASSE')
    ben.host.put(`${dirB}/K\u0131sa.txt`, 'FREUND KISA')
    ben.host.put(`${dirB}/Mu\u017Fik.txt`, 'FREUND MUSIK')
    ben.host.put(`${dirB}/Stra\u00DFe.txt`, 'FREUND STRASSE')
    ben.engine.notifyLocalChange()
    await until(() => anna.host.text('Pr/Stra\u00DFe.txt') === 'FREUND STRASSE', 'sharp s is a different name and arrives as itself')
    await until(() => [...anna.host.files.keys()].some((path) => path.startsWith('Pr/K\u0131sa (Konflikt')) && [...anna.host.files.keys()].some((path) => path.startsWith('Pr/Mu\u017Fik (Konflikt')), 'dotless i and long s are the plain letters: copies')
    assert.equal(anna.host.text('Pr/Kisa.txt'), 'MEIN KISA')
    assert.equal(anna.host.text('Pr/Musik.txt'), 'MEIN MUSIK')
    assert.equal(anna.host.text('Pr/Strasse.txt'), 'MEIN STRASSE')
    // A name the system refuses does not stop the others: it is held, the rest of the page arrives.
    anna.host.refuseOddNames = true
    ben.host.put(`${dirB}/Ende.`, 'UNSCHREIBBAR')
    ben.host.put(`${dirB}/Danach.txt`, 'KOMMT AN')
    ben.engine.notifyLocalChange()
    await until(() => anna.host.text('Pr/Danach.txt') === 'KOMMT AN', 'the files after one that cannot be written arrive')
    await until(() => restarted.getState().shares.find((view) => view.id === id)?.held === 1, 'the refused name is held')
    anna.host.refuseOddNames = false
    anna.engine.notifyLocalChange()
    await until(() => anna.host.text('Pr/Ende.') === 'UNSCHREIBBAR', 'and arrives once it can be written')
    // Both sides changed a file and the shared version cannot be written (open in another program): the copy of the local
    // version is made once, not with every pull, not again after a restart; text the person writes meanwhile is kept too;
    // when the file is writable the shared version is at its path and the record is gone.
    const notePath = `Pr/${NFC('Prüfung')}.md`
    const mdCopies = () => [...anna.host.files.keys()].filter((path) => NFC(path).startsWith(`Pr/${NFC('Prüfung')} (Konflikt`) && path.endsWith('.md'))
    const copyTexts = () => mdCopies().map((path) => anna.host.text(path)).sort()
    const pulls = async (times) => { for (let again = 0; again < times; again += 1) { anna.engine.notifyLocalChange(); await sleep(1900) } }
    anna.host.lockedPath = notePath
    ben.host.put(`${dirB}/${NFC('Prüfung')}.md`, 'F1')
    ben.engine.notifyLocalChange()
    // F1 is on the server first. Else O1 can win there, and the friend's own version is then the copy, as it should be.
    await until(() => anna.host.lockedTries > 0, 'the shared version reaches the locked file')
    anna.host.put(notePath, 'O1')
    anna.engine.notifyLocalChange()
    await until(() => mdCopies().length === 1, 'a copy of the local version is made')
    await pulls(3)
    assert.deepEqual(copyTexts(), ['O1'], 'several pulls while the file is locked make one copy')
    assert.equal(anna.host.text(notePath), 'O1', 'the locked file is untouched')
    // A restart between two pulls makes no second copy.
    anna.shares.dispose()
    const again = new (anna.shares.constructor)(anna.engine, new SyncApi(ORIGIN))
    again.attach(anna.host, anna.hooks)
    anna.shares = again
    again.start()
    await until(() => again.getState().ready, 'the manager is back')
    await pulls(2)
    assert.deepEqual(copyTexts(), ['O1'], 'a restart does not make a second copy')
    // The person writes on: that text is kept as well (a new copy); a newer shared version meanwhile adds none.
    anna.host.put(notePath, 'O2')
    await pulls(2)
    assert.deepEqual(copyTexts(), ['O1', 'O2'], 'text written while the file is held is kept too')
    ben.host.put(`${dirB}/${NFC('Prüfung')}.md`, 'F2')
    ben.engine.notifyLocalChange()
    await pulls(3)
    assert.deepEqual(copyTexts(), ['O1', 'O2'], 'a newer shared revision makes no extra copy of the same text')
    // The copy of the current text is deleted by the person: the text has no copy any more, so one is written again before anything is overwritten.
    anna.host.files.delete(mdCopies().find((path) => anna.host.text(path) === 'O2'))
    await pulls(2)
    assert.deepEqual(copyTexts(), ['O1', 'O2'], 'a local text without any copy gets one again')
    anna.host.lockedPath = ''
    anna.engine.notifyLocalChange()
    await until(() => anna.host.text(notePath) === 'F2', 'the shared version is at its path once it is writable')
    await sleep(2500)
    assert.deepEqual(copyTexts(), ['O1', 'O2'], 'exactly the copies of what was written, nothing lost')
    assert.equal(Object.keys(again.persisted.shares[id].kept ?? {}).length, 0, 'the record is gone')
    await again.remove(id)
    await until(() => ben.shares.getState().shares.length === 0, 'the case test share is removed')
  }

  // ── A linked folder (a drive, a NAS) that is not reachable has no files in the scan: that is not a delete. ──
  {
    anna.host.put('Mappe/a.md', 'Immer da')
    anna.host.put('Mappe/Laufwerk/x.md', 'Auf dem Laufwerk')
    anna.host.put('Mappe/Laufwerk/y.md', 'Noch eine Datei')
    const folderId = await anna.shares.share({ path: 'Mappe', kind: 'folder', username: 'ben.k', permission: 'read' })
    const there = (name) => ben.host.text(`Mit mir geteilt/Anna_F/Mappe/${name}`)
    await until(() => there('Laufwerk/x.md') === 'Auf dem Laufwerk' && there('Laufwerk/y.md') && there('a.md'), 'the folder arrives')
    await sleep(1500)
    // The drive is unplugged: its files are gone from the scan. The share changes elsewhere meanwhile.
    const x = anna.host.files.get('Mappe/Laufwerk/x.md')
    const y = anna.host.files.get('Mappe/Laufwerk/y.md')
    anna.host.files.delete('Mappe/Laufwerk/x.md')
    anna.host.files.delete('Mappe/Laufwerk/y.md')
    anna.host.offlineFolders = ['Mappe/Laufwerk']
    anna.host.put('Mappe/a.md', 'Immer da, neu')
    anna.engine.notifyLocalChange()
    await until(() => there('a.md') === 'Immer da, neu', 'the refresh with the drive unplugged arrives')
    await sleep(800)
    assert.equal(there('Laufwerk/x.md'), 'Auf dem Laufwerk', 'the friend keeps the notes of an unplugged drive')
    assert.equal(there('Laufwerk/y.md'), 'Noch eine Datei')
    // Control: the same loss without the drive being reported unreachable is a delete (the owner removed the files).
    anna.host.offlineFolders = []
    anna.host.put('Mappe/a.md', 'Immer da, nochmal')
    anna.engine.notifyLocalChange()
    await until(() => there('Laufwerk/x.md') === null && there('Laufwerk/y.md') === null, 'without the unavailable report the delete arrives')
    assert.ok(x && y)
    await anna.shares.remove(folderId)
    await until(() => ben.shares.getState().shares.length === 0, 'the folder test share is removed')
  }

  // ── A create that timed out after the server made the account: the retry starts with cloud sync off, like a new account ──
  {
    const dora = createDevice('dora-laptop')
    await dora.engine.start()
    const realRegister = dora.engine.api.register.bind(dora.engine.api)
    let cutOff = true
    dora.engine.api.register = async (body) => {
      const result = await realRegister(body)
      if (cutOff) { cutOff = false; throw new SyncApiError(0, 'Zeitüberschreitung') }
      return result
    }
    await assert.rejects(() => dora.engine.createAccount({ username: 'Dora_T' }), (error) => error instanceof SyncApiError && error.status === 0)
    assert.equal(dora.settings.vaultSync, true, 'nothing changed yet')
    await dora.engine.createAccount({ username: 'Dora_T' })
    assert.equal(dora.engine.getState().account?.username, 'Dora_T', 'the retry signs in with the stored device key')
    assert.equal(dora.settings.vaultSync, false, 'cloud sync is off until the user turns it on')
    // An account with a username that has not published its sharing key yet: the lookup says so, so the app can tell what to do.
    const { readFileSync: readText, writeFileSync: writeText } = await import('node:fs')
    for (const accountId of (await import('node:fs')).readdirSync(join(dataDirectory, 'accounts'))) {
      const file = join(dataDirectory, 'accounts', accountId, 'account.json')
      const account = JSON.parse(readText(file, 'utf8'))
      if (account.username === 'Dora_T') { delete account.userKey; writeText(file, JSON.stringify(account)) }
    }
    await assert.rejects(() => ben.shares.lookup('@dora_t'), (error) => error instanceof SyncApiError && error.status === 404 && error.body?.code === 'no-sharing-key')
    await assert.rejects(() => ben.shares.lookup('nobody_at_all'), (error) => error instanceof SyncApiError && error.status === 404 && error.body?.code === undefined)
  }

  // ── Spam control: first-time senders need approval; decline plus block ──
  const cleo = createDevice('cleo-laptop')
  await cleo.engine.start()
  await cleo.engine.createAccount({ username: 'Cleo_Spam' })
  cleo.shares.start()
  await until(() => cleo.shares.getState().ready, 'sender ready')
  cleo.host.put('Werbung.md', 'Kauf jetzt!')
  const spamId = await cleo.shares.share({ path: 'Werbung.md', kind: 'note', username: 'Ben.K', permission: 'read' })
  await until(() => ben.shares.getState().pending.length === 1, 'an unknown sender waits for approval')
  assert.equal(ben.host.text('Mit mir geteilt/Cleo_Spam/Werbung/Werbung.md'), null)
  await ben.shares.respond(spamId, false, true)
  assert.deepEqual(ben.shares.getState().blocked, ['Cleo_Spam'])
  assert.equal(ben.shares.getState().shares.length, 0)
  const noticed = ben.events.incoming.length
  assert.ok(await cleo.shares.share({ path: 'Werbung.md', kind: 'note', username: 'Ben.K', permission: 'read' }), 'the sender gets no hint about the block')
  await sleep(300)
  assert.equal(ben.shares.getState().shares.length, 0, 'a blocked sender reaches nobody')
  assert.equal(ben.events.incoming.length, noticed)
  await ben.shares.unblock('Cleo_Spam')
  assert.deepEqual(ben.shares.getState().blocked, [])

  // ── The owner sees an answer by herself, also without the push channel ──
  {
    const sent = () => cleo.shares.getState().shares.filter((share) => share.role === 'owner')
    assert.deepEqual(cleo.events.declined.map((share) => [share.name, share.peer]), [['Werbung', 'Ben.K']], 'one notice for the request Ben answered, none for the one the block refused')
    for (const share of sent()) await cleo.shares.remove(share.id)
    const id = await cleo.shares.share({ path: 'Werbung.md', kind: 'note', username: 'Ben.K', permission: 'edit' })
    assert.equal(sent()[0].status, 'pending')
    // A proxy that holds back event streams: the request to /events never gets an answer, everything else works.
    cleo.shares.dispose()
    const openEvents = cleo.shares.api.openEvents
    cleo.shares.api.openEvents = (_session, signal) => new Promise((_resolve, reject) => { signal.addEventListener('abort', () => reject(new Error('aborted'))) })
    cleo.shares.start()
    await until(() => sent().length === 1, 'sender is back')
    const stopWatching = cleo.shares.watch()
    await until(() => ben.shares.getState().pending.length === 1, 'Ben is asked')
    await ben.shares.respond(id, false)
    await until(() => sent()[0].status === 'declined', 'an open list shows the decline without the push channel', 8000)
    assert.equal(cleo.shares.getState().live, false)
    assert.equal(cleo.events.declined.length, 2)
    // Sharing again takes the place of the declined entry and keeps its permission; Ben is asked again.
    const again = await cleo.shares.share({ path: 'Werbung.md', kind: 'note', username: 'Ben.K', permission: sent()[0].permission, replaces: id })
    assert.deepEqual(sent().map((share) => [share.id, share.status, share.permission]), [[again, 'pending', 'edit']])
    await until(() => ben.shares.getState().pending[0]?.id === again, 'Ben is asked again')
    await cleo.shares.remove(again)
    await until(() => ben.shares.getState().pending.length === 0, 'the withdrawn request is gone')
    stopWatching()
    cleo.shares.dispose()
    cleo.shares.api.openEvents = openEvents
    cleo.shares.start()
    await until(() => cleo.shares.getState().live, 'push channel is back')
  }

  // ── Existing accounts keep working and can opt in to sharing ──────────
  const old = createDevice('old-laptop')
  await old.engine.start()
  await old.engine.register('legacy@example.org', 'ein altes passwort 77')
  assert.equal(old.engine.getState().account.username, null)
  assert.equal(old.settings.vaultSync, true, 'accounts that already existed keep cloud sync as it was')
  assert.equal(await old.engine.sharingIdentity(), null)
  await old.engine.claimUsername('Old_Olga')
  assert.equal(old.engine.getState().account.username, 'Old_Olga')
  assert.ok(await old.engine.sharingIdentity())
  await old.engine.logout()
  await old.engine.login('legacy@example.org', 'ein altes passwort 77')
  await old.engine.logout()
  await old.engine.login('old_olga', 'ein altes passwort 77')
  assert.equal(old.engine.getState().account.username, 'Old_Olga')

  // A device-key account can add a password; the key stops being the way in.
  await anna.engine.changePassword('', 'jetzt mit passwort 99')
  assert.equal(anna.engine.getState().account.credential, 'password')
  assert.equal((await anna.engine.deviceKeyAccounts()).length, 0)
  await anna.engine.logout()
  await anna.engine.login('Anna_F', 'jetzt mit passwort 99')
  assert.equal(anna.engine.getState().account.username, 'Anna_F')

  // ── Night client UI round 1 ──────────────────────────────────────────
  // N1-C1: the hidden repeat password must not block a device-key account (compare only a set password; clear the repeat with it).
  const syncSettings = read('src/components/SyncSettingsSection.tsx')
  assert.ok(syncSettings.includes("mode === 'register' && password && password !== passwordRepeat"))
  assert.ok(syncSettings.includes("if (!event.target.value) setPasswordRepeat('')"))
  // N1-C3: a retried folder join skips notes that exist already and the half-written one is trashed.
  const { joinedShareNotePath } = await vite.ssrLoadModule('/src/lib/sync/shareEdit.ts')
  const joinedBindings = [
    { shareId: 's1', sharePath: 'A.md', vaultPath: 'Ordner/A.md' },
    { shareId: 's2', sharePath: 'B.md', vaultPath: 'Ordner/B.md' },
  ]
  assert.equal(joinedShareNotePath(joinedBindings, 's1', 'A.md'), 'Ordner/A.md')
  assert.equal(joinedShareNotePath(joinedBindings, 's1', 'B.md'), null)
  assert.equal(joinedShareNotePath([], 's1', 'A.md'), null)
  const appSource = read('src/App.tsx')
  assert.ok(appSource.includes('joinedShareNotePath([...publicShareLive.following(), ...shareJoinDoneRef.current]'))
  assert.ok(appSource.includes('window.fanotes.trashEntry(target).catch'))
  // N1-C4: leaving the shared notes ends the session and the presence header.
  assert.match(appSource, /No open note belongs to the share session any more[\s\S]{0,500}setSharePeople\(null\)[\s\S]{0,200}session\.leave\(\)/u)

  // ── Wiring ───────────────────────────────────────────────────────────
  assert.ok(read('electron/sync.cjs').includes("'device-keys'"))
  assert.ok(read('electron/preload.cjs').includes('secretsProtected: true'))
  assert.ok(read('src/App.tsx').includes('userShares.start()'))
  assert.ok(read('src/components/SyncSettingsSection.tsx').includes('Ohne Passwort/E-Mail ist dein Konto weg, wenn du dieses Gerät verlierst.'))
  assert.ok(read('src/components/SharedWithMePanel.tsx').includes('Mit mir geteilt'))
  assert.ok(read('src/components/ShareWithUserDialog.tsx').includes('Nur lesen'))

  const failed = (await Promise.all(scenes)).filter((result) => result.code !== 0)
  assert.equal(failed.length, 0, failed.map((result) => `scene ${result.name}: ${result.output}`).join('\n'))
  console.log('account and share checks passed')
} finally {
  for (const device of devices) {
    try { device.shares.dispose() } catch { /* ignore */ }
    try { device.engine.dispose() } catch { /* ignore */ }
  }
  await vite.close()
  httpServer.closeAllConnections?.()
  httpServer.close()
  rmSync(dataDirectory, { recursive: true, force: true })
  setTimeout(() => process.exit(process.exitCode ?? 0), 50).unref()
}
