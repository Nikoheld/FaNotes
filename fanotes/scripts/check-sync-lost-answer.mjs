// An upload reaches the server, but its answer does not reach this computer: the app is killed or the connection breaks between
// the server's write and the saved sync state. What the user does next (trash, rename, move, type on, take words out, draw) is
// an edit of the version that was sent, not a clash with it. Nothing comes back, nothing is doubled, no conflict copy.
// Another device's later version is never taken for this computer's own.
// Real sync server (fanotes-site/sync-api.mjs, temp data, 127.0.0.1), real vault folders and sync host (electron/sync.cjs),
// made-up notes. A kill freezes the host and the network at that moment: the next start finds only what was on the disk. In the
// last cases a process of its own runs the engine and really gets SIGKILL. PART=0/4 runs a part, ONLY=text the cases with it.
// OLD_APP=<fanotes folder of an older version> gives that version's engine to the second device (OLD_ON=Laptop: to the first).
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import fsp from 'node:fs/promises'
import { createServer as createHttpServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

// Four processes side by side, each with a server and accounts of its own.
if (process.argv[2] !== '--child' && !process.env.PART && !process.env.ONLY) {
  const codes = await Promise.all(Array.from({ length: 4 }, (_, index) => new Promise((resolve) => {
    spawn(process.execPath, [fileURLToPath(import.meta.url)], { env: { ...process.env, PART: `${index}/4` }, stdio: 'inherit' }).on('exit', (code) => resolve(code ?? 1))
  })))
  process.exit(codes.some(Boolean) ? 1 : 0)
}

const nodeRequire = createRequire(import.meta.url)
const appRoot = fileURLToPath(new URL('..', import.meta.url))
globalThis.window = Object.assign(Object.create(null), {
  setTimeout: (...args) => setTimeout(...args),
  clearTimeout: (...args) => clearTimeout(...args),
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  fanotes: { platform: 'test' },
  location: { origin: 'http://127.0.0.1' },
})
const child = process.argv[2] === '--child' ? JSON.parse(process.argv[3]) : null
const base = child?.base ?? mkdtempSync(join(tmpdir(), 'fanotes-lost-answer-'))
let origin = child?.origin ?? ''
/** Called with the request once the server has written an upload, before the answer goes out. True: no answer. */
let onUploaded = null
let httpServer = null
const isUpload = (method, url) => (method === 'PUT' && /\/sync\/files\/[^/?]+$/u.test(url.split('?')[0])) || (method === 'POST' && /\/uploads\/[^/]+\/complete/u.test(url))
const isDelete = (method, url) => method === 'DELETE' && /\/sync\/files\/[^/?]+$/u.test(url.split('?')[0])
const print = console.log
if (!child) {
  process.env.FANOTES_SYNC_DIR = join(base, 'server')
  process.env.FANOTES_SYNC_REGISTER_PER_HOUR = '1000'
  process.env.FANOTES_FANOTE_MIGRATION = '1'
  // Files above 64 KiB go up in parts.
  process.env.FANOTES_SYNC_CHUNKED_MIN_BYTES = String(64 * 1024)
  process.env.FANOTES_SYNC_CHUNK_BYTES = String(64 * 1024)
  const quiet = (...args) => { if (!(typeof args[0] === 'string' && args[0].startsWith('{"time"'))) print(...args) }
  console.log = quiet
  console.warn = quiet
  const probe = createHttpServer()
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve))
  const { port } = probe.address()
  await new Promise((resolve) => probe.close(resolve))
  origin = `http://127.0.0.1:${port}`
  process.env.FANOTES_PUBLIC_ORIGIN = origin
  const { handleSyncRequest } = await import('../../fanotes-site/sync-api.mjs')
  httpServer = createHttpServer(async (request, response) => {
    if (onUploaded && isUpload(request.method, request.url)) {
      const { end } = response
      response.end = (...args) => {
        if (response.statusCode < 300 && onUploaded?.()) { response.destroy(); return response }
        return end.apply(response, args)
      }
    }
    if (await handleSyncRequest(request, response, new URL(request.url, 'http://localhost'))) return
    response.writeHead(404)
    response.end()
  })
  await new Promise((resolve) => httpServer.listen(port, '127.0.0.1', resolve))
}
const vite = await createServer({ root: appRoot, appType: 'custom', logLevel: 'silent', cacheDir: join(base, child ? 'vite-child' : 'vite'), optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false, watch: null } })
const { SyncApi } = await vite.ssrLoadModule('/src/lib/sync/api.ts')
const { SyncEngine } = await vite.ssrLoadModule('/src/lib/sync/engine.ts')
const oldVite = process.env.OLD_APP ? await createServer({ root: process.env.OLD_APP, appType: 'custom', logLevel: 'silent', cacheDir: join(base, 'vite-old'), optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false, watch: null } }) : null
const older = oldVite && { SyncApi: (await oldVite.ssrLoadModule('/src/lib/sync/api.ts')).SyncApi, SyncEngine: (await oldVite.ssrLoadModule('/src/lib/sync/engine.ts')).SyncEngine }
const famd = await vite.ssrLoadModule('/src/lib/famd.ts')
const homework = await vite.ssrLoadModule('/src/lib/homeworkStore.ts')
const calendar = await vite.ssrLoadModule('/src/lib/calendarModel.ts')
const { createSyncHost } = nodeRequire('../electron/sync.cjs')
const goneFiles = nodeRequire('../electron/gone-files.cjs')
const { companionPaths } = nodeRequire('../electron/note-companions.cjs')
const { companionNotePath } = nodeRequire('../electron/famd.cjs')
const fanoteStore = nodeRequire('../electron/fanote-store.cjs')

