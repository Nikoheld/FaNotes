// Class and room timetables: parser (synthetic text), storage, the real poppler/qpdf pipeline
// on a synthetic PDF, and the HTTP routes. All data is synthetic.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { createServer, request as httpRequest } from 'node:http'
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const syncDir = await mkdtemp(join(tmpdir(), 'timetables-sync-'))
process.env.FANOTES_SYNC_DIR = syncDir

const { handleSyncRequest } = await import('./sync-api.mjs')
const { createSchulnetzRuntime } = await import('./schulnetz-api.mjs')
const { createKantiWebApi, createKantiWebAppRoutes, createKantiWebStore } = await import('./kanti-web-api.mjs')
const { CLASS_CODE, createClassTimetables, expandClassList, expandClassListInfo, isAksaBase, parseTimetableBbox } = await import('./class-timetables.mjs')
const { createServiceLog } = await import('./service-log.mjs')
const { buildBboxXhtml, buildPdf, SYNTHETIC_PAGES } = await import('./test-fixtures/synthetic-timetable-pdf.mjs')

const have = (tool) => { try { execFileSync(tool, ['-v'], { stdio: 'ignore' }); return true } catch (error) { return error?.code !== 'ENOENT' } }
const entryText = (slot) => slot.entries.map((e) => `${e.subject}|${e.teacher}|${e.room}|${e.footnote}`).join(';')
const slotOf = (cls, day, start) => cls.slots.find((s) => s.day === day && s.start === start)
const BBOX = buildBboxXhtml(SYNTHETIC_PAGES)

test('parser places centred single and double lessons, stacks and side-by-side entries by coordinates', () => {
  const parsed = parseTimetableBbox(BBOX)
  assert.deepEqual(parsed.warnings, [])
  assert.equal(parsed.semester, 'SJ 2026-27')
  assert.deepEqual(parsed.classes.map((c) => [c.code, c.teacher, c.page]), [['G26A', 'Anna Muster', 1], ['G26D', 'Peter Probe', 2], ['I26B', 'Eva Beispiel', 3]])
  const a = parsed.classes[0]
  assert.equal(a.slots.length, 8)
  // Double lesson (centred between two labels) with two stacked half-class entries and a marker on the first.
  assert.deepEqual(slotOf(a, 1, '07:45'), { day: 1, start: '07:45', end: '09:20', entries: [
    { subject: 'spf', teacher: 'TstAa', room: 'Telli', footnote: '1' },
    { subject: 'spm', teacher: 'TstMm', room: 'Telli', footnote: '' },
  ] })
  // Six lines centred on one label stay a single lesson (45 minutes); subjects may contain a space.
  assert.equal(slotOf(a, 1, '10:30').end, '11:15')
  assert.equal(entryText(slotOf(a, 1, '10:30')), 'Amos 1.2|TstBb|036|2;Amos 1.1|TstKk|025|')
  assert.equal(entryText(slotOf(a, 2, '07:45')), 'abt|TstDd|228|')
  assert.equal(slotOf(a, 2, '08:35'), undefined)
  assert.equal(slotOf(a, 2, '12:15').end, '13:50')
  // Side by side entries stay separate, left to right; three of them fit one lesson.
  assert.equal(entryText(slotOf(a, 4, '07:45')), 'eng-Sem2|TstDd|227|;Heng-Sem1|TstDd|227|')
  assert.equal(entryText(slotOf(a, 4, '09:30')), 'deu|TstIi|516|;fra|TstNn|507|;wir|TstGg|035|')
  // An entry without teacher and room keeps its marker; entities in the XHTML are decoded.
  assert.equal(entryText(slotOf(a, 5, '12:15')), 'sit|||3')
  assert.equal(entryText(slotOf(a, 3, '14:00')), 'B&W|TstCc|T49|')
  assert.equal(a.slots.every((slot) => slot.entries.length > 0), true)
  assert.equal(parsed.classes[1].slots.find((slot) => slot.day === 2 && slot.start === '13:05').end, '14:45')
  assert.equal(parsed.classes[2].slots.length, 2)
})

test('parser reads the footnote table in three column groups with continuations and compressed class lists', () => {
  const parsed = parseTimetableBbox(BBOX)
  const rows = parsed.footnotes.map((f) => [f.page, f.nr, f.teacher, f.subject, f.room, f.classes.join(','), Boolean(f.classesTruncated)])
  assert.deepEqual(rows.slice(0, 5), [
    [1, '1', 'TstAa', 'spf', 'Telli', 'G26A', false],
    [1, '1', 'TstMm', 'spm', 'Telli', 'G26A,G26B,G26I', false],
    [1, '2', 'TstBb', 'Amos 1.2', '036', 'G26A,G26B,G26K', false],
    [1, '2', 'TstKk', 'Amos 1.1', '025', 'G26A,G26B,G26K', false],
    [1, '3', '', 'sit', '', 'G23D,G23L,G24B,G24D,G24E,G24K,G24L,G25B,G25K,G25L,G26A', true],
  ])
  assert.deepEqual(rows.slice(5).map((row) => row.slice(0, 3)), [[2, '1', 'TstAa'], [2, '2', 'TstFf'], [2, '2', 'TstJj']])
  assert.deepEqual(parsed.footnotes[6].classes, ['G26D', 'G26E'])
  assert.equal('classesTruncated' in parsed.footnotes[0], false)
})

