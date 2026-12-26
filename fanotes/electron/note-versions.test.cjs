'use strict'

// Kept versions of `.fanote` notes: every one can be found, read and opened as a note again, also after renames, also
// those already on disk, and none is lost while they are written.
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')

const { FanoteVault, HISTORY_KEEP } = require('./fanote-mount.cjs')
const { createNoteVersions } = require('./note-versions.cjs')
const layout = require('./fanote-layout.cjs')
const noteHistory = require('./note-history.cjs')
const store = require('./fanote-store.cjs')
const zipPool = require('./fanote-zip-pool.cjs')

const { core } = store
const utf8 = (text) => new TextEncoder().encode(text)
const text = (bytes) => Buffer.from(bytes).toString('utf8')
const sha1 = (value) => crypto.createHash('sha1').update(value).digest('hex')
const C = (n) => new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString()

test.after(() => zipPool.close())

const build = async (created, entries, kind = 'markdown') => {
  const { bytes } = await core.writeFanote({ kind, title: 'N', created, modified: created, generator: { app: 'FaNotes', version: 'test', platform: 'linux' }, entries: new Map(Object.entries(entries).map(([name, value]) => [name, typeof value === 'string' ? utf8(value) : value])), preview: null })
  return { bytes, manifest: core.openFanote(bytes).manifest }
}

const withVault = async (run) => {
  const root = await fsp.mkdtemp(path.join(process.env.TMPDIR || os.tmpdir(), 'note-versions-'))
  const vault = Object.create(FanoteVault.prototype)
  vault.options = {}
  vault.lastSnapshotAt = new Map()
  const file = (relative) => path.join(root, ...relative.split('/'))
  const dir = (relative) => path.join(root, '.fanotes', 'history', sha1(relative))
  const state = {
    root, file, dir, unreachable: false,
    put: async (relative, created, entries, kind) => {
      const { bytes } = await build(created, entries, kind)
      await fsp.mkdir(path.dirname(file(relative)), { recursive: true })
      await fsp.writeFile(file(relative), bytes)
    },
    keep: async (relative, created, entries, kind) => {
      const { bytes, manifest } = await build(created, entries, kind)
      await vault.snapshotPrevious(root, file(relative), bytes, manifest, { force: true })
      await new Promise((resolve) => setTimeout(resolve, 3))
    },
    index: async (relative) => JSON.parse(await fsp.readFile(path.join(dir(relative), 'fanote-index.json'), 'utf8')),
    snapshots: async (relative) => (await fsp.readdir(dir(relative))).filter((name) => name.endsWith('.fanote-snapshot')),
  }
  state.versions = createNoteVersions({
    root: async () => root,
    archives: async () => {
      if (state.unreachable) throw Object.assign(new Error('offline'), { code: 'EIO' })
      const all = await fsp.readdir(root, { recursive: true })
      return all.map((name) => name.split(path.sep).join('/')).filter((name) => name.endsWith('.fanote'))
    },
    absolute: async (_root, relative) => file(relative),
    isLoose: async (relative) => fsp.lstat(file(relative)).then(() => true, () => false),
    textNoteAt: async (_root, relative) => {
      for (const candidate of layout.archiveCandidates(relative)) {
        const summary = await store.peekFanote(file(candidate.archive))
        if (!summary.error && layout.candidateMatches(candidate, summary.kind, summary.legacyExtension)) return { there: true, noteCreated: summary.created }
      }
      return { there: await fsp.lstat(file(relative)).then(() => true, () => false) }
    },
    mount: async (relative) => {
      for (const candidate of layout.archiveCandidates(relative)) {
        const summary = await store.peekFanote(file(candidate.archive))
        if (!summary.error && layout.candidateMatches(candidate, summary.kind, summary.legacyExtension)) return { archivePath: file(candidate.archive), archiveRelativePath: candidate.archive, kind: summary.kind, entriesDir: path.join(root, 'work') }
      }
      return null
    },
  })
  state.contents = async (relative) => Promise.all((await state.versions.list(relative)).map(async ({ id }) => (await state.versions.read(relative, id)).content))
  try { await run(state) } finally { await fsp.rm(root, { recursive: true, force: true }) }
}

test('FN-68: versions kept at the same moment are all in the index', () => withVault(async (v) => {
  await Promise.all(Array.from({ length: 8 }, (_, n) => v.keep('A.fanote', C(1), { 'note.md': `v${n}` })))
  assert.equal((await v.index('A.fanote')).snapshots.length, 8)
  assert.equal((await v.snapshots('A.fanote')).length, 8)
}))

