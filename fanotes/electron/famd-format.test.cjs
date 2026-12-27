'use strict'
// Format guards for `.famd`: header lookup must not be fooled by text inside the payload, and the startup
// conversion must flush a file before it replaces the original.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const famd = require('./famd.cjs')

const STAMP = '2026-01-01T00:00:00.000Z'
const TOKENS = [
  'fanotes-famd:v1',
  'fanotes-famd:v2',
  '<!-- fanotes-famd:v2 chars=5 crc=00000000 -->',
  '<!-- fanotes-famd:v1 chars=5 -->',
]
const textField = (text) => [{ id: 'tf-a', page: 1, x: 0.5, y: 0.5, width: 0.3, fontSize: 16, text }]

for (const encoding of ['v1', 'v2']) {
  for (const token of TOKENS) {
    test(`${encoding}: a text box that mentions "${token.slice(0, 24)}" keeps the note readable`, () => {
      const text = famd.serializeFamd('hello', {
        updatedAt: STAMP, ink: null, worksheets: [], textFields: textField(`about ${token}`),
      }, encoding)
      const parsed = famd.parseFamd(text)
      assert.ok(parsed.payload, 'payload must parse')
      assert.equal(parsed.markdown, 'hello')
      assert.equal(parsed.payload.textFields[0].text, `about ${token}`)
      assert.equal(famd.stripFamdPayload(text), 'hello')
      assert.equal(famd.famdEncodingForSave(text), encoding)
      // A text save keeps the payload and the encoding.
      const saved = famd.rewriteFamdText(text, 'hello again', STAMP)
      assert.equal(famd.parseFamd(saved).payload.textFields[0].text, `about ${token}`)
      assert.equal(famd.famdEncodingForSave(saved), encoding)
    })
  }
}