test('rooms merge the same lesson across class pages and add footnote classes at the marker slot', () => {
  const parsed = parseTimetableBbox(BBOX)
  // spf/TstAa/Telli: G26A page (double lesson, marker 1 lists G26A) and G26D page (a different slot).
  assert.deepEqual(parsed.rooms.Telli.filter((e) => e.day === 1), [
    { day: 1, start: '07:45', end: '09:20', subject: 'spf', teacher: 'TstAa', class: 'G26A' },
    { day: 1, start: '07:45', end: '09:20', subject: 'spm', teacher: 'TstMm', class: 'G26A' },
    { day: 1, start: '07:45', end: '09:20', subject: 'spm', teacher: 'TstMm', class: 'G26B' },
    { day: 1, start: '07:45', end: '09:20', subject: 'spm', teacher: 'TstMm', class: 'G26I' },
  ])
  assert.deepEqual(parsed.rooms.Telli.filter((e) => e.day === 2).map((e) => [e.start, e.end, e.class]), [['13:05', '14:45', 'G26D']])
  // Footnote 2 (marker on Monday 10:30) puts the half classes of G26B and G26K into rooms 036 and 025 too.
  assert.deepEqual(parsed.rooms['036'].map((e) => [e.subject, e.class]), [['Amos 1.2', 'G26A'], ['Amos 1.2', 'G26B'], ['Amos 1.2', 'G26K']])
  assert.deepEqual(parsed.rooms.Wed_A.map((e) => [e.day, e.start, e.end, e.class]), [[5, '11:25', '12:10', 'G26D']])
  assert.deepEqual(Object.keys(parsed.rooms).sort(), ['025', '035', '036', '207', '212', '227', '228', '305', '505', '507', '516', 'T49', 'Telli', 'Wed_A'])
  // The same lesson in two pages is listed once per class.
  const twice = parseTimetableBbox(buildBboxXhtml([SYNTHETIC_PAGES[0], { ...SYNTHETIC_PAGES[0], code: 'G26B', footnotes: [] }]))
  assert.equal(twice.rooms['227'].filter((e) => e.subject === 'eng-Sem2').length, 2)
  assert.equal(new Set(twice.rooms['227'].map((e) => `${e.day}${e.start}${e.subject}${e.class}`)).size, twice.rooms['227'].length)
})

test('parser warns with counts only and never throws on odd input', () => {
  for (const input of [undefined, null, '', '<page></page>', 'x'.repeat(5000), '<page width="1" height="1"><word xMin="a" yMin="1" xMax="2" yMax="3">q</word></page>']) {
    const parsed = parseTimetableBbox(input)
    assert.ok(Array.isArray(parsed.classes) && Array.isArray(parsed.warnings))
  }
  const odd = parseTimetableBbox(buildBboxXhtml([
    SYNTHETIC_PAGES[2],
    { ...SYNTHETIC_PAGES[0], code: 'G26X', omit: ['header'] },
    { ...SYNTHETIC_PAGES[0], code: 'G26Y', omit: ['code'] },
    { ...SYNTHETIC_PAGES[0], code: 'G26Z', omit: ['labels'] },
    SYNTHETIC_PAGES[2],
    // Entries far from every lesson centre are not placed; markers with no footnote row are counted.
    { code: 'G26U', teacher: 'Un Bekannt', cells: [{ day: 1, row: 11.5, tracks: [[['mat', 'TstEe', '207']]] }, { day: 2, row: 1, tracks: [[['deu', 'TstOo', '516', '7']]] }], footnotes: [] },
  ]))
  assert.deepEqual(odd.classes.map((c) => c.code), ['I26B', 'G26U'])
  assert.deepEqual(odd.warnings, [
    '2 pages without a weekday header or time rows',
    '1 pages without a class code',
    '1 pages repeating a class',
    '1 entries not placed in a lesson',
    '1 footnote markers without a footnote row',
  ])
  assert.ok(odd.warnings.every((w) => !/deu|mat|TstEe|G26/u.test(w)))
})

test('class lists expand the compressed notation', () => {
  assert.deepEqual(expandClassList('G26A, G26BFGKL'), ['G26A', 'G26B', 'G26F', 'G26G', 'G26K', 'G26L'])
  assert.deepEqual(expandClassList('G26ADL'), ['G26A', 'G26D', 'G26L'])
  assert.deepEqual(expandClassList('G26ABI'), ['G26A', 'G26B', 'G26I'])
  assert.deepEqual(expandClassList('G23DL4B4D4E4K4L5B5K5L6A..'), ['G23D', 'G23L', 'G24B', 'G24D', 'G24E', 'G24K', 'G24L', 'G25B', 'G25K', 'G25L', 'G26A'])
  assert.deepEqual(expandClassListInfo('G23DL4B4..').truncated, true)
  assert.deepEqual(expandClassListInfo('G23DL4').classes, ['G23D', 'G23L'])
  assert.deepEqual(expandClassListInfo('G26ABI').truncated, false)
  // Other schools' prefixes, glued lists, and trailing noise.
  assert.deepEqual(expandClassList('I26AW26AC 1-6,10-19'), ['I26A', 'W26A', 'W26C'])
  // Known multi-letter classes win over single letters.
  assert.deepEqual(expandClassList('G26BFG', new Set(['G26FG'])), ['G26B', 'G26FG'])
  assert.deepEqual(expandClassList('G26FM G25S'), ['G26F', 'G26M', 'G25S'])
  assert.deepEqual(expandClassList('G26FM G25S', new Set(['G26FM'])), ['G26FM', 'G25S'])
  assert.deepEqual(expandClassList('x'), [])
  assert.ok(['G26A', 'G26FM', 'I26A', 'W25C', 'G22S'].every((code) => CLASS_CODE.test(code)))
  assert.ok(['G26', 'g26a', 'G26ABCD', 'GG26A', 'G26A/../', '../G26A'].every((code) => !CLASS_CODE.test(code)))
  assert.equal(isAksaBase('https://www.schulnetz-ag.ch/aksa'), true)
  assert.equal(isAksaBase('https://www.schulnetz-ag.ch/aksa/'), true)
  assert.equal(isAksaBase('https://www.schulnetz-ag.ch/kska'), false)
  assert.equal(isAksaBase(''), false)
})

const fakeRun = (text, calls) => async (command, args) => {
  calls.push([command, ...args])
  if (command === 'pdftotext') return { stdout: text }
  if (command === 'qpdf') await writeFile(args.at(-1), `%PDF-fake ${args[3]}`)
  if (command === 'pdftoppm') await writeFile(`${args.at(-1)}.png`, Buffer.from('png'))
  return { stdout: '' }
}
const PDF = Buffer.from('%PDF-1.4\nsynthetic\n')