const PASSWORD = 'korrektes pferd batterie'
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const never = () => new Promise(() => undefined)
// The server allows a number of requests a minute. When it asks for a pause, the clock moves on instead of the check waiting.
const realNow = Date.now.bind(Date)
let ahead = 0
Date.now = () => realNow() + ahead

/** A computer with a real vault folder and the app's sync host. */
let computers = 0
const computer = async (name, account, root = join(base, `computer-${++computers}`)) => {
  mkdirSync(join(root, 'vault'), { recursive: true })
  const seal = (buffer) => Buffer.from(buffer.map((byte) => byte ^ 0x5a))
  const real = createSyncHost({
    vaultRoot: async () => join(root, 'vault'),
    userDataDirectory: join(root, 'data'),
    keyringReady: async () => true,
    safeStorage: { isEncryptionAvailable: () => true, encryptString: (text) => seal(Buffer.from(text, 'utf8')), decryptString: (bytes) => seal(bytes).toString('utf8') },
  })
  if (account) await real.writeSecrets(account)
  const d = { name, root, vault: join(root, 'vault'), host: real, lose: null, offline: false }
  // Every write is a second later than the one before, on every computer.
  d.put = async (path, data) => {
    const target = join(d.vault, path)
    await fsp.mkdir(dirname(target), { recursive: true })
    await fsp.writeFile(target, data)
    clock += 1000
    await fsp.utimes(target, clock / 1000, clock / 1000)
  }
  d.launch = async (offline = false) => {
    d.engine?.dispose()
    /** One run of the app. Once it is dead, nothing it still does reaches the disk or the network, and nothing answers. */
    const run = { dead: false }
    d.run = run
    d.offline = offline
    const host = Object.fromEntries(Object.entries(real).map(([key, value]) => [key, typeof value !== 'function' ? value : async (...args) => {
      if (run.dead) return never()
      if (d.onHost?.(key, args, run)) return never()
      const result = await value(...args)
      return run.dead ? never() : result
    }]))
    const fetchImpl = async (input, init) => {
      if (run.dead) return never()
      if (d.offline) throw new TypeError('fetch failed')
      const { lose } = d
      const upload = (lose?.delete ? isDelete : isUpload)(init?.method ?? 'GET', String(input))
      if (upload && lose && !lose.arrives && --lose.after <= 0) return lose.now(run)
      const response = await globalThis.fetch(input, init)
      if (run.dead) return never()
      if (d.offline) throw new TypeError('fetch failed')
      if (upload && lose?.arrives && response.ok && --lose.after <= 0) {
        await response.arrayBuffer()
        return lose.now(run)
      }
      return response
    }
    const app = older && name === (process.env.OLD_ON ?? 'Tower') ? older : { SyncApi, SyncEngine }
    d.engine = new app.SyncEngine(new app.SyncApi(origin, fetchImpl))
    d.engine.attach(host, { platform: 'linux', deviceName: () => name, automatic: () => false, mergeBases: true, vaultSync: () => true, isPathBusy: (path) => path === d.busy, excludedPrefixes: () => [], includeHistory: () => true, onApplied: () => undefined, onConflict: () => undefined, onSignedOut: () => undefined })
    await d.engine.start()
  }
  d.sync = async () => {
    for (let turn = 0; turn < 5; turn += 1) {
      await d.engine.syncNow('manual')
      if (d.engine.getState().status !== 'paused') break
      ahead += 61_000
    }
    await d.engine.flushMergeBases()
    assert.equal(d.engine.getState().status, 'idle', d.engine.getState().error)
  }
  /** A sync that ends at the `after`th upload: the app is killed (`how` 'killed'), or the connection breaks and the app goes on. */
  d.lostSync = async ({ arrives, how, after = 1, delete: removes = false, before = () => undefined }) => {
    let reached = false
    const over = new Promise((resolve) => {
      d.lose = {
        arrives,
        after,
        delete: removes,
        now: (run) => {
          d.lose = null
          reached = true
          if (how === 'killed') { run.dead = true; resolve(); return never() }
          d.offline = true
          throw new TypeError('fetch failed')
        },
      }
    })
    await Promise.race([over, d.engine.syncNow('manual')])
    assert.ok(reached, 'the answer was lost')
    // The user goes on before the next sync gets through (`d.offline = false`).
    if (how === 'killed') { await sleep(20); await before(); await d.launch(true) } else await d.engine.persistChain
  }
  d.files = async () => (await real.scan()).map((entry) => entry.path).filter((path) => !path.startsWith('.')).sort()
  d.read = (path) => fsp.readFile(join(d.vault, path))
  return d
}
let clock = realNow() - 1e8
let born = realNow() - 1e9

