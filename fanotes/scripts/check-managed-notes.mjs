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
// PART=0/4 runs every fourth check from the first (for a quick local run in parallel), ONLY=text those with that text.
const only = process.env.ONLY
const [part, parts] = (process.env.PART ?? '0/1').split('/').map(Number)
let asked = 0
const check = async (name, run) => {
  if ((only && !name.includes(only)) || asked++ % parts !== part) return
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
const archive = async (title, text, modified = T0, { more = [], created = T0 } = {}) => (await fanote.writeFanote({ kind: 'markdown', title, created, modified, generator: GENERATOR, entries: new Map([['note.md', encoder.encode(text)], ...more]) })).bytes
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
  const [b, l, r] = await Promise.all([[base], [local, 'local'], [remote, 'remote']].map(([text, side]) => (text === null ? null : archive(LISTS[kind].name, text, T0, side && side === entryAt ? { more: [extra] } : {}))))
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
await check('rule: a list archive made anew still merges as the same list, any other note of that name does not', async () => {
  const sha = 'a'.repeat(64)
  const base = await archive('Hausaufgaben', tasksText([task('x')]))
  const local = await archive('Hausaufgaben', tasksText([task('a'), task('x')]))
  const anew = (await fanote.writeFanote({ kind: 'markdown', title: 'Hausaufgaben', created: at(1), modified: at(1), generator: GENERATOR, entries: new Map([['note.md', encoder.encode(tasksText([task('b'), task('x')]))]]) })).bytes
  const merge = (managed) => mergeFanote({ base: parseFanoteBase(buildFanoteBase(base, sha), sha), managed, local, remote: anew, generator: GENERATOR, now: new Date(T0) })
  assert.deepEqual(LISTS.homework.ids(textIn('.fanote', (await merge(true)).bytes)).sort(), ['a', 'b', 'x'])
  assert.equal(await merge(false), null)
})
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

// A list written anew joins the account's (scripts/fixtures/new-list-cases.json).
const { cases: newListCases, common: commonCases } = JSON.parse(readFileSync(new URL('./fixtures/new-list-cases.json', import.meta.url), 'utf8'))
assert.ok(newListCases.length >= 27, 'the shared cases are there')
const { noteWork } = await load('/src/lib/sync/noteWork.ts')
for (const item of newListCases) for (const extension of ['md', 'fanote']) {
  const path = `${LISTS[item.kind].name}.${extension}`
  await check(`new list ${item.id} (.${extension}): ${item.title}`, async () => {
    const [local, remote] = await Promise.all([item.local, item.server].map((text) => (extension === 'md' ? encoder.encode(text) : archive(LISTS[item.kind].name, text))))
    const { result } = await noteWork.joinNewList({ path, local, remote, generator: GENERATOR, now: Date.parse(T0) })
    if (item.expected === 'refuse') { assert.equal(result, null); return }
    if (item.expected === 'server') { assert.deepEqual(result, { kind: 'remote' }); return }
    const read = readAs[item.kind]
    assert.deepEqual(sorted(plain(read.text(textIn(path, result.bytes)))), sorted(plain(read.text(`${read.marker}\n${stringifyForComment({ version: 1, ...item.expected })}\n-->\n`))))
  })
}
assert.ok(commonCases.length >= 12, 'the shared cases with a common version are there')
for (const item of commonCases) for (const extension of ['md', 'fanote']) {
  const path = `${LISTS[item.kind].name}.${extension}`
  await check(`list with a common version ${item.id} (.${extension}): ${item.title}`, async () => {
    const [base, local, remote] = await Promise.all([item.base, item.local, item.server].map((text) => (extension === 'md' ? encoder.encode(text) : archive(LISTS[item.kind].name, text))))
    const sha = 'a'.repeat(64)
    const stored = extension === 'md' ? base : buildFanoteBase(base, sha)
    const anew = item.marked ? await noteWork.listWrittenAnew({ path, base: stored, baseSha256: sha, local }) : false
    assert.equal(anew, item.anew)
    if (item.marked) assert.equal(await noteWork.listWrittenAnew({ path, base: null, baseSha256: '', local }), item.anew === null ? null : true, 'without a common version nothing is deleted')
    const more = { local, remote, generator: GENERATOR, now: Date.parse(T0) }
    const { result } = anew ? await noteWork.joinNewList({ path, ...more })
      : extension === 'md' ? noteWork.mergeNote({ base, local, remote, raw: local }) : await noteWork.mergeFanote({ base: stored, baseSha256: sha, managed: true, ...more })
    if (item.expected === 'refuse') { assert.equal(result, null); return }
    if (item.expected === 'server') { assert.deepEqual(result, { kind: 'remote' }); return }
    const read = readAs[item.kind]
    assert.deepEqual(sorted(plain(read.text(textIn(path, result.kind === 'remote' ? remote : result.bytes)))), sorted(plain(read.text(`${read.marker}\n${stringifyForComment({ version: 1, ...item.expected })}\n-->\n`))))
  })
}
await check('new list: an archive of no bytes adds nothing', async () => {
  const remote = await archive('Kalender', calendarText([event('x')]))
  assert.deepEqual((await noteWork.joinNewList({ path: 'Kalender.fanote', local: new Uint8Array(), remote, generator: GENERATOR, now: 0 })).result, { kind: 'remote' })
})

// ── Two devices ─────────────────────────────────────────────────────────────
const makeDevice = (id, name) => {
  const files = new Map()
  const store = { state: new Map(), secrets: new Map() }
  let clock = 1_700_000_000_000
  /** `beforeUpload`: runs once, right before the next upload reaches the server. `refused`: uploads answered with 409. `guard`: true, the server refuses the file sent next as much too short, every time.
   * `afterScan`, `beforeWrite`, `whileDownloading`: run once, after the next look at the folder, before the next write to it, during the next download. */
  const wire = { beforeUpload: null, refused: 0, puts: 0, fail: null, unreadable: null, guard: false, afterScan: null, beforeWrite: null, whileDownloading: null }
  let engine
  const open = () => {
    engine = new SyncEngine(new SyncApi(ORIGIN, async (input, init = {}) => {
      const hook = init.method === 'PUT' ? wire.beforeUpload : null
      if (hook) { wire.beforeUpload = null; await hook() }
      if (init.method === 'PUT' && wire.guard === true) wire.guard = String(input)
    if (init.method === 'PUT' && wire.guard === String(input)) { wire.puts += 1; return new Response(JSON.stringify({ error: 'refused', reason: 'guard' }), { status: 409, headers: { 'content-type': 'application/json' } }) }
    if (init.method === 'PUT' && wire.fail) return new Response(JSON.stringify({ error: 'refused' }), { status: 400, headers: { 'content-type': 'application/json' } })
      const response = await fetch(input, init)
      if (/\/files\//u.test(String(input)) && (init.method ?? 'GET') === 'GET' && wire.whileDownloading) { const during = wire.whileDownloading; wire.whileDownloading = null; await during() }
      if (init.method === 'PUT') wire.puts += 1
      if (init.method === 'PUT' && response.status === 409) wire.refused += 1
      return response
    }))
    engine.attach({
      async vaultId() { return `vault-managed-${id}` },
      async scan() { const seen = [...files].map(([path, file]) => ({ path, size: file.bytes.byteLength, mtimeMs: file.mtimeMs })); const after = wire.afterScan; wire.afterScan = null; await after?.(); return seen },
      async read(path) { const file = files.get(path); if (!file || wire.unreadable === path) throw new Error(file ? 'EACCES' : 'ENOENT'); return file.bytes },
      async write(path, bytes, mtimeMs, _vault, expect) { const before = wire.beforeWrite; wire.beforeWrite = null; await before?.(); if (before && expect?.sha256 && expect.sha256 !== createHash('sha256').update(files.get(path)?.bytes ?? '').digest('hex')) throw new Error('SYNC_STALE: changed'); clock += 1000; files.set(path, { bytes: new Uint8Array(bytes), mtimeMs: mtimeMs || clock }); return { path, size: bytes.byteLength, mtimeMs: files.get(path).mtimeMs } },
      async remove(path) { files.delete(path) },
      async readState(vault) { return store.state.get(vault) ?? null },
      async writeState(vault, json) { if (json === null) store.state.delete(vault); else store.state.set(vault, json) },
      async readSecrets(slot = 'account') { return store.secrets.get(slot) ?? null },
      async writeSecrets(json, slot = 'account') { if (json === null) store.secrets.delete(slot); else store.secrets.set(slot, json) },
    }, { platform: 'linux', deviceName: () => name, automatic: () => false, mergeBases: true, onApplied: () => undefined, onConflict: () => undefined, onSignedOut: () => undefined })
  }
  open()
  return {
    get engine() { return engine }, files, store, wire,
    /** The app is closed and started again. */
    restart: async () => { await engine.persistChain; engine.dispose(); open(); await engine.start() },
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

// ── The two names ──────────────────────────────────────────────────────────
// A PDF called Kalender (or Hausaufgaben) was converted to the name the list needs. The list gets it back, the PDF stays.
const otherNote = async (kind, title, body = 'x', created = T0) => {
  const pdf = encoder.encode(`%PDF-1.4\n${createHash('sha512').update(title).digest('hex').repeat(400)}\n%%EOF\n`)
  const entries = kind === 'pdf' ? [['document.pdf', pdf], ['note.famd', encoder.encode(body)]] : [['note.famd', encoder.encode(`${body}\n${[...Array(400).keys()].map((n) => createHash('sha256').update(`${n}`).digest('hex')).join('\n')}`)]]
  return (await fanote.writeFanote({ kind, title, created, modified: created, generator: GENERATOR, entries: new Map(entries) })).bytes
}
/** When a list of the user is made, and a moment after it. */
const [MADE, LATER] = [1, 2].map((days) => new Date(Date.parse(T0) + days * 86_400_000).toISOString())
const kindAt = (device, path) => (device.files.has(path) ? fanote.openFanote(device.files.get(path).bytes).kind : null)
for (const list of Object.values(LISTS)) for (const [kind, label] of [['pdf', 'PDF'], ['famd', 'Handschrift']]) {
  const [path, aside] = [`${list.name}.fanote`, `${list.name} (${label}).fanote`]
  const doc = (...ids) => list.text(ids.map((id) => list.entry(id)))
  const shared = async () => {
    const [a, b] = await pair()
    a.files.set(path, { bytes: await otherNote(kind, list.name), mtimeMs: 1_700_000_000_000 })
    await settle(a, b)
    assert.equal(kindAt(b, path), kind)
    return [a, b]
  }
  const move = (device) => { device.files.set(aside, device.files.get(path)); device.files.delete(path); device.engine.markDeleted(path) }
  const both = (devices, ids) => {
    for (const device of devices) {
      assert.deepEqual([...device.files.keys()].sort(), [aside, path].sort(), 'the list and the other note, no copy')
      assert.deepEqual([kindAt(device, aside), kindAt(device, path)], [kind, 'markdown'])
      assert.deepEqual(list.ids(device.text(path)).sort(), ids)
    }
  }
  await check(`names: the other note moves aside, the list takes the name on both devices (${path}, ${kind})`, async () => {
    const [a, b] = await shared()
    const bytes = a.files.get(path).bytes
    move(a)
    await a.put(path, doc('a'), list.name)
    await settle(a, b)
    both([a, b], ['a'])
    for (const device of [a, b]) assert.deepEqual(device.files.get(aside).bytes, bytes, 'byte for byte')
  })
  await check(`names: the same when the sync runs between the move and the new list, or while it is empty (${path}, ${kind})`, async () => {
    for (const between of [null, `# ${list.name}\n\n`]) {
      const [a, b] = await shared()
      move(a)
      if (between) await a.put(path, between, list.name)
      await a.sync()
      a.files.set(path, { bytes: await archive(list.name, doc('a'), MADE, { created: MADE }), mtimeMs: 1_700_000_900_000 })
      await settle(a, b)
      both([a, b], ['a'])
    }
  })
  await check(`names: both devices do it before either synced: one list with both entries, one other note (${path}, ${kind})`, async () => {
    const [a, b] = await shared()
    for (const [device, id] of [[a, 'a'], [b, 'b']]) { move(device); await device.put(path, doc(id), list.name) }
    await settle(a, b)
    both([a, b], ['a', 'b'])
  })
  await check(`names: the name is a deleted one, and the other note is newer than the list: the list is not forced onto it (${path}, ${kind})`, async () => {
    for (const [created, forced] of [[LATER, false], [T0, true]]) {
      const [a, b] = await shared()
      a.files.delete(path)
      a.engine.markDeleted(path)
      await a.sync()
      a.files.set(aside, { bytes: await otherNote(kind, 'Anderes', 'other', created), mtimeMs: 1_700_000_500_000 })
      a.files.set(path, { bytes: await archive(list.name, doc('a'), MADE, { created: MADE }), mtimeMs: 1_700_000_600_000 })
      await settle(a, b)
      assert.equal(kindAt(b, path), forced ? 'markdown' : null)
      assert.deepEqual(list.ids(a.text(path)), ['a'], 'the list stays here either way')
    }
  })
  await check(`names: the other note was edited after its move (${path}, ${kind})`, async () => {
    const [a, b] = await shared()
    move(a)
    a.files.set(aside, { bytes: await otherNote(kind, list.name, 'edited'), mtimeMs: 1_700_000_500_000 })
    await a.put(path, doc('a'), list.name)
    await settle(a, b)
    both([a, b], ['a'])
  })
  await check(`names: a list in the place of a note that is nowhere else never replaces it (${path}, ${kind})`, async () => {
    const [a, b] = await shared()
    const bytes = a.files.get(path).bytes
    // Another note of that kind stands beside it: not the one that would be lost.
    a.files.set(aside, { bytes: await otherNote(kind, 'Anderes', 'other', at(9)), mtimeMs: 1_700_000_500_000 })
    await a.put(path, doc('a'), list.name)
    await settle(a, b)
    for (const device of [a, b]) assert.deepEqual(device.files.get(path).bytes, bytes)
    assert.ok([...a.files.keys()].some((name) => name !== path && kindAt(a, name) === 'markdown' && list.ids(a.text(name)).includes('a')), 'the list is kept beside it')
  })
}

for (const list of Object.values(LISTS)) {
  await check(`names: the base of a note of another kind is no common version, also when its text is this side's (${list.name})`, async () => {
    const { noteWork } = await load('/src/lib/sync/noteWork.ts')
    const doc = (...ids) => list.text(ids.map((id) => list.entry(id)))
    const [local, remote] = [await archive(list.name, doc('x', 'y')), await archive(list.name, doc('x'))]
    const pdf = (await fanote.writeFanote({ kind: 'pdf', title: list.name, created: T0, modified: T0, generator: GENERATOR, entries: new Map([['document.pdf', encoder.encode('%PDF-1.4\n%%EOF\n')], ['note.md', encoder.encode(doc('x', 'y'))]]) })).bytes
    const sha = 'a'.repeat(64)
    const merged = async (base, l, r) => {
      const { result } = await noteWork.mergeFanote({ base: buildFanoteBase(base, sha), baseSha256: sha, managed: true, local: l, remote: r, generator: GENERATOR, now: Date.parse(T0) })
      return list.ids(textIn('.fanote', result.kind === 'remote' ? r : result.bytes)).sort()
    }
    // The list itself as the base: `y` was deleted on the other side.
    assert.deepEqual(await merged(local, local, remote), ['x'])
    assert.deepEqual(await merged(local, remote, local), ['x'])
    assert.deepEqual(await merged(pdf, local, remote), ['x', 'y'])
    assert.deepEqual(await merged(pdf, remote, local), ['x', 'y'])
  })
}

// ── An old file beside its archive ──────────────────────────────────────────
const looseLists = await load('/src/lib/fanote/looseLists.ts')
for (const list of Object.values(LISTS)) {
  const [loose, path] = [`${list.name}.md`, `${list.name}.fanote`]
  const doc = (...ids) => list.text(ids.map((id) => list.entry(id)))
  /** As the desktop's hosts: guarded writes, and the note API refuses a `.fanote` path. */
  const unite = async (looseText, archiveBytes, beforeWrite = null) => {
    const files = new Map([[loose, encoder.encode(looseText)], [path, archiveBytes]])
    const aside = []
    const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
    window.fanotes = { platform: 'linux', flushFanoteArchive: async () => ({ written: false }), readFile: async (name) => { throw new Error(`Nur Markdown-Dateien: ${name}`) } }
    const result = await looseLists.uniteLooseLists({ setAsideList: async (name, expected) => {
      if (sha(files.get(name)) !== expected) return { moved: false }
      aside.push(decoder.decode(files.get(name)))
      files.delete(name)
      return { moved: true }
    } }, {
      vaultId: async () => 'v',
      read: async (name) => { if (!files.has(name)) throw new Error('ENOENT'); return files.get(name) },
      write: async (name, bytes, _mtime, vaultId, expect) => {
        assert.equal(vaultId, 'v')
        const other = beforeWrite
        beforeWrite = null
        if (other) files.set(name, await other())
        if (expect.sha256 !== sha(files.get(name))) throw new Error('SYNC_STALE: changed')
        files.set(name, bytes)
      },
    })
    return { files, aside, result, ids: () => list.ids(textIn(path, files.get(path))).sort() }
  }
  await check(`old file: its new entries go into the list, and only then it leaves (${loose})`, async () => {
    const { files, aside, result, ids } = await unite(doc('x', 'neu'), await archive(list.name, doc('x', 'y')))
    assert.deepEqual([ids(), result.removed, result.copies, files.has(loose)], [['neu', 'x', 'y'], [loose], {}, false])
    assert.deepEqual(aside, [doc('x', 'neu')], 'unchanged')
  })
  await check(`old file: a save of the list in between is kept (${loose})`, async () => {
    const { ids, result } = await unite(doc('x', 'neu'), await archive(list.name, doc('x')), () => archive(list.name, doc('x', 'spaet')))
    assert.deepEqual([ids(), result.removed], [['neu', 'spaet', 'x'], [loose]])
  })
  await check(`old file: byte for byte an earlier version of the list: that is no common version, nothing counts as deleted (${loose})`, async () => {
    const earlier = doc('x', 'y')
    const { ids, result, aside } = await unite(earlier, await archive(list.name, doc('x', 'neu')))
    assert.deepEqual([ids(), result.removed, aside], [['neu', 'x', 'y'], [loose], [earlier]])
  })
  if (list.entry === event) await check('old file: the calendars every new list starts with do not stop it (Kalender.md)', async () => {
    const own = calendar.defaultCalendars().slice(0, 2).map((item) => (item.id === 'school' ? { ...item, name: 'Gymnasium' } : item))
    const { files, ids, result } = await unite(doc('neu'), await archive(list.name, calendarText([event('x')], own)))
    assert.deepEqual([ids(), result.removed], [['neu', 'x'], [loose]])
    assert.deepEqual(calendar.loadCalendarMarkdown(textIn(path, files.get(path))).document.calendars, own, 'renamed and deleted as before')
  })
  await check(`old file: with nothing new it leaves and the archive is not written (${loose})`, async () => {
    const bytes = await archive(list.name, doc('x', 'y'))
    const { files, result } = await unite(doc('x'), bytes)
    assert.deepEqual([files.get(path) === bytes, result.removed], [true, [loose]])
  })
  await check(`old file: a damaged one changes nothing and may become a copy; beside a PDF it only waits (${loose})`, async () => {
    const [bytes, damaged] = [await archive(list.name, doc('x')), doc('x', 'y').replace('"id"', '"id')]
    const refused = await unite(damaged, bytes)
    assert.ok(refused.files.get(path) === bytes && refused.files.has(loose))
    assert.deepEqual(refused.result.copies, { [loose]: createHash('sha256').update(damaged).digest('hex') })
    const pdf = await otherNote('pdf', list.name)
    const waits = await unite(doc('x'), pdf)
    assert.deepEqual([waits.files.get(path) === pdf, waits.files.has(loose), waits.result.copies], [true, true, {}])
  })
}

// ── A list the user threw away or renamed ───────────────────────────────────
// The app makes a new one at once, with what is added next. A long list is not replaced by a very short one (the size guard,
// here and on the server): it comes back, and the new entries belong in it, not in a copy beside it.
// Names that do not compress: the size of an archive counts too.
const LONG = Array.from({ length: 300 }, (_, index) => createHash('sha256').update(`${index}`).digest('hex'))
for (const list of Object.values(LISTS)) {
  const doc = (...ids) => list.text(ids.map((id) => list.entry(id)))
  /** The list after the user deleted entries in it: a task leaves a mark, an event does not. */
  const without = (ids, ...gone) => {
    const left = ids.filter((id) => !gone.includes(id)).map((id) => list.entry(id))
    return list.entry === task ? tasksText(left, { deletedTasks: gone.map((id) => ({ id, deletedAt: at(1) })) }) : list.text(left)
  }
  for (const extension of ['fanote', 'md']) {
    const path = `${list.name}.${extension}`
    const other = `Alt.${extension}`
    /** On the first device: the long list is trashed or renamed, a new one holds `text`. */
    const replaceList = async (a, how, text) => {
      if (how === 'rename') a.files.set(other, a.files.get(path))
      a.files.delete(path)
      a.engine.markGone(path, [])
      await a.put(path, text, list.name)
    }
    for (const how of ['trash', 'rename']) for (const elsewhere of [false, true]) {
      await check(`new list: a long one ${how === 'trash' ? 'trashed' : 'renamed'}${elsewhere ? ', the other device adds one' : ''}: the new entry is in the list on all devices (${path})`, async () => {
        const [a, b] = await pair()
        await a.put(path, doc(...LONG), list.name)
        await settle(a, b)
        await replaceList(a, how, doc('neu'))
        if (elsewhere) { await b.put(path, doc(...LONG, 'b'), list.name); await b.sync() }
        await settle(a, b)
        const all = [...LONG, 'neu', ...(elsewhere ? ['b'] : [])].sort()
        for (const device of [a, b]) {
          assert.deepEqual([list.ids(device.text(path)).sort(), device.copies()], [all, []])
          if (how === 'rename') assert.deepEqual(list.ids(device.text(other)).sort(), [...LONG].sort(), 'the renamed one stays as it was')
        }
        assert.equal(a.text(path), b.text(path), 'both devices hold the same list')
        const uploads = a.wire.puts
        await settle(a, b)
        assert.equal(a.wire.puts, uploads, 'then nothing is sent any more')
      })
    }
    await check(`new list: what cannot be put together with certainty stays beside the long one, whole (${path})`, async () => {
      const [a, b] = await pair()
      await a.put(path, `${doc(...LONG)}Zeile eins\n`, list.name)
      await settle(a, b)
      const mine = `${doc('neu')}Zeile zwei\n`
      await replaceList(a, 'trash', mine)
      await settle(a, b)
      for (const device of [a, b]) {
        assert.deepEqual(list.ids(device.text(path)).sort(), [...LONG].sort())
        assert.deepEqual(device.copies().map((copy) => device.text(copy)), [mine])
      }
    })
    await check(`new list: an entry added on the other device while the lists are put together is kept (${path})`, async () => {
      const [a, b] = await pair()
      await a.put(path, doc(...LONG), list.name)
      await settle(a, b)
      await replaceList(a, 'trash', doc('neu'))
      a.wire.beforeUpload = async () => { await b.put(path, doc(...LONG, 'b'), list.name); await b.sync() }
      await settle(a, b)
      for (const device of [a, b]) assert.deepEqual([list.ids(device.text(path)).sort(), device.copies()], [[...LONG, 'b', 'neu'].sort(), []])
    })
    // Also a new list nobody wrote in yet. Whoever syncs first, what the other device added is a new entry and stays.
    for (const fresh of [[], ['neu']]) for (const first of ['the other device', 'this one']) await check(`new list: a short one trashed, ${fresh.length ? 'one new entry' : 'no entry yet'}, the other device adds one, ${first} syncs first (${path})`, async () => {
      const [a, b] = await pair()
      await a.put(path, doc('x', 'y', 'z'), list.name)
      await settle(a, b)
      await replaceList(a, 'trash', doc(...fresh))
      await b.put(path, doc('x', 'y', 'z', 'b'), list.name)
      for (const device of first === 'this one' ? [a, b] : [b, a]) await device.sync()
      await settle(a, b)
      assert.equal(a.text(path), b.text(path), 'both devices hold the same list')
      for (const device of [a, b]) {
        const ids = list.ids(device.text(path))
        for (const id of ['b', ...fresh]) assert.ok(ids.includes(id), `${id} stays (${ids})`)
        // The list was changed elsewhere after the last common version: changed beats deleted, as for any note.
        // Already on the server as the user's own deletion, it is a deletion for the other device too; only a task needs a mark.
        const old = first === 'this one' && list.entry !== task ? [] : ['x', 'y', 'z']
        assert.deepEqual([...ids].sort(), ['b', ...fresh, ...old])
        assert.deepEqual(device.copies(), [])
      }
    })
    await check(`new list: a short one trashed, no entry yet, nothing added elsewhere: the old entries stay in the trash (${path})`, async () => {
      const [a, b] = await pair()
      await a.put(path, doc('x', 'y', 'z'), list.name)
      await settle(a, b)
      await replaceList(a, 'trash', doc())
      await settle(a, b)
      for (const device of [a, b]) assert.deepEqual([list.ids(device.text(path)), device.copies()], [[], []])
    })
    for (const how of ['trash', 'rename']) await check(`new list: a short one ${how === 'trash' ? 'trashed' : 'renamed'}, the other device adds one: what the new list lacks is not deleted (${path})`, async () => {
      const [a, b] = await pair()
      await a.put(path, doc('x', 'y', 'z'), list.name)
      await settle(a, b)
      await replaceList(a, how, doc('neu'))
      await b.put(path, doc('x', 'y', 'z', 'b'), list.name)
      await b.sync()
      await settle(a, b)
      for (const device of [a, b]) assert.deepEqual([list.ids(device.text(path)).sort(), device.copies()], [['b', 'neu', 'x', 'y', 'z'], []])
      // From here on it is an ordinary list again.
      await a.put(path, without(['x', 'y', 'z', 'b', 'neu'], 'y'), list.name)
      await b.put(path, doc('x', 'y', 'z', 'b', 'neu', 'c'), list.name)
      await settle(a, b)
      for (const device of [a, b]) assert.deepEqual([list.ids(device.text(path)).sort(), device.copies()], [['b', 'c', 'neu', 'x', 'z'], []])
    })
    await check(`new list: an entry the user deletes in a long list itself stays deleted, also while the other device adds one (${path})`, async () => {
      const [a, b] = await pair()
      await a.put(path, doc(...LONG), list.name)
      await settle(a, b)
      const [gone, ...rest] = LONG
      await a.put(path, without(LONG, gone), list.name)
      await settle(a, b)
      for (const device of [a, b]) assert.deepEqual(list.ids(device.text(path)).sort(), [...rest].sort())
      await a.put(path, without(LONG, gone, rest[0]), list.name)
      await b.put(path, without([...LONG, 'b'], gone), list.name)
      await settle(a, b)
      for (const device of [a, b]) assert.deepEqual([list.ids(device.text(path)).sort(), device.copies()], [[...rest.slice(1), 'b'].sort(), []])
    })
    await check(`new list: without a trash or rename in the app a very short one stays as a copy, also with nothing new in it (${path})`, async () => {
      for (const text of [doc('neu'), doc(LONG[0]), doc()]) {
        const [a, b] = await pair()
        await a.put(path, doc(...LONG), list.name)
        await settle(a, b)
        await a.put(path, text, list.name)
        await settle(a, b)
        for (const device of [a, b]) assert.deepEqual([list.ids(device.text(path)).sort(), device.copies().map((copy) => device.text(copy))], [[...LONG].sort(), [text]])
      }
    })
    for (const mark of ['trash', 'delete in it']) if (mark === 'trash' || list.entry === task) await check(`new list: ${mark === 'trash' ? 'after a new list joined, a large deletion in the list is one again: it keeps its copy' : 'a large deletion in the list itself stays'} (${path})`, async () => {
      const ids = LONG.map((id) => id.slice(0, 36))
      const [a, b] = await pair()
      await a.put(path, doc(...ids), list.name)
      await settle(a, b)
      if (mark === 'trash') {
        await replaceList(a, 'trash', doc('neu'))
        await settle(a, b)
        const text = doc(ids[0])
        await a.put(path, text, list.name)
        await settle(a, b)
        for (const device of [a, b]) assert.deepEqual([list.ids(device.text(path)).length, device.copies().map((copy) => device.text(copy))], [301, [text]])
        return
      }
      await a.put(path, without(ids, ...ids.slice(10)), list.name)
      await settle(a, b)
      for (const device of [a, b]) assert.deepEqual([list.ids(device.text(path)).sort(), device.copies()], [ids.slice(0, 10).sort(), []])
    })
    await check(`new list: a short one is replaced as the user did it (${path})`, async () => {
      const [a, b] = await pair()
      await a.put(path, doc('x', 'y', 'z'), list.name)
      await settle(a, b)
      await replaceList(a, 'trash', doc('neu'))
      await settle(a, b)
      for (const device of [a, b]) assert.deepEqual([list.ids(device.text(path)), device.copies()], [['neu'], []])
    })
  }
  // The new list is an old kind of file, and the archive comes back as the other device changed it.
  const [loose, path] = [`${list.name}.md`, `${list.name}.fanote`]
  /** The pass over old files on one device, as the import does it (importClient.ts). */
  const importPass = async (device) => {
    window.fanotes = { platform: 'linux', flushFanoteArchive: async () => ({ written: false }) }
    const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
    const result = await looseLists.uniteLooseLists({ setAsideList: async (name, expected) => {
      if (sha(device.files.get(name).bytes) !== expected) return { moved: false }
      device.files.delete(name)
      return { moved: true }
    } }, {
      vaultId: async () => 'v',
      read: async (name) => { if (!device.files.has(name)) throw new Error('ENOENT'); return device.files.get(name).bytes },
      write: async (name, bytes, _mtime, _vault, expect) => { if (expect.sha256 !== sha(device.files.get(name).bytes)) throw new Error('SYNC_STALE: changed'); device.files.set(name, { bytes, mtimeMs: Date.now() }) },
    })
    for (const name of result.removed) device.engine.markDeleted(name)
    return result
  }
  for (const long of [false, true]) for (const how of ['trash', 'rename']) for (const who of ['this device', 'both devices']) {
    await check(`new list as an old file: ${long ? 'a long' : 'a short'} archive ${how === 'trash' ? 'trashed' : 'renamed'}, the other device adds one, ${who} unite: one list with both, the old file goes last (${path})`, async () => {
      const before = long ? LONG : ['x', 'y']
      const [a, b] = await pair()
      await a.put(path, doc(...before), list.name)
      await settle(a, b)
      if (how === 'rename') a.files.set('Alt.fanote', a.files.get(path))
      a.files.delete(path)
      a.engine.markDeleted(path)
      await a.put(loose, doc('neu'))
      await b.put(path, doc(...before, 'b'), list.name)
      await b.sync()
      await settle(a, b)
      const all = [...before, 'b', 'neu'].sort()
      for (const device of [a, b]) assert.ok(device.files.has(loose) && device.files.has(path), 'both files are there before the pass')
      for (const device of who === 'both devices' ? [a, b] : [a]) assert.deepEqual((await importPass(device)).removed, [loose])
      // The server refuses the list once: the old file must still be on the other device then.
      a.wire.fail = true
      await a.engine.syncNow('manual')
      a.wire.fail = null
      if (who === 'this device') { await b.sync(); assert.ok(b.files.has(loose), 'not gone before the list is on the server') }
      await settle(a, b)
      for (const device of [a, b]) assert.deepEqual([list.ids(device.text(path)).sort(), device.files.has(loose), device.copies()], [all, false, []])
      assert.equal(a.text(path), b.text(path), 'both devices hold the same list')
    })
  }
}

// ── A list the user put back ────────────────────────────────────────────────
// Renamed and renamed back, or trashed and restored: still the old list. What is deleted in it is a deletion, and what the
// other device deleted meanwhile stays deleted.
for (const list of Object.values(LISTS)) for (const extension of ['md', 'fanote']) {
  const path = `${list.name}.${extension}`
  const doc = (ids, gone = []) => (list.entry === task ? tasksText(ids.map((id) => task(id)), { deletedTasks: gone.map((id) => ({ id, deletedAt: at(1) })) }) : list.text(ids.map((id) => list.entry(id))))
  const all = ['old-1', 'old-2', 'old-3', 'old-4']
  const putBack = (a, how) => {
    const file = a.files.get(path)
    a.files.delete(path)
    a.engine.markGone(path, [])
    if (how === 'renamed') { a.files.set(`Alt.${extension}`, file); a.files.delete(`Alt.${extension}`); a.engine.markGone(`Alt.${extension}`, []) }
    a.files.set(path, file)
  }
  for (const how of ['renamed', 'trashed']) for (const first of ['this device', 'the other device']) for (const restart of [false, true]) {
    await check(`list put back: ${how} and back, one deleted, the other device deleted one and added one, ${first} syncs first${restart ? ', the app restarted' : ''}: both stay deleted (${path})`, async () => {
      const [a, b] = await pair()
      await a.put(path, doc(all), list.name)
      await settle(a, b)
      await b.put(path, doc(['old-1', 'old-2', 'old-4', 'other-1'], ['old-3']), list.name)
      if (first === 'the other device') await b.sync()
      putBack(a, how)
      await a.put(path, doc(['old-1', 'old-3', 'old-4'], ['old-2']), list.name)
      if (restart) await a.restart()
      await settle(a, b)
      await settle(a, b)
      for (const device of [a, b]) assert.deepEqual([list.ids(device.text(path)).sort(), device.copies()], [['old-1', 'old-4', 'other-1'], []])
      assert.equal(a.text(path), b.text(path), 'both devices hold the same list')
      assert.deepEqual([a.engine.state.replaced, a.engine.state.gone], [undefined, undefined], 'no mark stays')
    })
  }
  // In a really new calendar the app puts due homework and exams back by itself, under the same ids.
  if (list.entry === event) for (const made of ['hw:t1', 'schulnetz-e1']) await check(`list written anew: it holds ${made} again, made by the app: the old entries stay (${path})`, async () => {
    const [a, b] = await pair()
    await a.put(path, doc([...all, made]), list.name)
    await settle(a, b)
    await b.put(path, doc([...all, made, 'other-1']), list.name)
    await b.sync()
    a.files.delete(path)
    a.engine.markGone(path, [])
    await a.put(path, doc([made]), list.name)
    await settle(a, b)
    for (const device of [a, b]) assert.deepEqual([list.ids(device.text(path)).sort(), device.copies()], [[...all, made, 'other-1'].sort(), []])
  })
  if (list.entry === event) await check(`list emptied without a trash or rename, one added: the old entries stay away (${path})`, async () => {
    const [a, b] = await pair()
    await a.put(path, doc(all), list.name)
    await settle(a, b)
    await b.put(path, doc([...all, 'other-1']), list.name)
    await b.sync()
    await a.put(path, doc(['new-1']), list.name)
    await settle(a, b)
    for (const device of [a, b]) assert.deepEqual([list.ids(device.text(path)).sort(), device.copies()], [['new-1', 'other-1'], []])
  })
  await check(`list written anew: it cannot be read at first: the mark waits, the old entries stay (${path})`, async () => {
    const [a, b] = await pair()
    await a.put(path, doc(all), list.name)
    await settle(a, b)
    a.files.delete(path)
    a.engine.markGone(path, [])
    await a.put(path, doc(['new-1']), list.name)
    a.wire.unreadable = path
    await a.engine.syncNow('manual')
    assert.deepEqual(a.engine.state.gone, [path], 'the mark is still there')
    a.wire.unreadable = null
    await b.put(path, doc([...all, 'other-1']), list.name)
    await b.sync()
    await settle(a, b)
    for (const device of [a, b]) assert.deepEqual([list.ids(device.text(path)).sort(), device.copies()], [[...all, 'new-1', 'other-1'].sort(), []])
    assert.equal(a.engine.state.gone, undefined)
  })
  for (const how of ['put back', 'written anew']) await check(`list ${how}: the app ends after the upload and before its state is saved, then the other device deletes one: it stays deleted (${path})`, async () => {
    const [a, b] = await pair()
    await a.put(path, doc(all), list.name)
    await settle(a, b)
    const text = how === 'put back' ? doc(['old-1', 'old-3', 'old-4'], ['old-2']) : doc(['new-1', 'new-2'])
    const ids = list.ids(text)
    if (how === 'put back') putBack(a, 'renamed')
    else { a.files.delete(path); a.engine.markGone(path, []) }
    await a.put(path, text, list.name)
    await a.engine.persistChain
    const before = new Map(a.store.state)
    await a.sync()
    // What the disk held before that sync, except the file itself.
    a.engine.dispose()
    await a.engine.persistChain
    a.store.state.clear()
    for (const [slot, value] of before) a.store.state.set(slot, value)
    await a.restart()
    await a.sync()
    assert.deepEqual([a.engine.state.replaced, a.engine.state.gone], [undefined, undefined], 'sent already: no mark stays, and the size guard counts again')
    await b.sync()
    await b.put(path, doc(ids.slice(1), [ids[0]]), list.name)
    await b.sync()
    await a.put(path, doc([...ids, 'mine']), list.name)
    await settle(a, b)
    for (const device of [a, b]) assert.deepEqual([list.ids(device.text(path)).sort(), device.copies()], [[...ids.slice(1), 'mine'].sort(), []])
  })
}

// ── A list that changes while a sync is running ─────────────────────────────
for (const list of Object.values(LISTS)) for (const extension of ['md', 'fanote']) {
  const path = `${list.name}.${extension}`
  const other = `Alt.${extension}`
  const doc = (...ids) => list.text(ids.map((id) => list.entry(id)))
  const all = ['old-1', 'old-2', 'old-3', 'old-4']
  const away = (a, how) => {
    if (how === 'renamed') a.files.set(other, a.files.get(path))
    a.files.delete(path)
    a.engine.markGone(path, [])
  }
  /** What this device, the other one and a new one show: the entries of the list, of the renamed one, and the copies. */
  const shown = async (a, b) => {
    await settle(a, b)
    await settle(a, b)
    const c = makeDevice(`${accounts}-c`, 'Neu')
    c.store.secrets.set('account', a.store.secrets.get('account'))
    await c.engine.start()
    await c.sync()
    assert.deepEqual([a.engine.state.gone, a.engine.state.replaced, a.engine.state.pendingDeletes], [undefined, undefined, []], 'no mark stays')
    return [a, b, c].map((device) => [path, other].map((name) => (device.files.has(name) ? list.ids(device.text(name)).sort() : null)).concat([device.copies()]))
  }
  const start = async () => {
    const [a, b] = await pair()
    await a.put(path, doc(...all), list.name)
    await settle(a, b)
    return [a, b]
  }
  for (const how of ['trashed', 'renamed']) {
    const same = (now, renamed) => Array(3).fill([now, how === 'renamed' ? renamed : null, []])
    await check(`during the sync: ${how} while its edit is being sent: it is gone everywhere (${path})`, async () => {
      const [a, b] = await start()
      await a.put(path, doc(...all, 'mine'), list.name)
      a.wire.beforeUpload = async () => away(a, how)
      assert.deepEqual(await shown(a, b), same(null, ['mine', ...all]))
    })
    await check(`during the sync: trashed, written anew, and ${how} while the new one is being sent: it is gone everywhere (${path})`, async () => {
      const [a, b] = await start()
      away(a, 'trashed')
      await a.put(path, doc('new-1'), list.name)
      a.wire.beforeUpload = async () => away(a, how)
      assert.deepEqual(await shown(a, b), same(null, ['new-1']))
    })
    await check(`during the sync: trashed, written anew, ${how} and written anew again while the first is being sent: only the last is there (${path})`, async () => {
      const [a, b] = await start()
      away(a, 'trashed')
      await a.put(path, doc('new-1'), list.name)
      a.wire.beforeUpload = async () => { away(a, how); await a.put(path, doc('new-2'), list.name) }
      assert.deepEqual(await shown(a, b), same(['new-2'], ['new-1']))
    })
    await check(`during the sync: the same (${how}), and the other device adds one before the last is sent: nothing it holds is lost (${path})`, async () => {
      const [a, b] = await start()
      away(a, 'trashed')
      await a.put(path, doc('new-1'), list.name)
      a.wire.beforeUpload = async () => { away(a, how); await a.put(path, doc('new-2'), list.name) }
      await a.sync()
      await b.sync()
      await b.put(path, doc('new-1', 'other-1'), list.name)
      await b.sync()
      assert.deepEqual(await shown(a, b), same(['new-1', 'new-2', 'other-1'], ['new-1']))
    })
    await check(`during the sync: written anew and sent, then ${how} right after the last look at the folder: it is gone everywhere (${path})`, async () => {
      const [a, b] = await start()
      away(a, 'trashed')
      await a.put(path, doc('new-1'), list.name)
      a.wire.beforeUpload = async () => { a.wire.afterScan = async () => away(a, how) }
      assert.deepEqual(await shown(a, b), same(null, ['new-1']))
      assert.equal(a.wire.afterScan, null, 'it was looked at')
    })
  }
  for (const late of ['while the list of the server is loaded', 'right before it is written']) await check(`during the sync: trashed, an empty one written, the other device added one, and a save lands here ${late}: nothing is lost (${path})`, async () => {
    const [a, b] = await start()
    away(a, 'trashed')
    await a.put(path, doc(), list.name)
    await b.put(path, doc(...all, 'other-1'), list.name)
    await b.sync()
    let saved = false
    a.wire[late.startsWith('while') ? 'whileDownloading' : 'beforeWrite'] = async () => { saved = true; await a.put(path, doc('new-1'), list.name) }
    assert.deepEqual(await shown(a, b), Array(3).fill([['new-1', ...all, 'other-1'], null, []]))
    assert.ok(saved)
  })
}

// ── The edge of the server's size guard ─────────────────────────────────────
// The server measures the encrypted list, 28 bytes more: at least 4096 before, and at most 1024 or less than a quarter after. A task
// list that was put back and emptied goes there with its deletion marks. Whatever the server says, it must come to an end.
{
  const path = 'Hausaufgaben.md'
  const sized = (size, make) => {
    const text = make(size - encoder.encode(make(0)).byteLength)
    assert.equal(encoder.encode(text).byteLength, size)
    return text
  }
  /** Six tasks whose ids are so long that the list with nothing but their marks has `after` bytes. */
  const marks = (ids) => tasksText([], { deletedTasks: ids.map((id) => ({ id, deletedAt: at(1) })) })
  const idsFor = (after) => {
    const make = (pad) => Array.from({ length: 6 }, (_, index) => `t${index}${'x'.repeat(Math.floor(pad / 6) + (index < pad % 6 ? 1 : 0))}`)
    let ids = []
    sized(after, (pad) => marks(ids = make(pad)))
    return ids
  }
  const long = (size, ids) => sized(size, (pad) => tasksText(ids.map((id, index) => task(id, { title: `A${index}`, notes: 'x'.repeat(Math.floor(pad / 6) + (index < pad % 6 ? 1 : 0)) }))))
  const emptiedAll = async (before, after, guard = false) => {
    const ids = idsFor(after)
    const [a, b] = await pair()
    await a.put(path, long(before, ids))
    await settle(a, b)
    const file = a.files.get(path)
    a.files.delete(path)
    a.engine.markGone(path, [])
    a.files.set(path, file)
    await a.put(path, marks(ids))
    a.wire.guard = guard
    await a.sync()
    // The second sync may send a new conflict copy; then it is over.
    await a.sync()
    const sent = a.wire.puts
    await a.sync()
    assert.equal(a.wire.puts, sent, 'nothing is sent any more')
    assert.deepEqual([a.engine.state.replaced, a.engine.getState().failed], [undefined, []], 'it is settled, not given up')
    a.wire.guard = false
    await settle(a, b)
    assert.equal(a.engine.state.replaced, undefined)
    return [a, b].map((device) => [LISTS.homework.ids(device.text(path)).length, device.copies().map((copy) => LISTS.homework.ids(device.text(copy)).length)])
  }
  for (const before of [4067, 4068, 4095, 4096]) for (const after of [996, 997, 1024]) await check(`size guard: a task list of ${before} bytes put back and emptied to ${after}: it settles (${path})`, async () => {
    const [was, now] = [before + 28, after + 28]
    const refused = was >= 4096 && (now <= 1024 || now * 4 < was)
    // Refused: the whole list again, and the emptied one in a copy. Else it is empty on both.
    const expected = refused ? [6, [0]] : [0, []]
    assert.deepEqual(await emptiedAll(before, after), [expected, expected])
  })
  await check(`size guard: a server that refuses the joined list as well gets it once, then it is a copy (${path})`, async () => {
    assert.deepEqual(await emptiedAll(3000, 1024, true), [[6, [0]], [6, [0]]])
  })
}

await check('new list as an old file: the pass that puts them together comes soon after the archive is back, also right after another pass', async () => {
  const { FanoteMigrationController } = await load('/src/lib/fanote/migrationClient.ts')
  for (const [name, wanted] of [['Kalender.fanote', true], ['Hausaufgaben.fanote', true], ['Notiz.fanote', false]]) {
    const controller = new FanoteMigrationController()
    const status = { status: 'idle', account: null, vaultSync: false }
    Object.assign(controller, { host: {}, engine: { getState: () => status, vaultHasSyncHistory: async () => false }, enabled: true, state: { ...controller.getState(), phase: 'finished', status: { enabled: true } }, options: { stragglerDelayMs: 5, sweepMs: 0 } })
    // The spacing of a minute is nearly over.
    controller.lastPassAt = Date.now() - 59_900
    let passes = 0
    controller.stragglers = async () => { passes += 1; return { converted: 0, retry: false } }
    controller.noteApplied({ written: [name] })
    await new Promise((resolve) => setTimeout(resolve, 40))
    assert.equal(passes, 0, 'not at once: archives are frequent')
    await new Promise((resolve) => setTimeout(resolve, 300))
    assert.equal(passes, wanted ? 1 : 0, name)
    controller.attach(undefined, null)
  }
})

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
    createNote: async (_parent, title, options) => { if (world.taken) { if (options?.exact) throw new Error('EEXIST'); title = `${title} 2` } files.set(`${title}.md`, `# ${title}\n\n`); return { relativePath: `${title}.md` } },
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
await check('page: a note of another kind at the place of the list makes room; if it cannot, nothing is written', async () => {
  const { notesInTheWay } = await load('/src/lib/managedNames.ts')
  const entry = (name, archived = true) => ({ name, relativePath: name, kind: 'file', extension: name.split('.').pop(), ...(archived ? { archivePath: name.replace(/\.[^.]+$/u, '.fanote') } : {}) })
  assert.deepEqual(notesInTheWay([entry('Kalender.pdf'), entry('Kalender (PDF).fanote'), entry('Notiz.md'), { ...entry('Kalender'), kind: 'folder' }], 'Kalender'), [{ path: 'Kalender.pdf', name: 'Kalender (PDF 2)' }])
  assert.deepEqual(notesInTheWay([entry('Hausaufgaben.famd')], 'Hausaufgaben'), [{ path: 'Hausaufgaben.famd', name: 'Hausaufgaben (Handschrift)' }])
  assert.deepEqual(notesInTheWay([entry('Kalender.md', false), entry('Kalender.famd', false)], 'Kalender'), [], 'the handwriting of the list itself stays')
  assert.deepEqual(notesInTheWay([entry('Kalender.md')], 'Kalender'), [])
  const format = FORMATS.calendar
  const world = vault(new Map())
  let state
  const store = pages.createManagedNoteStore(format, (next) => { state = next })
  await store.open()
  world.taken = true
  assert.equal(await store.edit(add('calendar', store.pending(), 'a')), false)
  assert.ok(state.error instanceof pages.ManagedNameTakenError)
  assert.deepEqual([...world.files.keys()], [], 'no "Kalender 2.md" nobody opens')
  pages.setManagedNameClearer(async (title) => { assert.equal(title, 'Kalender'); world.taken = false })
  assert.equal(await store.edit(add('calendar', store.pending(), 'a')), true)
  assert.deepEqual([...world.files.keys()], ['Kalender.md'])
  pages.setManagedNameClearer(async () => undefined)
})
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
