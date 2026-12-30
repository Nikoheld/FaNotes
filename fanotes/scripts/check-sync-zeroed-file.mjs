// A power cut can leave a file with its size and nothing but zero bytes in it, or zeros from some place to its end. Such a file
// is damaged: it is never uploaded over the good version, a synced one gets the server's version back, a new one stays and is
// reported, and a damaged version that is on the server already never replaces a good file here. The real desktop host on a
// temp folder, the real engine and the real server module on a local port, two more devices in memory. Synthetic data only.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { listenLocal } from './lib/local-http.mjs'

const require = createRequire(import.meta.url)
const appRoot = fileURLToPath(new URL('..', import.meta.url))
const { createSyncHost } = require('../electron/sync.cjs')

globalThis.window = Object.assign(Object.create(null), {
  setTimeout: (...args) => setTimeout(...args),
  clearTimeout: (...args) => clearTimeout(...args),
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  fanotes: { platform: 'test' },
  location: { origin: 'http://127.0.0.1' },
})
const temporary = fs.mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), 'fanotes-sync-zeroed-'))
process.env.FANOTES_SYNC_DIR = path.join(temporary, 'server')
process.env.FANOTES_FANOTE_MIGRATION = '1'
const { httpServer, origin: ORIGIN } = await listenLocal()
process.env.FANOTES_PUBLIC_ORIGIN = ORIGIN
const { handleSyncRequest } = await import('../../fanotes-site/sync-api.mjs')
httpServer.on('request', async (request, response) => {
  if (await handleSyncRequest(request, response, new URL(request.url, 'http://localhost'))) return
  response.writeHead(404)
  response.end()
})
const vite = await createServer({ root: appRoot, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, ws: false } })
const { SyncApi } = await vite.ssrLoadModule('/src/lib/sync/api.ts')
const { SyncEngine } = await vite.ssrLoadModule('/src/lib/sync/engine.ts')
const { encryptMeta, sha256Hex } = await vite.ssrLoadModule('/src/lib/sync/crypto.ts')
const { judgeNote, isUnreadable } = await vite.ssrLoadModule('/src/lib/sync/noteJudge.ts')
const famd = await vite.ssrLoadModule('/src/lib/famd.ts')
const { createManagedNoteStore } = await vite.ssrLoadModule('/src/lib/managedNoteStore.ts')
const { HOMEWORK_FORMAT } = await vite.ssrLoadModule('/src/lib/homeworkNote.ts')
const calendar = await vite.ssrLoadModule('/src/lib/calendarModel.ts')
const homework = await vite.ssrLoadModule('/src/lib/homeworkStore.ts')
const { loadHomework } = require('../electron/local-mcp-vault.cjs')
const fanoteStore = require('../electron/fanote-store.cjs')
const { pdfSidePagesPath } = await vite.ssrLoadModule('/src/lib/pdfSidePages.ts')

