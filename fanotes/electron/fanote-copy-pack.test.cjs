'use strict'

// Packing a note with a big PDF (FN-13): what did not change is copied from the old archive to the new one and is never held
// in memory. The result must be, byte for byte, the archive the format's writer makes, and nothing is ever lost for it.
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const store = require('./fanote-store.cjs')
const zipPool = require('./fanote-zip-pool.cjs')
const { FanoteSessions, PREVIEW_IS_DOCUMENT } = require('./fanote-sessions.cjs')

const { core } = store
const AT = '2026-12-01T08:00:00.000Z'
const utf8 = (text) => new TextEncoder().encode(text)
const random = (size) => new Uint8Array(crypto.randomBytes(size))
const NOW = Date.parse('2026-12-25T10:00:00.000Z')

const setup = async (t, { document = random(300_000), preview = random(200_000), kind = 'pdf', copyStoredBytes = 10_000, options = {} } = {}) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'copy-pack-'))
  const note = path.join(root, 'Note.fanote')
  const entries = new Map([['document.pdf', document], ['note.famd', utf8('eins')], ['pictures/a.json', utf8('{"a":1}')], ['pictures/a.png', random(40_000)], ['preview.pdf', preview]])
  const { bytes } = await core.writeFanote({ kind, title: 'Note', created: AT, modified: AT, generator: store.generatorFor('1'), entries, preview: { source: 'a'.repeat(64) }, unknownKeys: { later: { x: 1 } } })
  fs.writeFileSync(note, bytes)
  const logs = []
  const sessions = new FanoteSessions({ workRoot: path.join(root, 'work'), appVersion: '1', deviceName: 'Test', timings: { tickMs: 1_000_000 }, copyStoredBytes, now: () => NOW, log: (...args) => logs.push(args), ...options })
  t.after(async () => { sessions.stop(); await zipPool.close(); fs.rmSync(root, { recursive: true, force: true }) })
  const session = await sessions.open(note)
  const save = (name, data) => sessions.saveEntry(note, name, () => fs.promises.writeFile(path.join(session.entriesDir, ...name.split('/')), data))
  return { root, note, entries, sessions, session, save, logs }
}
const expected = (entries, preview = { source: 'a'.repeat(64) }) => core.writeFanote({
  kind: 'pdf', title: 'Note', created: AT, modified: new Date(NOW).toISOString(), generator: store.generatorFor('1'), entries, preview, unknownKeys: { later: { x: 1 } },
})
const sameBytes = (file, bytes) => assert.equal(Buffer.compare(fs.readFileSync(file), bytes), 0, 'byte for byte the archive of the writer')

/** Counts whole reads of the archive or of big entries. */
const watchReads = (t) => {
  const read = []
  const original = fs.promises.readFile
  fs.promises.readFile = async (file, ...rest) => { const data = await original(file, ...rest); if (data.length > 100_000) read.push(path.basename(String(file))); return data }
  t.after(() => { fs.promises.readFile = original })
  return read
}

test('a pen change writes the same archive as before, without reading the PDF of the working copy', async (t) => {
  const { note, entries, sessions, save } = await setup(t)
  await save('note.famd', utf8('zwei'))
  const read = watchReads(t)
  assert.equal((await sessions.pack(note)).written, true)
  assert.deepEqual(read, [])
  sameBytes(note, (await expected(new Map(entries).set('note.famd', utf8('zwei')))).bytes)
  // And again from the archive it wrote itself.
  await save('note.famd', utf8('drei'))
  assert.equal((await sessions.pack(note)).written, true)
  assert.deepEqual(read, [])
  sameBytes(note, (await expected(new Map(entries).set('note.famd', utf8('drei')))).bytes)
  assert.equal((await sessions.pack(note)).written, false, 'nothing changed: nothing is written')
})

test('a changed picture or PDF is taken from the working copy', async (t) => {
  const { note, entries, sessions, save } = await setup(t)
  const picture = random(50_000)
  const document = random(300_000)
  await save('pictures/a.png', picture)
  await sessions.pack(note)
  sameBytes(note, (await expected(new Map(entries).set('pictures/a.png', picture))).bytes)
  await save('document.pdf', document)
  await sessions.pack(note)
  sameBytes(note, (await expected(new Map(entries).set('pictures/a.png', picture).set('document.pdf', document))).bytes)
})

test('an archive that is damaged where nothing changed is never copied into a new one; the edits stay', async (t) => {
  const { note, entries, sessions, session, save, logs } = await setup(t)
  const at = fs.readFileSync(note).indexOf(Buffer.from(entries.get('document.pdf').subarray(1000, 1040)))
  const handle = fs.openSync(note, 'r+')
  fs.writeSync(handle, Buffer.from([entries.get('document.pdf')[1000] ^ 0xff]), 0, 1, at)
  fs.closeSync(handle)
  session.archiveIdentity = store.fileIdentity(fs.statSync(note))
  await save('note.famd', utf8('zwei'))
  const damaged = fs.readFileSync(note)
  await assert.rejects(sessions.pack(note), { code: 'crc-mismatch' })
  assert.ok(logs.some(([text]) => text.includes('could not be copied')), JSON.stringify(logs))
  assert.equal(Buffer.compare(fs.readFileSync(note), damaged), 0)
  assert.equal(session.dirty, true)
  assert.equal(fs.readFileSync(path.join(session.entriesDir, 'note.famd'), 'utf8'), 'zwei')
  assert.deepEqual(fs.readdirSync(path.dirname(note)).filter((name) => name.endsWith('.tmp')), [])
})

