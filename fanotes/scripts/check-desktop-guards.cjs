'use strict'

const assert = require('node:assert/strict')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { safeEntryName } = require('../electron/entry-names.cjs')
const {
  companionNameTaken,
  companionPaths,
  famdSiblingPaths,
  firstFreeName,
  lowerName,
} = require('../electron/note-companions.cjs')
const { publishNewFile } = require('../electron/exclusive-publish.cjs')
const { MAX_RECORD_BYTES, createAddonStore } = require('../electron/addons.cjs')
const { MAX_CAPTURE_BYTES, encodeWindowCapture } = require('../electron/window-capture.cjs')
const { coerceWorksheetBytes } = require('../electron/worksheet-bytes.cjs')

assert.equal(safeEntryName('  Mathe  ', 'Notiz'), 'Mathe')
assert.equal(safeEntryName('', 'Unbenannte Notiz'), 'Unbenannte Notiz')
assert.equal(safeEntryName('Kapitel.', 'Notiz'), 'Kapitel')
assert.throws(() => safeEntryName('CON.md', 'Notiz'), /nicht erlaubt/u)
assert.throws(() => safeEntryName('nul.txt', 'Notiz'), /nicht erlaubt/u)
assert.throws(() => safeEntryName('COM1', 'Notiz'), /nicht erlaubt/u)
assert.throws(() => safeEntryName('aux.tar.md', 'Notiz'), /nicht erlaubt/u)
assert.throws(() => safeEntryName('Notiz:1', 'Notiz'), /nicht erlaubt/u)
assert.throws(() => safeEntryName('a<b', 'Notiz'), /nicht erlaubt/u)
assert.throws(() => safeEntryName('.fanotes', 'Notiz'), /nicht erlaubt/u)
assert.throws(() => safeEntryName('../Geheim', 'Notiz'), /nicht erlaubt/u)
assert.equal(safeEntryName('comic.md', 'Notiz'), 'comic.md')
assert.equal(safeEntryName('COM10.md', 'Notiz'), 'COM10.md')
assert.deepEqual([...coerceWorksheetBytes(Buffer.from([1, 2, 3]), 8)], [1, 2, 3])
assert.deepEqual([...coerceWorksheetBytes(new Uint8Array([4, 5]), 8)], [4, 5])
assert.throws(() => coerceWorksheetBytes({ length: 100_000_000 }, 32), /zu groß/u)
assert.throws(() => coerceWorksheetBytes(new Uint8Array(40), 32), /zu groß/u)
assert.throws(() => coerceWorksheetBytes(9, 32), /zu groß/u)

async function assertExclusivePublish() {
  const directory = await fsp.mkdtemp(path.join(os.tmpdir(), 'fanotes-exclusive-'))
  try {
    const target = path.join(directory, 'Buch.pdf')
    const first = path.join(directory, 'first.tmp')
    const second = path.join(directory, 'second.tmp')
    await fsp.writeFile(first, 'original')
    await fsp.writeFile(second, 'replacement')
    await publishNewFile(first, target)
    assert.equal(await fsp.readFile(target, 'utf8'), 'original')
    await assert.rejects(publishNewFile(second, target), { code: 'EEXIST' })
    assert.equal(await fsp.readFile(target, 'utf8'), 'original')
    assert.equal(await fsp.readFile(second, 'utf8'), 'replacement')
    const link = path.join(directory, 'link.pdf')
    await fsp.symlink(target, link)
    const third = path.join(directory, 'third.tmp')
    await fsp.writeFile(third, 'via-link')
    await assert.rejects(publishNewFile(third, link), { code: 'EEXIST' })
    assert.equal(await fsp.readFile(target, 'utf8'), 'original')
    const unsupported = async () => {
      const error = new Error('hard links are unavailable')
      error.code = 'ENOTSUP'
      throw error
    }
    await assert.rejects(publishNewFile(second, target, unsupported), { code: 'EEXIST' })
    assert.equal(await fsp.readFile(target, 'utf8'), 'original')
    const created = path.join(directory, 'Neu.pdf')
    await publishNewFile(second, created, unsupported)
    assert.equal(await fsp.readFile(created, 'utf8'), 'replacement')
    // Without hard links the finished temporary file itself appears at the final name (never a partial write there),
    // and ENOSYS, EACCES and EMLINK count as "no hard links" like in the converter.
    for (const code of ['ENOSYS', 'EACCES', 'EMLINK']) {
      const failing = async () => { throw Object.assign(new Error(code), { code }) }
      const temporary = path.join(directory, `${code}.tmp`)
      const published = path.join(directory, `${code}.fanote`)
      await fsp.writeFile(temporary, `bytes-${code}`)
      const inode = (await fsp.stat(temporary)).ino
      await publishNewFile(temporary, published, failing)
      assert.equal(await fsp.readFile(published, 'utf8'), `bytes-${code}`)
      assert.equal((await fsp.stat(published)).ino, inode, `${code}: published by rename, not by a direct write`)
      assert.equal(await fsp.stat(temporary).then(() => true, () => false), false)
    }
  } finally {
    await fsp.rm(directory, { recursive: true, force: true })
  }
}