test('FN-68: a version whose entry was lost, and a damaged index, are found by the files', () => withVault(async (v) => {
  await v.put('A.fanote', C(1), { 'note.md': 'now' })
  for (const n of [1, 2, 3]) await v.keep('A.fanote', C(1), { 'note.md': `v${n}` })
  const index = await v.index('A.fanote')
  index.snapshots.splice(1, 1)
  const target = path.join(v.dir('A.fanote'), 'fanote-index.json')
  await fsp.writeFile(target, JSON.stringify(index))
  assert.deepEqual(await v.contents('A.md'), ['v3', 'v2', 'v1'])
  await fsp.writeFile(target, '{"v":1,"snapsh')
  assert.deepEqual(await v.contents('A.md'), ['v3', 'v2', 'v1'])
  await v.keep('A.fanote', C(1), { 'note.md': 'v4' })
  assert.equal((await v.index('A.fanote')).snapshots.length, 4, 'the next one completes the index')
  assert.equal(await fsp.readFile(path.join(v.dir('A.fanote'), 'fanote-index.unreadable.json'), 'utf8'), '{"v":1,"snapsh')
}))

test('an index that cannot be read is never replaced', { skip: process.getuid?.() === 0 }, () => withVault(async (v) => {
  await v.keep('A.fanote', C(1), { 'note.md': 'v1' })
  const target = path.join(v.dir('A.fanote'), 'fanote-index.json')
  const before = await fsp.readFile(target)
  await fsp.chmod(target, 0)
  await assert.rejects(v.keep('A.fanote', C(1), { 'note.md': 'v2' }))
  await fsp.chmod(target, 0o600)
  assert.deepEqual(await fsp.readFile(target), before)
}))

test('FN-28: a kept version is read with its handwriting and comes back whole', () => withVault(async (v) => {
  await v.put('A.fanote', C(1), { 'note.md': 'now', 'pictures/p1.json': '{"new":1}' })
  await v.keep('A.fanote', C(1), { 'note.md': 'then', 'note.famd': 'ink', 'pictures/p1.json': '{}', 'pictures/p2.png': 'png', 'pictures/p2.json': '{}' })
  const [entry] = await v.versions.list('A.md')
  assert.ok(entry.bytes > 0 && Date.parse(entry.createdAt))
  const read = await v.versions.read('A.md', entry.id)
  assert.deepEqual([read.content, read.companion, read.parts, read.copyOnly], ['then', 'ink', true, undefined])
  const whole = await v.versions.contentsOf('A.md', entry.id)
  assert.deepEqual([...whole.entries.keys()].sort(), ['note.famd', 'note.md', 'pictures/p1.json', 'pictures/p2.json', 'pictures/p2.png'])
  await fsp.mkdir(v.file('work/pictures'), { recursive: true })
  await fsp.writeFile(v.file('work/pictures/p1.json'), '{"new":1}')
  assert.deepEqual((await v.versions.missingAttachments('A.md', entry.id)).map(([name]) => name), ['pictures/p2.png', 'pictures/p2.json'], 'only what is missing, the record last')
}))

test('FN-28: the versions of a PDF note have their PDF, wherever it is stored', () => withVault(async (v) => {
  await v.put('P.fanote', C(1), { 'document.pdf': '%PDF new', 'note.famd': 'now' }, 'pdf')
  for (const n of [1, 2]) await v.keep('P.fanote', C(1), { 'document.pdf': '%PDF old', 'note.famd': `v${n}` }, 'pdf')
  await v.keep('P.fanote', C(1), { 'document.pdf': '%PDF old' }, 'pdf')
  const [bare, second, first] = await v.versions.list('P.famd')
  for (const { id } of [bare, first, second]) assert.equal(text((await v.versions.contentsOf('P.famd', id)).entries.get('document.pdf')), '%PDF old')
  assert.equal((await v.versions.read('P.famd', second.id)).content, 'v2')
  assert.equal((await v.versions.read('P.famd', bare.id)).copyOnly, true, 'without handwriting it is not written into the note')
}))

test('a version with a damaged file says so instead of giving half of it', () => withVault(async (v) => {
  await v.put('A.fanote', C(1), { 'note.md': 'now' })
  await v.keep('A.fanote', C(1), { 'note.md': 'x'.repeat(5000) })
  const [entry] = await v.versions.list('A.md')
  const file = path.join(v.dir('A.fanote'), (await v.snapshots('A.fanote'))[0])
  const bytes = await fsp.readFile(file)
  const at = bytes.lastIndexOf(Buffer.from('note.md'), bytes.lastIndexOf(Buffer.from('PK\x01\x02'))) + 'note.md'.length
  bytes[at + 2] ^= 0xff
  await fsp.writeFile(file, bytes)
  await assert.rejects(v.versions.contentsOf('A.md', entry.id))
}))

