'use strict'

const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const { emptyFamdPayload, serializeFamd } = require('./famd.cjs')
const history = require('./note-history.cjs')
const { createKeepBeforeSync, dropsBlock } = require('./keep-before-sync.cjs')
const { createSyncHost } = require('./sync.cjs')

const AT = '2026-01-01T00:00:00.000Z'
const stroke = (y) => ({ points: [{ x: 0.1, y }, { x: 0.2, y }] })
const withInk = (text, strokes, encoding = 'v1') => serializeFamd(text, { ...emptyFamdPayload(AT), ink: { schemaVersion: 1, strokes } }, encoding)
/** What the web app left of it: the text with page statistics. */
const withoutInk = (text) => serializeFamd(text, { ...emptyFamdPayload(AT), pageStats: { dwellMs: 5000 } }, 'v1')

/** The real sync host and the real history on a folder; `broken` makes the history fail. */
const deviceOf = (t) => {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'keep-before-sync-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const device = { root, broken: false, unreadable: false }
  const at = (name) => path.join(root, name)
  device.read = (name) => fs.readFileSync(at(name), 'utf8')
  const keep = createKeepBeforeSync({
    read: async (name) => { if (device.unreadable) throw Object.assign(new Error('EIO'), { code: 'EIO' }); return device.read(name) },
    snapshot: async (name, { force, strict }) => {
      try {
        if (device.broken) throw new Error('ENOSPC')
        await history.recordNoteHistorySnapshot(root, name, device.read(name), { force })
      } catch (error) { if (strict) throw error }
    },
  })
  const host = createSyncHost({
    vaultRoot: async () => root, userDataDirectory: path.join(root, 'state'), safeStorage: { isEncryptionAvailable: () => false },
    beforeReplace: (_root, name, next) => keep(name, next),
  })
  // As the engine writes: over the bytes it read.
  device.arrives = (name, text) => host.write(name, Buffer.from(text), 0, undefined, { sha256: crypto.createHash('sha256').update(fs.readFileSync(at(name))).digest('hex') })
  device.versions = async (name) => Promise.all((await history.listNoteHistory(root, name)).map(async ({ id }) => (await history.readNoteHistory(root, name, id)).content))
  device.put = (name, text) => fs.writeFileSync(at(name), text)
  return device
}

test('one short stroke inside a .md is kept before a text without it replaces the note, however recent the last version is', async (t) => {
  for (const encoding of ['v1', 'v2']) for (const arriving of [withoutInk('Text'), withoutInk('Text, getippt'), 'Text\n']) {
    const device = deviceOf(t)
    const [first, second] = [withInk('Text', [stroke(0.1)], encoding), withInk('Text', [stroke(0.7)], encoding)]
    assert.equal(history.losesMuch(first, arriving), false, 'too little for the usual rule')
    device.put('N.md', withInk('Text', [stroke(0.4)], encoding))
    await device.arrives('N.md', withInk('Text', [stroke(0.1)], encoding))
    assert.equal(device.read('N.md'), first)
    await device.arrives('N.md', arriving)
    assert.equal(device.read('N.md'), arriving)
    assert.ok((await device.versions('N.md')).includes(first), 'kept although a version was made a moment ago')
    // The page comes back and goes again at once.
    device.put('N.md', second)
    await device.arrives('N.md', arriving)
    const versions = await device.versions('N.md')
    assert.ok(versions.includes(first) && versions.includes(second), 'both replaced pages are there')
  }
})

test('a page that cannot be kept is not replaced; the sync tries again', async (t) => {
  const device = deviceOf(t)
  const page = withInk('Text', [stroke(0.1)])
  device.put('N.md', page)
  for (const fault of ['broken', 'unreadable']) {
    device[fault] = true
    await assert.rejects(device.arrives('N.md', withoutInk('Text')), /SYNC_STALE/u, fault)
    assert.equal(device.read('N.md'), page, `${fault}: still the page`)
    device[fault] = false
  }
  await device.arrives('N.md', withoutInk('Text'))
  assert.ok((await device.versions('N.md')).includes(page))
})

test('without handwriting that goes, a history that fails holds nothing up', async (t) => {
  const device = deviceOf(t)
  device.broken = true
  device.put('N.md', 'Text\n')
  await device.arrives('N.md', 'Neu\n')
  assert.equal(device.read('N.md'), 'Neu\n')
  device.put('I.md', withInk('Text', [stroke(0.1)]))
  await device.arrives('I.md', withInk('Text, getippt', [stroke(0.1)]))
  assert.match(device.read('I.md'), /getippt/u)
  // The page of a `.famd` has rules of its own.
  device.put('N.famd', withInk('', [stroke(0.1)]))
  await device.arrives('N.famd', withoutInk(''))
  assert.equal(device.read('N.famd'), withoutInk(''))
})

test('dropsBlock tells a page from words about one', () => {
  assert.equal(dropsBlock('fanotes-famd:v1 im Text', 'Text'), false)
  assert.equal(dropsBlock(withoutInk('a'), 'a'), false)
  assert.equal(dropsBlock(withInk('a', []), 'a'), false, 'an empty page')
  assert.equal(dropsBlock(withInk('a', [stroke(0.1)]), withInk('b', [stroke(0.1)])), false, 'the same page under another text')
  assert.equal(dropsBlock(withInk('a', [stroke(0.1)]), withInk('b', [stroke(0.2)])), true)
})

test('the app asks this rule before a sync write', () => {
  const main = fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8')
  const hook = main.slice(main.indexOf('beforeReplace: async (root, relativePath, next = null) =>'))
  assert.match(hook.slice(0, hook.indexOf('\n    },')), /await keepBeforeSync\(relativePath, next\)/u)
  assert.match(main, /createKeepBeforeSync\(\{ read: \(relativePath\) => readOptionalNoteFile\(relativePath\), snapshot: snapshotNoteHistory, dropsBlockOffThread \}\)/u)
})