test('v2 keeps the places of ink beyond the page, and packs all other strokes', () => {
  const stroke = (points) => ({ color: '#000000', baseWidth: 4, points: points.map(([x, y], k) => ({ x, y, t: k * 8, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen' })) })
  const strokes = [stroke([[0.1, 0.2], [1, 0]]), stroke([[0.9, 0.5], [1.245, 0.5123]]), stroke([[0.5, 0.98], [0.5, 1.0617]]), stroke([[-0.031, 0.4], [0.1, -0.2]])]
  const text = famd.serializeFamd('hello', { updatedAt: STAMP, ink: { sourceWidth: 900, sourceHeight: 1273, strokes }, worksheets: [] }, 'v2')
  assert.equal(famd.famdEncodingForSave(text), 'v2')
  assert.equal(text.split('"famdPts"').length - 1, 1)
  const read = famd.parseFamd(text).payload.ink.strokes
  assert.deepEqual(read.slice(1), strokes.slice(1))
  assert.ok(Math.abs(read[0].points[0].x - 0.1) < 1 / 65535)
})

test('a truncated v2 header is still corrupt, not a v1 note', () => {
  const good = famd.serializeFamd('hello', { updatedAt: STAMP, ink: null, worksheets: [] }, 'v2')
  const cut = good.slice(0, good.indexOf('crc='))
  assert.throws(() => famd.parseFamd(cut), /famd v2/u)
})

test('convertFamdDirectory flushes the new file before it replaces the note', () => {
  const root = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'famd-convert-'))
  try {
    const file = path.join(root, 'a.famd')
    fs.writeFileSync(file, famd.serializeFamd('body', { updatedAt: STAMP, ink: null, worksheets: [] }, 'v1'))
    const events = []
    const realFsync = fs.fsyncSync
    const realRename = fs.renameSync
    fs.fsyncSync = (...args) => { events.push('fsync'); return realFsync.apply(fs, args) }
    fs.renameSync = (...args) => { events.push('rename'); return realRename.apply(fs, args) }
    try {
      assert.equal(famd.convertFamdDirectory(root).converted, 1)
    } finally {
      fs.fsyncSync = realFsync
      fs.renameSync = realRename
    }
    assert.deepEqual(events, ['fsync', 'rename'])
    assert.match(fs.readFileSync(file, 'utf8'), /famd:v2/u)
    assert.deepEqual(fs.readdirSync(root), ['a.famd'])
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('convertFamdDirectory leaves a note alone that was saved or synced while it was converted', () => {
  const root = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'famd-convert-'))
  const realFsync = fs.fsyncSync
  try {
    const file = path.join(root, 'a.famd')
    const note = (text) => famd.serializeFamd(text, { updatedAt: STAMP, ink: null, worksheets: [] }, 'v1')
    fs.writeFileSync(file, note('old text'))
    // Another program writes the note between the read and the rename.
    fs.fsyncSync = (...args) => { fs.writeFileSync(file, note('newer text')); return realFsync.apply(fs, args) }
    const counts = famd.convertFamdDirectory(root)
    assert.equal(fs.readFileSync(file, 'utf8'), note('newer text'))
    assert.deepEqual([counts.converted, counts.failed], [0, 1])
    assert.deepEqual(fs.readdirSync(root), ['a.famd'])
  } finally {
    fs.fsyncSync = realFsync
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('note link paths cannot start with a slash hidden behind whitespace', () => {
  const [link] = famd.parseNoteLinks([{ id: 'l1', sourcePath: ' / /etc/x.md', targetPath: '\t/a/b.md' }])
  assert.equal(link.sourcePath, 'etc/x.md')
  assert.equal(link.targetPath, 'a/b.md')
})

// Shared with the Android suite (FamdMarkerInTextTest reads the same files): user text that names the marker or
// types a header-looking line is never cut, and a real trailing payload still is.
const SHARED = path.join(__dirname, '..', '..', 'android', 'core', 'src', 'test', 'resources', 'famd', 'shared')
const SHARED_BODY = '# Format\n\nThe file starts with fanotes-famd:v2 in prose.\n<!-- fanotes-famd:v1 chars=5 -->\nTail after the typed line.'

for (const name of ['plain', 'v1', 'v2']) {
  test(`shared fixture marker-in-text-${name}: nothing typed is lost`, () => {
    const source = fs.readFileSync(path.join(SHARED, `marker-in-text-${name}.famd`), 'utf8')
    assert.equal(famd.stripFamdPayload(source), SHARED_BODY)
    const parsed = famd.parseFamd(source)
    assert.equal(parsed.markdown, SHARED_BODY)
    if (name === 'plain') {
      assert.equal(parsed.payload, null)
    } else {
      assert.equal(parsed.payload.textFields[0].text, 'box says fanotes-famd:v1')
      const saved = famd.rewriteFamdText(source, `${SHARED_BODY}\nmore`, STAMP)
      assert.equal(famd.stripFamdPayload(saved), `${SHARED_BODY}\nmore`)
      assert.equal(famd.parseFamd(saved).payload.textFields[0].text, 'box says fanotes-famd:v1')
    }
  })
}

test('typed marker text in a plain note survives every shape of the marker', () => {
  for (const text of [
    'a\nuses fanotes-famd:v2 as marker.\nTail',
    'a\n<!-- see fanotes-famd:v2 -->\nTail',
    'a\n<!-- fanotes-famd:v1 chars=5 -->\nTail',
    'a\n<!-- fanotes-famd:v1 chars=2 -->\n{}\nTail',
  ]) {
    assert.equal(famd.stripFamdPayload(text), text, text)
    assert.equal(famd.parseFamd(text).markdown, text, text)
  }
})

test('page statistics alone add no paper to a note; its first edit does', () => {
  const body = '# Heft\n\nText'
  const ink = { strokes: [{ id: 's', points: [{ x: 1, y: 2, p: 0.5 }], color: '#000', width: 2, tool: 'pen' }], paperStyle: 'grid' }
  const visit = (markdown) => famd.serializeFamd(markdown, { updatedAt: STAMP, ink: null, pageStats: { version: 2, createdAt: STAMP, modifiedAt: STAMP, openCount: 3, dwellMs: 9000 } }, 'v1')
  for (const encoding of ['v1', 'v2']) {
    for (const stored of [ink, { ...ink, paperStyle: undefined }, null]) {
      const source = famd.serializeFamd(body, { updatedAt: STAMP, ink: stored }, encoding)
      const visited = famd.composeFamdCompanion(source, visit(body), undefined, null)
      assert.equal(famd.parseFamd(visited).payload.pageStats?.openCount, 3)
      assert.equal(famd.famdLogicalText(visited), famd.famdLogicalText(source), `${encoding}: the same note`)
      assert.ok(famd.parseFamd(famd.composeFamdCompanion(source, visit(`${body} mehr`), undefined, 'dots')).payload.paperStyle)
    }
    const own = famd.serializeFamd(body, { updatedAt: STAMP, ink: null, paperStyle: 'grid' }, encoding)
    assert.equal(famd.parseFamd(famd.composeFamdCompanion(own, visit(body), undefined, null)).payload.paperStyle, 'grid')
  }
})

test('a payload cut short is still removed from the note text', () => {
  const good = famd.serializeFamd('hello', { updatedAt: STAMP, ink: null, worksheets: [] }, 'v1')
  assert.equal(famd.stripFamdPayload(good.slice(0, good.length - 20)), 'hello')
  const v2 = famd.serializeFamd('hello', { updatedAt: STAMP, ink: null, worksheets: [] }, 'v2')
  assert.equal(famd.stripFamdPayload(v2.slice(0, v2.length - 20)), 'hello')
  assert.equal(famd.stripFamdPayload(v2.slice(0, v2.indexOf('crc='))), 'hello')
})

test('a real payload with text appended by an outside tool still reads and strips', () => {
  for (const encoding of ['v1', 'v2']) {
    const good = famd.serializeFamd('hello', { updatedAt: STAMP, ink: null, worksheets: ['w1'] }, encoding)
    const appended = `${good}\nappended by a tool\n`
    assert.equal(famd.stripFamdPayload(appended), 'hello')
    assert.deepEqual(famd.parseFamd(appended).payload.worksheets, ['w1'])
  }
})

// Shared outcomes (android FamdSharedOutcomesTest reads the same file): a damaged header is not text, so the payload
// is never shown in (and autosaved into) the note body; a BOM at either end of a real payload changes nothing.
const OUTCOMES = JSON.parse(fs.readFileSync(path.join(SHARED, 'outcomes.json'), 'utf8')).files

for (const [name, expected] of Object.entries(OUTCOMES)) {
  test(`shared outcome ${name}: ${expected.outcome}`, () => {
    const source = fs.readFileSync(path.join(SHARED, name), 'utf8')
    assert.equal(famd.stripFamdPayload(source), expected.markdown)
    let payload = null
    let error = null
    try {
      const parsed = famd.parseFamd(source)
      assert.equal(parsed.markdown, expected.markdown)
      payload = parsed.payload
    } catch (caught) {
      error = caught
    }
    if (expected.outcome === 'payload') {
      assert.equal(error, null)
      assert.ok(payload, 'the payload reads')
      if (expected.worksheets) assert.deepEqual(payload.worksheets, expected.worksheets)
      // A save writes one payload and keeps the text: nothing is duplicated into the body.
      const saved = famd.rewriteFamdText(source, `${expected.markdown}\nmore`, STAMP)
      assert.equal(famd.stripFamdPayload(saved), `${expected.markdown}\nmore`)
      assert.equal((saved.match(/<!--\s*fanotes-famd:/gu) || []).length, 1)
      assert.ok(famd.parseFamd(saved).payload)
      return
    }
    if (expected.outcome === 'text') {
      // Prose that names the token above a JSON line: the note is text, no payload, nothing thrown.
      assert.equal(error, null)
      assert.equal(payload, null)
      return
    }
    // damaged: the old v2 reader threw, the v1 reader gave no payload; neither returns the payload as text.
    if (name.includes('-v2-')) assert.ok(error instanceof famd.FamdCorruptError, 'a damaged v2 header is corrupt')
    else assert.equal(payload, null)
    assert.ok(!famd.stripFamdPayload(source).includes('"schema"'))
  })
}

test('a header-looking line stays text unless it carries a damage sign', () => {
  for (const text of [
    'a\n<!-- fanotes-famd:v1 chars=5 -->\nTail',
    'a\n<!-- fanotes-famd:v1 chars=5 -->\n{abc}\nTail',
    'a\n<!-- fanotes-famd:v1 chars=x -->\nTail',
    '<!-- fanotes-famd:v1 chars=5 -->\n{"schema" is how it starts}\nTail',
  ]) assert.equal(famd.stripFamdPayload(text), text, text)
  // Damage signs: the schema line next, `crc=`/`chars=` on a v2 line, or the header ending the file.
  assert.equal(famd.stripFamdPayload('a\n<!-- fanotes-famd:v2 chars=5 crc=00000000 -->\nTail'), 'a')
  assert.equal(famd.stripFamdPayload('a\n<!-- fanotes-famd:v1 chars=5 -->\n'), 'a')
  assert.equal(famd.stripFamdPayload('a\n<!-- fanotes-famd:v1 chars=x -->\n{"schema":"fanotes-famd-v1"}'), 'a')
})

test('parse and strip choose the same v1 header', () => {
  // An earlier real-looking payload, then a typed header with prose: the typed one is text, the earlier is the payload.
  const good = famd.serializeFamd('hello', { updatedAt: STAMP, ink: null, worksheets: ['w1'] }, 'v1')
  const source = `${good}\n<!-- fanotes-famd:v1 chars=5 -->\n{abc}\ntyped after`
  assert.equal(famd.stripFamdPayload(source), 'hello')
  assert.deepEqual(famd.parseFamd(source).payload.worksheets, ['w1'])
})

test('a byte order mark in front of an empty-body payload does not hide its header', () => {
  for (const encoding of ['v1', 'v2']) {
    const good = famd.serializeFamd('', { updatedAt: STAMP, ink: null, worksheets: ['w1'] }, encoding)
    const source = `\uFEFF${good}`
    assert.equal(famd.stripFamdPayload(source), '', encoding)
    assert.deepEqual(famd.parseFamd(source).payload.worksheets, ['w1'], encoding)
  }
})

test('header scanning is linear in the number of typed header lines', () => {
  const build = (size) => {
    const line = '<!-- fanotes-famd:v1 chars=5 -->\n{abc}\ntext text text\n'
    return line.repeat(Math.ceil(size / line.length))
  }
  const time = (source) => {
    // The work itself: processor time of this process, the best of three. Waiting for a busy computer does not count.
    let best = Infinity
    for (let run = 0; run < 3; run += 1) {
      const started = process.cpuUsage()
      assert.equal(famd.stripFamdPayload(source), source.trimEnd())
      famd.parseFamd(source)
      const { user, system } = process.cpuUsage(started)
      best = Math.min(best, (user + system) / 1000)
    }
    return best
  }
  time(build(100000))
  const half = time(build(1000000))
  const full = time(build(2000000))
  assert.ok(full < 4 * Math.max(half, 20) + 200, `2 MB took ${full} ms against ${half} ms for 1 MB`)
  assert.ok(full < 5000, `2 MB took ${full} ms`)
})

test('the ink of a grown page takes links and boxes along that still stand where they were, and only those', () => {
  const link = (id, x, y) => ({ id, sourcePath: 'a.famd', targetPath: 'b.md', page: 1, x, y, style: 'text', label: 'L', aspect: 1.414444 })
  const field = (id, x, y) => ({ id, page: 1, x, y, width: 0.4, fontSize: 18, text: 'T', aspect: 1.414444 })
  const source = famd.serializeFamd('# a\n', { ...famd.emptyFamdPayload('2026-01-01T00:00:00Z'), noteLinks: [link('a', 0.7, 0.4), link('moved', 0.2, 0.9)], textFields: [field('t', 0.5, 0.3)] })
  const marks = {
    links: [{ id: 'a', from: [{ x: 0.7, y: 0.4 }], to: { x: 0.52, y: 0.32, aspect: 1.3 } }, { id: 'moved', from: [{ x: 0.2, y: 0.5 }], to: { x: 0.15, y: 0.4, aspect: 1.3 } }],
    fields: [{ id: 't', from: [{ x: 0.5, y: 0.3 }], to: { x: 0.37, y: 0.24, width: 0.3, aspect: 1.3 } }],
  }
  const next = famd.placeGrownMarks(source, marks)
  const { payload } = famd.parseFamd(next)
  assert.deepEqual(payload.noteLinks.map(({ x, y }) => [x, y]), [[0.52, 0.32], [0.2, 0.9]])
  assert.deepEqual(payload.textFields.map(({ x, y, width, text }) => [x, y, width, text]), [[0.37, 0.24, 0.3, 'T']])
  assert.equal(famd.placeGrownMarks(next, marks), next, 'nothing to do: the very same text')
  assert.equal(famd.placeGrownMarks(source, { links: 'x', fields: [{ id: 't' }] }), source, 'marks nobody can read change nothing')
})
