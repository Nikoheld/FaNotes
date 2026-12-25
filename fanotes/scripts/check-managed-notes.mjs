// The task list and the calendar with two devices (FN-01, FN-02): lists that live as JSON in one note.
//   - rule: the shared cases (scripts/fixtures/calendar-merge-cases.json, the Kotlin tests read the same file), the
//     refusals of the task list, and both under either file name;
//   - engine: two devices against the real server module, `.fanote` and `.md`, with and without a common version;
//   - pages: the save layer of the Tasks page and the calendar on a file that changes while the page is open;
//   - history: the versions a damaged list is restored from.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer as createHttpServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const require = createRequire(import.meta.url)
const appRoot = fileURLToPath(new URL('..', import.meta.url))
globalThis.window = Object.assign(Object.create(null), {
  setTimeout: (...args) => setTimeout(...args),
  clearTimeout: (...args) => clearTimeout(...args),
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  fanotes: { platform: 'test' },
  location: { origin: 'http://127.0.0.1' },
})
const temporary = mkdtempSync(join(tmpdir(), 'fanotes-managed-notes-'))
process.env.FANOTES_SYNC_DIR = join(temporary, 'server')
process.env.FANOTES_SYNC_REGISTER_PER_HOUR = '1000'
const PORT = await new Promise((resolve) => { const probe = createHttpServer(); probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)) }) })
const ORIGIN = `http://127.0.0.1:${PORT}`
process.env.FANOTES_PUBLIC_ORIGIN = ORIGIN
process.env.FANOTES_FANOTE_MIGRATION = '1'
const say = console.log
console.log = (...args) => { if (typeof args[0] === 'string' && args[0].startsWith('{"time"')) return; say(...args) }
const { handleSyncRequest } = await import('../../fanotes-site/sync-api.mjs')
const httpServer = createHttpServer(async (request, response) => {
  if (await handleSyncRequest(request, response, new URL(request.url, 'http://localhost'))) return
  response.writeHead(404)
  response.end()
})
await new Promise((resolve) => httpServer.listen(PORT, '127.0.0.1', resolve))
const vite = await createServer({ root: appRoot, appType: 'custom', logLevel: 'silent', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
const load = (file) => vite.ssrLoadModule(file)
const { SyncApi } = await load('/src/lib/sync/api.ts')
const { SyncEngine } = await load('/src/lib/sync/engine.ts')
const { mergeManagedText } = await load('/src/lib/sync/managedMerge.ts')
const { mergeNoteStrict } = await load('/src/lib/sync/autoMerge.ts')
const { mergeArrivedText } = await load('/src/lib/arrivedText.ts')
const homework = await load('/src/lib/homeworkStore.ts')
const calendar = await load('/src/lib/calendarModel.ts')
const pages = await load('/src/lib/managedNoteStore.ts')
const fanote = await load('/src/lib/fanote/index.ts')

const encoder = new TextEncoder()
const decoder = new TextDecoder()
let passed = 0
const failures = []
const check = async (name, run) => {
  try {
    await run()
    passed += 1
    console.log(`  ok  ${name}`)
  } catch (error) {
    failures.push(name)
    console.error(`FAILED: ${name}\n${error?.stack ?? error}`)
  }
}

const T0 = '2026-10-01T10:00:00.000Z'
const at = (minute) => `2026-10-02T10:${String(minute).padStart(2, '0')}:00.000Z`
const task = (id, extra = {}) => ({ id, title: `Aufgabe ${id}`, notes: '', subject: '', dueDate: null, dueTime: null, done: false, kind: 'homework', priority: 'normal', createdAt: T0, updatedAt: T0, ...extra })
const event = (id, extra = {}) => ({ id, calendarId: 'school', title: `Termin ${id}`, start: '2026-05-04T10:00', end: '2026-05-04T11:00', allDay: false, location: '', notes: '', notePath: '', recurrence: 'none', recurrenceUntil: null, exceptionDates: [], ...extra })
const tasksText = (tasks, extra = {}) => homework.serializeHomeworkMarkdown({ version: 1, tasks, ...extra })
const calendarText = (events, calendars = calendar.defaultCalendars()) => calendar.serializeCalendarMarkdown({ version: 1, calendars, events })
const LISTS = {
  homework: { name: 'Hausaufgaben', entry: task, text: tasksText, ids: (text) => { const loaded = homework.loadHomeworkMarkdown(text); assert.ok(loaded.ok, 'the task list reads'); return loaded.document.tasks.map((item) => item.id) } },
  calendar: { name: 'Kalender', entry: event, text: calendarText, ids: (text) => { const loaded = calendar.loadCalendarMarkdown(text); assert.ok(loaded.ok, 'the calendar reads'); return loaded.document.events.map((item) => item.id) } },
}

const GENERATOR = { app: 'FaNotes', version: '2026.12.2', platform: 'desktop' }
const archive = async (title, text, modified = T0, more = []) => (await fanote.writeFanote({ kind: 'markdown', title, created: T0, modified, generator: GENERATOR, entries: new Map([['note.md', encoder.encode(text)], ...more]) })).bytes
const textIn = (path, bytes) => (path.endsWith('.fanote') ? decoder.decode(fanote.extractZipEntry(bytes, fanote.openFanote(bytes).directory.byName.get('note.md'))) : decoder.decode(bytes))

// ── The rule ────────────────────────────────────────────────────────────────
/** Compared as the reader gives them, so a case need not write every default. */
const plain = (value) => JSON.parse(JSON.stringify(value))
const sorted = (value) => (Array.isArray(value) ? value.map(sorted) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted(value[key])])) : value)
const { cases, homeworkCases } = JSON.parse(readFileSync(new URL('./fixtures/calendar-merge-cases.json', import.meta.url), 'utf8'))
assert.ok(cases.length >= 46 && homeworkCases.length >= 28, 'the shared cases are there')
const { buildFanoteBase, mergeFanote, parseFanoteBase } = await load('/src/lib/sync/fanoteMerge.ts')
const { locateEmbeddedJsonComment, stringifyForComment } = await load('/src/lib/embeddedJsonComment.ts')
/** The same merge with the texts as `note.md` of archives. */
const mergeAsArchives = async (kind, base, local, remote, entryAt) => {
  const extra = ['assets/bild.png', new Uint8Array([1, 2, 3])]
  const [b, l, r] = await Promise.all([[base], [local, 'local'], [remote, 'remote']].map(([text, side]) => (text === null ? null : archive(LISTS[kind].name, text, T0, side && side === entryAt ? [extra] : []))))
  const sha = 'a'.repeat(64)
  const outcome = await mergeFanote({ base: b && parseFanoteBase(buildFanoteBase(b, sha), sha), local: l, remote: r, generator: GENERATOR, now: new Date(T0) })
  if (!outcome) return null
  const bytes = outcome.kind === 'remote' ? r : outcome.bytes
  assert.equal(fanote.openFanote(bytes).has(extra[0]), Boolean(entryAt), 'the other entry stays')
  return textIn('.fanote', bytes)
}
const readAs = {
  calendar: { text: (text) => calendar.loadCalendarMarkdown(text).document, marker: calendar.CALENDAR_MARKER_START },
  homework: { text: (text) => homework.loadHomeworkMarkdown(text).document, marker: homework.HOMEWORK_MARKER_START },
}
for (const [kind, list] of [['calendar', cases], ['homework', homeworkCases]]) for (const item of list) {
  for (const [form, merge] of [['.md', mergeManagedText], ['.fanote', mergeAsArchives]]) {
    await check(`rule ${item.id} (${form}): ${item.title}`, async () => {
      const merged = await merge(kind, item.base, item.local, item.remote, item.entryAt)
      if (item.expected === 'refuse') { assert.equal(merged, null); return }
      assert.notEqual(merged, null, 'merged')
      const read = readAs[kind]
      assert.deepEqual(sorted(plain(read.text(merged))), sorted(plain(read.text(`${read.marker}\n${stringifyForComment({ version: 1, ...item.expected })}\n-->\n`))))
      if (!item.around) return
      const block = locateEmbeddedJsonComment(merged, read.marker)
      assert.deepEqual({ before: merged.slice(0, block.start), after: merged.slice(block.end) }, item.around)
    })
  }
}
await check('rule: the task list keeps both new tasks, a deletion with its mark, and refuses what it cannot be sure of', () => {
  const base = tasksText([task('x'), task('y')])
  const merge = (l, r, b = base) => mergeManagedText('homework', b, l, r)
  assert.deepEqual(LISTS.homework.ids(merge(tasksText([task('a'), task('x'), task('y')]), tasksText([task('b'), task('x'), task('y')]))).sort(), ['a', 'b', 'x', 'y'])
  const gone = tasksText([task('x')], { deletedTasks: [{ id: 'y', deletedAt: at(1) }] })
  assert.deepEqual(LISTS.homework.ids(merge(gone, tasksText([task('b'), task('x'), task('y')]))), ['b', 'x'])
  // Emptied or cut off: not a deletion.
  for (const empty of ['', '# Hausaufgaben\n\n']) {
    assert.equal(merge(empty, base), base)
    assert.equal(merge(base, empty), base)
  }
  const raw = (tasks) => `# Hausaufgaben\n\n<!-- fanotes-homework-v1\n${JSON.stringify({ version: 1, tasks })}\n-->\n`
  assert.equal(merge(raw([{ ...task('a'), id: undefined }]), tasksText([task('b')])), null, 'an entry without an id')
  assert.equal(merge(raw([task('a'), task('a')]), tasksText([task('b')])), null, 'an id twice')
  assert.equal(merge(raw([{ ...task('a'), title: ' ' }]), tasksText([task('b')])), null, 'an entry the reader drops')
  assert.equal(merge('<!-- fanotes-homework-v1\n{', base), null, 'damaged')
  assert.equal(merge('# Hausaufgaben\n\nMein eigener Text\n', base), null, 'a note that is no list')
  const noted = base.replace('# Hausaufgaben\n', '# Hausaufgaben\n\nLehrer: Zimmer 12\n')
  assert.ok(merge(noted, tasksText([task('b'), task('x'), task('y')])).includes('Zimmer 12'), 'text beside the list stays')
  assert.equal(merge(noted, noted.replace('12', '14')), null, 'text beside the list changed on both sides')
})
await check('rule: no line merge ever touches such a list, in a note of any name or while it is typed in', () => {
  for (const list of Object.values(LISTS)) {
    const [b, l, r] = [[], ['a'], ['b']].map((ids) => list.text([...ids, 'x'].map((id) => list.entry(id))))
    assert.deepEqual(list.ids(decoder.decode(mergeNoteStrict(encoder.encode(b), encoder.encode(l), encoder.encode(r)))).sort(), ['a', 'b', 'x'])
    assert.deepEqual(list.ids(mergeArrivedText(b, l, r)).sort(), ['a', 'b', 'x'])
    assert.equal(mergeNoteStrict(encoder.encode(b), encoder.encode(l), encoder.encode(r.replace('"id"', 'id'))), null, 'a damaged side is refused')
  }
})

