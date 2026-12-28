'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const { Worker } = require('node:worker_threads')
const { replaceRead } = require('./replace-read.cjs')
const store = require('./fanote-store.cjs')
const { createSyncHost } = require('./sync.cjs')

const folder = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fanotes-replace-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}
let made = 0
/** As another program replaces a file: a file of its own, renamed into place. */
const put = (target, text) => { const temporary = `${target}.${made += 1}.other`; fs.writeFileSync(temporary, text); real.renameSync(temporary, target) }
const real = { renameSync: fs.renameSync, lstatSync: fs.lstatSync }
/** Runs `before` once, right before the system call `name` that `when` accepts. */
const between = (t, name, when, before) => {
  let done = false
  t.mock.method(fs, name, (...args) => {
    if (!done && when(...args.map(String))) { done = true; before() }
    return real[name](...args)
  })
  return () => done
}
const setup = (t, name = 'Notiz.md') => {
  const dir = folder(t)
  const target = path.join(dir, name)
  const temporary = path.join(dir, '.fanotes-1.00.tmp')
  fs.writeFileSync(target, 'alt')
  fs.writeFileSync(temporary, 'neu')
  const since = fs.lstatSync(target)
  const look = async () => {
    const now = fs.lstatSync(target)
    if (now.ino !== since.ino || now.size !== since.size || now.mtimeMs !== since.mtimeMs) throw Object.assign(new Error('stale'), { code: 'NOTE_STALE' })
    return now
  }
  const read = (file = name) => fs.readFileSync(path.join(dir, file), 'utf8')
  return { dir, target, temporary, look, read }
}

test('the version that was read is replaced, and nothing is left behind', async (t) => {
  const { target, temporary, look, read } = setup(t)
  await replaceRead(temporary, target, look)
  assert.equal(read(), 'neu')
  assert.deepEqual(fs.readdirSync(path.dirname(target)), ['Notiz.md'])
})

test('another program writes after the last look of the app: its version stays and the save is told', async (t) => {
  const { target, temporary, look, read } = setup(t)
  const came = between(t, 'renameSync', () => true, () => assert.fail('replaced without another look'))
  let looks = 0
  const lookThenOther = async () => { const now = await look(); looks += 1; put(target, 'fremd'); return now }
  await assert.rejects(replaceRead(temporary, target, lookThenOther), { code: 'NOTE_STALE' })
  assert.equal(looks, 1)
  assert.equal(came(), false)
  assert.equal(read(), 'fremd')
})

test('another program takes the file away after the last look: the save is told', async (t) => {
  const { dir, target, temporary, look } = setup(t)
  let gone = false
  await assert.rejects(replaceRead(temporary, target, async () => { if (gone) throw Object.assign(new Error('stale'), { code: 'NOTE_STALE' }); const now = await look(); gone = true; fs.unlinkSync(target); return now }), { code: 'NOTE_STALE' })
  assert.deepEqual(fs.readdirSync(dir), ['.fanotes-1.00.tmp'])
})

test('the file is looked at and replaced by two system calls, one right after the other', async (t) => {
  const { target, temporary, look } = setup(t)
  const { ino, size, mtimeMs } = await look()
  const calls = []
  for (const name of Object.keys(fs).filter((key) => key.endsWith('Sync') && typeof fs[key] === 'function')) {
    const call = fs[name]
    t.mock.method(fs, name, (...args) => { calls.push(name); return call(...args) })
  }
  await replaceRead(temporary, target, async () => ({ ino, size, mtimeMs }))
  assert.deepEqual(calls, ['lstatSync', 'renameSync'])
})

test('a disk error: the old version is still in its place', async (t) => {
  const { target, temporary, look, read } = setup(t)
  t.mock.method(fs, 'renameSync', () => { throw Object.assign(new Error('EIO'), { code: 'EIO' }) })
  await assert.rejects(replaceRead(temporary, target, look), { code: 'EIO' })
  assert.equal(read(), 'alt')
})

test('a drive that reports another time at every look does not stop the save', async (t) => {
  const { target, temporary, read } = setup(t)
  let time = 0
  await replaceRead(temporary, target, async () => ({ ...fs.lstatSync(target), mtimeMs: time += 1 }))
  assert.equal(read(), 'neu')
})

test('no file was expected and one appears: it stays', async (t) => {
  const { target, temporary, read } = setup(t)
  let looks = 0
  await assert.rejects(replaceRead(temporary, target, async () => { if (looks++) throw Object.assign(new Error('stale'), { code: 'NOTE_STALE' }); return null }), { code: 'NOTE_STALE' })
  assert.equal(read(), 'alt')
})