test('an archive another program replaced while it was copied stays and is merged', async (t) => {
  let replace = () => undefined
  const { note, entries, sessions, save } = await setup(t, { options: { snapshotPrevious: async () => replace() } })
  await save('note.famd', utf8('zwei'))
  const remote = new Map(entries).set('pictures/a.json', utf8('{"a":2}'))
  const { bytes } = await expected(remote)
  replace = () => { replace = () => undefined; fs.writeFileSync(`${note}.other`, bytes); fs.renameSync(`${note}.other`, note) }
  assert.equal((await sessions.pack(note)).written, true)
  sameBytes(note, (await expected(new Map(remote).set('note.famd', utf8('zwei')))).bytes)
})

test('the preview of a PDF without marks is the document, and no second copy is read for it', async (t) => {
  const { note, entries, sessions, session, save } = await setup(t)
  await save('note.famd', utf8('zwei'))
  await sessions.pack(note)
  const read = watchReads(t)
  const { contentHash } = session.manifest
  assert.equal((await sessions.pack(note, { preview: PREVIEW_IS_DOCUMENT, previewFor: contentHash })).written, true)
  assert.deepEqual(read, [])
  sameBytes(note, (await expected(new Map(entries).set('note.famd', utf8('zwei')).set('preview.pdf', entries.get('document.pdf')), 'current')).bytes)
  assert.equal(Buffer.compare(fs.readFileSync(path.join(session.entriesDir, 'preview.pdf')), entries.get('document.pdf')), 0)
  await save('note.famd', utf8('drei'))
  await sessions.pack(note)
  assert.equal((await store.readFanoteFile(note)).archive.manifest.preview.stale, true)
})

test('the version before is offered to the history with entries that are read when they are asked for', async (t) => {
  const kept = []
  const { note, entries, sessions, save } = await setup(t, { options: { snapshotPrevious: async (_path, archive, manifest) => {
    kept.push({ names: archive.names, text: Buffer.from(await archive.read('note.famd')).toString(), pdf: Buffer.compare(await archive.read('document.pdf'), entries.get('document.pdf')), hash: manifest.contentHash })
  } } })
  const before = (await store.readFanoteFile(note)).archive.manifest.contentHash
  await save('note.famd', utf8('zwei'))
  await sessions.pack(note)
  assert.deepEqual(kept, [{ names: [...entries.keys()], text: 'eins', pdf: 0, hash: before }])
})

test('the kept version of a note packed by copying is the one made from its bytes', async (t) => {
  const { recordSnapshot } = require('./fanote-history.cjs')
  let root = ''
  const { note, sessions, save, root: made } = await setup(t, { options: { snapshotPrevious: (_path, archive, manifest) => recordSnapshot({ root, relative: 'Lazy.fanote', bytes: archive, manifest, force: true }) } })
  root = made
  const before = await store.readFanoteFile(note)
  await recordSnapshot({ root, relative: 'Bytes.fanote', bytes: before.bytes, manifest: before.archive.manifest, force: true })
  await save('note.famd', utf8('zwei'))
  assert.equal((await sessions.pack(note)).written, true)
  const kept = fs.readdirSync(path.join(root, '.fanotes', 'history'), { recursive: true }).filter((name) => String(name).endsWith('.fanote-snapshot')).map((name) => fs.readFileSync(path.join(root, '.fanotes', 'history', String(name))))
  assert.equal(kept.length, 2)
  assert.equal(Buffer.compare(kept[0], kept[1]), 0)
})

test('the merge base keeps what did not change and follows what did', async (t) => {
  const { note, sessions, session, save } = await setup(t)
  const picture = path.join(session.baseDir, 'pictures', 'a.png')
  const before = fs.statSync(picture)
  await save('note.famd', utf8('zwei'))
  await sessions.pack(note)
  assert.equal(fs.statSync(picture).ino, before.ino)
  assert.equal(fs.readFileSync(path.join(session.baseDir, 'note.famd'), 'utf8'), 'zwei')
  await sessions.removeEntry(note, 'pictures/a.json', () => fs.promises.unlink(path.join(session.entriesDir, 'pictures', 'a.json')))
  await sessions.pack(note)
  assert.equal(fs.existsSync(path.join(session.baseDir, 'pictures', 'a.json')), false)
})

test('a note with a PDF of 60 MB is packed without holding it in memory', async (t) => {
  const document = random(1024 * 1024)
  const big = new Uint8Array(60 * 1024 * 1024)
  for (let at = 0; at < big.length; at += document.length) big.set(document, at)
  const { note, sessions, save } = await setup(t, { document: big, preview: big, copyStoredBytes: undefined })
  await save('note.famd', utf8('zwei'))
  const used = () => { const { arrayBuffers, heapUsed } = process.memoryUsage(); return arrayBuffers + heapUsed }
  let peak = 0
  const before = used()
  const watching = setInterval(() => { peak = Math.max(peak, used() - before) }, 2)
  assert.equal((await sessions.pack(note)).written, true)
  clearInterval(watching)
  assert.ok(peak < 40 * 1024 * 1024, `${Math.round(peak / 1024 / 1024)} MB more than before`)
})

test('the file in the folder follows a save within 5 seconds (FN-65)', async (t) => {
  let now = NOW
  const { note, sessions, save } = await setup(t, { options: { timings: {}, now: () => now } })
  const text = async () => Buffer.from(await (await store.readFanoteFile(note)).archive.read('note.famd')).toString()
  await save('note.famd', utf8('zwei'))
  await sessions.tick()
  now += 1_000
  await sessions.tick()
  assert.equal(await text(), 'eins', 'not in the middle of writing')
  now += 4_000
  await sessions.tick()
  assert.equal(await text(), 'zwei')
})