test('FN-29: a renamed note and a renamed folder take the versions of the archive along', () => withVault(async (v) => {
  await v.keep('F/A.fanote', C(1), { 'note.md': 'v1' })
  await noteHistory.relocateNoteHistory(v.root, 'F/A.fanote', 'F/B.fanote')
  assert.equal((await v.index('F/B.fanote')).path, 'F/B.fanote')
  await noteHistory.relocateNoteHistory(v.root, 'F', 'G/H', true)
  assert.equal((await v.index('G/H/B.fanote')).path, 'G/H/B.fanote')
  assert.deepEqual((await fsp.readdir(v.dir('G/H/B.fanote'))).filter((name) => name === 'index.json'), [], 'no list of text versions is made up')
  await v.put('G/H/B.fanote', C(1), { 'note.md': 'now' })
  assert.deepEqual(await v.contents('G/H/B.md'), ['v1'])
}))

test('FN-29: versions left under a former name are found for the one note they are of', () => withVault(async (v) => {
  await v.keep('Alt.fanote', C(1), { 'note.md': 'v1' })
  await v.keep('Neu.fanote', C(1), { 'note.md': 'v2' })
  await v.keep('Weg.fanote', C(2), { 'note.md': 'deleted' })
  await v.put('Neu.fanote', C(1), { 'note.md': 'now' })
  const list = await v.versions.list('Neu.md')
  assert.deepEqual(list.map((entry) => entry.former ?? null), [null, 'Alt'])
  assert.deepEqual(await v.contents('Neu.md'), ['v2', 'v1'])
  assert.deepEqual((await v.versions.others()).map((row) => [row.path, row.versions.length]), [['Weg.fanote', 1]])
  assert.deepEqual((await fsp.readdir(path.join(v.root, '.fanotes', 'history'))).sort(), ['Alt.fanote', 'Neu.fanote', 'Weg.fanote'].map(sha1).sort(), 'nothing is moved')
  // Another note took the old name since: the versions of the renamed one in that folder are still its own.
  await v.keep('Alt.fanote', C(3), { 'note.md': 'other' })
  await v.put('Alt.fanote', C(3), { 'note.md': 'other now' })
  assert.deepEqual(await v.contents('Neu.md'), ['v2', 'v1'])
}))

test('FN-29: without proof no note gets the versions of another, and they stay reachable', () => withVault(async (v) => {
  // Two notes of one import share the moment of creation.
  await v.keep('Weg.fanote', C(1), { 'note.md': 'whose?' })
  await v.put('A.fanote', C(1), { 'note.md': 'a' })
  await v.put('B.fanote', C(1), { 'note.md': 'b' })
  assert.deepEqual([await v.contents('A.md'), await v.contents('B.md')], [[], []])
  const [row] = await v.versions.others()
  assert.equal((await v.versions.read('', row.versions[0].id)).content, 'whose?')
  // One of them left, but its own versions alternate with those of the folder: both were there at once.
  await fsp.rm(v.file('B.fanote'))
  await v.keep('A.fanote', C(1), { 'note.md': 'a1' })
  await v.keep('Weg.fanote', C(1), { 'note.md': 'w2' })
  await v.keep('A.fanote', C(1), { 'note.md': 'a2' })
  assert.deepEqual(await v.contents('A.md'), ['a2', 'a1'])
  // A conflict copy is the same note, so it does not make the owner uncertain.
  await v.keep('Frueher.fanote', C(5), { 'note.md': 'f' })
  await v.put('D.fanote', C(5), { 'note.md': 'd' })
  await v.put('D (Konflikt PC 2026-01-01 10-00).fanote', C(5), { 'note.md': 'd2' })
  assert.deepEqual(await v.contents('D.md'), ['f'])
  // A folder that does not answer proves nothing.
  v.unreachable = true
  assert.deepEqual(await v.contents('D.md'), [])
  assert.deepEqual(await v.contents('A.md'), ['a2', 'a1'])
  await assert.rejects(v.versions.others())
}))

test('text versions of a note that is gone are listed too, those of a note that is there are not', () => withVault(async (v) => {
  await noteHistory.recordNoteHistorySnapshot(v.root, 'F/Weg.md', 'alt', { companion: 'ink' })
  await noteHistory.recordNoteHistorySnapshot(v.root, 'Da.md', 'alt')
  await noteHistory.recordNoteHistorySnapshot(v.root, 'Lose.md', 'alt')
  await v.put('Da.fanote', C(1), { 'note.md': 'now' })
  await fsp.writeFile(v.file('Lose.md'), 'now')
  const rows = await v.versions.others()
  assert.deepEqual(rows.map((row) => row.path), ['F/Weg.md'])
  const whole = await v.versions.contentsOf('F/Weg.md', rows[0].versions[0].id)
  assert.deepEqual([whole.kind, text(whole.entries.get('note.md')), text(whole.entries.get('note.famd'))], ['markdown', 'alt', 'ink'])
}))

