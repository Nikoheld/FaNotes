// The sync brings a PDF, a note and their `X.famd` one after the other. Until all of them are here nobody can say whose the
// handwriting is (docs/FANOTE_FORMAT.md 11.3, `pending`): the engine tells the host which files of such a name are still on
// their way, before it writes the first of them, and takes one off the list when it is done with it or gives it up: nothing
// waits for a file that does not come. Real server module and engine, in-memory vaults, the app's own list on the disk
// (electron/sync-arriving.cjs) and its own rule (electron/famdOwners.mjs). Made-up files only.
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
const { emptyFamdPayload, parseFamd, serializeFamd, stripFamdPayload } = createRequire(import.meta.url)('../electron/famd.cjs')
const { createFamdOwners } = await import('../electron/famdOwners.mjs')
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
const { createWebFamdOwners } = await vite.ssrLoadModule('/src/lib/famdOwnerWeb.ts')

/** The names of a disk that takes `Plan`, `plan` and both Unicode forms for one file and keeps the spelling it was made with. */
class FoldingMap extends Map {
  names = new Map()
  key(path) { return path.normalize('NFC').toLowerCase() }
  get(path) { return super.get(this.names?.get(this.key(path)) ?? path) }
  has(path) { return super.has(this.names?.get(this.key(path)) ?? path) }
  set(path, file) { const name = this.names?.get(this.key(path)) ?? path; this.names?.set(this.key(path), name); return super.set(name, file) }
  delete(path) { const name = this.names.get(this.key(path)) ?? path; this.names.delete(this.key(path)); return super.delete(name) }
}
const createHost = (id, folds = false) => {
  const files = folds ? new FoldingMap() : new Map(), state = new Map()
  let secrets = null, clock = 1_700_000_000_000
  const directory = join(dataDirectory, `device-${id}`), folder = () => host.folder
  const list = createArrivingFiles({ directory: () => directory })
  const vaultId = createHash('sha256').update(directory).digest('hex').slice(0, 32)
  const host = {
    files, list, folder: 'S',
    /** Open for drawing, or with something unsaved. */
    busy: new Set(),
    /** Another program gives the files of the folder the other spelling of their names. */
    respell: (form) => { for (const [path, file] of [...files]) { files.delete(path); files.set(path.normalize(form), file) } },
    onRefuse: () => undefined,
    /** What the app would be told about the folder at each write. */
    seen: [],
    /** Every list the app was told. */
    told: [],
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
      host.onStep()
      return { path, size: bytes.byteLength, mtimeMs: files.get(path).mtimeMs }
    },
    /** Held open by another program. */
    locked: null,
    remove: async (path) => { if (host.locked === path) throw new Error('EBUSY: resource busy or locked'); files.delete(path); host.onStep() },
    // An older, longer list takes longer: it must not be the one that is kept in the end.
    arriving: async (paths, vault) => { if (host.full) throw new Error('ENOSPC'); if (paths.length) await new Promise((resolve) => setTimeout(resolve, 40)); host.told.push(paths); await list.set(vault, paths) },
    /** The device as it is now: files, saved state and sign-in, for another start from here. */
    copyTo: (other) => { for (const [path, file] of files) other.files.set(path, { ...file }); other.vaultId = host.vaultId; other.restore(new Map(state), secrets) },
    restore: (saved, login) => { for (const [vault, json] of saved) state.set(vault, json); secrets = login },
    /** Called after each thing that is on the disk. */
    onStep: () => undefined,
    readState: async (vault) => state.get(vault) ?? null,
    writeState: async (vault, json) => { if (json === null) state.delete(vault); else state.set(vault, json); host.onStep() },
    readSecrets: async () => secrets,
    writeSecrets: async (json) => { secrets = json },
    waiting: () => list.namesIn(directory, folder()).sort(),
    afterRestart: () => createArrivingFiles({ directory: () => directory }).namesIn(directory, folder()).sort(),
    /** What the app does with the handwriting of this note or PDF now: null is "as ever". */
    ask: async (path, restarted = false) => {
      const names = restarted ? createArrivingFiles({ directory: () => directory }) : list
      const owners = createFamdOwners({
        namesIn: async (dir) => [...files.keys()].filter((file) => file.startsWith(`${dir}/`)).map((file) => file.slice(dir.length + 1)),
        statOf: async (file) => (files.has(file) ? { mtimeMs: files.get(file).mtimeMs, size: files.get(file).bytes.byteLength } : null),
        readText: async (file) => host.text(file),
        readBytes: async (file) => files.get(file).bytes,
        writeNew: async () => assert.fail('nothing is copied by looking'),
        pendingIn: (dir) => names.namesIn(directory, dir),
        parseFamd, stripFamdPayload, sha256: async (bytes) => createHash('sha256').update(bytes).digest('hex'),
      })
      return owners.ask(path)
    },
  }
  return host
}
const createEngine = (host, name, platform = 'linux') => {
  // `hold(method, route, size)`: a promise the request waits for, or an error; `spoil`: files come broken from the server.
  host.net = { hold: null, spoil: false, automatic: false }
  const wire = async (url, init = {}) => {
    const route = new URL(url).pathname.replace('/api/v1/sync', ''), method = init.method ?? 'GET'
    await host.net.hold?.(method, route, init.body?.size ?? init.body?.byteLength ?? init.body?.length ?? 0)
    const response = await fetch(url, init)
    if (!host.net.spoil || method !== 'GET' || !route.startsWith('/files/')) return response
    const bytes = new Uint8Array(await response.arrayBuffer())
    bytes[bytes.length - 1] ^= 1
    return new Response(bytes, { status: response.status, headers: response.headers })
  }
  const engine = new SyncEngine(new SyncApi(origin, wire))
  engine.attach(host, { platform, deviceName: () => name, automatic: () => host.net.automatic, isPathBusy: (path) => host.busy.has(path), excludedPrefixes: () => [], onApplied: () => undefined, onConflict: () => undefined, onRemoteNotice: () => undefined, vaultSync: () => true, setVaultSync: () => undefined })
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
  const firstTries = hostB.seen.filter(({ path }, at) => hostB.seen.findIndex((other) => other.path === path) === at)
  for (const { path, waits } of firstTries) {
    assert.ok(waits.includes('X.famd'), `${path}: the handwriting is known to be on its way`)
    assert.ok(path === 'S/Allein.md' || waits.includes(path.slice(2)), `${path} is on the list while it is written`)
    assert.ok(!waits.includes('Allein.md'), 'a name nobody shares is not on it')
  }
  assert.equal(hostB.text('S/X.famd'), null)
  assert.deepEqual(hostB.waiting(), [], 'a file the sync gives up holds nothing up')
  assert.deepEqual(hostB.afterRestart(), [], 'also after the app was closed')
  hostB.refuse = null
  await B.syncNow()
  await B.syncNow()
  assert.equal(hostB.text('S/X.famd'), 'Handschrift')
  assert.deepEqual(hostB.waiting(), [], 'everything is here: nothing waits any more')
  assert.deepEqual(hostB.afterRestart(), [])

  // A newer version of what is here: whose it is stands, and nothing waits.
  hostB.told.length = 0
  hostA.put('S/X.famd', 'Handschrift, weiter geschrieben')
  hostA.put('S/X.md', '# X\n\nText der Notiz, laenger.\n')
  await A.syncNow()
  await B.syncNow()
  assert.equal(hostB.text('S/X.famd'), 'Handschrift, weiter geschrieben')
  assert.deepEqual(hostB.told.flat(), [])

  // A list that cannot be kept: nothing of such a name is written.
  for (const extension of ['md', 'pdf', 'famd']) hostA.put(`S/Voll.${extension}`, `Voll ${extension}`)
  await A.syncNow()
  hostB.full = true
  hostB.seen.length = 0
  await B.syncNow().catch(() => undefined)
  assert.deepEqual(hostB.seen, [], 'nothing is written without the list')
  hostB.full = false
  await B.syncNow()
  await B.syncNow()
  assert.equal(hostB.text('S/Voll.famd'), 'Voll famd')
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
  for (const { path, waits } of mapped.filter(({ path }, at) => mapped.findIndex((other) => other.path === path) === at)) {
    assert.ok(waits.includes('.fnw-Wer？.famd') && waits.includes(path.slice(2)), `${path}: on the list by its name on this disk`)
    assert.ok(!waits.some((name) => name.includes('?')), 'not by the name on the server')
  }
  assert.deepEqual(hostW.waiting(), [])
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
  assert.deepEqual(hostW.seen, [{ path: 'S/.fnw-Wer？.famd', waits: [] }])
  assert.deepEqual(hostW.waiting(), [])

  // The other Unicode form: the record follows the file during the pull, and the list is asked for the folder
  // in both forms.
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
  for (const seen of hostB.seen) assert.deepEqual(seen, { path: nfd('Fächer/Prüfung.famd'), waits: [] })
  assert.deepEqual(hostB.waiting(), [])
  await hostB.list.set(await hostB.vaultId(), [nfd('Fächer/Prüfung.famd')])
  assert.deepEqual(hostB.waiting(), [nfd('Prüfung.famd')], 'the folder in one form')
  hostB.folder = nfd('Fächer')
  assert.deepEqual(hostB.waiting(), [nfd('Prüfung.famd')], 'the folder in its other form')
  await hostB.list.set(await hostB.vaultId(), [])
  // Its name changes back after the pull looked: the push finds it.
  hostB.onRefuse = () => hostB.respell('NFC')
  await B.syncNow().catch(() => undefined)
  assert.equal(hostB.text(nfc('Fächer/Prüfung.famd')), 'Prüfung famd')
  assert.deepEqual(hostB.waiting(), [])
  hostB.refuse = null
  await B.syncNow()
  await B.syncNow()
  assert.equal(hostB.text(nfc('Fächer/Prüfung.famd')), 'Prüfung famd, weiter')
  assert.equal(hostB.text(nfd('Fächer/Prüfung.famd')), null, 'no second file')
  assert.deepEqual(hostB.waiting(), [])
  // A new file from elsewhere for a folder that is here in the other form counts with the PDF and the note there.
  assert.deepEqual(openNames([nfc('Fächer/Prüfung.famd')], [nfd('Fächer/Prüfung.pdf'), nfd('Fächer/Prüfung.md')]), [nfc('Fächer/Prüfung.famd')])

  // From here on real handwriting, and the app's own rule asked on each device.
  const AT = '2026-11-01T08:00:00.000Z', LAYOUT = { pageWidth: 900, pageHeights: [1273] }
  const points = Array.from({ length: 12 }, (_, k) => ({ x: 0.2 + k * 0.01, y: 0.1, t: k * 8, pressure: 0.5 }))
  const inkOf = (id, text = `<!-- fanotes-ink:${id} -->\n`, layout = true) => serializeFamd(text, { ...emptyFamdPayload(AT), ink: { schemaVersion: 1, id, title: id, paperStyle: 'blank', sourceWidth: 900, sourceHeight: 1273, createdAt: AT, updatedAt: AT, ...(layout ? { pdfLayout: LAYOUT } : {}), strokes: [{ color: '#2457d6', baseWidth: 3, pressureEnabled: false, brush: 'fineliner', purpose: 'handwriting', points }] } })
  const words = (name) => `# ${name}\n\nDie Zelle hat einen Kern.\n`
  const BIG = 9 * 1024 * 1024
  const bigFile = (seed) => { const bytes = new Uint8Array(BIG); for (let at = 0; at < BIG; at += 1) bytes[at] = (Math.imul(at, 2654435761) + seed * 977 + (at >> 9)) & 255; bytes.set(new TextEncoder().encode('%PDF-1.4 ')); return bytes }
  const putBig = (host, path, seed) => { host.put(path, ''); host.files.get(path).bytes = bigFile(seed) }
  const until = async (check, what) => { for (const end = Date.now() + 15_000; !await check();) { if (Date.now() > end) assert.fail(`timed out: ${what}`); await new Promise((resolve) => setTimeout(resolve, 10)) } }
  const gate = () => { let open; const shut = new Promise((resolve) => { open = resolve }); return { shut, open } }
  const usual = async (host, path, why) => { const asked = await host.ask(path); assert.ok(!asked || (asked.row.show === 'famd' && asked.row.write === 'famd'), `${why}: ${JSON.stringify(asked && [asked.answer.outcome, asked.row.show, asked.row.write])}`) }
  const untouched = async (host, note, why) => { const asked = await host.ask(note); assert.ok(asked, `${why}: the question is asked`); assert.equal(asked.row.writeText, 'md', `${why}: a word typed in the note stays out of the handwriting`) }
  const again = async (engine, times = 5) => { for (let time = 0; time < times; time += 1) await engine.syncNow() }

  hostB.folder = 'S'
  // The express lane: small files come in beside a big transfer. It names all that is new before its first write, also the big
  // PDF that it leaves for the next pull, and the end of a pull that did not list that PDF does not forget it.
  for (const way of ['up', 'down']) {
    const film = gate(), name = `Eil${way}`
    let moving = false
    if (way === 'up') putBig(hostB, 'S/Film-up.mp4', 1)
    else { putBig(hostA, 'S/Film-down.mp4', 2); await A.syncNow() }
    hostB.net.hold = (method, route, size) => { if (route.startsWith('/files/') && (way === 'up' ? size > 1024 * 1024 : method === 'GET') && !moving) { moving = true; return film.shut } if (way === 'up' && /PATCH|PUT/u.test(method) && size > 1024 * 1024) { moving = true; return film.shut } return null }
    const cycle = B.syncNow()
    await until(() => moving, `the film moves ${way}`)
    hostA.put(`S/${name}.md`, words(name))
    hostA.put(`S/${name}.famd`, inkOf(`ink-${name}`, undefined, false))
    putBig(hostA, `S/${name}.pdf`, 3)
    await A.syncNow()
    hostB.seen.length = 0
    hostB.net.automatic = true
    B.remoteChanged(null)
    hostB.net.automatic = false
    await until(() => hostB.files.has(`S/${name}.famd`) && hostB.files.has(`S/${name}.md`), 'the small files pass the film')
    const came = hostB.seen.filter(({ path }) => path.startsWith(`S/${name}.`))
    assert.ok(came.length >= 2)
    for (const { path, waits } of came) assert.ok(waits.includes(`${name}.pdf`) && waits.includes(path.slice(2)), `${way} ${path}: ${waits}`)
    if (!hostB.files.has(`S/${name}.pdf`)) {
      await until(() => hostB.waiting().length < 2 || hostB.files.has(`S/${name}.pdf`), 'what is here is off the list')
      assert.deepEqual(hostB.waiting(), [`${name}.pdf`], `${way}: only the PDF is missing`)
      await untouched(hostB, `S/${name}.md`, `${way}, beside the film`)
    }
    film.open()
    await cycle
    if (!hostB.files.has(`S/${name}.pdf`)) assert.deepEqual(hostB.waiting(), [`${name}.pdf`], `${way}: the pull that did not list it leaves it on the list`)
    hostB.net.hold = null
    await again(B, 2)
    assert.equal(hostB.files.get(`S/${name}.pdf`).bytes.byteLength, BIG)
    assert.deepEqual(hostB.waiting(), [])
  }

  // The server does not know the PDF yet: the other device still sends it. The file says it was made on a PDF, and that is enough.
  {
    const sending = gate()
    let big = false
    hostA.put('S/Spaet.md', words('Spaet'))
    hostA.put('S/Spaet.famd', inkOf('ink-spaet'))
    putBig(hostA, 'S/Spaet.pdf', 4)
    hostA.net.hold = (method, route, size) => { if (size > 1024 * 1024) { big = true; return sending.shut } return null }
    const cycle = A.syncNow()
    await until(() => big, 'the PDF is being sent')
    hostB.told.length = 0
    // The two small files may still be on their way to the server beside it.
    await until(async () => { await B.syncNow(); return hostB.files.has('S/Spaet.md') && hostB.files.has('S/Spaet.famd') }, 'the small files are here')
    assert.deepEqual(['md', 'famd', 'pdf'].map((extension) => hostB.files.has(`S/Spaet.${extension}`)), [true, true, false], 'the case is the one meant')
    assert.deepEqual(hostB.told.flat().filter((path) => path.includes('Spaet.pdf')), [], 'nobody could name it')
    const held = await hostB.ask('S/Spaet.md')
    assert.deepEqual([held.answer.owner, held.row.writeText, held.row.write], ['pdf', 'md', 'refused'])
    // A word typed there while this device is offline: the note alone changes.
    const before = hostB.text('S/Spaet.famd')
    hostB.net.hold = () => { throw new TypeError('fetch failed') }
    hostB.put('S/Spaet.md', `${words('Spaet')}\nEin Wort.\n`)
    await B.syncNow().catch(() => undefined)
    await untouched(hostB, 'S/Spaet.md', 'offline')
    hostB.net.hold = null
    sending.open()
    await cycle
    hostA.net.hold = null
    await again(B, 2)
    await again(A, 2)
    for (const host of [hostA, hostB]) {
      assert.equal(host.text('S/Spaet.famd'), before)
      assert.ok(host.text('S/Spaet.md').includes('Ein Wort.'))
      await usual(host, 'S/Spaet.pdf', 'the PDF has its ink')
    }
  }

  // Entries the sync never takes. The PDF's ink was shown, and stays so, during those syncs and after them.
  const never = async (host, engine, pdf, why, times = 6) => {
    for (let time = 0; time < times; time += 1) {
      host.told.length = 0
      await engine.syncNow()
      assert.deepEqual(host.told.flat(), [], `${why}, sync ${time + 1}: nothing waits`)
      assert.deepEqual([host.waiting(), host.afterRestart()], [[], []], why)
      await usual(host, pdf, `${why}, sync ${time + 1}`)
    }
  }
  const hostM = createHost('m')
  const M = createEngine(hostM, 'M', 'darwin')
  for (const [extension, content] of [['md', words('Biologie')], ['famd', inkOf('ink-bio')], ['pdf', '%PDF-1.4 made up']]) hostA.put(`S/Biologie.${extension}`, content)
  await A.syncNow()
  await M.start()
  await M.login('owner@example.com', 'korrektes pferd batterie')
  await again(M, 2)
  await usual(hostM, 'S/Biologie.pdf', 'before')
  hostA.put('S/biologie.md', '# klein geschrieben\n')
  await A.syncNow()
  await never(hostM, M, 'S/Biologie.pdf', 'a second spelling this disk cannot hold')
  assert.equal(hostM.text('S/biologie.md'), null, 'it was put off, the case is the one meant')
  // A new version of the note comes broken from the server, again and again.
  hostA.put('S/Biologie.md', `${words('Biologie')}\nWeiter.\n`)
  await A.syncNow()
  hostM.net.spoil = true
  await never(hostM, M, 'S/Biologie.pdf', 'a version that arrives broken')
  assert.equal(hostM.text('S/Biologie.md'), words('Biologie'))
  // A note that was never here comes broken: the PDF and its ink are alone, as they were.
  hostM.net.spoil = false
  hostA.put('S/Kaputt.pdf', '%PDF-1.4 made up, too')
  hostA.put('S/Kaputt.famd', inkOf('ink-kaputt'))
  await A.syncNow()
  await again(M, 2)
  hostA.put('S/Kaputt.md', words('Kaputt'))
  await A.syncNow()
  hostM.net.spoil = true
  await M.syncNow()
  await never(hostM, M, 'S/Kaputt.pdf', 'a new note that arrives broken')
  assert.equal(hostM.text('S/Kaputt.md'), null)
  hostM.net.spoil = false
  await again(M, 2)
  assert.ok(hostM.text('S/Biologie.md').includes('Weiter.') && hostM.text('S/Kaputt.md') === words('Kaputt'), 'whole again: both come')
  await never(hostM, M, 'S/Kaputt.pdf', 'and after that', 2)

  // Broken off in the middle, at each of the three files, and closed there: what is here decides, and only a PDF that is missing
  // is remembered. Copied in by hand meanwhile, it has its ink.
  for (const missing of ['md', 'famd', 'pdf']) {
    const name = `Ab${missing}`
    for (const [extension, content] of [['md', words(name)], ['famd', inkOf(`ink-${name}`)], ['pdf', '%PDF-1.4 made up']]) if (extension !== missing) hostA.put(`S/${name}.${extension}`, content)
    await A.syncNow()
    hostA.put(`S/${name}.${missing}`, { md: words(name), famd: inkOf(`ink-${name}`), pdf: `%PDF-1.4 ${name}` }[missing])
    // Both parts are listed in one pull; the file that comes last here never does.
    const listed = new Set()
    hostM.net.hold = (method, route) => { if (method !== 'GET' || !route.startsWith('/files/')) return null; listed.add(route); if (listed.size < 3) return null; throw new TypeError('fetch failed') }
    await A.syncNow()
    await M.syncNow().catch(() => undefined)
    const lacks = ['md', 'famd', 'pdf'].filter((extension) => !hostM.files.has(`S/${name}.${extension}`))
    assert.equal(lacks.length, 1, `${name}: broken off with one missing (${lacks})`)
    for (const restarted of [false, true]) {
      const waits = restarted ? hostM.afterRestart() : hostM.waiting()
      assert.deepEqual(waits, lacks[0] === 'pdf' ? [`${name}.pdf`] : [], `${name}, restarted ${restarted}`)
      if (lacks[0] === 'pdf') await untouched(hostM, `S/${name}.md`, name)
      else assert.equal((await hostM.ask(`S/${name}.pdf`, restarted))?.entry.pending, undefined, `${name}: the rule goes by the files that are here, restarted ${restarted}`)
    }
    // Offline for good.
    hostM.net.hold = () => { throw new TypeError('fetch failed') }
    for (let time = 0; time < 3; time += 1) await M.syncNow().catch(() => undefined)
    if (lacks[0] === 'pdf') {
      hostM.put(`S/${name}.pdf`, hostA.text(`S/${name}.pdf`))
      for (const restarted of [false, true]) { const asked = await hostM.ask(`S/${name}.pdf`, restarted); assert.deepEqual([asked.row.show, asked.row.write], ['famd', 'famd'], `${name}: copied in by hand, restarted ${restarted}`) }
    }
    hostM.net.hold = null
    await again(M, 3)
    assert.deepEqual(['md', 'famd', 'pdf'].filter((extension) => !hostM.files.has(`S/${name}.${extension}`)), [])
    assert.deepEqual(hostM.waiting(), [])
    await usual(hostM, `S/${name}.pdf`, `${name}: all here`)
  }

  // An older version trashes the note and takes the PDF's handwriting along: here it stays with the PDF, and goes back.
  const trash = (host, engine, path, along) => { for (const file of [path, ...along]) host.files.delete(file); engine.markGone(path, along) }
  const kept = inkOf('ink-alt')
  // A PDF with a pasted picture and nothing drawn, and a note with a picture of its own.
  const picture = '<!-- fanotes-worksheet:bild-1 -->\n'
  for (const [name, famd] of [['AltNotiz', kept], ['AltPdf', inkOf('ink-altpdf')], ['AltNach', inkOf('ink-altnach')], ['AltEigen', inkOf('ink-alteigen', words('AltEigen'), false)], ['AltAllein', inkOf('ink-altallein', undefined, false)], ['AltBild', picture], ['AltBildNotiz', `${words('AltBildNotiz')}${picture}`]]) {
    hostA.put(`S/${name}.md`, name === 'AltBildNotiz' ? famd : words(name)); hostA.put(`S/${name}.famd`, famd)
    if (name !== 'AltAllein') hostA.put(`S/${name}.pdf`, `%PDF-1.4 ${name}`)
  }
  await A.syncNow()
  B.inkDeleteWaitMs = 1500
  await again(B, 2)
  trash(hostA, A, 'S/AltNotiz.md', ['S/AltNotiz.famd'])
  trash(hostA, A, 'S/AltPdf.pdf', ['S/AltPdf.famd'])
  trash(hostA, A, 'S/AltNach.md', ['S/AltNach.famd'])
  trash(hostA, A, 'S/AltEigen.md', ['S/AltEigen.famd'])
  trash(hostA, A, 'S/AltAllein.md', ['S/AltAllein.famd'])
  for (const name of ['AltBild', 'AltBildNotiz']) trash(hostA, A, `S/${name}.md`, [`S/${name}.famd`])
  await A.syncNow()
  await B.syncNow()
  const here = (host, name) => ['md', 'famd', 'pdf'].filter((extension) => host.files.has(`S/${name}.${extension}`)).join()
  assert.equal(here(hostB, 'AltNotiz'), 'famd,pdf', 'the handwriting stays with the PDF')
  assert.equal(here(hostB, 'AltPdf'), 'md', 'the PDF itself was trashed: its handwriting goes with it')
  assert.equal(here(hostB, 'AltEigen'), 'pdf', 'what is certainly the note\'s goes with the note')
  assert.equal(here(hostB, 'AltAllein'), '', 'a note without a PDF is as ever')
  assert.equal(here(hostB, 'AltBild'), 'famd,pdf', 'the pictures stay with the PDF')
  assert.equal(here(hostB, 'AltBildNotiz'), 'pdf', 'the pictures of the note go with the note')
  assert.equal(here(hostA, 'AltNotiz'), 'pdf', 'not sent back while the delete of the PDF may still come')
  await usual(hostB, 'S/AltNotiz.pdf', 'shown and writable meanwhile')
  // Of the third one the PDF goes a moment later.
  trash(hostA, A, 'S/AltNach.pdf', [])
  await A.syncNow()
  await again(B, 2)
  assert.equal(here(hostB, 'AltNach'), '', 'the PDF went after its handwriting: both are gone')
  await new Promise((resolve) => setTimeout(resolve, 1600))
  await again(B, 2)
  await again(A, 2)
  await again(B, 3)
  for (const host of [hostA, hostB]) {
    assert.equal(here(host, 'AltNotiz'), 'famd,pdf', 'back on both')
    assert.equal(host.text('S/AltNotiz.famd'), kept, 'every byte')
    assert.deepEqual([here(host, 'AltBild'), host.text('S/AltBild.famd')], ['famd,pdf', picture], 'the pictures too')
    assert.deepEqual([here(host, 'AltPdf'), here(host, 'AltNach'), here(host, 'AltEigen'), here(host, 'AltAllein')], ['md', '', 'pdf', ''])
  }
  // The page is open for drawing here all the time. What stays anyway is sent although it is; what would go waits until it is closed.
  for (const [name, famd] of [['OffenNeu', kept], ['OffenAlt', kept], ['OffenEigen', inkOf('ink-offeneigen', words('OffenEigen'), false)]]) {
    hostA.put(`S/${name}.md`, words(name)); hostA.put(`S/${name}.famd`, famd); hostA.put(`S/${name}.pdf`, `%PDF-1.4 ${name}`)
  }
  await again(A, 2); await again(B, 2)
  const drawn = inkOf('ink-alt', '<!-- fanotes-ink:ink-alt -->\nweiter gezeichnet\n')
  for (const name of ['OffenNeu', 'OffenAlt', 'OffenEigen']) { hostB.busy.add(`S/${name}.famd`); trash(hostA, A, `S/${name}.md`, [`S/${name}.famd`]) }
  await A.syncNow()
  hostB.put('S/OffenNeu.famd', drawn)
  await again(B, 2); await again(A, 2)
  assert.deepEqual([hostA.text('S/OffenNeu.famd'), hostB.text('S/OffenNeu.famd')], [drawn, drawn], 'drawn on while the other device trashed the note: both have the strokes, the page still open')
  await new Promise((resolve) => setTimeout(resolve, 1600))
  await again(B, 2); await again(A, 2)
  assert.equal(hostA.text('S/OffenAlt.famd'), kept, 'only open: the PDF of the other device gets its handwriting back')
  assert.equal(here(hostB, 'OffenEigen'), 'famd,pdf', 'the note\'s own, open: the delete waits')
  hostB.busy.clear()
  await again(B, 2)
  assert.equal(here(hostB, 'OffenEigen'), 'pdf', 'closed: it goes with the note')
  // The same after the older version had written the text of the note into the PDF's file, and wherever else the file is not surely
  // the note's. Each scene is a list of steps of A; B syncs after each. '|': B's wait for the delete of the PDF runs out there.
  const store = createRequire(import.meta.url)('../electron/fanote-store.cjs')
  const archiveOf = async (famd) => (await store.core.writeFanote({ kind: 'pdf', title: 'x', created: AT, modified: AT, generator: store.generatorFor('0.0.0'), preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE }, entries: new Map([['document.pdf', Buffer.from('%PDF-1.4 made up')], ...(famd ? [['note.famd', Buffer.from(famd)]] : []), ['preview.pdf', store.placeholderPreviewPdf()]]) })).bytes
  const archives = { whole: await archiveOf(kept), bare: await archiveOf(null) }
  const typed = (name) => inkOf(`ink-${name}`, `${words(name)}\n<!-- fanotes-ink:ink-${name} -->\n`)
  const all = (host, name) => [...host.files.keys()].filter((path) => path.startsWith(`S/${name}.`) || path.startsWith(`S/${name}-neu.`)).map((path) => path.slice(2 + name.length)).sort().join(' ')
  const PDFS = '.famd .pdf', MOVED = '.famd .pdf -neu.famd -neu.md'
  const sort = (list) => list.split(' ').filter(Boolean).sort().join(' ')
  const gone = (...kinds) => (name) => { for (const kind of kinds) { hostA.files.delete(`S/${name}.${kind}`); A.markGone(`S/${name}.${kind}`, []) } }
  const comes = (kind, from) => (name) => { hostA.put(`S/${name}-neu.${kind}`, from === 'pdf' ? `%PDF-1.4 ${name}` : from(name)) }
  const inOneCycle = (...steps) => (name) => { for (const step of steps) step(name) }
  const converts = (name, which = 'whole') => { hostA.put(`S/${name}.fanote`, ''); hostA.files.get(`S/${name}.fanote`).bytes = new Uint8Array(archives[which]) }
  const convertsBare = (name) => converts(name, 'bare')
  const onB = (step) => Object.assign(step, { onB: true })
  const unread = (step) => Object.assign(step, { unread: true })
  const SCENES = {
    // The note is trashed or renamed by an older version.
    TippWeg: [typed, [gone('md', 'famd')], PDFS],
    TippTintenzuerst: [typed, [gone('famd'), gone('md')], PDFS],
    TippNotizzuerst: [typed, [gone('md'), gone('famd')], PDFS],
    TippNeuerName: [typed, [inOneCycle(comes('md', words), comes('famd', typed), gone('md', 'famd'))], MOVED],
    TippNeuzuerst: [typed, [inOneCycle(comes('md', words), comes('famd', typed)), gone('famd'), gone('md')], MOVED],
    TippNeuzuletzt: [typed, [gone('famd'), gone('md'), inOneCycle(comes('md', words), comes('famd', typed))], MOVED],
    Unklar: [(name) => inkOf(`ink-${name}`, '', false), [gone('md', 'famd')], PDFS],
    Andereworte: [(name) => inkOf(`ink-${name}`, 'Andere Worte.\n', false), [gone('md', 'famd')], PDFS],
    Neuer: [() => 'x\n<!-- fanotes-famd:v3 chars=2 -->\n{}', [gone('md', 'famd')], PDFS],
    // Surely the note's, and the delete of the note comes first, alone.
    EigenNotizzuerst: [(name) => inkOf(`ink-${name}`, words(name), false), [gone('md'), gone('famd')], '.pdf'],
    // PDF and note are taken away together.
    BeideNotiz: [typed, [gone('md', 'famd'), gone('pdf')], ''],
    BeidePdf: [typed, [gone('pdf', 'famd'), gone('md')], ''],
    BeidePauseNotiz: [typed, [gone('md', 'famd'), '|', gone('pdf', 'famd')], ''],
    BeidePausePdf: [typed, [gone('pdf', 'famd'), '|', gone('md')], ''],
    BeidePauseAllein: [typed, [gone('md', 'famd'), '|', gone('pdf')], ''],
    // The PDF is renamed, trashed or converted, and the delete of its handwriting arrives first.
    PdfWegZugleich: [kept, [unread(gone('famd')), gone('pdf')], '.md'],
    PdfNameZugleich: [kept, [unread(inOneCycle(comes('pdf', 'pdf'), comes('famd', typed), gone('famd'))), gone('pdf')], '.md -neu.famd -neu.pdf'],
    PdfWegGeteilt: [kept, [gone('famd'), gone('pdf')], '.md'],
    PdfWegSpaet: [kept, [gone('famd'), '|', gone('pdf')], '.md'],
    PdfNameSpaet: [kept, [inOneCycle(comes('pdf', 'pdf'), comes('famd', typed), gone('famd')), '|', gone('pdf')], '.md -neu.famd -neu.pdf'],
    PdfUmgewandeltZugleich: [kept, [unread(inOneCycle(converts, gone('famd'))), gone('pdf')], '.fanote .md'],
    PdfUmgewandeltSpaet: [kept, [inOneCycle(converts, gone('famd')), '|', gone('pdf')], '.fanote .md'],
    // An older version loses the handwriting with the note, and then converts the PDF without it.
    OhneTinteZugleich: [typed, [unread(gone('md', 'famd')), inOneCycle(convertsBare, gone('pdf'))], '.famd .fanote'],
    OhneTinteGeteilt: [typed, [gone('md', 'famd'), inOneCycle(convertsBare, gone('pdf'))], '.famd .fanote'],
    OhneTinteSpaet: [typed, [gone('md', 'famd'), '|', inOneCycle(convertsBare, gone('pdf'))], '.famd .fanote'],
    // Only looked at since: the statistics of the page are no change.
    PdfWegAngesehen: [kept, [gone('famd'), '|', onB((name) => { const { markdown, payload } = parseFamd(hostB.text(`S/${name}.famd`)); hostB.put(`S/${name}.famd`, serializeFamd(markdown, { ...payload, pageStats: { version: 2, createdAt: AT, modifiedAt: AT, openCount: 3, dwellMs: 86041 } })) }), gone('pdf')], '.md'],
    // Drawn on since: that is nothing the other device meant.
    PdfWegGeaendert: [kept, [gone('famd'), '|', onB((name) => hostB.put(`S/${name}.famd`, inkOf('ink-weiter'))), gone('pdf')], '.famd .md'],
  }
  // A device like the tablet of today: it obeys such a delete, and keeps no copy.
  const hostC = createHost('c')
  const C = createEngine(hostC, 'C')
  C.inkStaysWithPdf = async () => null
  await C.start()
  await C.login('owner@example.com', 'korrektes pferd batterie')
  for (const engine of [A, B, C]) engine.archivesAllowed = async () => true
  const start = {}
  for (const [name, [famd]] of Object.entries(SCENES)) {
    hostA.put(`S/${name}.md`, words(name)); hostA.put(`S/${name}.pdf`, `%PDF-1.4 ${name}`); hostA.put(`S/${name}.famd`, typeof famd === 'string' ? famd : famd(name))
    start[name] = hostA.text(`S/${name}.famd`)
  }
  await again(A, 2); await again(B, 2); await again(C, 2)
  const failures = [], expect = (fine, why) => { if (!fine) failures.push(why) }
  for (const name of Object.keys(SCENES)) for (const host of [hostB, hostC]) assert.equal(all(host, name), '.famd .md .pdf', `${name}: everything is there`)
  // Step by step, all scenes at once; those that wait take their next step after the wait.
  const rounds = [[], []]
  for (const [name, [, steps]] of Object.entries(SCENES)) {
    const at = steps.indexOf('|')
    rounds[0].push([name, at < 0 ? steps : steps.slice(0, at)]); rounds[1].push([name, at < 0 ? [] : steps.slice(at + 1)])
  }
  let obeyed = 0
  for (const [index, round] of rounds.entries()) {
    B.inkDeleteWaitMs = index ? 1500 : 60_000
    for (let step = 0; step < 3; step += 1) {
      const now = round.flatMap(([name, steps]) => (steps[step] ? [[name, steps[step]]] : []))
      if (!now.length) continue
      for (const [name, act] of now.filter(([, act]) => act.unread)) act(name)
      if (now.some(([, act]) => act.unread)) await A.syncNow()
      // What B has not listed yet comes in one pull with the next step.
      for (const [name, act] of now.filter(([, act]) => act.unread)) round.find(([other]) => other === name)[1].splice(step, 1), round.find(([other]) => other === name)[1][step](name)
      for (const [name, act] of now.filter(([, act]) => !act.unread && act.onB)) act(name)
      for (const [name, act] of now.filter(([, act]) => !act.unread && !act.onB)) act(name)
      await A.syncNow(); await B.syncNow(); await C.syncNow()
    }
    if (!index) {
      for (const name of ['TippWeg', 'TippTintenzuerst', 'Unklar', 'BeidePauseNotiz', 'PdfWegSpaet']) expect(hostB.text(`S/${name}.famd`) === start[name] && !hostA.files.has(`S/${name}.famd`), `${name}: kept here, and not sent back yet`)
      obeyed = Object.keys(SCENES).filter((name) => !hostC.files.has(`S/${name}.famd`)).length
      // The app is closed and started again while it holds them.
      B.inkDeleteWaitMs = 0
      await again(B, 2); await again(A, 2); await again(C, 2)
      await B.stop?.()
    }
  }
  assert.ok(obeyed >= 15, `the third device did what the deletes said (${obeyed})`)
  await again(A, 2); await again(B, 2); await again(C, 2); await again(A, 2); await again(B, 2)
  const counted = Object.values(JSON.parse(await hostB.readState(await hostB.vaultId())).files).reduce((sum, file) => sum + file.revision, 0)
  for (let round = 0; round < 4; round += 1) for (const engine of [A, B, C]) await engine.syncNow()
  expect(Object.values(JSON.parse(await hostB.readState(await hostB.vaultId())).files).reduce((sum, file) => sum + file.revision, 0) === counted, 'nothing goes back and forth')
  for (const [name, [, , wanted]] of Object.entries(SCENES)) for (const [device, host] of [['A', hostA], ['B', hostB], ['like the tablet', hostC]]) {
    expect(all(host, name) === sort(wanted), `${name}, ${device}: "${all(host, name)}" instead of "${sort(wanted)}"`)
    if (wanted.startsWith(PDFS) && all(host, name) === sort(wanted)) {
      expect(host.text(`S/${name}.famd`) === start[name], `${name}, ${device}: every byte`)
      await usual(host, `S/${name}.pdf`, `${name}, ${device}: the PDF shows its strokes`)
    }
  }
  expect(![hostA, hostB, hostC].some((host) => [...host.files.keys()].some((path) => path.includes('(Konflikt'))), 'no copies')
  assert.deepEqual(failures, [])

  // Another PDF takes the name: the handwriting belongs to the content it was made on. B and D are up to date, C is like the tablet.
  {
    // An account of its own: the server takes only so many requests a minute from one.
    const [hostA, hostB, hostC, hostD] = ['a2', 'b2', 'c2', 'd2'].map(createHost)
    const open = async (host, name) => {
      const engine = createEngine(host, name)
      engine.archivesAllowed = async () => true
      if (name === 'C') engine.inkStaysWithPdf = async () => null
      await engine.start()
      return engine
    }
    const devices = [['A', hostA], ['B', hostB], ['C', hostC], ['D', hostD]].map(([name, host]) => ({ name, host, engine: null }))
    for (const device of devices) {
      device.engine = await open(device.host, device.name)
      await device.engine[device.name === 'A' ? 'register' : 'login']('replaced@example.com', 'korrektes pferd batterie')
    }
    const gone = (...kinds) => (name) => { for (const kind of kinds) { hostA.files.delete(`S/${name}.${kind}`); devices[0].engine.markGone(`S/${name}.${kind}`, []) } }
    const everyone = async (times = 1) => { for (let time = 0; time < times; time += 1) for (const { name, engine } of devices) { await engine.syncNow(); assert.equal(engine.getState().status, 'idle', `${name}: ${engine.getState().error}`) } }
    const setWait = (ms) => { for (const { engine } of devices) engine.inkDeleteWaitMs = ms }
    const other = (name) => `%PDF-1.4 another document ${name}`
    const replace = (name) => hostA.put(`S/${name}.pdf`, other(name))
    const inkGone = (name) => gone('famd')(name)
    const swap = inOneCycle(gone('pdf', 'famd'), replace)
    const wrong = [], check = (fine, why) => { if (!fine) wrong.push(why) }
    const refuse = (name) => { for (const host of [hostB, hostD]) host.refuse = `S/${name}.pdf` }
    const allow = (name) => { for (const host of [hostB, hostD]) { check(host.text(`S/${name}.pdf`) === `%PDF-1.4 ${name}` && host.text(`S/${name}.famd`) === own(name), `${name}: it waits on`); host.refuse = null } check(hostA.text(`S/${name}.famd`) === null, `${name}: and is not sent back`) }
    const strokesOf = (text) => parseFamd(text).payload.ink.strokes.length
    const more = (famd, y) => { const { markdown, payload } = parseFamd(famd); return serializeFamd(markdown, { ...payload, ink: { ...payload.ink, strokes: [...payload.ink.strokes, { ...payload.ink.strokes[0], points: points.map((point) => ({ ...point, y })) }] } }) }
    const own = (name) => inkOf(`ink-${name}`)
    const fresh = (name) => { const { markdown, payload } = parseFamd(inkOf(`ink-neu-${name}`)); return serializeFamd(markdown, { ...payload, ink: { ...payload.ink, strokes: payload.ink.strokes.map((stroke) => ({ ...stroke, points: points.map((point) => ({ ...point, y: 0.9 })) })) } }) }
    // name -> [steps, what is there at the end: '' nothing under X.famd, 'old' or 'new'; the number of copies; the handwriting in the copy]
    // '|': the minute is over. 'restart': B and D are closed and opened.
    const CASES = {
      Zugleich: [[swap], '', 1],
      ErstTinte: [[inkGone, replace], '', 1],
      ErstPdf: [[replace, inkGone], '', 1],
      Spaet: [[inkGone, '|', replace], '', 1],
      SpaetNeustart: [[inkGone, '|', 'restart', replace], '', 1],
      GehaltenNeustart: [[inkGone, 'restart', replace], '', 1],
      MitNotizWeg: [[gone('md', 'famd'), replace], '', 1],
      Umbenannt: [[inOneCycle((name) => { hostA.put(`S/${name}-neu.pdf`, `%PDF-1.4 ${name}`); hostA.put(`S/${name}-neu.famd`, own(name)) }, swap)], '', 0],
      // The new version of the PDF is announced, and cannot be written for longer than the minute.
      Angekuendigt: [[inOneCycle(refuse, swap), '|', allow], '', 1],
      // The PDF was taken away and sent so, and the new one is another entry on the server.
      NeuerEintrag: [[async (name) => { gone('pdf', 'famd')(name); await devices[0].engine.syncNow(); replace(name) }], '', 1],
      // Drawn on B before it knew: that was on the old PDF too.
      Weitergezeichnet: [[inOneCycle(swap, (name) => hostB.put(`S/${name}.famd`, more(own(name), 0.4)))], null, null],
      // Drawn on the new PDF: that stays with it, and the old handwriting is beside it.
      NeueTinte: [[inkGone, inOneCycle(replace, (name) => hostA.put(`S/${name}.famd`, fresh(name)))], 'new', 1],
      // The PDF is the same, its handwriting was lost with the note, and somebody draws on the emptied PDF before it is back.
      Geleert: [[gone('md', 'famd'), (name) => hostA.put(`S/${name}.famd`, fresh(name))], 'new', 1],
      // Saved again by another program, and nothing was deleted: as ever.
      NurGespeichert: [[replace], 'old', 0],
      NurGespeichertSpaet: [[replace, '|', 'restart'], 'old', 0],
      // The delete alone, the PDF as it was: back on it.
      GleichesPdf: [[gone('md', 'famd'), (name) => hostA.put(`S/${name}.pdf`, `%PDF-1.4 ${name}`), '|'], 'old', 0],
    }
    setWait(60_000)
    for (const name of Object.keys(CASES)) { hostA.put(`S/T${name}.md`, words(name)); hostA.put(`S/T${name}.pdf`, `%PDF-1.4 T${name}`); hostA.put(`S/T${name}.famd`, own(`T${name}`)) }
    await everyone(2)
    const inks = (host, name) => [...host.files.keys()].filter((path) => path.startsWith(`S/T${name}.`) || path.startsWith(`S/T${name} (`)).filter((path) => path.endsWith('.famd'))
    // Never on the new PDF after a pull that brought it, once the delete is known. Where the PDF was changed, the answer of the others comes with the next pull.
    const never = (when) => { for (const [name, [, end]] of Object.entries(CASES)) for (const { name: device, host } of devices) if ((end === '' || end === 'new') && ['B', 'D'].includes(device) && !(name === 'ErstPdf' && when === 'step 1') && host.text(`S/T${name}.pdf`) === other(`T${name}`) && host.text(`S/T${name}.famd`) === own(`T${name}`)) seenOn.add(`${name} ${device} ${when}`) }
    const seenOn = new Set()
    for (let step = 0; step < 4; step += 1) {
      const now = Object.entries(CASES).flatMap(([name, [steps]]) => (steps[step] ? [[name, steps[step]]] : []))
      if (now.some(([, act]) => act === '|')) {
        // Those that wait on are not sent back yet: only their names are let go.
        const late = new Set(now.filter(([, act]) => act === '|').map(([name]) => `S/T${name}.famd`))
        for (const { engine } of [devices[1], devices[3]]) for (const { id, deleted } of engine.state.skipped) { const path = Object.entries(engine.state.files).find(([, base]) => base.id === id)?.[0]; if (deleted && late.has(path)) engine.inkDeletesSeen.set(id, Date.now() - 61_000) }
        await everyone(2)
      }
      if (now.some(([, act]) => act === 'restart')) {
        for (const device of [devices[1], devices[3]]) {
          device.engine.dispose()
          await device.engine.persistChain
          device.engine = await open(device.host, device.name)
          device.engine.inkDeleteWaitMs = 60_000
        }
      }
      for (const [name, act] of now) if (typeof act === 'function') await act(`T${name}`)
      await everyone(); never(`step ${step + 1}`)
    }
    // What still waits for nothing gets its minute.
    setWait(0)
    await everyone(4); never('at the end')
    const before = JSON.stringify(devices.map(({ engine }) => Object.values(engine.state.files).map((base) => base.revision)))
    await everyone(4)
    check(JSON.stringify(devices.map(({ engine }) => Object.values(engine.state.files).map((base) => base.revision))) === before, 'nothing goes back and forth')
    for (const [name, [, end, copies]] of Object.entries(CASES)) for (const { name: device, host } of devices) {
      const here = inks(host, name), main = host.text(`S/T${name}.famd`), aside = here.filter((path) => path.includes('(Konflikt'))
      const say = `${name}, ${device}: ${here.map((path) => `${path.slice(3)}[${strokesOf(host.text(path))}]`).join(' ') || 'no handwriting'}`
      check(JSON.stringify(here.sort()) === JSON.stringify(inks(hostA, name).sort()), `${say}, not as on A`)
      if (end === null) { check(here.some((path) => strokesOf(host.text(path)) === 2), `${say}: the strokes drawn meanwhile are kept`); check(!main, `${say}: nothing of the old PDF on the new one`); continue }
      check(end === '' ? main === null : main === (end === 'old' ? own(`T${name}`) : fresh(`T${name}`)), `${say}: "${end}" is wanted`)
      check(aside.length === copies, `${say}: ${copies} copies are wanted`)
      for (const path of aside) check(host.text(path) === own(`T${name}`), `${say}: the copy has the old strokes`)
    }
    assert.deepEqual([wrong, [...seenOn]], [[], []])
    for (const { engine } of devices) engine.dispose()
  }
  // Renamed only in the spelling; and a file that cannot be removed or written now. B and D are Linux, E is a disk without upper and lower case.
  {
    const hosts = { A: createHost('a3'), B: createHost('b3'), D: createHost('d3'), E: createHost('e3', true) }
    const engines = {}
    for (const [name, host] of Object.entries(hosts)) {
      engines[name] = createEngine(host, name, name === 'E' ? 'darwin' : 'linux')
      engines[name].archivesAllowed = async () => true
      engines[name].inkDeleteWaitMs = 60_000
      await engines[name].start()
      await engines[name][name === 'A' ? 'register' : 'login']('spelling@example.com', 'korrektes pferd batterie')
    }
    const { A } = hosts, wrong = [], check = (fine, why) => { if (!fine) wrong.push(why) }
    const everyone = async (times = 1) => { for (let time = 0; time < times; time += 1) for (const [name, engine] of Object.entries(engines)) { await engine.syncNow(); check(engine.getState().status === 'idle', `${name}: ${engine.getState().status} ${engine.getState().error}`) } }
    const take = (path) => { A.files.delete(path); engines.A.markGone(path, []) }
    const rename = (from, to, ink = null) => { for (const kind of ['pdf', 'famd']) { const text = A.text(`S/${from}.${kind}`); take(`S/${from}.${kind}`); A.put(`S/${to}.${kind}`, kind === 'famd' && ink ? ink : text) } }
    const fresh = (() => { const { markdown, payload } = parseFamd(inkOf('ink-neu')); return serializeFamd(markdown, { ...payload, ink: { ...payload.ink, strokes: payload.ink.strokes.map((stroke) => ({ ...stroke, points: points.map((point) => ({ ...point, y: 0.9 })) })) } }) })()
    const more = (famd) => { const { markdown, payload } = parseFamd(famd); return serializeFamd(markdown, { ...payload, ink: { ...payload.ink, strokes: [...payload.ink.strokes, { ...payload.ink.strokes[0], points: points.map((point) => ({ ...point, y: 0.4 })) }] } }) }
    const own = (name) => inkOf(`ink-${name}`), pdf = (name) => `%PDF-1.4 ${name}`
    const NAMES = ['gross', 'form\u00e9', 'notiz', 'mehr', 'anders', 'getrennt', 'spaet', 'tausch']
    for (const name of NAMES) { A.put(`S/${name}.pdf`, pdf(name)); A.put(`S/${name}.famd`, own(name)) }
    A.put('S/notiz.md', words('notiz'))
    await everyone(2)
    const [form, turned] = ['form\u00e9', 'forme\u0301']
    rename('gross', 'Gross'); rename(form, turned); rename('notiz', 'Notiz')
    rename('mehr', 'Mehr', more(own('mehr'))); rename('anders', 'Anders', fresh)
    // One is trashed, and another PDF takes its name in the other spelling.
    for (const kind of ['pdf', 'famd']) take(`S/tausch.${kind}`)
    A.put('S/Tausch.pdf', '%PDF-1.4 another one')
    // First only the PDF and the delete of the old file.
    const kept = A.text('S/getrennt.famd'); rename('getrennt', 'Getrennt'); A.files.delete('S/Getrennt.famd')
    rename('spaet', 'Spaet'); A.files.delete('S/Spaet.famd')
    await everyone(); A.put('S/Getrennt.famd', kept); await everyone()
    // The minute is over, the old one is sent back, and only then comes the new one.
    for (const name of ['B', 'D', 'E']) engines[name].inkDeleteWaitMs = 0
    await everyone(2)
    A.put('S/Spaet.famd', own('spaet'))
    await everyone(5)
    const copies = (host, name) => [...host.files.keys()].filter((path) => path.toLowerCase().startsWith(`s/${name} (konflikt`))
    const spellings = (host, name) => [...host.files.keys()].filter((path) => path.normalize('NFC').toLowerCase() === `s/${name}.famd`)
    for (const [name, host] of Object.entries(hosts)) {
      for (const [old, now, want, aside] of [['gross', 'Gross', own('gross'), 0], [form, turned, own(form), 0], ['notiz', 'Notiz', own('notiz'), 0], ['mehr', 'Mehr', more(own('mehr')), 0], ['anders', 'Anders', fresh, 1], ['getrennt', 'Getrennt', own('getrennt'), 0], ['spaet', 'Spaet', own('spaet'), 0]]) {
        // The other Unicode form is the same entry on the server: each device keeps the one it has.
        check(spellings(host, old).length === 1 && (old === form || spellings(host, old)[0] === `S/${now}.famd`), `${name} ${old}: one file, in the new spelling: ${spellings(host, old).join()}`)
        check(host.text(spellings(host, old)[0]) === want, `${name} ${old}: with its strokes`)
        check(copies(host, old).length === aside, `${name} ${old}: ${aside} copies: ${copies(host, old).join()}`)
      }
      check(host.text('S/notiz.md') === words('notiz'), `${name}: the note stays`)
      check(copies(host, 'tausch').length === 1 && !spellings(host, 'tausch').length, `${name}: the old ink is not beside another PDF in the other spelling: ${[...host.files.keys()].filter((path) => /tausch/iu.test(path)).join()}`)
    }
    const before = JSON.stringify(Object.values(engines).map((engine) => Object.values(engine.state.files).map((base) => base.revision)))
    await everyone(3)
    check(JSON.stringify(Object.values(engines).map((engine) => Object.values(engine.state.files).map((base) => base.revision))) === before, 'nothing goes back and forth')
    assert.deepEqual(wrong, [], 'renamed only in the spelling')

    // B cannot remove one file and cannot write the copy of another: its own new notes still go up, and both follow once it can.
    for (const name of ['zu', 'lang']) { A.put(`S/${name}.pdf`, pdf(name)); A.put(`S/${name}.famd`, own(name)) }
    await everyone(2)
    const { B } = hosts, write = B.write
    B.locked = 'S/zu.famd'
    B.write = async (path, ...rest) => { if (path.startsWith('S/lang (Konflikt')) throw new Error('ENAMETOOLONG: name too long'); return write(path, ...rest) }
    for (const name of ['zu', 'lang']) { take(`S/${name}.pdf`); take(`S/${name}.famd`); A.put(`S/${name}.pdf`, `%PDF-1.4 another ${name}`) }
    A.put('S/von-a.md', '# von A\n'); B.put('S/von-b.md', '# von B\n')
    await engines.A.syncNow()
    for (let round = 0; round < 2; round += 1) { await engines.B.syncNow(); check(engines.B.getState().status === 'idle', `B, one file locked: ${engines.B.getState().status} ${engines.B.getState().error}`) }
    await engines.A.syncNow()
    check(A.text('S/von-b.md') === '# von B\n' && B.text('S/von-a.md') === '# von A\n', 'the other notes go both ways')
    check(B.text('S/lang.famd') === own('lang') && B.text('S/zu.famd') === own('zu'), 'what could not be done is not half done')
    B.locked = null; B.write = write
    await everyone(3)
    for (const [name, host] of Object.entries(hosts)) for (const file of ['zu', 'lang']) check(host.text(`S/${file}.famd`) === null && copies(host, file).length === 1, `${name} ${file}: it follows once it can`)
    assert.deepEqual(wrong, [], 'a file that cannot be written or removed now')
    for (const engine of Object.values(engines)) engine.dispose()

    // Linux with a disk that ignores the spelling, which the app is not told: both names are one file, and the delete of the old one does not take it.
    const from = createHost('a4'), folding = createHost('f4', true), pair = []
    for (const [host, name] of [[from, 'A'], [folding, 'F']]) { const engine = createEngine(host, name); engine.inkDeleteWaitMs = 60_000; await engine.start(); await engine[name === 'A' ? 'register' : 'login']('folding@example.com', 'korrektes pferd batterie'); pair.push(engine) }
    from.put('S/gross.pdf', pdf('gross')); from.put('S/gross.famd', own('gross'))
    for (const engine of [...pair, ...pair]) await engine.syncNow()
    for (const kind of ['pdf', 'famd']) { const text = from.text(`S/gross.${kind}`); from.files.delete(`S/gross.${kind}`); pair[0].markGone(`S/gross.${kind}`, []); from.put(`S/Gross.${kind}`, text) }
    const removed = [], remove = folding.remove
    folding.remove = async (path) => { removed.push(path); return remove(path) }
    for (const engine of [...pair, ...pair, ...pair]) await engine.syncNow()
    assert.ok(!removed.some((path) => /famd$/u.test(path)), `one file under two names is not removed with the old name: ${removed}`)
    assert.equal(folding.text('S/Gross.famd'), own('gross'), 'its strokes are there')
    assert.ok([...from.files.keys()].some((path) => /gross\.famd$/iu.test(path)), 'and not elsewhere either')
    for (const engine of pair) engine.dispose()
  }
  // The app ends after any single step of a pull, or between two pulls, and starts again: it decides the same as without that.
  {
    const hostA = createHost('a5'), hostB = createHost('b5'), wrong = []
    const A = createEngine(hostA, 'A'), B = createEngine(hostB, 'B')
    for (const [engine, how] of [[A, 'register'], [B, 'login']]) { engine.archivesAllowed = async () => true; await engine.start(); await engine[how]('crash@example.com', 'korrektes pferd batterie') }
    const take = (name, ...kinds) => { for (const kind of kinds) { hostA.files.delete(`S/${name}.${kind}`); A.markGone(`S/${name}.${kind}`, []) } }
    const other = (name) => hostA.put(`S/${name}.pdf`, `%PDF-1.4 another ${name}`)
    const to = (from, next) => { hostA.put(`S/${next}.pdf`, `%PDF-1.4 ${from}`); hostA.put(`S/${next}.famd`, inkOf(`ink-${from}`)) }
    // name -> the steps of A, a pull of B after each; then the handwriting B has: under which names, `*` for the conflict copy.
    const SCENES = {
      ersetzt: [[(n) => { take(n, 'pdf', 'famd'); other(n) }], '*'],
      pdfzuerst: [[(n) => take(n, 'pdf'), (n) => { other(n); take(n, 'famd') }], '*'],
      pdfeinzeln: [[(n) => take(n, 'pdf'), other, (n) => take(n, 'famd')], '*'],
      tintezuerst: [[(n) => take(n, 'famd'), other], '*'],
      neuzuerst: [[other, (n) => take(n, 'famd')], '*'],
      umbenannt: [[(n) => { to(n, `${n}-neu`); take(n, 'pdf', 'famd'); other(n) }], '-neu'],
      umbenannteinzeln: [[(n) => to(n, `${n}-neu`), (n) => take(n, 'pdf'), (n) => { other(n); take(n, 'famd') }], '-neu'],
      weg: [[(n) => take(n, 'pdf', 'famd')], ''],
      wegeinzeln: [[(n) => take(n, 'pdf'), (n) => take(n, 'famd')], ''],
      schreibweise: [[(n) => { take(n, 'pdf', 'famd'); to(n, n.toUpperCase()) }], '^'],
      schreibweiseeinzeln: [[(n) => { take(n, 'pdf'); hostA.put(`S/${n.toUpperCase()}.pdf`, `%PDF-1.4 ${n}`) }, (n) => { to(n, n.toUpperCase()); take(n, 'famd') }], '^'],
      // `ZWEI` is a document of its own with its own ink, and stays.
      zwei: [[(n) => take(n, 'pdf', 'famd')], '^'],
      zweieinzeln: [[(n) => take(n, 'pdf'), (n) => take(n, 'famd')], '^'],
      zweitinte: [[(n) => take(n, 'famd')], '=,^'],
      dernotiz: [[(n) => take(n, 'md'), (n) => take(n, 'famd')], ''],
      gespeichert: [[other], '='],
    }
    for (const name of Object.keys(SCENES)) {
      hostA.put(`S/${name}.pdf`, `%PDF-1.4 ${name}`); hostA.put(`S/${name}.famd`, inkOf(`ink-${name}`))
      if (name.startsWith('zwei')) { hostA.put(`S/${name.toUpperCase()}.pdf`, '%PDF-1.4 a second one'); hostA.put(`S/${name.toUpperCase()}.famd`, inkOf('ink-zweites')) }
      // Its note names this very handwriting: that goes with the note.
      if (name === 'dernotiz') { hostA.put(`S/${name}.md`, `${words(name)}\n<!-- fanotes-ink:ink-${name} -->\n`); hostA.put(`S/${name}.famd`, inkOf(`ink-${name}`, `${words(name)}\n<!-- fanotes-ink:ink-${name} -->\n`, false)) }
    }
    for (const engine of [A, B, A, B]) await engine.syncNow()
    // From here on B and all that start from it only read, so that none of them learns from another.
    const readOnly = (host) => { host.net.hold = (method, route) => { if (method !== 'GET' && route.startsWith('/files')) throw new Error('only reading') } }
    readOnly(hostB)
    const saved = []
    hostB.onStep = () => { const host = createHost(`crash-${saved.length}`); hostB.copyTo(host); saved.push(host) }
    for (let step = 0; step < 3; step += 1) {
      for (const [name, [steps]] of Object.entries(SCENES)) steps[step]?.(name)
      await A.syncNow(); await B.syncNow()
    }
    hostB.onStep = () => undefined
    const see = (host) => Object.fromEntries(Object.keys(SCENES).map((name) => [name, [...host.files.keys()].filter((path) => path.toLowerCase().startsWith(`s/${name}`) && !Object.keys(SCENES).some((longer) => longer.length > name.length && path.toLowerCase().startsWith(`s/${longer}`)) && path.endsWith('.famd')).map((path) => path.slice(2 + name.length, -5) + (path.startsWith(`S/${name}`) ? '' : '^')).map((rest) => (rest === '' ? '=' : rest.startsWith(' (Konflikt') ? '*' : rest)).sort().join()]))
    const want = Object.fromEntries(Object.entries(SCENES).map(([name, [, end]]) => [name, end]))
    assert.deepEqual(see(hostB), want, 'without a crash')
    for (let from = 0; from < saved.length; from += 8) await Promise.all(saved.slice(from, from + 8).map(async (host, index) => {
      const engine = createEngine(host, 'B'); readOnly(host); engine.archivesAllowed = async () => true
      await engine.start(); await engine.syncNow(); await engine.syncNow()
      const got = see(host)
      for (const name of Object.keys(want)) if (got[name] !== want[name]) wrong.push(`ended after step ${from + index + 1} of ${saved.length}, ${name}: "${got[name]}" instead of "${want[name]}"`)
      engine.dispose()
    }))
    assert.ok(saved.length > 30, `${saved.length} steps`)
    assert.deepEqual(wrong, [], 'ended after a step and started again')
    for (const engine of [A, B]) engine.dispose()
  }
  // Handwriting that was sent back to the others, and the app ends before the server has it (or before it knows so): the saved state has
  // no hash of it then. Another PDF of the name comes after the next start. `sends` false: this device is offline for sending all the time.
  const drawnAt = (famd, y, add = false) => { const { markdown, payload } = parseFamd(famd); const strokes = payload.ink.strokes.map((stroke) => ({ ...stroke, points: points.map((point) => ({ ...point, y })) })); return serializeFamd(markdown, { ...payload, ink: { ...payload.ink, strokes: add ? [...payload.ink.strokes, ...strokes] : strokes } }) }
  await Promise.all([false, true].map(async (sends) => {
    const id = sends ? '7' : '6', hostA = createHost(`a${id}`), hostB = createHost(`b${id}`), wrong = []
    const A = createEngine(hostA, 'A'), B = createEngine(hostB, 'B')
    const ready = (engine) => { engine.archivesAllowed = async () => true; engine.inkDeleteWaitMs = 0; return engine }
    for (const [engine, how] of [[A, 'register'], [B, 'login']]) { await ready(engine).start(); await engine[how](`again${id}@example.com`, 'korrektes pferd batterie') }
    const take = (name, ...kinds) => { for (const kind of kinds) if (hostA.files.delete(`S/${name}.${kind}`)) A.markGone(`S/${name}.${kind}`, []) }
    const other = (name) => hostA.put(`S/${name}.pdf`, `%PDF-1.4 another ${name}`)
    // name -> the steps of A, a pull of B after each; then the handwriting B has. `=` under the name, `*` in a copy, with where it was drawn: o(ld), m(eanwhile on B), n(ew PDF).
    const SCENES = {
      gesendet: [[(n) => take(n, 'md', 'famd'), other], '*o'],
      nurtinte: [[(n) => take(n, 'famd'), other], '*o'],
      zweipdf: [[(n) => take(n, 'md', 'famd'), other, (n) => hostA.put(`S/${n}.pdf`, `%PDF-1.4 a third ${n}`)], '*o'],
      gleichespdf: [[(n) => take(n, 'md', 'famd')], '=o'],
      neuetinte: [[(n) => take(n, 'md', 'famd'), (n) => { other(n); hostA.put(`S/${n}.famd`, drawnAt(inkOf(`ink-neu-${n}`), 0.9)) }], sends ? '*n *o' : '*o =n'],
      // Drawn on B before it heard of the delete, so it is sent back as an edit. Deleted once more after the other PDF came.
      weitergemalt: [[(n) => { take(n, 'famd'); hostB.put(`S/${n}.famd`, drawnAt(inkOf(`ink-${n}`), 0.4, true)) }, other, (n) => take(n, 'famd')], sends ? '*om' : '=om'],
      // The same, and that PDF had only been saved again before (see below): what is remembered of that time says nothing about the handwriting now.
      neugespeichert: [[(n) => { take(n, 'famd'); hostB.put(`S/${n}.famd`, drawnAt(inkOf(`ink-${n}`), 0.4, true)) }, other, (n) => take(n, 'famd')], sends ? '*om' : '=om'],
    }
    const names = Object.keys(SCENES)
    for (const name of names) { hostA.put(`S/${name}.md`, words(name)); hostA.put(`S/${name}.pdf`, `%PDF-1.4 ${name}`); hostA.put(`S/${name}.famd`, inkOf(`ink-${name}`)) }
    for (const engine of [A, B, A, B]) await engine.syncNow()
    hostA.put('S/neugespeichert.pdf', '%PDF-1.4 saved again'); for (const engine of [A, B]) await engine.syncNow()
    assert.ok(B.state.oldInk?.['S/neugespeichert.famd'], 'the PDF before it was saved again')
    const only = (host) => { host.net.hold = (method, route) => { if (method !== 'GET' && route.startsWith('/files')) throw new Error('only reading') } }
    const saved = [], keep = () => { const host = createHost(`again${id}-${saved.length}`); hostB.copyTo(host); saved.push(host) }
    if (!sends) only(hostB)
    // Killed between the saved state and the upload, too.
    else hostB.net.hold = (method, route) => { if (method !== 'GET' && route.startsWith('/files')) keep() }
    hostB.onStep = keep
    let asked = 0
    for (let step = 0; step < 3; step += 1) {
      for (const [name, [steps]] of Object.entries(SCENES)) steps[step]?.(name)
      await A.syncNow(); await B.syncNow(); await B.syncNow()
    }
    hostB.onStep = () => undefined
    if (sends) hostB.net.hold = null
    const drawn = (text) => parseFamd(text).payload.ink.strokes.map((stroke) => ({ 0.1: 'o', 0.4: 'm', 0.9: 'n' })[stroke.points[0].y]).join('')
    const see = (host) => Object.fromEntries(names.map((name) => [name, [...host.files.keys()].filter((path) => path.startsWith(`S/${name}`) && path.endsWith('.famd')).map((path) => (path.includes('(Konflikt') ? '*' : '=') + drawn(host.text(path))).sort().join(' ')]))
    for (const [name, [, end]] of Object.entries(SCENES)) if (see(hostB)[name] !== end) wrong.push(`without a crash, ${name}: "${see(hostB)[name]}" instead of "${end}"`)
    for (let from = 0; from < saved.length; from += 8) await Promise.all(saved.slice(from, from + 8).map(async (host, index) => {
      const copied = see(host).neuetinte.includes('*')
      const engine = ready(createEngine(host, 'B')); only(host)
      /** What the state knew of the handwriting when the app ended. */
      const knew = JSON.parse(await host.readState(await host.vaultId())).files['S/neuetinte.famd']?.revision
      const unsent = Object.values(JSON.parse(await host.readState(await host.vaultId())).files).some((base) => !base.sha256)
      await engine.start()
      // A state saved in the middle of the pull that brings the other PDF says at once what the handwriting was: a version before this one reads that too.
      const { files: known, heldInk } = engine.state
      if (heldInk?.['S/gesendet.famd'] && known['S/gesendet.pdf'] && !engine.state.oldInk?.['S/gesendet.famd']) {
        const saves = structuredClone(engine.state)
        engine.rememberPdfs(); known['S/gesendet.pdf'].sha256 = '0'.repeat(64); engine.rememberPdfs()
        if (engine.state.oldInk?.['S/gesendet.famd']?.content !== heldInk['S/gesendet.famd'].content) wrong.push(`started again from step ${from + index + 1}: the state does not say what the handwriting was`)
        engine.state = saves; asked += 1
      }
      for (let time = 0; time < 3; time += 1) await engine.syncNow()
      const got = see(host), SEEN = Object.fromEntries(names.map((name) => [name, SCENES[name][1]]))
      // Ended before it heard of the delete at all, it gets everything at once: a delete with other handwriting after it is an edit then,
      // and what was drawn here meanwhile was drawn on the PDF before.
      if (!sends && !unsent) { SEEN.neuetinte = '=n'; SEEN.weitergemalt = '*om'; SEEN.neugespeichert = '*om' }
      // Ended between the ordinary conflict copy and the state that knows of it: that copy is made once more.
      if (got.neuetinte === '*o *o =n' && copied && knew !== B.state.files['S/neuetinte.famd'].revision) got.neuetinte = '*o =n'
      for (const [name, end] of Object.entries(SEEN)) if (got[name] !== end) wrong.push(`ended after step ${from + index + 1} of ${saved.length}, ${name}: "${got[name]}" instead of "${end}"`)
      engine.dispose()
    }))
    assert.ok(asked > 0, 'handwriting that was kept')
    assert.ok(saved.length > 10, `${saved.length} steps`)
    assert.deepEqual(wrong, [], `sent back, ${sends ? 'then' : 'never'} on the server, ended and started again`)
    for (const engine of [A, B]) engine.dispose()
  }))
  // Other handwriting comes while a delete waits: what lies here is kept beside it, whatever it is made of, unless the other file has all of it.
  {
    const hostA = createHost('a8'), hostB = createHost('b8'), wrong = []
    const A = createEngine(hostA, 'A'), B = createEngine(hostB, 'B')
    for (const [engine, how] of [[A, 'register'], [B, 'login']]) { engine.archivesAllowed = async () => true; engine.options.mergeBases = true; engine.inkDeleteWaitMs = 60_000; await engine.start(); await engine[how]('kinds@example.com', 'korrektes pferd batterie') }
    const bare = (text, rest = {}) => serializeFamd(text, { ...emptyFamdPayload(AT), ink: null, pdfFrame: 2, ...rest })
    const link = (from) => ({ noteLinks: [{ id: 'link-1', sourcePath: from, targetPath: 'S/Ziel.md', page: 1, x: 0.2, y: 0.3, style: 'arrow', label: 'Ziel' }] })
    const box = { textFields: [{ id: 'box-1', page: 1, x: 0.1, y: 0.1, width: 0.3, fontSize: 16, text: 'Feld', updatedAt: 5 }] }
    const line = '<!-- fanotes-ink:draw-web -->\n', sheet = '<!-- fanotes-worksheet:sheet-1 -->\n', mark = '<!-- fanotes-pdf-marks-v1\n[{"id":"m1","page":1,"quote":"Kern","kind":"highlight"}]\n-->\n'
    const more = (famd, y) => { const { markdown, payload } = parseFamd(famd), { payload: next } = parseFamd(drawnAt(famd, y)); return serializeFamd(markdown, { ...payload, ink: { ...payload.ink, strokes: [...payload.ink.strokes, ...next.ink.strokes] } }) }
    const turned = (value) => Array.isArray(value) ? value.map(turned) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).reverse().map(([key, item]) => [key, turned(item)])) : value
    // Drawn on here while the delete waits.
    const MEANWHILE = { Weitergemalt: more(inkOf('ink-weiter'), 0.4), Weitergemaltzusammen: more(inkOf('ink-zusammen'), 0.4), Weitergemaltdort: more(inkOf('ink-dort'), 0.4), Weitergemaltzurueck: more(inkOf('ink-zurueck'), 0.4) }
    // name -> the file here, whether a copy is wanted, and the other file (else new strokes alone).
    const KINDS = {
      Strich: [inkOf('ink-alt'), 1],
      // All that the web app writes for a PDF: the strokes are in the record this line names.
      Webzeile: [bare(line), 1],
      Blatt: [bare(sheet), 1],
      Verweis: [bare('', link('S/Verweis.pdf')), 1],
      Markiert: [bare(mark), 1],
      Feld: [bare('', box), 1],
      Neueres: [bare(line).replace('fanotes-famd:v1', 'fanotes-famd:v3').replaceAll('fanotes-famd-v1', 'fanotes-famd-v3'), 1],
      Weitergemalt: [inkOf('ink-weiter'), 1],
      // The other file is of the same drawing, so the two could be put together: the strokes here before would go without a trace.
      Weitergemaltzusammen: [inkOf('ink-zusammen'), 1, drawnAt(inkOf('ink-zusammen'), 0.9)],
      Weitergemaltdort: [inkOf('ink-dort'), 0, more(MEANWHILE.Weitergemaltdort, 0.9)],
      // The other device brings back just what it deleted: what was drawn here on top of it stays on the page, and goes to that device.
      Weitergemaltzurueck: [inkOf('ink-zurueck'), 0, inkOf('ink-zurueck')],
      Statistik: [bare(''), 0],
      // The desktop's board and the tablet write the fields of a stroke in another order.
      Reihenfolge: [inkOf('ink-reihe'), 0, (() => { const { payload } = parseFamd(more(inkOf('ink-reihe'), 0.9)); return serializeFamd('', { ...payload, ink: { ...payload.ink, strokes: turned(payload.ink.strokes) } }) })()],
      // The other file has all of it, only written otherwise: no copy.
      Alles: [bare(`${line}${sheet}${mark}`, { ...link('S/Alles.pdf'), ...box }), 0, (() => { const { payload } = parseFamd(drawnAt(inkOf('ink-neu'), 0.9)); return serializeFamd(`<!--fanotes-ink:draw-web-->\n${mark}\n${sheet}`, { ...payload, ...link('S/anders.pdf'), ...box }) })()],
      Zeileeingebettet: [inkOf('draw-web', line), 0, more(inkOf('draw-web', ''), 0.9)],
    }
    for (const [name, [famd]] of Object.entries(KINDS)) { hostA.put(`S/${name}.md`, words(name)); hostA.put(`S/${name}.pdf`, `%PDF-1.4 ${name}`); hostA.put(`S/${name}.famd`, famd) }
    for (const engine of [A, B, A, B]) await engine.syncNow()
    for (const [name, [famd]] of Object.entries(KINDS)) assert.equal(hostB.text(`S/${name}.famd`), famd, name)
    for (const name of Object.keys(KINDS)) for (const kind of ['md', 'famd']) { hostA.files.delete(`S/${name}.${kind}`); A.markGone(`S/${name}.${kind}`, []) }
    await A.syncNow(); await B.syncNow()
    for (const [name, famd] of Object.entries(MEANWHILE)) { assert.ok(B.state.skipped.some(({ id, deleted }) => deleted && id === B.state.files[`S/${name}.famd`].id), `${name}: the delete waits`); hostB.put(`S/${name}.famd`, famd) }
    for (const [name, [, , next]] of Object.entries(KINDS)) hostA.put(`S/${name}.famd`, next ?? drawnAt(inkOf(`ink-neu-${name}`), 0.9))
    for (const engine of [A, B, A, B, A]) await engine.syncNow()
    for (const [name, [famd, wanted, next]] of Object.entries(KINDS)) for (const [device, host] of [['A', hostA], ['B', hostB]]) {
      const copies = [...host.files.keys()].filter((path) => path.startsWith(`S/${name} (Konflikt`)).map((path) => host.text(path))
      if (copies.length !== wanted) wrong.push(`${name}, ${device}: ${copies.length} copies instead of ${wanted}`)
      if (copies.some((text) => stripFamdPayload(text) !== stripFamdPayload(famd) || (name !== 'Neueres' && JSON.stringify(parseFamd(text).payload.noteLinks ?? []) !== JSON.stringify(parseFamd(famd).payload.noteLinks ?? [])))) wrong.push(`${name}, ${device}: the copy lacks something`)
      if (wanted && MEANWHILE[name] && copies.some((text) => parseFamd(text).payload.ink.strokes.length !== 2)) wrong.push(`${name}, ${device}: a stroke is missing in the copy`)
      if (host.text(`S/${name}.famd`) !== (name === 'Weitergemaltzurueck' ? MEANWHILE[name] : next ?? drawnAt(inkOf(`ink-neu-${name}`), 0.9))) wrong.push(`${name}, ${device}: the other file is not there`)
    }
    assert.deepEqual(wrong, [], 'what waits for its delete is kept beside other handwriting')
    for (const engine of [A, B]) engine.dispose()
  }
  // The handwriting of a note is here, the note is still on its way, and somebody opens the PDF of that name: it is not the PDF's to show or
  // to write. `known`: the sync knows the PDF, or it only lies on this disk (just copied there, or attachments are not synced).
  await Promise.all([true, false].map(async (known) => {
    const hostA = createHost(`a9${known}`), hostB = createHost(`b9${known}`), name = 'Offen'
    const A = createEngine(hostA, 'A'), B = createEngine(hostB, 'B')
    for (const [engine, how] of [[A, 'register'], [B, 'login']]) { engine.archivesAllowed = async () => true; await engine.start(); await engine[how](`open${known}@example.com`, 'korrektes pferd batterie') }
    if (known) hostA.put(`S/${name}.pdf`, '%PDF-1.4 open')
    hostA.put('S/Anderes.md', words('Anderes'))
    for (const engine of [A, B]) await engine.syncNow()
    if (!known) hostB.put(`S/${name}.pdf`, '%PDF-1.4 open')
    hostA.put(`S/${name}.md`, `${words(name)}<!-- fanotes-ink:ink-offen -->\n`); hostA.put(`S/${name}.famd`, inkOf('ink-offen', undefined, false))
    await A.syncNow()
    const note = gate(), { id } = A.state.files[`S/${name}.md`]
    hostB.net.hold = (method, route) => (method === 'GET' && route.startsWith(`/files/${id}`) ? note.shut : null)
    const cycle = B.syncNow()
    await until(() => hostB.files.has(`S/${name}.famd`) && !hostB.waiting().includes(`${name}.famd`), 'the handwriting is here')
    assert.equal(hostB.text(`S/${name}.md`), null, 'the note is not')
    const web = createWebFamdOwners({ files: new Map([[`S/${name}.famd`, { content: hostB.text(`S/${name}.famd`) }]]), assets: new Map([[`S/${name}.pdf`, new Blob(['%PDF-1.4 open'])]]), archiveText: async () => null, pdfArchive: async () => false, createFile: async () => assert.fail('nothing is copied by looking') })
    web.setArriving(hostB.told.at(-1))
    const asked = await hostB.ask(`S/${name}.pdf`)
    assert.deepEqual([hostB.waiting(), asked?.row.show, asked?.row.write, asked?.row.share, asked?.row.rename, asked?.row.convert], [[`${name}.md`], 'none', 'blocked', 'alone', 'copy-then-alone', 'waits'], `known ${known}: the PDF beside a note on its way`)
    assert.equal(await web.shows(`S/${name}.pdf`), false, 'the web app, too')
    await assert.rejects(web.beforeChange(`S/${name}.pdf`))
    assert.equal((await web.info(`S/${name}.pdf`)).withFamd, false)
    note.open(); await cycle
    hostB.net.hold = null
    await usual(hostB, `S/${name}.md`, 'the note has its ink')
    assert.equal((await hostB.ask(`S/${name}.pdf`)).row.show, 'none')
    assert.deepEqual(hostB.waiting(), [])
    for (const engine of [A, B]) engine.dispose()
  }))
  console.log('check-sync-famd-owner: ok')
} finally {
  await vite.close()
  httpServer.close()
  rmSync(dataDirectory, { recursive: true, force: true })
}
process.exit(0)