// ── Two devices ─────────────────────────────────────────────────────────────
const makeDevice = (id, name) => {
  const files = new Map()
  const store = { state: new Map(), secrets: new Map() }
  let clock = 1_700_000_000_000
  /** `beforeUpload`: runs once, right before the next upload reaches the server. `refused`: uploads answered with 409. */
  const wire = { beforeUpload: null, refused: 0 }
  const engine = new SyncEngine(new SyncApi(ORIGIN, async (input, init = {}) => {
    const hook = init.method === 'PUT' ? wire.beforeUpload : null
    if (hook) { wire.beforeUpload = null; await hook() }
    const response = await fetch(input, init)
    if (init.method === 'PUT' && response.status === 409) wire.refused += 1
    return response
  }))
  engine.attach({
    async vaultId() { return `vault-managed-${id}` },
    async scan() { return [...files].map(([path, file]) => ({ path, size: file.bytes.byteLength, mtimeMs: file.mtimeMs })) },
    async read(path) { const file = files.get(path); if (!file) throw new Error('ENOENT'); return file.bytes },
    async write(path, bytes, mtimeMs) { clock += 1000; files.set(path, { bytes: new Uint8Array(bytes), mtimeMs: mtimeMs || clock }); return { path, size: bytes.byteLength, mtimeMs: files.get(path).mtimeMs } },
    async remove(path) { files.delete(path) },
    async readState(vault) { return store.state.get(vault) ?? null },
    async writeState(vault, json) { if (json === null) store.state.delete(vault); else store.state.set(vault, json) },
    async readSecrets(slot = 'account') { return store.secrets.get(slot) ?? null },
    async writeSecrets(json, slot = 'account') { if (json === null) store.secrets.delete(slot); else store.secrets.set(slot, json) },
  }, { platform: 'linux', deviceName: () => name, automatic: () => false, mergeBases: true, onApplied: () => undefined, onConflict: () => undefined, onSignedOut: () => undefined })
  return {
    engine, files, store, wire,
    put: async (path, text, title) => { clock += 1000; files.set(path, { bytes: path.endsWith('.fanote') ? await archive(title, text, new Date(clock).toISOString()) : encoder.encode(text), mtimeMs: clock }) },
    text: (path) => textIn(path, files.get(path).bytes),
    sync: async () => { await engine.syncNow('manual'); await engine.flushMergeBases(); assert.equal(engine.getState().status, 'idle', `${name}: ${engine.getState().error}`) },
    copies: () => [...files.keys()].filter((path) => /\(Konflikt/u.test(path)),
  }
}
let accounts = 0
const pair = async () => {
  accounts += 1
  const [a, b] = [makeDevice(`${accounts}-a`, 'Laptop'), makeDevice(`${accounts}-b`, 'Tablet')]
  await a.engine.start()
  await a.engine.register(`managed${accounts}@example.com`, 'korrektes pferd batterie')
  b.store.secrets.set('account', a.store.secrets.get('account'))
  await b.engine.start()
  // An account on the new note format, so archives are uploaded.
  await a.engine.fanoteFormatStep('claim')
  await a.engine.fanoteFormatStep('progress', { done: 0, total: 0 })
  await a.engine.fanoteFormatStep('done')
  assert.equal((await b.engine.fanoteFormatState()).state, 'converted')
  return [a, b]
}
const settle = async (a, b) => { for (let round = 0; round < 2; round += 1) { await a.sync(); await b.sync() } }
for (const list of Object.values(LISTS)) {
  for (const extension of ['fanote', 'md']) {
    const path = `${list.name}.${extension}`
    const doc = (...ids) => list.text(ids.map((id) => list.entry(id)))
    await check(`engine: an entry added on both devices before either synced stays on both (${path})`, async () => {
      const [a, b] = await pair()
      await a.put(path, doc('x'), list.name)
      await settle(a, b)
      await a.put(path, doc('x', 'a'), list.name)
      await b.put(path, doc('x', 'b'), list.name)
      await settle(a, b)
      for (const device of [a, b]) {
        assert.deepEqual(list.ids(device.text(path)).sort(), ['a', 'b', 'x'])
        assert.deepEqual(device.copies(), [])
      }
      assert.equal(a.text(path), b.text(path), 'both devices hold the same list')
    })
    // The layout the desktop writes, one field per line: a merge by lines can put two such lists together so that the
    // result still reads as JSON and an entry of one device is gone, without a copy.
    const indented = (text) => assert.match(text, /\n {2}"(?:tasks|events)": \[(?:\]|\n {4}\{\n {6}"id": )/u, 'the layout the desktop writes')
    const bothThere = (devices, ids) => {
      for (const device of devices) {
        assert.deepEqual([list.ids(device.text(path)).sort(), device.copies()], [ids, []])
        for (const id of ids) assert.ok(device.text(path).includes(list.entry(id).title), 'and its title')
      }
      assert.equal(devices[0].text(path), devices[1].text(path), 'both devices hold the same list')
    }
    await check(`engine, desktop layout: both add to a list that is empty on both (${path})`, async () => {
      const [a, b] = await pair()
      for (const text of [doc(), doc('a')]) indented(text)
      await a.put(path, doc(), list.name)
      await settle(a, b)
      await a.put(path, doc('a'), list.name)
      await b.put(path, doc('b'), list.name)
      await settle(a, b)
      bothThere([a, b], ['a', 'b'])
    })
    await check(`engine, desktop layout: an empty list here, an entry there, never shared before (${path})`, async () => {
      for (const [mine, theirs] of [[[], ['a']], [['a'], []]]) {
        const [a, b] = await pair()
        await a.put(path, doc(...mine), list.name)
        await b.put(path, doc(...theirs), list.name)
        await settle(a, b)
        bothThere([a, b], ['a'])
      }
    })
    for (const shared of [['x'], []]) await check(`engine, desktop layout: the other device is faster, the upload is refused (409) and tried again, ${shared.length ? 'one entry' : 'an empty list'} before (${path})`, async () => {
      const [a, b] = await pair()
      await a.put(path, doc(...shared), list.name)
      await settle(a, b)
      await b.put(path, doc(...shared, 'b'), list.name)
      b.wire.beforeUpload = async () => {
        await a.put(path, doc(...shared, 'a'), list.name)
        await a.sync()
      }
      await b.sync()
      assert.equal(b.wire.refused, 1, 'the server refused the first upload')
      await settle(a, b)
      bothThere([a, b], ['a', 'b', ...shared])
    })
    // In sync, then the stored common version is gone (or damaged) on both devices; both add, and one deletes. Nothing
    // added is lost. A task stays deleted by its mark. An event has no mark: without the common version it comes back.
    for (const [state, damage] of [['lost', () => null], ['damaged', (json) => json.slice(0, json.length / 2)]]) for (const deleter of [0, 1]) {
      await check(`engine, desktop layout: the common version is ${state}, both add, the ${deleter ? 'second' : 'first'} deletes one (${path})`, async () => {
        const devices = await pair()
        const [a, b] = devices
        await a.put(path, doc('x', 'y'), list.name)
        await settle(a, b)
        for (const device of devices) {
          const slots = [...device.store.state.keys()].filter((key) => !key.startsWith('vault-'))
          assert.ok(slots.length > 0, 'a common version was stored')
          for (const slot of slots) { const left = damage(device.store.state.get(slot)); if (left === null) device.store.state.delete(slot); else device.store.state.set(slot, left) }
        }
        const ids = ['a', 'b']
        for (const [index, device] of devices.entries()) {
          const gone = index === deleter
          const mine = ['x', ...(gone ? [] : ['y']), ids[index]]
          await device.put(path, list.entry === task && gone ? tasksText(mine.map((id) => task(id)), { deletedTasks: [{ id: 'y', deletedAt: at(1) }] }) : doc(...mine), list.name)
        }
        await settle(a, b)
        bothThere(devices, list.entry === task ? ['a', 'b', 'x'] : ['a', 'b', 'x', 'y'])
      })
    }
    for (const writer of [0, 1]) await check(`engine, desktop layout: text beside the block, written by the ${writer ? 'second' : 'first'} device, is kept while both add (${path})`, async () => {
      const devices = await pair()
      const [a, b] = devices
      await a.put(path, doc('x'), list.name)
      await settle(a, b)
      await a.put(path, `${doc('x', 'a')}${writer ? '' : 'Eine Zeile\n'}`, list.name)
      await b.put(path, `${doc('x', 'b')}${writer ? 'Eine Zeile\n' : ''}`, list.name)
      await settle(a, b)
      bothThere(devices, ['a', 'b', 'x'])
      assert.equal(a.text(path).split('Eine Zeile\n').length, 2, 'the line is there once')
    })
    /** Not certain: the list is the first device's, the second one's stands beside it, both as they were written. */
    const bothKept = async (mine, theirs) => {
      const [a, b] = await pair()
      await a.put(path, doc('x'), list.name)
      await settle(a, b)
      await a.put(path, mine, list.name)
      await b.put(path, theirs, list.name)
      await settle(a, b)
      for (const device of [a, b]) {
        assert.equal(device.text(path), mine)
        assert.deepEqual(device.copies().map((copy) => device.text(copy)), [theirs])
      }
    }
    await check(`engine, desktop layout: other text beside the block on each side: both files stay whole (${path})`, () => bothKept(`${doc('x', 'a')}Zeile eins\n`, `${doc('x', 'b')}Zeile zwei\n`))
    const nameless = (id) => { const text = doc('x', id).replace(`      "id": "${id}",\n`, ''); assert.ok(!text.includes(`"id": "${id}"`) && text.includes(list.entry(id).title)); return text }
    await check(`engine, desktop layout: an entry without an id on either side: both files stay whole (${path})`, async () => {
      await bothKept(doc('x', 'a'), nameless('b'))
      await bothKept(nameless('a'), doc('x', 'b'))
    })
    await check(`engine: an entry deleted here stays deleted while the other device adds one (${path})`, async () => {
      const [a, b] = await pair()
      const gone = tasksText([task('x')], { deletedTasks: [{ id: 'y', deletedAt: at(1) }] })
      await a.put(path, doc('x', 'y'), list.name)
      await settle(a, b)
      await a.put(path, list.entry === task ? gone : doc('x'), list.name)
      await b.put(path, doc('x', 'y', 'b'), list.name)
      await settle(a, b)
      for (const device of [a, b]) assert.deepEqual([list.ids(device.text(path)).sort(), device.copies()], [['b', 'x'], []])
    })
    await check(`engine: the first entry of two devices that never shared the list (${path})`, async () => {
      const [a, b] = await pair()
      await a.put(path, doc('a'), list.name)
      await b.put(path, doc('b'), list.name)
      await settle(a, b)
      for (const device of [a, b]) {
        assert.deepEqual(list.ids(device.text(path)).sort(), ['a', 'b'])
        assert.deepEqual(device.copies(), [])
      }
    })
    await check(`engine: a damaged list is never merged; both files stay (${path})`, async () => {
      const [a, b] = await pair()
      await a.put(path, doc('x'), list.name)
      await settle(a, b)
      const damaged = doc('x', 'b').replace('"id"', '"id')
      await a.put(path, doc('x', 'a'), list.name)
      await b.put(path, damaged, list.name)
      await settle(a, b)
      assert.deepEqual(list.ids(b.text(path)).sort(), ['a', 'x'])
      assert.equal(b.copies().length, 1)
      assert.equal(b.text(b.copies()[0]), damaged)
    })
  }
}

// ── The open page ───────────────────────────────────────────────────────────
/** A vault that refuses a save made from another version, as the desktop does. */
const vault = (files) => {
  const stale = () => { throw new Error('NOTE_STALE: the file holds a version the window has not seen.') }
  const world = { files, beforeWrite: null, writes: 0 }
  window.fanotes = {
    platform: 'test',
    readFile: async (path) => { if (!files.has(path)) throw new Error(`nicht gefunden: ${path}`); return files.get(path) },
    writeFile: async (path, content, guard) => {
      const before = world.beforeWrite
      world.beforeWrite = null
      await before?.()
      if (guard?.expect && !guard.expect.includes(fingerprint(files.get(path)))) stale()
      files.set(path, content)
      world.writes += 1
      return { modifiedAt: T0 }
    },
    createNote: async (_parent, title) => { files.set(`${title}.md`, `# ${title}\n\n`); return { relativePath: `${title}.md` } },
  }
  return world
}
const { noteTextFingerprint: fingerprint } = await load('/src/lib/externalTabs.mjs')
const FORMATS = {
  homework: { path: 'Hausaufgaben.md', title: 'Hausaufgaben', marker: homework.HOMEWORK_MARKER_START, empty: () => ({ version: 1, tasks: [] }), load: homework.loadHomeworkMarkdown, serialize: homework.serializeHomeworkMarkdown, merge: homework.mergeHomeworkEdit, undoTo: homework.undoHomeworkTo },
  calendar: { path: 'Kalender.md', title: 'Kalender', marker: calendar.CALENDAR_MARKER_START, empty: calendar.emptyCalendarDocument, load: calendar.loadCalendarMarkdown, serialize: calendar.serializeCalendarMarkdown, merge: (await load('/src/lib/sync/managedMerge.ts')).mergeCalendarDocuments },
}
const add = (kind, document, id) => (kind === 'homework' ? { ...document, tasks: [task(id, { updatedAt: at(5) }), ...document.tasks] } : { ...document, events: [...document.events, event(id)] })
for (const [kind, list] of Object.entries(LISTS)) {
  const format = FORMATS[kind]
  const doc = (...ids) => list.text(ids.map((id) => list.entry(id)))
  await check(`page: an entry that arrived while the page was open survives the next save, and the undo (${kind})`, async () => {
    const world = vault(new Map([[format.path, doc('x')]]))
    let state
    const store = pages.createManagedNoteStore(format, (next) => { state = next })
    await store.open()
    world.files.set(format.path, doc('x', 'fremd'))
    assert.equal(await store.edit(add(kind, store.pending(), 'eigen')), true)
    assert.deepEqual(list.ids(world.files.get(format.path)).sort(), ['eigen', 'fremd', 'x'])
    // Another one lands between the page's read and its write.
    world.beforeWrite = () => { world.files.set(format.path, doc('x', 'fremd', 'eigen', 'spaet')) }
    assert.equal(await store.edit(add(kind, store.pending(), 'zwei')), true)
    assert.deepEqual(list.ids(world.files.get(format.path)).sort(), ['eigen', 'fremd', 'spaet', 'x', 'zwei'])
    assert.equal(state.undoCount, 2)
    await store.undo()
    await store.undo()
    assert.deepEqual(list.ids(world.files.get(format.path)).sort(), ['fremd', 'spaet', 'x'], 'undo takes back the own entries only')
    // The open page follows the file, and its own saves are no change.
    world.files.set(format.path, doc('x', 'neu'))
    await store.open()
    assert.deepEqual(list.ids(format.serialize(state.document)).sort(), ['neu', 'x'])
  })
  await check(`page: quick edits on top of each other keep what arrived in between (${kind})`, async () => {
    const world = vault(new Map([[format.path, doc('x')]]))
    const store = pages.createManagedNoteStore(format, () => undefined)
    await store.open()
    world.files.set(format.path, doc('x', 'fremd'))
    world.beforeWrite = () => { void store.edit(add(kind, store.pending(), 'zwei')) }
    await store.edit(add(kind, store.pending(), 'eins'))
    await store.open()
    assert.deepEqual(list.ids(world.files.get(format.path)).sort(), ['eins', 'fremd', 'x', 'zwei'])
  })
  await check(`page: a damaged file is left alone and restored on demand (${kind})`, async () => {
    const damaged = doc('x', 'y').replace('"id"', '"id')
    const world = vault(new Map([[format.path, damaged]]))
    let state
    const store = pages.createManagedNoteStore(format, (next) => { state = next })
    await store.open()
    assert.equal(state.damaged, true)
    assert.equal(await store.edit(add(kind, store.pending(), 'neu')), false)
    assert.equal(world.files.get(format.path), damaged)
    window.fanotes.managedNoteVersions = async () => [{ createdAt: at(3), content: damaged }, { createdAt: at(2), content: doc() }, { createdAt: at(1), content: doc('x', 'alt') }]
    const version = await pages.lastGoodVersion(format, (document) => (document.tasks ?? document.events).length > 0)
    assert.equal(version.createdAt, at(1), 'damaged and empty versions are passed over')
    await store.restore(version.document)
    assert.equal(state.damaged, false)
    assert.deepEqual(list.ids(world.files.get(format.path)), ['x', 'alt'])
    assert.equal(await store.edit(add(kind, store.pending(), 'neu')), true)
  })
  await check(`page: a file that was emptied does not take the list away; a missing one is made (${kind})`, async () => {
    const world = vault(new Map([[format.path, doc('x')]]))
    const store = pages.createManagedNoteStore(format, () => undefined)
    await store.open()
    world.files.set(format.path, '')
    await store.edit(add(kind, store.pending(), 'neu'))
    assert.deepEqual(list.ids(world.files.get(format.path)).sort(), ['neu', 'x'])
    world.files.delete(format.path)
    const fresh = pages.createManagedNoteStore(format, () => undefined)
    await fresh.open()
    await fresh.edit(add(kind, fresh.pending(), 'erster'))
    assert.deepEqual(list.ids(world.files.get(format.path)), ['erster'])
  })
}
await check('page: a deleted task leaves its mark, the undo takes it away, and both hold against another device', async () => {
  const world = vault(new Map([['Hausaufgaben.md', tasksText([task('x'), task('y')])]]))
  const store = pages.createManagedNoteStore(FORMATS.homework, () => undefined)
  const file = () => world.files.get('Hausaufgaben.md')
  const other = tasksText([task('z'), task('x'), task('y')])
  await store.open()
  await store.edit(homework.removeHomeworkTask(store.pending(), 'y'))
  assert.deepEqual(LISTS.homework.ids(mergeManagedText('homework', null, file(), other)).sort(), ['x', 'z'])
  const deleted = file()
  await store.undo()
  assert.deepEqual(LISTS.homework.ids(mergeManagedText('homework', null, file(), deleted)).sort(), ['x', 'y'])
})
await check('page: deleting and undoing hold although the clock of another device is ahead', () => {
  const ahead = new Date(Date.now() + 3_600_000).toISOString()
  const list = homework.parseHomeworkMarkdown(tasksText([task('x', { updatedAt: ahead })]))
  const removed = homework.removeHomeworkTask(list, 'x')
  const write = homework.serializeHomeworkMarkdown
  assert.deepEqual(LISTS.homework.ids(mergeManagedText('homework', null, write(removed), write(list))), [])
  const back = homework.undoHomeworkTo(removed, list)
  assert.deepEqual(LISTS.homework.ids(mergeManagedText('homework', null, write(back), write(removed))), ['x'])
})
await check('page: the same task changed in different fields here and in the file keeps both changes', async () => {
  const world = vault(new Map([['Hausaufgaben.md', tasksText([task('x')])]]))
  const store = pages.createManagedNoteStore(FORMATS.homework, () => undefined)
  await store.open()
  world.files.set('Hausaufgaben.md', tasksText([task('x', { dueDate: '2026-10-09', updatedAt: at(1), kuenftig: 7 })]))
  await store.edit(homework.patchHomeworkTask(store.pending(), 'x', { done: true }))
  const [saved] = homework.parseHomeworkMarkdown(world.files.get('Hausaufgaben.md')).tasks
  assert.deepEqual([saved.done, saved.dueDate, saved.kuenftig], [true, '2026-10-09', 7])
})

await check('the AI access keeps the deletion marks, the lesson and fields of newer apps, and the text beside the list', () => {
  const { loadHomework, serializeHomework } = require('../electron/local-mcp-vault.cjs')
  const lesson = { subject: 'Mathe', start: '2026-10-05T08:00' }
  const text = tasksText([task('x', { lesson, kuenftig: 7, title: 'T'.repeat(300) })], { deletedTasks: [{ id: 'y', deletedAt: at(1) }] }).replace('# Hausaufgaben\n', '# Hausaufgaben\n\nZimmer 12\n')
  const saved = serializeHomework(loadHomework(text), text)
  const document = homework.parseHomeworkMarkdown(saved)
  assert.deepEqual(document.deletedTasks, [{ id: 'y', deletedAt: at(1) }])
  assert.deepEqual([document.tasks[0].lesson, document.tasks[0].kuenftig], [lesson, 7])
  assert.ok(saved.includes('Zimmer 12'))
})

// ── History ─────────────────────────────────────────────────────────────────
await check('history: the versions of both file names are found, newest first', async () => {
  const { managedNoteVersions } = require('../electron/managed-note-versions.cjs')
  const { recordNoteHistorySnapshot } = require('../electron/note-history.cjs')
  const root = join(temporary, 'vault')
  await recordNoteHistorySnapshot(root, 'Kalender.md', calendarText([event('alt')]), { force: true, now: '2026-10-01T08:00:00.000Z' })
  const folder = join(root, '.fanotes', 'history', createHash('sha1').update('Kalender.fanote').digest('hex'))
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, '2026-10-03T08-00-00-000Z-a1b2c3.fanote-snapshot'), await archive('Kalender', calendarText([event('neu')])))
  writeFileSync(join(folder, '2026-10-04T08-00-00-000Z-a1b2c4.fanote-snapshot'), 'kaputt')
  const versions = await managedNoteVersions(root, 'Kalender.md')
  assert.deepEqual(versions.map((version) => [version.createdAt.slice(0, 10), LISTS.calendar.ids(version.content)[0]]), [['2026-10-03', 'neu'], ['2026-10-01', 'alt']])
  await assert.rejects(managedNoteVersions(root, '../geheim.md'))
})

await vite.close()
httpServer.close()
rmSync(temporary, { recursive: true, force: true })
if (failures.length) { console.error(`managed notes: ${failures.length} of ${passed + failures.length} failed`); process.exit(1) }
console.log(`managed notes: ${passed} checks passed`)
process.exit(0)