test('the limit counts the versions of this note, not those of one that had the path before', () => withVault(async (v) => {
  await v.keep('A.fanote', C(1), { 'note.md': 'other note' })
  for (let n = 0; n < HISTORY_KEEP + 2; n += 1) await v.keep('A.fanote', C(2), { 'note.md': `v${n}` })
  const { snapshots } = await v.index('A.fanote')
  assert.deepEqual([snapshots.length, snapshots[0].created, snapshots[1].created], [HISTORY_KEEP + 1, C(1), C(2)])
  assert.equal((await v.snapshots('A.fanote')).length, HISTORY_KEEP + 1)
}))

test('a PDF is stored again when the snapshot said to hold it does not', () => withVault(async (v) => {
  await v.put('P.fanote', C(1), { 'document.pdf': '%PDF now' }, 'pdf')
  await v.keep('P.fanote', C(1), { 'document.pdf': '%PDF old', 'note.famd': 'v1' }, 'pdf')
  await fsp.rm(path.join(v.dir('P.fanote'), (await v.snapshots('P.fanote'))[0]))
  await v.keep('P.fanote', C(1), { 'document.pdf': '%PDF old', 'note.famd': 'v2' }, 'pdf')
  const [entry] = await v.versions.list('P.famd')
  assert.equal(text((await v.versions.contentsOf('P.famd', entry.id)).entries.get('document.pdf')), '%PDF old')
}))

test('a new note under the name of a gone one shows only its own versions; those of the gone one are listed without a note', () => withVault(async (v) => {
  await v.put('A.fanote', C(9), { 'note.md': 'neue Notiz' })
  await v.keep('A.fanote', C(1), { 'note.md': 'alte Notiz' })
  await v.keep('A.fanote', C(9), { 'note.md': 'neue, vorhin' })
  const now = Date.now()
  await noteHistory.recordNoteHistorySnapshot(v.root, 'A.md', 'alter Text', { now: now - 4000, force: true, noteCreated: C(1) })
  await noteHistory.recordNoteHistorySnapshot(v.root, 'A.md', 'Text ohne Datum', { now: now - 3000, force: true })
  await noteHistory.recordNoteHistorySnapshot(v.root, 'A.md', 'neuer Text', { now: now - 2000, force: true, noteCreated: C(9).replace('Z', '+00:00') })
  const texts = async (note) => Promise.all((await noteHistory.listNoteHistory(v.root, 'A.md', now, note)).map(async ({ id }) => (await noteHistory.readNoteHistory(v.root, 'A.md', id)).content))
  const without = async () => {
    const rows = await v.versions.others()
    return [rows.map((row) => row.path.replace(/\.[a-z]+$/u, '')), (await Promise.all(rows.flatMap((row) => row.versions).map(async ({ id }) => (await v.versions.read('', id)).content))).sort()]
  }
  assert.deepEqual(await v.contents('A.md'), ['neue, vorhin'])
  assert.deepEqual(await texts({ there: true, noteCreated: C(9) }), ['neuer Text', 'Text ohne Datum'])
  assert.deepEqual(await without(), [['A'], ['alte Notiz', 'alter Text']])

  // The note's own date says nothing: everything under its path is shown there, and only there.
  await v.put('A.fanote', 'gestern', { 'note.md': 'neue Notiz' })
  assert.equal((await v.contents('A.md')).length, 2)
  assert.equal((await texts({ there: true, noteCreated: 'gestern' })).length, 3)
  assert.deepEqual(await without(), [[], []])

  // Not all notes can be read: shown under the path.
  await v.put('A.fanote', C(9), { 'note.md': 'neue Notiz' })
  v.unreachable = true
  assert.equal((await v.contents('A.md')).length, 2)
  assert.equal((await texts({ there: false })).length, 3)
  v.unreachable = false

  // Gone again: all of them without a note.
  await fsp.rm(v.file('A.fanote'))
  assert.equal((await without())[1].length, 5)
}))

test('a version under the path of a new note that belongs to a renamed one is shown with that one only', () => withVault(async (v) => {
  await v.keep('A.fanote', C(1), { 'note.md': 'von der umbenannten' })
  await v.put('Umbenannt.fanote', C(1), { 'note.md': 'x' })
  await v.put('A.fanote', C(9), { 'note.md': 'y' })
  assert.deepEqual([await v.contents('A.md'), await v.contents('Umbenannt.md'), await v.versions.others()], [[], ['von der umbenannten'], []])
}))