test('an archive another program replaces after the last look at it stays', async (t) => {
  const target = path.join(folder(t), 'Notiz.fanote')
  const archive = (text) => store.core.writeFanote({ kind: 'markdown', title: 'Notiz', created: '2026-01-01T00:00:00.000Z', modified: '2026-01-01T00:00:00.000Z', generator: store.generatorFor('1.0.0'), entries: new Map([['note.md', new TextEncoder().encode(text)], ['preview.pdf', store.placeholderPreviewPdf()]]), preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE } })
  const textIn = async () => Buffer.from(await (await store.readFanoteFile(target)).archive.read('note.md')).toString('utf8')
  fs.writeFileSync(target, (await archive('alt')).bytes)
  const replaces = await store.readFanoteFile(target)
  const [ours, theirs] = [await archive('hier'), await archive('fremd')]
  const came = between(t, 'lstatSync', (file) => file === target, () => put(target, theirs.bytes))
  await assert.rejects(store.writeFanoteFile(target, ours.bytes, { replaces }), { code: 'fanote-archive-changed' })
  assert.ok(came())
  assert.equal(await textIn(), 'fremd')
  assert.deepEqual(fs.readdirSync(path.dirname(target)), ['Notiz.fanote'])
})

test('a download does not replace what another program wrote since the comparison', async (t) => {
  const dir = folder(t)
  const target = path.join(dir, 'Notiz.md')
  const host = createSyncHost({ vaultRoot: async () => dir, userDataDirectory: folder(t), safeStorage: { isEncryptionAvailable: () => false }, replaceFile: replaceRead })
  const sha256 = (text) => require('node:crypto').createHash('sha256').update(text).digest('hex')
  const bytes = new TextEncoder().encode('vom Server')
  fs.writeFileSync(target, 'alt')
  const came = between(t, 'lstatSync', (file) => file === target, () => put(target, 'fremd'))
  await assert.rejects(host.write('Notiz.md', bytes, 1_760_000_000_000, undefined, { sha256: sha256('alt') }), /SYNC_STALE/u)
  assert.ok(came())
  assert.equal(fs.readFileSync(target, 'utf8'), 'fremd')
  await host.write('Notiz.md', bytes, 1_760_000_000_000, undefined, { sha256: sha256('fremd') })
  assert.equal(fs.readFileSync(target, 'utf8'), 'vom Server')
  await assert.rejects(host.write('Notiz.md', bytes, 0, undefined, { sha256: null }), /SYNC_STALE/u)
  await host.write('Neu.md', bytes, 0, undefined, { sha256: null })
  assert.deepEqual(fs.readdirSync(dir).sort(), ['Neu.md', 'Notiz.md'])
})

/** Another thread lists `dir` without a pause. `end()`: how often it did, and how often `name` was not there. */
const listing = async (t, dir, name) => {
  const counts = new Int32Array(new SharedArrayBuffer(12))
  const worker = new Worker(`
    const { workerData: { counts, dir, name } } = require('node:worker_threads')
    const fs = require('node:fs')
    while (!Atomics.load(counts, 2)) { if (!fs.readdirSync(dir).includes(name)) Atomics.add(counts, 1, 1); Atomics.add(counts, 0, 1) }
  `, { eval: true, workerData: { counts, dir, name } })
  const ended = new Promise((resolve, reject) => { worker.on('exit', resolve); worker.on('error', reject) })
  t.after(() => Atomics.store(counts, 2, 1))
  while (!Atomics.load(counts, 0)) await new Promise((resolve) => { setTimeout(resolve, 1) })
  return { seen: () => Atomics.load(counts, 0), end: async () => { Atomics.store(counts, 2, 1); await ended; return { listed: counts[0], missing: counts[1] } } }
}

test('200 saves: whoever lists the folder always finds the note', async (t) => {
  const { dir, target, temporary, read } = setup(t)
  const list = await listing(t, dir, 'Notiz.md')
  for (let save = 1; save <= 200; save += 1) {
    // Every save is listed at least once, also on a busy computer.
    const before = list.seen()
    fs.writeFileSync(temporary, `Fassung ${save}`)
    await replaceRead(temporary, target, async () => real.lstatSync(target))
    while (list.seen() === before) await new Promise((resolve) => { setImmediate(resolve) })
  }
  const { listed, missing } = await list.end()
  assert.ok(listed >= 200, `${listed} listings`)
  assert.equal(missing, 0, `missing in ${missing} of ${listed} listings`)
  assert.equal(read(), 'Fassung 200')
})