// ── Notes ────────────────────────────────────────────────────────────────
const T0 = '2026-10-01T10:00:00.000Z'
const strokeOf = (label, points = 3) => ({ label, id: label, color: '#111', width: 2, points: Array.from({ length: points }, (_, at) => ({ x: (label.charCodeAt(0) + at / points) / 1000, y: 0.1 + label.length / 100 })) })
const page = (strokes, points) => ({ schemaVersion: 1, title: 'Heft', paperStyle: 'lined', sourceWidth: 900, sourceHeight: 1273, sourceOriginX: 0, sourceOriginY: 0, createdAt: T0, updatedAt: new Date(clock += 1000).toISOString(), strokes: strokes.map((label) => strokeOf(label, points)) })
const inkFile = (strokes, points) => famd.serializeFamd('# Heft', { ...famd.emptyFamdPayload(), ink: page(strokes, points) }, 'v2')
const strokesIn = (text) => (famd.parseFamd(text).payload?.ink?.strokes ?? []).map((stroke) => stroke.label)
/** All words in one line: two versions of it cannot be put together line by line. */
const prose = (words) => `# Heft\n\n${words.join(' ')}\n`
const wordsIn = (text) => text.replace(/^# .*\n/u, '').split(/\s+/u).filter(Boolean)
const archive = async (entries, created) => {
  const bytes = new Map(Object.entries(entries).map(([name, text]) => [name, new TextEncoder().encode(text)]))
  const source = await fanoteStore.core.fanoteContentHash(Object.fromEntries([...bytes].map(([name, data]) => [name, { sha256: createHash('sha256').update(data).digest('hex'), size: data.length }])))
  return Buffer.from((await fanoteStore.core.writeFanote({ kind: entries['note.famd'] ? 'famd' : 'markdown', title: 'Heft', created, modified: new Date(clock += 1000).toISOString(), generator: fanoteStore.generatorFor('0.0.0'), entries: new Map([...bytes, ['preview.pdf', fanoteStore.placeholderPreviewPdf()]]), preview: { source } })).bytes)
}
const entryOf = async (bytes, name) => {
  const open = fanoteStore.core.openFanote(new Uint8Array(bytes))
  return open.names.includes(name) ? Buffer.from(await open.read(name)).toString() : null
}
const createdOf = (bytes) => fanoteStore.core.openFanote(new Uint8Array(bytes)).manifest.created
const taskList = (ids) => homework.serializeHomeworkMarkdown({ version: 1, tasks: ids.map((id) => ({ id, title: `Aufgabe ${id}`, notes: '', subject: '', dueDate: null, dueTime: null, done: false, kind: 'homework', priority: 'normal', createdAt: T0, updatedAt: T0 })) })
const tasksIn = (text) => { const loaded = homework.loadHomeworkMarkdown(text); assert.ok(loaded.ok, 'the task list reads'); return loaded.document.tasks.map((item) => item.id) }
const eventList = (ids) => calendar.serializeCalendarMarkdown({ version: 1, calendars: calendar.defaultCalendars(), events: ids.map((id) => ({ id, calendarId: 'school', title: `Termin ${id}`, start: '2026-05-04T10:00', end: '2026-05-04T11:00', allDay: false, location: '', notes: '', notePath: '', recurrence: 'none', recurrenceUntil: null, exceptionDates: [] })) })
const eventsIn = (text) => { const loaded = calendar.loadCalendarMarkdown(text); assert.ok(loaded.ok, 'the calendar reads'); return loaded.document.events.map((item) => item.id) }
const list = (path, write, read) => ({ path, list: true, make: async (words) => (path.endsWith('.fanote') ? archive({ 'note.md': write(words) }, T0) : write(words)), read: async (bytes) => read(path.endsWith('.fanote') ? await entryOf(bytes, 'note.md') : bytes.toString()) })
const PDF = `%PDF-1.4\n% Blatt ${'x'.repeat(300)}\n%%EOF\n`
/** `path`: the file whose upload loses its answer. `note`: the entry the user sees and moves. */
const FORMATS = {
  md: { path: 'Heft.md', make: prose, read: (bytes) => wordsIn(bytes.toString()) },
  ink: { note: 'Heft.md', path: 'Heft.famd', beside: { 'Heft.md': '# Heft\n' }, draws: true, make: (words) => inkFile(words), read: (bytes) => strokesIn(bytes.toString()) },
  'ink in parts': { note: 'Heft.md', path: 'Heft.famd', beside: { 'Heft.md': '# Heft\n' }, draws: true, make: (words) => inkFile(words, 6000), read: (bytes) => strokesIn(bytes.toString()) },
  fanote: { path: 'Heft.fanote', make: (words, created) => archive({ 'note.md': prose(words) }, created), read: async (bytes) => wordsIn(await entryOf(bytes, 'note.md')) },
  'fanote ink': { path: 'Heft.fanote', draws: true, make: (words, created) => archive({ 'note.md': '# Heft\n', 'note.famd': inkFile(words) }, created), read: async (bytes) => strokesIn(await entryOf(bytes, 'note.famd')) },
  'pdf ink': { note: 'Blatt.pdf', path: 'Blatt.famd', beside: { 'Blatt.pdf': PDF }, draws: true, make: (words) => inkFile(words), read: (bytes) => strokesIn(bytes.toString()) },
  tasks: list('Hausaufgaben.md', taskList, tasksIn),
  calendar: list('Kalender.md', eventList, eventsIn),
  'fanote tasks': list('Hausaufgaben.fanote', taskList, tasksIn),
}
const readAny = async (d, path) => {
  const bytes = await d.read(path)
  const format = Object.values(FORMATS).find((item) => item.path.slice(item.path.lastIndexOf('.')) === path.slice(path.lastIndexOf('.')) && (item.list ? path.startsWith(item.path.slice(0, item.path.lastIndexOf('.'))) : true))
  if (path.endsWith('.fanote')) {
    if (path.startsWith('Hausaufgaben')) return tasksIn(await entryOf(bytes, 'note.md'))
    const ink = await entryOf(bytes, 'note.famd')
    return ink === null ? wordsIn(await entryOf(bytes, 'note.md')) : strokesIn(ink)
  }
  if (path.endsWith('.famd')) return strokesIn(bytes.toString())
  if (path.startsWith('Hausaufgaben')) return tasksIn(bytes.toString())
  if (path.startsWith('Kalender')) return eventsIn(bytes.toString())
  return format && path.endsWith('.md') ? wordsIn(bytes.toString()) : bytes.toString()
}
/** Every note with what is in it. */
const contents = async (d) => Object.fromEntries(await Promise.all((await d.files()).map(async (path) => [path, await readAny(d, path)])))

/** The user's rename, move or trash (`to` null) in the app, as App.tsx and main.cjs do it. */
const change = async (d, from, to) => {
  const moved = async (path, next) => {
    if (!existsSync(join(d.vault, path))) return
    if (next === null) await fsp.rm(join(d.vault, path), { recursive: true })
    else { await fsp.mkdir(dirname(join(d.vault, next)), { recursive: true }); await fsp.rename(join(d.vault, path), join(d.vault, next)) }
    if (path !== from) goneFiles.note(path)
  }
  const left = await d.engine.beginLeaving(from)
  await goneFiles.during(from, async () => {
    await moved(from, to)
    for (const own of companionPaths(from)) await moved(own, to && companionNotePath(to, own.slice(own.lastIndexOf('.'))))
  })
  d.engine.markGone(from, goneFiles.take(from))
  left()
}

if (child) {
  // The app in a process of its own: one sync, in which the server kills it.
  const d = await computer(child.name, null, child.root)
  await d.launch()
  await d.engine.syncNow('manual')
  process.exit(3)
}

let accounts = 0
const pair = async (fill, converted) => {
  accounts += 1
  ahead += 61_000
  const one = await computer('Laptop')
  await one.launch()
  await one.engine.register(`lost${accounts}@example.com`, PASSWORD)
  if (converted) for (const step of [['claim'], ['progress', { done: 0, total: 0 }], ['done']]) await one.engine.fanoteFormatStep(...step)
  await fill(one)
  await one.sync()
  // The same device id on both, as after a copied profile: the id alone must never decide whose version it is.
  const two = await computer('Tower', await one.host.readSecrets())
  await two.launch()
  await two.sync()
  await one.sync()
  return [one, two]
}
const settle = async (one, two) => { for (let round = 0; round < 2; round += 1) { await one.sync(); await two.sync() } await one.sync() }

let passed = 0
let number = 0
const failed = []
const only = process.env.ONLY
const [part, parts] = (process.env.PART ?? '0/1').split('/').map(Number)
const check = async (name, run) => {
  if ((only && !name.includes(only)) || number++ % parts !== part) return
  const started = realNow()
  try {
    await run()
    passed += 1
    if (process.env.VERBOSE) print(`  ok  ${name} (${realNow() - started} ms)`)
  } catch (error) {
    failed.push(name)
    print(`FAILED: ${name}\n        ${String(error?.message ?? error).split('\n').filter(Boolean).slice(0, process.env.VERBOSE ? 40 : 1).join('\n        ')}`)
  }
}

/** What the user does after the answer was lost. */
const THEN = {
  nothing: () => undefined,
  'types on': async ({ d, format, save }) => save(['eins', 'zwei', 'drei']),
  'takes the new words out': async ({ save }) => save(['eins']),
  'takes the old word out': async ({ save }) => save(['zwei']),
  'trashes it': async ({ d, note }) => change(d, note, null),
  'renames it': async ({ d, note }) => change(d, note, `Neu${note.slice(note.lastIndexOf('.'))}`),
  'moves it': async ({ d, note }) => change(d, note, `Fach/${note}`),
  'types on and renames it': async ({ d, note, save }) => { await save(['eins', 'zwei', 'drei']); await change(d, note, `Neu${note.slice(note.lastIndexOf('.'))}`) },
  'renames it in the file manager': async ({ d, path }) => { const next = path.replace(/^[^.]+/u, 'Neu'); await fsp.rename(join(d.vault, path), join(d.vault, next)) },
  'trashes it and writes another': async ({ d, note, format, path }) => { await change(d, note, null); for (const [file, data] of Object.entries(format.beside ?? {})) await d.put(file, data); await d.put(path, await format.make(['anders'], new Date(born += 60_000).toISOString())) },
}

try {
  for (const [kind, format] of Object.entries(FORMATS)) {
    const { path } = format
    const note = format.note ?? path
    const converted = path.endsWith('.fanote')
    for (const known of [true, false]) for (const [arrives, how] of [[true, 'killed'], [true, 'cut'], [false, 'killed']]) {
      const prepare = async () => {
        const created = new Date(born += 60_000).toISOString()
        const [one, two] = await pair(async (d) => {
          await d.put('Andere.md', prose(['bleibt']))
          for (const [file, data] of Object.entries(format.beside ?? {})) await d.put(file, data)
          if (known) await d.put(path, await format.make(['eins'], created))
        }, converted)
        const save = async (words, d = one) => { await d.put(path, await format.make(words, created)); d.engine.markEdited(path) }
        await save(['eins', 'zwei'])
        await one.lostSync({ arrives, how })
        return { one, two, save }
      }
      const name = `${kind}, ${known ? 'changed' : 'new'}, ${arrives ? 'arrived' : 'not arrived'}, ${how}`
      for (const [what, act] of Object.entries(THEN)) {
        // A list or a companion renamed outside the app is another matter.
        // Edited, not sent and then renamed outside the app, nobody can tell it from a new note.
        if (what.includes('file manager') && (format.note || format.list || !arrives)) continue
        await check(`${name}: the user ${what}`, async () => {
          const { one, two, save } = await prepare()
          await act({ d: one, note, path, format, save })
          const wanted = await contents(one)
          one.offline = false
          await settle(one, two)
          for (const d of [one, two]) {
            assert.deepEqual(await contents(d), wanted, d.name)
            assert.deepEqual(d.engine.getState().failed, [], d.name)
          }
        })
      }
      if (!arrives) continue
      // Another device goes on from the version that arrived. That is a later version of its own: nothing of it may be lost.
      for (const mine of ['nothing', 'types on', 'trashes it']) await check(`${name}: another device goes on, here the user ${mine === 'nothing' ? 'does nothing' : mine}`, async () => {
        const { one, two, save } = await prepare()
        await two.sync()
        await save(['eins', 'zwei', 'vier'], two)
        await two.sync()
        if (mine !== 'nothing') await THEN[mine]({ d: one, note, path, format, save })
        one.offline = false
        await settle(one, two)
        const all = await contents(one)
        assert.deepEqual(await contents(two), all)
        const versions = Object.entries(all).filter(([file]) => !file.startsWith('Andere') && Array.isArray(all[file]) && (file.endsWith(path.slice(path.lastIndexOf('.')))))
        const words = new Set(versions.flatMap(([, found]) => found))
        for (const word of ['eins', 'zwei', 'vier', ...(mine === 'types on' ? ['drei'] : [])]) assert.ok(words.has(word), `„${word}“ is lost: ${JSON.stringify(all)}`)
        assert.ok(all[path]?.includes('vier'), `the other device's version is not in the note: ${JSON.stringify(all)}`)
        assert.ok(versions.length <= 2, `one copy at most: ${JSON.stringify(all)}`)
        if (process.env.VERBOSE) print(`      ${versions.length - 1} copy`)
      })
    }
  }

  // What the record of a sent upload must not do.
  const edited = async (kind) => {
    const format = FORMATS[kind]
    const created = new Date(born += 60_000).toISOString()
    const [one, two] = await pair(async (d) => d.put(format.path, await format.make(['eins'], created)), format.path.endsWith('.fanote'))
    const save = async (words, d = one) => { await d.put(format.path, await format.make(words, created)); d.engine.markEdited(format.path) }
    const older = await one.read(format.path)
    await save(['eins', 'zwei'])
    return { one, two, save, older, path: format.path, slot: one.engine.vaultId }
  }
  const everywhere = (d) => contents(d).then((all) => new Set(Object.values(all).flat()))
  /** The records of sent uploads, told from the other small states by what is in them. */
  const isRecord = (text) => typeof text === 'string' && text.includes('"kind":"sent"')
  for (const kind of ['md', 'fanote', 'tasks']) {
    await check(`${kind}: the answer came, killed before the state is saved, the user types on`, async () => {
      const { one, two, save, slot } = await edited(kind)
      let sent = false
      const dead = new Promise((resolve) => {
        const { sendBlob } = one.engine
        one.engine.sendBlob = async (...args) => { const revision = await sendBlob.apply(one.engine, args); sent = true; return revision }
        one.onHost = (key, args, run) => {
          if (!sent || key !== 'writeState' || args[0] !== slot) return false
          // What was put on its way before this write still reaches the disk.
          one.onHost = null
          setTimeout(() => { run.dead = true; resolve() }, 30)
          return true
        }
      })
      await Promise.race([dead, one.engine.syncNow('manual')])
      assert.ok(one.run.dead)
      await one.launch(true)
      await save(['eins', 'zwei', 'drei'])
      const wanted = await contents(one)
      one.offline = false
      await settle(one, two)
      for (const d of [one, two]) assert.deepEqual(await contents(d), wanted, d.name)
    })
    for (const [what, forget] of [
      ['the sync state is lost', async (d, slot) => d.host.writeState(slot, null)],
      ['another account was signed in meanwhile', null],
    ]) await check(`${kind}: ${what} and an older folder is put back: the version that was sent is not taken for its base`, async () => {
      const { one, two, older, path, slot } = await edited(kind)
      const secrets = await one.host.readSecrets()
      await one.lostSync({ arrives: true, how: 'killed', before: () => forget?.(one, slot) })
      if (!forget) {
        await one.engine.logout()
        one.offline = false
        accounts += 1
        await one.engine.register(`lost${accounts}@example.com`, PASSWORD)
        await one.engine.persistChain
        one.run.dead = true
        await one.host.writeSecrets(secrets)
        await one.launch(true)
      }
      await one.put(path, older)
      one.offline = false
      await settle(one, two)
      for (const d of [one, two]) assert.ok((await everywhere(d)).has('zwei'), `${d.name}: the newer version is gone: ${JSON.stringify(await contents(d))}`)
    })
    await check(`${kind}: the record cannot be read at first: nothing is decided until it can`, async () => {
      const { one, two, save, slot } = await edited(kind)
      await one.lostSync({ arrives: true, how: 'killed' })
      await save(['eins', 'zwei', 'drei'])
      const wanted = await contents(one)
      let refused = 0
      const { readState } = one.host
      one.engine.host.readState = async (id) => {
        const text = await readState(id)
        if (id !== slot && isRecord(text)) { refused += 1; throw new Error('EIO') }
        return text
      }
      one.offline = false
      await one.engine.syncNow('manual')
      await one.engine.syncNow('manual')
      assert.ok(refused > 0, 'the record was asked for')
      assert.deepEqual(await contents(one), wanted)
      one.engine.host.readState = readState
      await settle(one, two)
      for (const d of [one, two]) assert.deepEqual(await contents(d), wanted, d.name)
    })
    await check(`${kind}: the record cannot be written: the sync goes on and nothing is lost`, async () => {
      const { one, two, save, slot } = await edited(kind)
      const { writeState } = one.engine.host
      let refused = 0
      one.engine.host.writeState = async (id, text) => {
        if (id !== slot && isRecord(text)) { refused += 1; throw new Error('ENOSPC') }
        return writeState(id, text)
      }
      await one.lostSync({ arrives: true, how: 'cut' })
      assert.ok(refused > 0)
      await save(['eins', 'zwei', 'drei'])
      one.offline = false
      await settle(one, two)
      for (const d of [one, two]) for (const word of ['eins', 'zwei', 'drei']) assert.ok((await everywhere(d)).has(word), `${d.name}: ${word}`)
    })
    await check(`${kind}: the upload was sent by an older version, which writes no record: nothing is lost`, async () => {
      const { one, two, save, slot } = await edited(kind)
      await one.lostSync({ arrives: true, how: 'killed', before: async () => {
        const { sentKey, ...state } = JSON.parse(await one.host.readState(slot))
        assert.ok(sentKey)
        await one.host.writeState(slot, JSON.stringify(state))
      } })
      await save(['eins', 'zwei', 'drei'])
      one.offline = false
      await settle(one, two)
      const all = await contents(one)
      assert.deepEqual(await contents(two), all)
      assert.ok(Object.keys(all).length <= 2, JSON.stringify(all))
      for (const word of ['eins', 'zwei', 'drei']) assert.ok(Object.values(all).flat().includes(word), word)
    })
    await check(`${kind}: no record stays behind`, async () => {
      const { one, two } = await edited(kind)
      const slots = new Set()
      one.onHost = (key, args) => { if (key === 'writeState' && isRecord(args[1])) slots.add(args[0]); return false }
      await one.lostSync({ arrives: true, how: 'killed' })
      one.offline = false
      await settle(one, two)
      await one.engine.sentChain
      assert.ok(slots.size > 0)
      for (const slot of slots) assert.equal(await one.host.readState(slot), null)
    })
  }

  await check('renamed in the file manager, the answer to the new name is lost, the user types on: the old name stays away', async () => {
    const [one, two] = await pair((d) => d.put('Heft.md', prose(['eins'])))
    await fsp.rename(join(one.vault, 'Heft.md'), join(one.vault, 'Neu.md'))
    await one.lostSync({ arrives: true, how: 'killed' })
    await one.put('Neu.md', prose(['eins', 'zwei']))
    one.offline = false
    await settle(one, two)
    for (const d of [one, two]) assert.deepEqual(await contents(d), { 'Neu.md': ['eins', 'zwei'] }, d.name)
  })
  for (const another of [false, true]) await check(`another device writes before the edit after a lost answer gets through${another ? ' in a note that took the name of a trashed one: both versions stay' : ': both edits are put together'}`, async () => {
    const lines = (...words) => `# Heft\n\n${words.join('\n\n')}\n`
    const [one, two] = await pair((d) => d.put('Heft.md', lines('a', 'b', 'c', 'd')))
    if (another) await change(one, 'Heft.md', null)
    await one.put('Heft.md', lines('a', 'b', 'c', 'dort'))
    await one.lostSync({ arrives: true, how: 'killed' })
    await one.put('Heft.md', lines('alt', 'b', 'c', 'dort'))
    one.offline = false
    // The version that arrived is known again, but the edit does not get out.
    await one.lostSync({ arrives: false, how: 'cut' })
    await two.sync()
    await two.put('Heft.md', lines('a', 'b', 'c', 'dort hinten'))
    await two.sync()
    one.offline = false
    await settle(one, two)
    if (another) {
      // Whether it was trashed again since cannot be told while the mark of the first time is open.
      const all = await contents(one)
      assert.deepEqual(await contents(two), all)
      assert.ok(Object.keys(all).length <= 2)
      for (const word of ['alt', 'b', 'c', 'dort', 'hinten']) assert.ok(Object.values(all).flat().includes(word), word)
      return
    }
    for (const d of [one, two]) assert.deepEqual(await contents(d), { 'Heft.md': ['alt', 'b', 'c', 'dort', 'hinten'] }, d.name)
  })

  // The same for a delete: the server has it, this computer does not know. What the user brings back stays.
  for (const [kind, format] of Object.entries(FORMATS)) if (!format.note) for (const [arrives, how] of [[true, 'killed'], [true, 'cut'], [false, 'killed']]) {
    const { path } = format
    for (const what of ['nothing', 'brings it back', 'brings it back and types on', 'writes another', 'renames it back']) {
      if (what === 'renames it back' && format.list) continue
      await check(`delete, ${kind}, ${arrives ? 'arrived' : 'not arrived'}, ${how}: the user ${what}`, async () => {
        const created = new Date(born += 60_000).toISOString()
        const [one, two] = await pair(async (d) => {
          await d.put('Andere.md', prose(['bleibt']))
          await d.put(path, await format.make(['eins', 'zwei'], created))
        }, path.endsWith('.fanote'))
        const next = `Neu${path.slice(path.lastIndexOf('.'))}`
        const trashed = await one.read(path)
        const { mtimeMs } = await fsp.stat(join(one.vault, path))
        await change(one, path, what === 'renames it back' ? next : null)
        await one.lostSync({ arrives, how, delete: true })
        if (what === 'renames it back') await change(one, next, path)
        else if (what === 'writes another') await one.put(path, await format.make(['anders'], new Date(born += 60_000).toISOString()))
        else if (what !== 'nothing') {
          // Out of the trash it has its old time.
          await fsp.writeFile(join(one.vault, path), trashed)
          await fsp.utimes(join(one.vault, path), mtimeMs / 1000, mtimeMs / 1000)
          if (what.endsWith('types on')) await one.put(path, await format.make(['eins', 'zwei', 'drei'], created))
        }
        const wanted = await contents(one)
        one.offline = false
        await settle(one, two)
        for (const d of [one, two]) assert.deepEqual(await contents(d), wanted, d.name)
      })
    }
  }

  // Another device deletes the note as well. What was brought back here wins on both; what nobody brought back stays away,
  // however long the mark of the delete was open.
  const DAYS = 5 * 86_400_000
  for (const kind of ['md', 'fanote', 'tasks']) {
    const format = FORMATS[kind]
    const { path } = format
    const start = async () => {
      const created = new Date(born += 60_000).toISOString()
      const [one, two] = await pair(async (d) => {
        await d.put('Andere.md', prose(['bleibt']))
        await d.put(path, await format.make(['eins', 'zwei'], created))
      }, path.endsWith('.fanote'))
      const old = await one.read(path)
      const { mtimeMs } = await fsp.stat(join(one.vault, path))
      const back = async (d) => { await fsp.writeFile(join(d.vault, path), old); await fsp.utimes(join(d.vault, path), mtimeMs / 1000, mtimeMs / 1000) }
      return { one, two, created, back }
    }
    const same = async (one, two, wanted) => { for (const d of [one, two]) { assert.deepEqual(await contents(d), wanted, d.name); assert.deepEqual(d.engine.getState().failed, [], d.name) } }
    const gone = { 'Andere.md': ['bleibt'] }
    const full = { ...gone, [path]: ['eins', 'zwei'] }
    for (const [arrives, how] of [[true, 'killed'], [true, 'cut'], [false, 'killed'], [false, 'cut']]) for (const days of [false, true]) {
      const name = `two deletes, ${kind}, ${arrives ? 'arrived' : 'not arrived'}, ${how}${days ? ', offline for days' : ''}`
      await check(`${name}: another device deletes it too, here it is brought back`, async () => {
        const { one, two, back } = await start()
        await change(one, path, null)
        await one.lostSync({ arrives, how, delete: true })
        await change(two, path, null)
        await two.sync()
        assert.deepEqual(await contents(two), gone)
        await back(one)
        if (days) ahead += DAYS
        one.offline = false
        await settle(one, two)
        await same(one, two, full)
        // The mark is used up: a later delete on the other device counts.
        await change(two, path, null)
        await settle(two, one)
        await same(one, two, gone)
      })
      await check(`${name}: another device deletes it too, nothing is brought back`, async () => {
        const { one, two } = await start()
        await change(one, path, null)
        await one.lostSync({ arrives, how, delete: true })
        await change(two, path, null)
        await two.sync()
        if (days) ahead += DAYS
        one.offline = false
        await settle(one, two)
        await same(one, two, gone)
      })
    }
    await check(`two deletes, ${kind}: another device writes it anew and deletes that too, here nothing is brought back`, async () => {
      const { one, two, created } = await start()
      await change(one, path, null)
      await one.lostSync({ arrives: true, how: 'killed', delete: true })
      await two.sync()
      await two.put(path, await format.make(['eins', 'zwei', 'drei'], created))
      await two.sync()
      await change(two, path, null)
      await two.sync()
      ahead += DAYS
      one.offline = false
      await settle(one, two)
      await same(one, two, gone)
    })
    await check(`two deletes, ${kind}: brought back and synced here, days later deleted on another device: it goes`, async () => {
      const { one, two, back } = await start()
      await change(one, path, null)
      await one.lostSync({ arrives: true, how: 'killed', delete: true })
      await back(one)
      one.offline = false
      await settle(one, two)
      await same(one, two, full)
      ahead += DAYS
      await change(two, path, null)
      await settle(two, one)
      await same(one, two, gone)
    })
    await check(`two deletes, ${kind}: a whole folder in the trash for days, one note of it brought back`, async () => {
      const { one, two } = await start()
      await one.put('Fach/Eins.md', prose(['eins']))
      await one.put('Fach/Zwei.md', prose(['zwei']))
      await settle(one, two)
      const eins = await one.read('Fach/Eins.md')
      const { mtimeMs } = await fsp.stat(join(one.vault, 'Fach/Eins.md'))
      await change(one, 'Fach', null)
      await one.lostSync({ arrives: true, how: 'killed', delete: true })
      await change(two, 'Fach', null)
      await two.sync()
      await fsp.mkdir(join(one.vault, 'Fach'), { recursive: true })
      await fsp.writeFile(join(one.vault, 'Fach/Eins.md'), eins)
      await fsp.utimes(join(one.vault, 'Fach/Eins.md'), mtimeMs / 1000, mtimeMs / 1000)
      ahead += DAYS
      one.offline = false
      await settle(one, two)
      await same(one, two, { ...full, 'Fach/Eins.md': ['eins'] })
    })
  }

  // A process of its own, really killed by the server's answer.
  for (const [kind, what] of [['md', 'types on'], ['md', 'trashes it'], ['fanote', 'renames it'], ['ink', 'takes the new words out'], ['tasks', 'takes the new words out']]) await check(`SIGKILL, ${kind}: the user ${what}`, async () => {
    const format = FORMATS[kind]
    const created = new Date(born += 60_000).toISOString()
    const [one, two] = await pair(async (d) => {
      for (const [file, data] of Object.entries(format.beside ?? {})) await d.put(file, data)
      await d.put(format.path, await format.make(['eins'], created))
    }, format.path.endsWith('.fanote'))
    const save = async (words) => { await one.put(format.path, await format.make(words, created)); one.engine.markEdited(format.path) }
    await one.engine.persistChain
    one.run.dead = true
    await one.put(format.path, await format.make(['eins', 'zwei'], created))
    const app = spawn(process.execPath, [fileURLToPath(import.meta.url), '--child', JSON.stringify({ base, origin, root: one.root, name: one.name })], { stdio: ['ignore', 'ignore', 'inherit'] })
    const ended = new Promise((resolve) => app.on('exit', (code, signal) => resolve(signal ?? code)))
    onUploaded = () => { onUploaded = null; app.kill('SIGKILL'); return true }
    assert.equal(await ended, 'SIGKILL')
    await one.launch(true)
    await THEN[what]({ d: one, note: format.note ?? format.path, path: format.path, format, save })
    const wanted = await contents(one)
    one.offline = false
    await settle(one, two)
    for (const d of [one, two]) assert.deepEqual(await contents(d), wanted, d.name)
  })
} finally {
  await vite.close()
  await oldVite?.close()
  httpServer?.closeAllConnections()
  httpServer?.close()
  rmSync(base, { recursive: true, force: true })
}
print(failed.length ? `sync lost answer: ${failed.length} of ${failed.length + passed} FAILED` : `sync lost answer: ok (${passed})`)
process.exit(failed.length ? 1 : 0)
