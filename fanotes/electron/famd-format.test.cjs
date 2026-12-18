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
    'a\n<!-- fanotes-famd:v2 chars=5 crc=00000000 -->\nTail',
    'a\n<!-- fanotes-famd:v1 chars=5 -->\nTail',
    'a\n<!-- fanotes-famd:v1 chars=2 -->\n{}\nTail',
  ]) {
    assert.equal(famd.stripFamdPayload(text), text, text)
    assert.equal(famd.parseFamd(text).markdown, text, text)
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