function fakeCapture(width, height) {
  return {
    getSize: () => ({ width, height }),
    resize(options) { return fakeCapture(options.width, options.height) },
    toJPEG(quality) { return Buffer.alloc(Math.max(1, Math.ceil(width * height * (quality / 400)))) },
  }
}

async function assertAddonRecordCap() {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'fanotes-addon-cap-'))
  try {
    const store = createAddonStore(root)
    await store.save({ id: 'alpha', title: 'Alpha' })
    await assert.rejects(store.save({ id: 'huge', title: 'x'.repeat(MAX_RECORD_BYTES + 1) }), /zu groß/u)
    const listed = await store.list()
    assert.deepEqual(listed.map((item) => item.id), ['alpha'])
  } finally {
    await fsp.rm(root, { recursive: true, force: true })
  }
}

function assertCompanionNames() {
  const occupied = (names) => new Set(names.map((name) => lowerName(name)))
  assert.deepEqual(companionPaths('Kurs/Essay.markdown'), ['Kurs/Essay.famd'])
  assert.deepEqual(companionPaths('Kurs/Essay.famd'), ['Kurs/Essay.md', 'Kurs/Essay.markdown'])
  assert.deepEqual(famdSiblingPaths('Kurs/Essay.famd'), ['Kurs/Essay.md', 'Kurs/Essay.markdown', 'Kurs/Essay.pdf'])
  const taken = occupied(['B.famd'])
  const own = occupied(['A.famd'])
  assert.equal(firstFreeName('B.md', taken, (candidate) => companionNameTaken('A.md', candidate, taken, own)), 'B 2.md')
  assert.equal(companionNameTaken('A.md', 'A.markdown', taken, own), false)
  const markdownTaken = occupied(['B.markdown'])
  assert.equal(companionNameTaken('A.famd', 'B.famd', markdownTaken, occupied(['A.markdown'])), true)
  assert.equal(companionNameTaken('Heft.md', 'Heft.md', occupied(['Heft.famd']), null), true)
}

function assertWindowCaptureBound() {
  const encoded = encodeWindowCapture(fakeCapture(4000, 3000))
  assert.match(encoded, /^data:image\/jpeg;base64,/u)
  const bytes = Buffer.from(encoded.slice(encoded.indexOf(',') + 1), 'base64')
  assert.ok(bytes.length <= MAX_CAPTURE_BYTES)
  assert.throws(() => encodeWindowCapture({ getSize: () => ({ width: 0, height: 10 }), toJPEG: () => Buffer.from([1]) }), /leer/u)
}

void Promise.all([assertExclusivePublish(), assertAddonRecordCap()]).then(() => {
  assertCompanionNames()
  assertWindowCaptureBound()
  console.log('Desktop-Schutz geprüft: reservierte Dateinamen, exklusives Anlegen, Add-on-Größe, Notizbegleiter und Fensterbild.')
}).catch((error) => {
  console.error(error)
  process.exit(1)
})