let failed = 0
const ok = (name, pass, detail = '') => {
  if (!pass) failed += 1
  console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${pass || !detail ? '' : ` -> ${detail}`}`)
}
const same = (left, right) => Boolean(left && right) && Buffer.compare(Buffer.from(left), Buffer.from(right)) === 0
const say = (bytes) => (bytes ? `${bytes.length} bytes, ${Buffer.from(bytes).every((byte) => byte === 0) ? 'only zeros' : JSON.stringify(Buffer.from(bytes).toString('utf8').slice(0, 30))}` : 'not there')

const PASSWORD = 'korrektes pferd batterie'
const createMemoryHost = (id) => {
  const files = new Map()
  const state = new Map()
  let secrets = null
  let clock = 1_700_000_000_000
  return {
    files,
    put(file, bytes) { clock += 1000; files.set(file, { bytes: new Uint8Array(bytes), mtimeMs: clock }) },
    bytes: (file) => files.get(file)?.bytes ?? null,
    list: () => [...files.keys()],
    vaultId: async () => `vault-${id}`,
    scan: async () => [...files].map(([file, entry]) => ({ path: file, size: entry.bytes.byteLength, mtimeMs: entry.mtimeMs })),
    async read(file) { if (!files.has(file)) throw new Error(`missing ${file}`); return files.get(file).bytes },
    async write(file, bytes, mtimeMs) { files.set(file, { bytes: new Uint8Array(bytes), mtimeMs: mtimeMs || (clock += 1000) }); return { path: file, size: bytes.byteLength, mtimeMs: files.get(file).mtimeMs } },
    async remove(file) { files.delete(file) },
    readState: async (vaultId) => state.get(vaultId) ?? null,
    async writeState(vaultId, json) { if (json === null) state.delete(vaultId); else state.set(vaultId, json) },
    readSecrets: async () => secrets,
    async writeSecrets(json) { secrets = json },
  }
}
const createEngine = (host, name) => {
  const engine = new SyncEngine(new SyncApi(ORIGIN))
  engine.attach(host, { platform: 'linux', deviceName: () => name, automatic: () => false })
  return engine
}
const sync = async (...engines) => {
  for (const engine of engines) {
    await engine.syncNow()
    assert.equal(engine.getState().status, 'idle', engine.getState().error ?? '')
  }
}
const reported = (engine, file) => engine.getState().failed.some((item) => item.path === file)

const encode = (text) => new TextEncoder().encode(text)
const at = '2026-12-01T08:00:00.000Z'
const ink = { strokes: Array.from({ length: 12 }, (_, row) => ({ id: `s${row}`, points: Array.from({ length: 30 }, (__, step) => ({ x: step / 40, y: row / 20, p: 0.5 })), color: '#000', width: 2, tool: 'pen' })), sourceWidth: 800, sourceHeight: 1000 }
const contents = (word) => new Map([
  ['Notiz.md', encode(`# Notiz ${word}\n\n${'Ein Satz, der bleiben muss. '.repeat(20)}\n`)],
  ['Skizze.famd', encode(famd.serializeFamd(`# Skizze ${word}\n`, { ...famd.emptyFamdPayload(at), ink }))],
  [pdfSidePagesPath('Bio/Blatt.pdf'), encode(famd.serializeFamd(`Seitenblatt ${word}\n`, { ...famd.emptyFamdPayload(at), ink }))],
  ['Roman.story/story.json', encode(JSON.stringify({ format: 1, id: 'roman01', title: `Roman ${word}`, binder: ['abc123'], filler: 'x'.repeat(300) }))],
  ['Roman.story/scenes/abc123.json', encode(JSON.stringify({ format: 1, id: 'abc123', title: word, paragraphs: [{ id: 'p1', text: 'Es war einmal. '.repeat(40) }] }))],
  ['Roman.story/bible/notes/note01.md', encode(`# Figur ${word}\n\n${'Sie heisst Mira. '.repeat(20)}\n`)],
  ['Bio/Blatt.pdf', encode(`%PDF-1.4\n% ${word} ${'x'.repeat(900)}\n%%EOF\n`)],
  ['.fanotes/assets/ink-1.json', encode(JSON.stringify({ word, strokes: ink.strokes }))],
])
/** The same size, as a power cut leaves it. */
const zeroed = (bytes, keep = 0) => { const left = new Uint8Array(bytes.length); left.set(bytes.subarray(0, keep)); return left }