test('ingest stores a version, switches the pointer, keeps three versions and rejects bad input', async () => {
  const root = await mkdtemp(join(tmpdir(), 'timetables-'))
  try {
    const text = BBOX
    const calls = []
    let tick = 0
    const store = createClassTimetables({ root, run: fakeRun(text, calls), log: () => {}, now: () => new Date(Date.UTC(2026, 10, 11, 8, 0, tick++)) })
    assert.deepEqual(await store.summary(), { available: false })
    assert.equal(await store.classPdf('G26A'), null)

    const result = await store.ingest(PDF)
    assert.deepEqual([result.classes, result.rooms, result.warnings], [3, 14, []])
    // No shell, arguments only; the page number selects the page.
    assert.deepEqual(calls.find((c) => c[0] === 'pdftotext').slice(0, 2), ['pdftotext', '-bbox-layout'])
    assert.ok(calls.some((c) => c[0] === 'qpdf' && c.includes('--empty') && c.includes('--pages') && c[4] === '2'))
    assert.ok(calls.some((c) => c[0] === 'pdftoppm' && c.includes('-r') && c.includes('110') && c.includes('-singlefile')))

    const summary = await store.summary()
    assert.equal(summary.available, true)
    assert.deepEqual(summary.classes.map((c) => c.code), ['G26A', 'G26D', 'I26B'])
    assert.ok(summary.rooms.includes('Telli') && !('warnings' in summary))
    assert.equal((await store.classPdf('G26D')).toString().startsWith('%PDF-fake 2'), true)
    assert.equal((await store.classPng('G26D')).toString(), 'png')
    assert.equal(await store.classPdf('G26Z'), null)
    assert.equal(await store.classPdf('../etc/passwd'), null)
    assert.equal((await store.room('Telli')).entries.length > 0, true)
    assert.equal(await store.room('Nowhere'), null)
    assert.equal(await store.room('../x'), null)
    assert.equal(await store.room('__proto__'), null)
    // All rooms in one response: same data as the per-room routes, compact lesson keys.
    const all = await store.allRooms()
    assert.deepEqual(Object.keys(all), ['uploadedAt', 'semester', 'rooms'])
    assert.equal(all.rooms.length, 14)
    assert.deepEqual(all.rooms.map((r) => r.room), summary.rooms)
    const telli = all.rooms.find((r) => r.room === 'Telli')
    assert.deepEqual(telli.lessons, (await store.room('Telli')).entries.map(({ day, start, end, class: c, subject, teacher }) => ({ day, start, end, class: c, subject, teacher })))
    assert.deepEqual(Object.keys(telli.lessons[0]), ['day', 'start', 'end', 'class', 'subject', 'teacher'])

    for (let n = 0; n < 4; n += 1) await store.ingest(PDF)
    const versions = (await readdir(store.root)).filter((name) => /^\d{8}T/u.test(name))
    assert.equal(versions.length, 3)
    const pointer = JSON.parse(await readFile(join(store.root, 'current.json'), 'utf8'))
    assert.ok(versions.includes(pointer.version))
    assert.deepEqual((await readdir(store.root)).filter((name) => name.endsWith('.tmp')), [])

    // Bad uploads leave the current version alone and leave no directory behind.
    const before = (await readdir(store.root)).sort()
    await assert.rejects(store.ingest(Buffer.from('not a pdf at all')), { status: 400 })
    await assert.rejects(store.ingest(Buffer.alloc(25 * 1024 * 1024 + 1, 1)), { status: 413 })
    const manyPages = createClassTimetables({ root, log: () => {}, run: fakeRun('<page></page>'.repeat(201), []) })
    await assert.rejects(manyPages.ingest(PDF), { status: 413 })
    const noClasses = createClassTimetables({ root, log: () => {}, run: fakeRun('nothing here\f', []) })
    await assert.rejects(noClasses.ingest(PDF), { status: 422 })
    const broken = createClassTimetables({ root, log: () => {}, run: async (command) => { if (command === 'qpdf') throw new Error('boom'); return { stdout: text } } })
    await assert.rejects(broken.ingest(PDF), { status: 422 })
    assert.deepEqual((await readdir(store.root)).sort(), before)
    assert.equal((await store.summary()).available, true)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a PDF with too many pages is refused before text extraction', async () => {
  const root = await mkdtemp(join(tmpdir(), 'timetables-pages-'))
  const calls = []
  const store = createClassTimetables({
    root,
    log: () => {},
    now: () => new Date(Date.UTC(2026, 10, 11, 8, 0, 0)),
    run: async (command, args) => {
      calls.push(command)
      if (command === 'pdfinfo') return { stdout: 'Title: Stundenplan\nPages:          201\n' }
      return fakeRun(BBOX, [])(command, args)
    },
  })
  try {
    await assert.rejects(store.ingest(PDF), (error) => error.status === 413 && error.publicMessage.includes('200'))
    assert.deepEqual(calls, ['pdfinfo'])
    assert.deepEqual(await readdir(store.root), [])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a failure after the pointer switches leaves the new timetable in place', async () => {
  const root = await mkdtemp(join(tmpdir(), 'timetables-keep-'))
  const store = createClassTimetables({
    root,
    run: fakeRun(BBOX, []),
    log: (level) => { if (level === 'info') throw new Error('log failed') },
    now: () => new Date(Date.UTC(2026, 10, 11, 8, 0, 0)),
  })
  try {
    await assert.rejects(() => store.ingest(PDF), /log failed/u)
    const pointer = JSON.parse(await readFile(join(store.root, 'current.json'), 'utf8'))
    assert.equal((await stat(join(store.root, pointer.version))).isDirectory(), true)
    assert.equal((await readdir(store.root)).some((name) => name.endsWith('.tmp')), false)
    const summary = await store.summary()
    assert.equal(summary.available, true)
    assert.equal(summary.classes.length, 3)
    assert.equal((await store.classPdf('G26D')).toString().startsWith('%PDF-fake'), true)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

const poppler = have('pdftotext') && have('qpdf') && have('pdftoppm') && have('pdfseparate')
test('real pipeline on a synthetic PDF: pdftotext, qpdf split, pdftoppm PNG', { skip: poppler ? false : 'poppler-utils and qpdf are not installed' }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'timetables-real-'))
  try {
    const store = createClassTimetables({ root, log: () => {} })
    const result = await store.ingest(buildPdf(SYNTHETIC_PAGES))
    assert.equal(result.classes, 3)
    assert.deepEqual(result.warnings, [])
    const pdf = await store.classPdf('G26D')
    assert.equal(pdf.subarray(0, 5).toString(), '%PDF-')
    const png = await store.classPng('G26D')
    assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10])
    const split = join(root, 'check.pdf')
    await writeFile(split, pdf)
    assert.match(execFileSync('pdfinfo', [split], { encoding: 'utf8' }), /Pages:\s+1\b/u)
    assert.match(execFileSync('pdftotext', ['-bbox-layout', split, '-'], { encoding: 'utf8' }), /G26D/u)
    const room = await store.room('Telli')
    assert.ok(room.entries.some((e) => e.class === 'G26D' && e.subject === 'spf'))
    // The real poppler output parses to the same rooms as the coordinate fixture.
    const expected = parseTimetableBbox(BBOX).rooms
    for (const name of ['Telli', '036', 'Wed_A', '227']) assert.deepEqual((await store.room(name)).entries, expected[name], name)
    assert.deepEqual((await store.summary()).rooms.length, Object.keys(expected).length)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('classes.json is written at ingest and built lazily from source.pdf for an older version', async () => {
  const root = await mkdtemp(join(tmpdir(), 'timetables-classes-'))
  try {
    const calls = []
    const store = createClassTimetables({ root, log: () => {}, run: fakeRun(BBOX, calls) })
    await store.ingest(PDF)
    const { version } = await store.readIndex()
    const file = join(store.root, version, 'classes.json')
    const stored = JSON.parse(await readFile(file, 'utf8'))
    assert.deepEqual(Object.keys(stored), ['G26A', 'G26D', 'I26B'])
    assert.equal((await stat(file)).mode & 0o777, 0o600)
    const week = await store.classWeek('G26A')
    assert.equal(week.class, 'G26A')
    assert.equal(week.entries.length, 13)
    assert.deepEqual(week.footnotes.map((note) => note.nr), ['1', '1', '2', '2', '3'])
    assert.equal(await store.classWeek('G26Z'), null)
    assert.equal(await store.classWeek('../x'), null)
    assert.equal(await store.classWeek('__proto__'), null)

    // The process keeps the parsed week, so deleting the file does not read the PDF again.
    await rm(file)
    calls.length = 0
    assert.equal((await store.classWeek('G26A')).entries.length, 13)
    assert.equal(calls.filter((c) => c[0] === 'pdftotext').length, 0)

    // A fresh process, as with a version uploaded before classes.json existed: one shared rebuild.
    // Wait until pdftotext is actually entered. A fixed number of event-loop turns finishes first
    // when the missing classes.json read is still in flight (seen on CI).
    let release
    const gate = new Promise((resolve) => { release = resolve })
    let textRuns = 0
    let started
    const startedPromise = new Promise((resolve) => { started = resolve })
    const fresh = createClassTimetables({
      root,
      log: () => {},
      run: async (command, args) => {
        if (command === 'pdftotext') {
          textRuns += 1
          started()
          await gate
        }
        return fakeRun(BBOX, calls)(command, args)
      },
    })
    const both = Promise.all([fresh.classWeek('G26D'), fresh.classWeek('I26B')])
    const giveUp = new Promise((_, reject) => { setTimeout(() => reject(new Error('pdftotext did not start')), 3000) })
    await Promise.race([startedPromise, giveUp])
    assert.equal(textRuns, 1, 'parallel lookups share one pdftotext')
    release()
    const [first, second] = await both
    assert.equal(first.teacher, 'Peter Probe')
    assert.equal(second.class, 'I26B')
    assert.equal((await stat(file)).mode & 0o777, 0o600)
    const down = createClassTimetables({
      root,
      log: () => {},
      run: async () => { throw Object.assign(new Error('pdftotext down'), { code: 'ENOENT' }) },
    })
    await rm(file)
    assert.equal(await down.classWeek('G26D'), null)
    assert.equal((await store.summary()).classes.length, 3)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

// ── HTTP: admin upload and serving ─────────────────────────────────────────

const WEB = 'schulnetz.fasrv.ch'
const ORIGIN = `https://${WEB}`
const TOKEN = 'synthetic-admin-token-0123456789'
const sha = (value) => createHash('sha256').update(value).digest('hex')
const DEVICE = '0123456789abcdef01234567'

const startServer = async ({ adminHash = sha(TOKEN) } = {}) => {
  const root = await mkdtemp(join(tmpdir(), 'timetables-http-'))
  const text = BBOX
  const timetables = createClassTimetables({ root, log: () => {}, run: fakeRun(text, []) })
  const store = createKantiWebStore({ root })
  const schulnetz = createSchulnetzRuntime({
    root, key: randomBytes(32), autostart: false, log: () => {}, fetch: async () => { throw new Error('no network') },
    fcmSend: async () => ({ status: 200 }), web: createKantiWebAppRoutes(store), timetables,
  })
  const web = createKantiWebApi({ store, access: schulnetz.webAccess, hosts: [WEB], log: () => {}, timetables, readAdminHash: async () => adminHash })
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost')
    if (await handleSyncRequest(request, response, url)) return
    if (await schulnetz.handle(request, response, url)) return
    if (await web.handle(request, response, url)) return
    response.writeHead(404).end()
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  const base = `http://127.0.0.1:${server.address().port}`
  return { base, close: async () => { await new Promise((done) => server.close(done)); await rm(root, { recursive: true, force: true }) } }
}

const admin = (base, method, { token = TOKEN, origin = ORIGIN, type = 'application/pdf', body, ip } = {}) => fetch(`${base}/api/v1/kanti-web/admin/timetable-pdf`, {
  method,
  headers: { 'X-Forwarded-Host': WEB, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(method === 'POST' ? { Origin: origin, 'Content-Type': type } : {}), ...(ip ? { 'X-Real-IP': ip } : {}) },
  body: method === 'POST' ? (body ?? PDF) : undefined,
})

const guest = async (base, baseUrl) => {
  const created = await (await fetch(`${base}/api/v1/schulnetz/guest`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).json()
  const call = (path) => fetch(`${base}/api/v1/schulnetz${path}`, { headers: { 'X-Kanti-Guest': created.accountId, Authorization: `Bearer ${created.token}` } })
  const linked = await fetch(`${base}/api/v1/schulnetz/link`, {
    method: 'PUT',
    headers: { 'X-Kanti-Guest': created.accountId, Authorization: `Bearer ${created.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: 'web', baseUrl, deviceId: DEVICE, userAgent: 'KantiTest', ssoCookies: { 'login.microsoftonline.com': 'ESTSAUTHPERSISTENT=synthetic' } }),
  })
  assert.equal(linked.status, 200)
  return { ...created, call }
}

const pairedBrowser = async (base, app) => {
  const jar = {}
  const call = async (method, path, body) => {
    const cookie = Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ')
    const response = await fetch(`${base}/api/v1/kanti-web${path}`, {
      method,
      headers: { 'X-Forwarded-Host': WEB, ...(cookie ? { Cookie: cookie } : {}), ...(method !== 'GET' ? { Origin: ORIGIN, 'Content-Type': 'application/json' } : {}) },
      body: method === 'GET' ? undefined : JSON.stringify(body || {}),
    })
    for (const line of response.headers.getSetCookie()) {
      const [pair] = line.split(';')
      jar[pair.slice(0, pair.indexOf('='))] = pair.slice(pair.indexOf('=') + 1)
    }
    return response
  }
  const started = await (await call('POST', '/pair')).json()
  const joined = await fetch(`${base}/api/v1/schulnetz/web-pair`, {
    method: 'POST',
    headers: { 'X-Kanti-Guest': app.accountId, Authorization: `Bearer ${app.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: started.code, label: 'Test', finish: true }),
  })
  assert.equal(joined.status, 200)
  assert.equal((await (await call('GET', '/pair')).json()).status, 'approved')
  const session = await (await call('GET', '/session')).json()
  return { call, id: session.connections[0].id }
}

test('admin route: token hash, origin, content type, rate limit, upload and index', async () => {
  const env = await startServer()
  try {
    assert.equal((await admin(env.base, 'POST', { token: '' })).status, 401)
    assert.equal((await admin(env.base, 'POST', { origin: 'https://evil.example' })).status, 403)
    assert.equal((await admin(env.base, 'POST', { type: 'application/json' })).status, 415)
    assert.equal((await admin(env.base, 'GET', { token: 'wrong' })).status, 401)
    assert.equal((await admin(env.base, 'GET')).status, 200)
    assert.deepEqual(await (await admin(env.base, 'GET')).json(), { available: false })
    assert.equal((await admin(env.base, 'POST', { body: Buffer.from('nope, not a pdf') })).status, 400)
    const ok = await admin(env.base, 'POST')
    assert.equal(ok.status, 200)
    const body = await ok.json()
    assert.deepEqual([body.classes, body.rooms, body.warnings], [3, 14, []])
    const index = await (await admin(env.base, 'GET')).json()
    assert.equal(index.available, true)
    assert.equal(index.classes.length, 3)
    assert.equal((await admin(env.base, 'DELETE', {})).status, 405)
    // Ten wrong tokens from one address, then even the right one is refused (429); another address is not.
    for (let n = 0; n < 10; n += 1) assert.equal((await admin(env.base, 'GET', { token: `bad${n}`, ip: '203.0.113.9' })).status, 401)
    assert.equal((await admin(env.base, 'GET', { ip: '203.0.113.9' })).status, 429)
    assert.equal((await admin(env.base, 'GET', { ip: '203.0.113.10' })).status, 200)
  } finally {
    await env.close()
  }
})

test('an oversized timetable upload is refused before the rest of the file is read', async () => {
  const env = await startServer()
  try {
    const url = new URL(`${env.base}/api/v1/kanti-web/admin/timetable-pdf`)
    const result = await new Promise((resolve) => {
      let settled = false
      const done = (value) => { if (!settled) { settled = true; resolve(value) } }
      const req = httpRequest({
        hostname: '127.0.0.1',
        port: url.port,
        path: url.pathname,
        method: 'POST',
        headers: {
          'X-Forwarded-Host': WEB,
          Authorization: `Bearer ${TOKEN}`,
          Origin: ORIGIN,
          'Content-Type': 'application/pdf',
          'Content-Length': String(30 * 1024 * 1024),
        },
      }, (res) => {
        const chunks = []
        res.on('data', (chunk) => chunks.push(chunk))
        res.on('end', () => setTimeout(() => done({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8'), destroyed: req.destroyed }), 50))
      })
      req.on('error', () => done({ status: 0, body: '', destroyed: req.destroyed }))
      req.write(Buffer.alloc(1024, 1))
      setTimeout(() => done({ status: 0, body: '', destroyed: req.destroyed }), 2000)
    })
    assert.equal(result.status, 413)
    assert.equal(JSON.parse(result.body).error, 'Die Datei ist zu gross (höchstens 25 MB).')
    assert.equal(result.destroyed, true)
  } finally {
    await env.close()
  }
})

test('admin route answers 503 without a configured token hash', async () => {
  for (const adminHash of [null, '', 'not-hex']) {
    const env = await startServer({ adminHash })
    try {
      assert.equal((await admin(env.base, 'GET')).status, 503)
      assert.equal((await admin(env.base, 'POST')).status, 503)
    } finally {
      await env.close()
    }
  }
})

test('timetables are served only to Alte Kanti identities, in the app and in the browser', async () => {
  const env = await startServer()
  try {
    const aksa = await guest(env.base, 'https://www.schulnetz-ag.ch/aksa')
    const other = await guest(env.base, 'https://www.schulnetz-ag.ch/kska')
    // Nothing uploaded yet.
    assert.deepEqual(await (await aksa.call('/timetables')).json(), { available: false })
    assert.equal((await aksa.call('/timetables/class/G26D.pdf')).status, 404)
    assert.equal((await admin(env.base, 'POST')).status, 200)

    const summary = await (await aksa.call('/timetables')).json()
    assert.equal(summary.available, true)
    assert.deepEqual(summary.classes.map((c) => c.code), ['G26A', 'G26D', 'I26B'])
    const pdf = await aksa.call('/timetables/class/G26D.pdf')
    assert.equal(pdf.status, 200)
    assert.equal(pdf.headers.get('content-type'), 'application/pdf')
    assert.equal(pdf.headers.get('cache-control'), 'private, max-age=3600')
    assert.equal((await aksa.call('/timetables/class/G26Z.pdf')).status, 404)
    assert.equal((await aksa.call('/timetables/class/..%2F..%2Fcurrent.json')).status, 404)
    // The week as JSON, for native rendering; unknown codes and traversal stay 404.
    const week = await (await aksa.call('/timetables/class/G26A')).json()
    assert.deepEqual(Object.keys(week), ['class', 'teacher', 'semester', 'entries', 'footnotes'])
    assert.deepEqual([week.class, week.teacher, week.semester], ['G26A', 'Anna Muster', 'SJ 2026-27'])
    assert.deepEqual(week.entries[0], { day: 1, start: '07:45', end: '09:20', subject: 'spf', teacher: 'TstAa', room: 'Telli', footnote: '1' })
    assert.ok(week.footnotes.length > 0 && week.footnotes.every((note) => !('page' in note)))
    assert.equal((await aksa.call('/timetables/class/G26Z')).status, 404)
    assert.equal((await aksa.call('/timetables/class/..%2F..%2Fcurrent')).status, 404)
    const room = await (await aksa.call('/timetables/room/Telli')).json()
    assert.equal(room.room, 'Telli')
    assert.ok(room.entries.length > 1)
    assert.equal((await aksa.call('/timetables/room/..%2Fx')).status, 404)
    assert.equal((await aksa.call('/timetables/room/Unknown')).status, 404)
    const everyRoom = await (await aksa.call('/timetables/rooms')).json()
    assert.equal(everyRoom.rooms.length, summary.rooms.length)
    assert.equal(everyRoom.uploadedAt, summary.uploadedAt)
    assert.deepEqual(everyRoom.rooms.find((r) => r.room === 'Telli').lessons.length, room.entries.length)

    // Another school: the summary says "nothing here" (no error for the page), the files stay 404.
    const otherSummary = await other.call('/timetables')
    assert.equal(otherSummary.status, 200)
    assert.deepEqual(await otherSummary.json(), { available: false })
    for (const path of ['/timetables/class/G26D.pdf', '/timetables/class/G26D', '/timetables/room/Telli', '/timetables/rooms']) assert.equal((await other.call(path)).status, 404, path)

    const browser = await pairedBrowser(env.base, aksa)
    const web = await (await browser.call('GET', `/connections/${browser.id}/timetables`)).json()
    assert.equal(web.available, true)
    const png = await browser.call('GET', `/connections/${browser.id}/timetables/class/G26D.png`)
    assert.equal(png.status, 200)
    assert.equal(png.headers.get('content-type'), 'image/png')
    assert.equal((await browser.call('GET', `/connections/${browser.id}/timetables/class/G26D.pdf`)).status, 404)
    const webWeek = await (await browser.call('GET', `/connections/${browser.id}/timetables/class/G26D`)).json()
    assert.deepEqual([webWeek.class, webWeek.teacher, webWeek.entries.length > 0], ['G26D', 'Peter Probe', true])
    assert.equal((await browser.call('GET', `/connections/${browser.id}/timetables/class/G26Z`)).status, 404)
    assert.equal((await (await browser.call('GET', `/connections/${browser.id}/timetables/room/Wed_A`)).json()).room, 'Wed_A')
    assert.equal((await browser.call('GET', `/connections/${browser.id}/timetables/room/..%2Fx`)).status, 404)
    const webRooms = await (await browser.call('GET', `/connections/${browser.id}/timetables/rooms`)).json()
    assert.deepEqual(webRooms, everyRoom)

    const otherBrowser = await pairedBrowser(env.base, other)
    const otherWeb = await otherBrowser.call('GET', `/connections/${otherBrowser.id}/timetables`)
    assert.equal(otherWeb.status, 200)
    assert.deepEqual(await otherWeb.json(), { available: false })
    assert.equal((await otherBrowser.call('GET', `/connections/${otherBrowser.id}/timetables/class/G26D.png`)).status, 404)
    assert.equal((await otherBrowser.call('GET', `/connections/${otherBrowser.id}/timetables/class/G26D`)).status, 404)
    // No session: no timetables.
    const anonymous = await fetch(`${env.base}/api/v1/kanti-web/connections/${browser.id}/timetables`, { headers: { 'X-Forwarded-Host': WEB } })
    assert.equal(anonymous.status, 401)
  } finally {
    await env.close()
  }
})

test('an upload is logged as JSON with counts and without class codes or names', async () => {
  const lines = []
  const jsonLog = createServiceLog('class-timetables', (line) => lines.push(line), () => new Date('2026-11-15T11:00:00.000Z'))
  const root = await mkdtemp(join(tmpdir(), 'timetables-log-'))
  try {
    const store = createClassTimetables({
      root,
      run: fakeRun(BBOX, []),
      log: () => {},
      jsonLog,
      now: () => new Date('2026-11-15T11:00:00.000Z'),
    })
    const result = await store.ingest(PDF)
    assert.equal(result.classes, 3)
    assert.equal(lines.length, 1)
    const row = JSON.parse(lines[0])
    assert.equal(row.service, 'class-timetables')
    assert.equal(row.level, 'info')
    assert.equal(row.method, 'POST')
    assert.equal(row.route, '/timetables')
    assert.equal(row.status, 200)
    assert.equal(row.classes, 3)
    assert.equal(row.rooms, 14)
    assert.equal(row.warnings, 0)
    assert.equal(typeof row.ms, 'number')
    assert.equal(lines[0].includes('G26'), false)
    assert.equal(lines[0].includes('Peter'), false)
    assert.equal(lines[0].includes('Telli'), false)
    assert.equal(lines[0].includes('?'), false)

    lines.length = 0
    await assert.rejects(store.ingest(Buffer.from('not a pdf')), { status: 400 })
    const denied = JSON.parse(lines[0])
    assert.equal(lines.length, 1)
    assert.equal(denied.level, 'warn')
    assert.equal(denied.status, 400)
    assert.equal(denied.route, '/timetables')
    assert.equal(lines[0].includes('not a pdf'), false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a timetable read is logged without the class code or the room name', async () => {
  const lines = []
  const jsonLog = createServiceLog('class-timetables', (line) => lines.push(line), () => new Date('2026-11-15T11:00:00.000Z'))
  const root = await mkdtemp(join(tmpdir(), 'timetables-read-'))
  try {
    const store = createClassTimetables({ root, log: () => {}, jsonLog, now: () => new Date('2026-11-15T11:00:00.000Z') })
    assert.deepEqual(await store.summary(), { available: false })
    assert.equal(await store.classWeek('G26D'), null)
    assert.equal(await store.room('Telli'), null)
    assert.equal(await store.allRooms(), null)
    assert.equal(lines.length, 4)
    const rows = lines.map((line) => JSON.parse(line))
    assert.deepEqual(rows.map((row) => [row.method, row.route, row.status, row.level]), [
      ['GET', '/timetables', 200, 'info'],
      ['GET', '/timetables/class', 404, 'warn'],
      ['GET', '/timetables/room', 404, 'warn'],
      ['GET', '/timetables/rooms', 404, 'warn'],
    ])
    assert.equal(rows.every((row) => row.service === 'class-timetables' && typeof row.ms === 'number' && row.requestId), true)
    const text = lines.join('\n')
    assert.equal(text.includes('G26'), false)
    assert.equal(text.includes('Telli'), false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('an unreadable timetable file is left in place', async () => {
  const root = await mkdtemp(join(tmpdir(), 'timetable-read-'))
  const runs = []
  const store = createClassTimetables({
    root,
    run: async (tool) => { runs.push(tool); throw new Error('pdf tool') },
    now: () => new Date('2026-11-15T12:00:00.000Z'),
  })
  const version = '20261115T120000Z-abc123'
  const dir = join(store.root, version)
  const classesFile = join(dir, 'classes.json')
  const pointer = join(store.root, 'current.json')
  const classes = { G26A: { teacher: 'Tst', semester: 'SJ', entries: [{ day: 1 }], footnotes: [] } }
  await mkdir(dir, { recursive: true, mode: 0o700 })
  await writeFile(classesFile, JSON.stringify(classes), { mode: 0o600 })
  await writeFile(join(dir, 'index.json'), JSON.stringify({
    uploadedAt: '2026-11-15T12:00:00.000Z', semester: 'SJ',
    classes: [{ code: 'G26A', teacher: 'Tst', page: 1 }], rooms: ['T01'], warnings: [],
  }), { mode: 0o600 })
  await writeFile(pointer, JSON.stringify({ version }), { mode: 0o600 })
  const beforeClasses = await readFile(classesFile)
  const beforePointer = await readFile(pointer)
  try {
    await chmod(pointer, 0o000)
    await assert.rejects(() => store.summary(), (error) => error?.code === 'EACCES')
    await chmod(pointer, 0o600)
    assert.deepEqual(await readFile(pointer), beforePointer)
    await chmod(classesFile, 0o000)
    await assert.rejects(() => store.classWeek('G26A'), (error) => error?.code === 'EACCES')
    assert.deepEqual(runs, [])
    await chmod(classesFile, 0o600)
    assert.deepEqual(await readFile(classesFile), beforeClasses)
  } finally {
    await chmod(pointer, 0o600).catch(() => undefined)
    await chmod(classesFile, 0o600).catch(() => undefined)
    await rm(root, { recursive: true, force: true })
  }
})

test('a timetable pointer that is not the known shape is left in place', async () => {
  const root = await mkdtemp(join(tmpdir(), 'timetable-pointer-'))
  const store = createClassTimetables({ root, now: () => new Date('2026-11-15T12:00:00.000Z') })
  const pointer = join(store.root, 'current.json')
  const stored = '{"published":"20261115T120000Z-abc123"}\n'
  await mkdir(store.root, { recursive: true, mode: 0o700 })
  await writeFile(pointer, stored, { mode: 0o600 })
  try {
    await assert.rejects(() => store.summary(), (error) => error?.code === 'EBADMSG')
    assert.equal(await readFile(pointer, 'utf8'), stored)
    await rm(pointer)
    assert.deepEqual(await store.summary(), { available: false })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a timetable class file that is not the known shape is left in place', async () => {
  const root = await mkdtemp(join(tmpdir(), 'timetable-classes-'))
  const runs = []
  const store = createClassTimetables({
    root,
    run: async (tool) => { runs.push(tool); throw new Error('pdf tool') },
    now: () => new Date('2026-11-15T12:00:00.000Z'),
  })
  const version = '20261115T120000Z-abc123'
  const dir = join(store.root, version)
  const classesFile = join(dir, 'classes.json')
  const stored = '{"weeks":{"G26A":{"teacher":"Tst","semester":"SJ","entries":[],"footnotes":[]}}}\n'
  await mkdir(dir, { recursive: true, mode: 0o700 })
  await writeFile(join(store.root, 'current.json'), JSON.stringify({ version }), { mode: 0o600 })
  await writeFile(join(dir, 'index.json'), JSON.stringify({
    uploadedAt: '2026-11-15T12:00:00.000Z', semester: 'SJ',
    classes: [{ code: 'G26A', teacher: 'Tst', page: 1 }], rooms: [], warnings: [],
  }), { mode: 0o600 })
  await writeFile(classesFile, stored, { mode: 0o600 })
  try {
    await assert.rejects(() => store.classWeek('G26A'), (error) => error?.code === 'EBADMSG')
    assert.equal(await readFile(classesFile, 'utf8'), stored)
    assert.deepEqual(runs, [])
    await rm(classesFile)
    assert.equal(await store.classWeek('G26A'), null)
    assert.deepEqual(runs, ['pdftotext'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a class week that is not a week is left in place', async () => {
  const root = await mkdtemp(join(tmpdir(), 'timetable-week-'))
  const runs = []
  const store = createClassTimetables({
    root,
    run: async (tool) => { runs.push(tool); throw new Error('pdf tool') },
    now: () => new Date('2026-11-15T12:00:00.000Z'),
  })
  const version = '20261115T120000Z-abc123'
  const dir = join(store.root, version)
  const classesFile = join(dir, 'classes.json')
  await mkdir(dir, { recursive: true, mode: 0o700 })
  await writeFile(join(store.root, 'current.json'), JSON.stringify({ version }), { mode: 0o600 })
  await writeFile(join(dir, 'index.json'), JSON.stringify({
    uploadedAt: '2026-11-15T12:00:00.000Z', semester: 'SJ',
    classes: [{ code: 'G26A', teacher: 'Tst', page: 1 }], rooms: [], warnings: [],
  }), { mode: 0o600 })
  const keep = async (week) => {
    const stored = `${JSON.stringify({ G26A: week })}\n`
    await writeFile(classesFile, stored, { mode: 0o600 })
    await assert.rejects(() => store.classWeek('G26A'), (error) => error?.code === 'EBADMSG')
    assert.equal(await readFile(classesFile, 'utf8'), stored)
    assert.deepEqual(runs, [])
  }
  try {
    await keep('kept')
    await keep(['kept'])
    await keep({ teacher: 'Tst', semester: 'SJ', entries: 'kept', footnotes: [] })
    await keep({ teacher: 'Tst', semester: 'SJ', entries: [], footnotes: 'kept' })
    const good = { teacher: 'Tst', semester: 'SJ', entries: [{ day: 1, subject: 'kept' }], footnotes: [] }
    await writeFile(classesFile, `${JSON.stringify({ G26A: good })}\n`, { mode: 0o600 })
    const opened = await store.classWeek('G26A')
    assert.equal(opened.class, 'G26A')
    assert.equal(opened.teacher, 'Tst')
    assert.equal(opened.entries[0].subject, 'kept')
    assert.deepEqual(runs, [])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a timetable room file that is not the known shape is left in place', async () => {
  const root = await mkdtemp(join(tmpdir(), 'timetable-rooms-'))
  const store = createClassTimetables({ root, now: () => new Date('2026-11-15T12:00:00.000Z') })
  const version = '20261115T120000Z-abc123'
  const dir = join(store.root, version)
  const roomsFile = join(dir, 'rooms.json')
  const stored = '{"rooms":{"T01":[{"subject":"kept"}]}}\n'
  await mkdir(dir, { recursive: true, mode: 0o700 })
  await writeFile(join(store.root, 'current.json'), JSON.stringify({ version }), { mode: 0o600 })
  await writeFile(roomsFile, stored, { mode: 0o600 })
  try {
    await assert.rejects(() => store.room('T01'), (error) => error?.code === 'EBADMSG')
    assert.equal(await readFile(roomsFile, 'utf8'), stored)
    await writeFile(roomsFile, '{"T01":[{"subject":"mat"}]}\n', { mode: 0o600 })
    assert.deepEqual(await store.room('T01'), { room: 'T01', entries: [{ subject: 'mat' }] })
    await rm(roomsFile)
    assert.equal(await store.room('T01'), null)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a timetable index that is not the known shape is left in place', async () => {
  const root = await mkdtemp(join(tmpdir(), 'timetable-index-'))
  const store = createClassTimetables({ root, now: () => new Date('2026-11-15T12:00:00.000Z') })
  const version = '20261115T120000Z-abc123'
  const dir = join(store.root, version)
  const indexFile = join(dir, 'index.json')
  const stored = '{"catalog":{"classes":[{"code":"G26A","teacher":"Tst"}]}}\n'
  await mkdir(dir, { recursive: true, mode: 0o700 })
  await writeFile(join(store.root, 'current.json'), JSON.stringify({ version }), { mode: 0o600 })
  await writeFile(indexFile, stored, { mode: 0o600 })
  try {
    await assert.rejects(() => store.summary(), (error) => error?.code === 'EBADMSG')
    assert.equal(await readFile(indexFile, 'utf8'), stored)
    await writeFile(indexFile, JSON.stringify({
      uploadedAt: '2026-11-15T12:00:00.000Z',
      semester: 'SJ',
      classes: [{ code: 'G26A', teacher: 'Tst', page: 1 }],
      rooms: ['T01'],
      warnings: [],
    }))
    const summary = await store.summary()
    assert.equal(summary.available, true)
    assert.equal(summary.classes.length, 1)
    assert.deepEqual(summary.rooms, ['T01'])
    await rm(indexFile)
    const again = createClassTimetables({ root, now: () => new Date('2026-11-15T12:00:00.000Z') })
    assert.deepEqual(await again.summary(), { available: false })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a catalog entry that is not a class or room is left in place', async () => {
  const root = await mkdtemp(join(tmpdir(), 'timetable-catalog-'))
  const store = createClassTimetables({ root, now: () => new Date('2026-11-15T12:00:00.000Z') })
  const version = '20261115T120000Z-abc123'
  const dir = join(store.root, version)
  const indexFile = join(dir, 'index.json')
  await mkdir(dir, { recursive: true, mode: 0o700 })
  await writeFile(join(store.root, 'current.json'), JSON.stringify({ version }), { mode: 0o600 })
  const keep = async (classes, rooms) => {
    const stored = `${JSON.stringify({
      uploadedAt: '2026-11-15T12:00:00.000Z', semester: 'SJ', classes, rooms, warnings: [],
    })}\n`
    await writeFile(indexFile, stored, { mode: 0o600 })
    await assert.rejects(() => store.summary(), (error) => error?.code === 'EBADMSG')
    assert.equal(await readFile(indexFile, 'utf8'), stored)
  }
  try {
    await keep(['kept'], ['T01'])
    await keep([{ code: 'kept', teacher: 'Tst' }], ['T01'])
    await keep([{ code: 'G26A', teacher: 1 }], ['T01'])
    await keep([{ code: 'G26A' }], ['T01'])
    await keep([{ code: 'G26A', teacher: 'Tst' }], [1])
    await keep([{ code: 'G26A', teacher: 'Tst' }], ['bad/room'])
    await writeFile(indexFile, `${JSON.stringify({
      uploadedAt: '2026-11-15T12:00:00.000Z', semester: 'SJ',
      classes: [{ code: 'G26A', teacher: 'Tst', page: 1 }], rooms: ['T01'], warnings: [],
    })}\n`, { mode: 0o600 })
    const summary = await store.summary()
    assert.equal(summary.available, true)
    assert.equal(summary.classes[0].code, 'G26A')
    assert.equal(summary.classes[0].teacher, 'Tst')
    assert.deepEqual(summary.rooms, ['T01'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('an unreadable timetable page is left in place', async () => {
  const root = await mkdtemp(join(tmpdir(), 'timetable-page-'))
  const store = createClassTimetables({ root, now: () => new Date('2026-11-15T12:00:00.000Z') })
  const version = '20261115T120000Z-abc123'
  const dir = join(store.root, version)
  const pdfFile = join(dir, 'G26A.pdf')
  const pdf = Buffer.from('%PDF-1.4 keep')
  await mkdir(dir, { recursive: true, mode: 0o700 })
  await writeFile(join(dir, 'index.json'), JSON.stringify({
    uploadedAt: '2026-11-15T12:00:00.000Z', semester: 'SJ',
    classes: [{ code: 'G26A', teacher: 'Tst', page: 1 }], rooms: [], warnings: [],
  }), { mode: 0o600 })
  await writeFile(join(store.root, 'current.json'), JSON.stringify({ version }), { mode: 0o600 })
  await writeFile(pdfFile, pdf, { mode: 0o600 })
  try {
    assert.deepEqual(await store.classPdf('G26A'), pdf)
    await chmod(pdfFile, 0o000)
    await assert.rejects(() => store.classPdf('G26A'), (error) => error?.code === 'EACCES')
    await chmod(pdfFile, 0o600)
    assert.deepEqual(await readFile(pdfFile), pdf)
    await rm(pdfFile)
    assert.equal(await store.classPdf('G26A'), null)
  } finally {
    await chmod(pdfFile, 0o600).catch(() => undefined)
    await rm(root, { recursive: true, force: true })
  }
})