try {
  // ── The shared cases: Kotlin reads the same file ──
  const { cases } = JSON.parse(fs.readFileSync(new URL('./fixtures/zeroed-file-cases.json', import.meta.url), 'utf8'))
  for (const { name, path: file, parts, unreadable } of cases) {
    const bytes = new Uint8Array(Buffer.concat(parts.map((part) => (part.zeros ? Buffer.alloc(part.zeros) : Buffer.from(part.text, 'utf8')))))
    const judged = await judgeNote(file, bytes)
    const kinds = [famd.noteSyncKind(file, bytes), famd.judgeNoteBytes(file, bytes).kind, judged.kind]
    ok(`case: ${name}`, kinds.every((kind) => (kind === 'unreadable') === unreadable) && isUnreadable(judged) === unreadable && (famd.identitySyncBytes(file, bytes) === null) === unreadable, kinds.join(', '))
  }

  // ── A is the desktop on real files; B and C are other devices of the account ──
  const vault = path.join(temporary, 'vault')
  const userData = path.join(temporary, 'userData')
  for (const folder of [vault, userData]) fs.mkdirSync(folder, { recursive: true })
  let clock = Date.now() - 3_600_000
  const onA = {
    put(file, bytes) {
      const target = path.join(vault, file)
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.writeFileSync(target, bytes)
      clock += 5000
      fs.utimesSync(target, clock / 1000, clock / 1000)
    },
    bytes: (file) => (fs.existsSync(path.join(vault, file)) ? fs.readFileSync(path.join(vault, file)) : null),
    list: () => fs.readdirSync(vault, { recursive: true }).filter((file) => fs.statSync(path.join(vault, file)).isFile()),
  }
  const good = contents('gut')
  for (const [file, bytes] of good) onA.put(file, bytes)
  const A = createEngine(createSyncHost({ vaultRoot: async () => vault, userDataDirectory: userData, safeStorage: { isEncryptionAvailable: () => false }, trashItem: async (target) => fs.rmSync(target) }), 'Laptop')
  await A.start()
  await A.register('zeroed@example.com', PASSWORD)
  await sync(A)
  const hostB = createMemoryHost('b')
  const B = createEngine(hostB, 'Tablet')
  await B.start()
  await B.login('zeroed@example.com', PASSWORD)
  await sync(B)
  for (const [file, bytes] of good) ok(`first sync: ${file}`, same(hostB.bytes(file), bytes), say(hostB.bytes(file)))

  // ── Nothing but zeros in files that were synced ──
  const before = onA.list().length
  for (const [file, bytes] of good) onA.put(file, zeroed(bytes))
  await sync(A, B, A, B)
  for (const [file, bytes] of good) {
    ok(`zeros, ${file}: the other device keeps the good version`, same(hostB.bytes(file), bytes), say(hostB.bytes(file)))
    ok(`zeros, ${file}: the good version is back here`, same(onA.bytes(file), bytes), say(onA.bytes(file)))
  }
  ok('zeros: no copy of nothing is left behind', onA.list().length === before, onA.list().join(', '))
  ok('zeros: nothing is reported any more', A.getState().failed.length === 0, JSON.stringify(A.getState().failed))
  ok('zeros: the log says what happened', /nur noch aus Nullen/u.test(A.getState().log.map((entry) => entry.text).join('\n')))

  // ── The beginning is still there, the rest is zeros ──
  const texts = [...good].filter(([file]) => !file.endsWith('.pdf'))
  for (const [file, bytes] of texts) onA.put(file, zeroed(bytes, Math.floor(bytes.length / 2)))
  await sync(A, B, A, B)
  for (const [file, bytes] of texts) {
    ok(`half zeros, ${file}: the other device keeps the good version`, same(hostB.bytes(file), bytes), say(hostB.bytes(file)))
    ok(`half zeros, ${file}: the good version is back here`, same(onA.bytes(file), bytes), say(onA.bytes(file)))
    const name = path.basename(file).replace(/\.\w+$/u, '')
    const copies = onA.list().filter((other) => other !== file && path.basename(other).startsWith(name) && same(onA.bytes(other), zeroed(bytes, Math.floor(bytes.length / 2))))
    ok(`half zeros, ${file}: what was left of it stays as a copy`, copies.length === 1, onA.list().join(', '))
    ok(`half zeros, ${file}: the copy goes nowhere`, copies.every((copy) => hostB.bytes(copy.split(path.sep).join('/')) === null), copies.join(', '))
  }

  // ── Files the server never had ──
  const fresh = [...contents('neu')].map(([file, bytes]) => [file.replace('Roman.story', 'Drama.story').replace(/(Notiz|Skizze|Blatt|ink-1)/u, '$1-neu'), bytes])
  for (const [file, bytes] of fresh) onA.put(file, zeroed(bytes))
  await sync(A, B, A)
  for (const [file, bytes] of fresh) {
    ok(`new and zeros, ${file}: stays here as it is`, same(onA.bytes(file), zeroed(bytes)), say(onA.bytes(file)))
    ok(`new and zeros, ${file}: is not sent`, hostB.bytes(file) === null, say(hostB.bytes(file)))
    ok(`new and zeros, ${file}: is reported`, reported(A, file), JSON.stringify(A.getState().failed))
  }
  // Written whole after all: it goes up as any new file.
  for (const [file, bytes] of fresh) onA.put(file, bytes)
  await sync(A, B)
  for (const [file, bytes] of fresh) ok(`new and whole again, ${file}: is sent`, same(hostB.bytes(file), bytes) && !reported(A, file), say(hostB.bytes(file)))

  // ── An older app has sent the zeros, or a file that was cut off, already ──
  /** On B, with the record that app kept of it. */
  const sendDamaged = async (engine, file, bytes) => {
    hostB.put(file, bytes)
    const base = engine.state.files[file]
    const id = base.id
    const sha256 = await sha256Hex(bytes)
    const meta = await encryptMeta(engine.keys, id, { path: file, mtimeMs: Date.now(), size: bytes.length, sha256 })
    const blob = await engine.encryptForUpload(file, id, base.revision, bytes, sha256)
    const revision = await engine.sendBlob(file, id, base.revision, meta, await sha256Hex(blob), blob, { clear: true }, sha256)
    engine.state.files[file] = { id, revision, sha256, size: bytes.length, mtimeMs: hostB.files.get(file).mtimeMs, contentSha256: sha256 }
  }
  onA.put('Lang.famd', good.get('Skizze.famd'))
  await sync(A, B)
  await sendDamaged(B, 'Lang.famd', good.get('Skizze.famd').slice(0, 9000))
  for (const [file, bytes] of good) await sendDamaged(B, file, zeroed(bytes))
  await sync(A, A)
  for (const [file, bytes] of good) ok(`zeros on the server, ${file}: the good file here stays`, same(onA.bytes(file), bytes), say(onA.bytes(file)))
  ok('cut off on the server: the good file here stays', same(onA.bytes('Lang.famd'), good.get('Skizze.famd')), say(onA.bytes('Lang.famd')))
  const edited = encode('# Notiz gut\n\nHier weitergeschrieben.\n'.padEnd(700, 'x'))
  onA.put('Notiz.md', edited)
  await sync(A, A)
  ok('zeros on the server: an edit here stays in its file', same(onA.bytes('Notiz.md'), edited), say(onA.bytes('Notiz.md')))
  const hostC = createMemoryHost('c')
  const C = createEngine(hostC, 'Neues Gerät')
  await C.start()
  await C.login('zeroed@example.com', PASSWORD)
  await sync(C, C)
  for (const [file] of good) ok(`zeros on the server, ${file}: no file of zeros on a new device`, hostC.bytes(file) === null, say(hostC.bytes(file)))
  for (const [file, bytes] of fresh) ok(`zeros on the server: ${file} beside it arrives`, same(hostC.bytes(file), bytes), say(hostC.bytes(file)))
  // ── The device that sent the zeros: written there again, the file is well everywhere ──
  await sync(B, B)
  ok('zeros here and on the server: the file is left alone', same(hostB.bytes('Skizze.famd'), zeroed(good.get('Skizze.famd'))), say(hostB.bytes('Skizze.famd')))
  const again = contents('neu gezeichnet').get('Skizze.famd')
  hostB.put('Skizze.famd', again)
  await sync(B, A, C)
  for (const [name, bytes] of [['the device that sent zeros', hostB.bytes('Skizze.famd')], ['the device with the good file', onA.bytes('Skizze.famd')], ['the new device', hostC.bytes('Skizze.famd')]]) ok(`written again: ${name} has it`, same(bytes, again), say(bytes))

  // ── A version that a newer app wrote is not damaged ──
  // It counts as whole ('present') since #2430, although this app cannot read its payload: such a file goes from device to device
  // byte for byte and is never rewritten. Before, it counted as unreadable, and a loose v2 file waited until this app was newer too.
  // What is cut off or zeroed is found as ever, and a change on both sides keeps both versions.
  const newer = (version) => {
    const text = famd.serializeFamd('# Von einer neueren App\n', { ...famd.emptyFamdPayload(at), ink }, version)
    const json = text.slice(text.indexOf('\n{') + 1).trimEnd().replace(/"schema":"[^"]*"/u, '"schema":"fanotes-famd-v7"')
    const crc = (zlib.crc32(Buffer.from(json)) >>> 0).toString(16).padStart(8, '0')
    return encode(`# Von einer neueren App\n\n<!-- fanotes-famd:${version} chars=${json.length}${version === 'v2' ? ` crc=${crc}` : ''} -->\n${json}\n`)
  }
  const archive = async (bytes) => (await fanoteStore.core.writeFanote({ kind: 'famd', title: 'Heft', created: at, modified: at, generator: { app: 'FaNotes', version: '0.0.0-check', platform: 'linux' }, entries: { 'note.famd': bytes } })).bytes
  await A.fanoteFormatStep('claim')
  await A.fanoteFormatStep('progress', { done: 0, total: 0 })
  await A.fanoteFormatStep('done')
  for (const version of ['v1', 'v2']) {
    const loose = `Heft ${version}.famd`
    const packed = `Heft ${version} Archiv.fanote`
    onA.put(packed, await archive(good.get('Skizze.famd')))
    onA.put(loose, good.get('Skizze.famd'))
    await sync(A, B)
    for (const [file, bytes] of [[loose, newer(version)], [packed, await archive(newer(version))]]) {
      const cut = file === packed ? await archive(newer(version).slice(0, -200)) : newer(version).slice(0, -200)
      const mine = onA.bytes(file)
      ok(`newer ${version}, ${file}: it counts as whole`, famd.noteSyncKind(file, bytes) === 'present' && (await judgeNote(file, bytes)).kind === 'present', famd.noteSyncKind(file, bytes))
      for (const [what, damaged] of [['cut off', cut], ['zeros', zeroed(bytes)], ['half zeros', zeroed(bytes, Math.floor(bytes.length / 2))]]) ok(`newer ${version}, ${file}: ${what}, it counts as damaged`, famd.noteSyncKind(file, damaged) === 'unreadable' && isUnreadable(await judgeNote(file, damaged)), famd.noteSyncKind(file, damaged))
      await sendDamaged(B, file, cut)
      await sync(A)
      ok(`newer ${version}, ${file}: cut off, it does not replace the good file`, same(onA.bytes(file), mine), say(onA.bytes(file)))
      const told = () => A.getState().log.filter((entry) => entry.text.includes(`„${file}“`) && /beschädigt/u.test(entry.text)).length
      const before = told()
      await sendDamaged(B, file, bytes)
      await sync(A)
      ok(`newer ${version}, ${file}: whole, it arrives`, same(onA.bytes(file), bytes), say(onA.bytes(file)))
      ok(`newer ${version}, ${file}: nothing calls it damaged`, told() <= before)
      // Zeros in place of it here: the whole one comes back.
      onA.put(file, zeroed(bytes))
      await sync(A, A)
      ok(`newer ${version}, ${file}: zeros here get the whole one back`, same(onA.bytes(file), bytes), say(onA.bytes(file)))
    }
    // Changed on both sides: this app cannot put the two together, so both stay, each whole.
    const both = `Beide ${version}.famd`
    onA.put(both, good.get('Skizze.famd'))
    await sync(A, B)
    const [here, there] = [contents('hier').get('Skizze.famd'), newer(version)]
    onA.put(both, here)
    hostB.put(both, there)
    await sync(B, A, B, A)
    for (const [device, list, read] of [['here', onA.list(), onA.bytes], ['the other device', hostB.list(), hostB.bytes]]) {
      const kept = list.filter((other) => path.basename(other).startsWith(`Beide ${version}`)).map((other) => read(other))
      ok(`newer ${version}, changed on both sides, ${device}: both versions are kept, one as a conflict copy`, kept.length === 2 && [here, there].every((bytes) => kept.some((other) => same(other, bytes))), list.filter((other) => other.includes('Beide')).join(', '))
    }
  }

  // ── The task list and the calendar, written into while they are zeros ──
  const failure = async (run) => { try { await run(); return '' } catch (error) { return String(error?.message ?? error) } }
  const task = (id) => ({ id, title: id, notes: '', subject: '', dueDate: null, dueTime: null, done: false, kind: 'homework', priority: 'normal', createdAt: at, updatedAt: at })
  const event = (id) => ({ ...calendar.sanitizeCalendarDocument({ calendars: calendar.emptyCalendarDocument().calendars, events: [{ id, calendarId: calendar.emptyCalendarDocument().calendars[0].id, title: id, start: '2026-12-01T08:00', end: '2026-12-01T09:00' }] }).events[0] })
  const LISTS = [
    { file: homework.HOMEWORK_NOTE_PATH, format: { ...HOMEWORK_FORMAT, afterWrite: undefined }, whole: { version: 1, tasks: [1, 2, 3, 4].map((n) => task(`Aufgabe ${n}`)) }, add: (list) => ({ ...list, tasks: [...list.tasks, task('Neu')] }) },
    { file: calendar.CALENDAR_NOTE_PATH, format: { path: calendar.CALENDAR_NOTE_PATH, title: calendar.CALENDAR_NOTE_TITLE, marker: calendar.CALENDAR_MARKER_START, empty: calendar.emptyCalendarDocument, load: calendar.loadCalendarMarkdown, serialize: calendar.serializeCalendarMarkdown, merge: calendar.mergeCalendarDocuments }, whole: { ...calendar.emptyCalendarDocument(), events: [1, 2, 3, 4].map((n) => event(`Termin ${n}`)) }, add: (list) => ({ ...list, events: [...list.events, event('Neu')] }) },
  ]
  window.fanotes = {
    platform: 'linux',
    readFile: async (file) => { const bytes = onA.bytes(file); if (!bytes) throw new Error('ENOENT: no such file'); return bytes.toString('utf8') },
    writeFile: async (file, text) => { onA.put(file, encode(text)); return { ok: true } },
    createNote: async (_folder, title) => { onA.put(`${title}.md`, encode(`# ${title}\n`)); return { relativePath: `${title}.md` } },
  }
  for (const { file, format, whole, add } of LISTS) {
    const text = `${format.serialize(whole)}\nEigener Text unter der Liste, der bleibt.\n`
    onA.put(file, encode(text))
    await sync(A, B)
    for (const [name, keep] of [['zeros', 0], ['half zeros', Math.floor(encode(text).length / 2)]]) {
      const left = zeroed(encode(text), keep)
      onA.put(file, left)
      let state = null
      const store = createManagedNoteStore(format, (next) => { state = next })
      await failure(() => store.open())
      await failure(() => store.edit(add(state?.document ?? format.empty())))
      ok(`${name}, ${file}: an entry made now is not written into it`, same(onA.bytes(file), left), say(onA.bytes(file)))
      if (format.path === homework.HOMEWORK_NOTE_PATH) ok(`${name}, ${file}: a program that is let in is told so as well`, loadHomework(Buffer.from(left).toString('utf8')).ok === false)
      ok(`${name}, ${file}: the view says that the file is damaged`, state?.damaged === true)
      await sync(A, B, A)
      ok(`${name}, ${file}: the whole list is back here`, same(onA.bytes(file), encode(text)), say(onA.bytes(file)))
      ok(`${name}, ${file}: and stays on the other device`, same(hostB.bytes(file), encode(text)), say(hostB.bytes(file)))
    }
  }
  // ── A list written anew after the old one was trashed, with a damaged payload behind it: put together it would be damaged again ──
  for (const { file, format, whole } of LISTS) {
    const good = encode(format.serialize(whole))
    onA.put(file, good)
    await sync(A, B)
    A.state.replaced = [file]
    const left = encode(`${format.serialize(whole)}\n<!-- fanotes-famd:v2 chars=900 crc=00c0ffee -->\n{"schema":"fanotes-famd-v2","ink`)
    onA.put(file, left)
    let stopped = false
    const ended = await Promise.race([sync(A, B).then(() => true), new Promise((resolve) => { setTimeout(() => resolve(false), 10_000) })])
    if (!ended) { stopped = true; A.stop?.() }
    ok(`written anew and damaged, ${file}: the sync comes to an end`, !stopped)
    if (stopped) continue
    ok(`written anew and damaged, ${file}: the whole list is back here and on the other device`, same(onA.bytes(file), good) && same(hostB.bytes(file), good), `${say(onA.bytes(file))}, ${say(hostB.bytes(file))}`)
    ok(`written anew and damaged, ${file}: what was damaged stays as a copy`, onA.list().some((other) => other !== file && same(onA.bytes(other), left)), onA.list().join(', '))
  }
  for (const engine of [A, B, C]) engine.stop?.()
} finally {
  await vite.close()
  httpServer.close()
  httpServer.closeAllConnections?.()
  fs.rmSync(temporary, { recursive: true, force: true })
}
console.log(failed ? `check-sync-zeroed-file: ${failed} failed` : 'check-sync-zeroed-file: ok')
process.exit(failed ? 1 : 0)
