'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const { replaceRead, rescueSetAside, setAsideOf } = require('./replace-read.cjs')
const { replaceStep } = require('./replace-read-worker.cjs')
const store = require('./fanote-store.cjs')
const { createSyncHost } = require('./sync.cjs')
const { scanHere } = require('./sync-scan.cjs')

const folder = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fanotes-replace-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}
let made = 0
/** As another program replaces a file: a file of its own, renamed into place. */
const put = (target, text) => { const temporary = `${target}.${made += 1}.other`; fs.writeFileSync(temporary, text); real.renameSync(temporary, target) }
const real = { linkSync: fs.linkSync, renameSync: fs.renameSync, lstatSync: fs.lstatSync }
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
  const all = () => fs.readdirSync(dir).filter((file) => file !== '.fanotes-1.00.tmp').sort()
  return { dir, target, temporary, look, read, all }
}
const isAside = (file) => Boolean(setAsideOf(path.basename(file)))

test('the version that was read is replaced, and nothing is left behind', async (t) => {
  const { target, temporary, look, read } = setup(t)
  await replaceRead(temporary, target, look)
  assert.equal(read(), 'neu')
  assert.deepEqual(fs.readdirSync(path.dirname(target)), ['Notiz.md'])
})

test('another program writes between the last look and the replacing: its version stays and the save is told', async (t) => {
  const { target, temporary, look, read, all } = setup(t)
  const came = between(t, 'renameSync', (from) => from === target, () => put(target, 'fremd'))
  await assert.rejects(replaceRead(temporary, target, look), { code: 'NOTE_STALE' })
  assert.ok(came())
  assert.equal(read(), 'fremd')
  assert.deepEqual(all(), ['Notiz.md'])
})

test('another program writes while the name is free: its version stays and the save is told', async (t) => {
  const { target, temporary, look, read, all } = setup(t)
  const came = between(t, 'linkSync', (from) => from === temporary, () => put(target, 'fremd'))
  await assert.rejects(replaceRead(temporary, target, look), { code: 'NOTE_STALE' })
  assert.ok(came())
  assert.equal(read(), 'fremd')
  assert.deepEqual(all(), ['Notiz.md'])
})

test('two versions of other programs, one before and one while the name is free: both are kept', async (t) => {
  t.mock.method(console, 'warn', () => {})
  const { target, temporary, look, read, all } = setup(t)
  between(t, 'renameSync', (from) => from === target, () => put(target, 'erste'))
  between(t, 'linkSync', isAside, () => put(target, 'zweite'))
  await assert.rejects(replaceRead(temporary, target, look), { code: 'NOTE_STALE' })
  assert.equal(read(), 'zweite')
  const copy = all().find((file) => file !== 'Notiz.md')
  assert.match(copy, /^Notiz \(Konflikt .+\)\.md$/u)
  assert.equal(read(copy), 'erste')
  assert.equal(all().length, 2)
})

test('a program that writes into the open old file meanwhile: that text is kept as a copy', async (t) => {
  t.mock.method(console, 'warn', () => {})
  const { target, temporary, look, read, all } = setup(t)
  const other = fs.openSync(target, 'r+')
  t.after(() => fs.closeSync(other))
  between(t, 'linkSync', (from) => from === temporary, () => fs.writeSync(other, 'alt und fremd', 0))
  await replaceRead(temporary, target, look)
  assert.equal(read(), 'neu')
  assert.equal(read(all().find((file) => file !== 'Notiz.md')), 'alt und fremd')
})

test('a drive without hard links: the note is replaced, never missing at the end', async (t) => {
  const { target, temporary, look, read, all } = setup(t)
  const links = t.mock.method(fs, 'linkSync', () => { throw Object.assign(new Error('EPERM'), { code: 'EPERM' }) })
  // A drive of its own: what is learnt about it does not count for the other tests.
  const there = async () => Object.assign(await look(), { dev: -1 })
  await replaceRead(temporary, target, there)
  assert.equal(read(), 'neu')
  assert.deepEqual(all(), ['Notiz.md'])
  const asked = links.mock.callCount()
  const now = fs.lstatSync(target)
  fs.writeFileSync(temporary, 'noch neuer')
  await replaceRead(temporary, target, async () => Object.assign(now, { dev: -1 }))
  assert.equal(read(), 'noch neuer')
  assert.equal(links.mock.callCount(), asked, 'the drive is not asked again')
})

test('a disk error in the middle: the old version is back in its place', async (t) => {
  const { target, temporary, look, read, all } = setup(t)
  t.mock.method(fs, 'linkSync', (from, to) => { if (String(from) === temporary) throw Object.assign(new Error('EIO'), { code: 'EIO' }); real.linkSync(from, to) })
  await assert.rejects(replaceRead(temporary, target, look), { code: 'EIO' })
  assert.equal(read(), 'alt')
  assert.deepEqual(all(), ['Notiz.md'])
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

test('a very long name is replaced without setting it aside', async (t) => {
  const { target, temporary, look, read } = setup(t, `${'n'.repeat(240)}.md`)
  await replaceRead(temporary, target, look)
  assert.equal(read(path.basename(target)), 'neu')
})

/** The computer stops at `call`: nothing after it happens. */
const stopAt = (t, setupOf, name, when) => {
  const { target, temporary, dir } = setupOf
  const { ino, size, mtimeMs } = fs.lstatSync(target)
  const mocked = t.mock.method(fs, name, (...args) => { if (when(...args.map(String))) throw new Error('stopped'); return real[name](...args) })
  // What `giveBack` would still do is not done either.
  const back = name === 'linkSync' ? t.mock.method(fs, 'renameSync', (from, to) => { if (isAside(from)) throw new Error('stopped'); real.renameSync(from, to) }) : null
  assert.throws(() => replaceStep({ temporary, target, aside: path.join(dir, `.fanotes-aside-0123456789ab.${path.basename(target)}.tmp`), since: { ino, size, mtimeMs } }))
  mocked.mock.restore()
  back?.mock.restore()
}

test('the computer stops while the name is free: the note comes back', async (t) => {
  const made = setup(t)
  stopAt(t, made, 'linkSync', () => true)
  const [aside] = made.all()
  assert.ok(isAside(aside))
  assert.equal(await rescueSetAside(path.join(made.dir, aside), { patience: 0 }), 'back')
  assert.equal(made.read(), 'alt')
  assert.deepEqual(made.all(), ['Notiz.md'])
})

test('left aside with a note in its place: the same bytes go, others become a copy', async (t) => {
  const { dir, read, all } = setup(t)
  const aside = path.join(dir, '.fanotes-aside-0123456789ab.Notiz.md.tmp')
  fs.writeFileSync(aside, 'alt')
  assert.equal(await rescueSetAside(aside, { patience: 0 }), 'same')
  fs.writeFileSync(aside, 'and')
  assert.equal(await rescueSetAside(aside, { patience: 0 }), 'copy')
  assert.equal(read(), 'alt')
  assert.deepEqual(all().map((file) => read(file)).sort(), ['alt', 'and'])
})

test('the sweep for old temporary files does not take a file set aside', () => {
  assert.doesNotMatch('.fanotes-aside-0123456789ab.Notiz.md.tmp', /^\.fanotes-\d+\.[0-9a-f]{20}\.tmp$/u)
})

test('an archive another program replaces right before the rename stays', async (t) => {
  const target = path.join(folder(t), 'Notiz.fanote')
  const archive = (text) => store.core.writeFanote({ kind: 'markdown', title: 'Notiz', created: '2026-01-01T00:00:00.000Z', modified: '2026-01-01T00:00:00.000Z', generator: store.generatorFor('1.0.0'), entries: new Map([['note.md', new TextEncoder().encode(text)], ['preview.pdf', store.placeholderPreviewPdf()]]), preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE } })
  const textIn = async () => Buffer.from(await (await store.readFanoteFile(target)).archive.read('note.md')).toString('utf8')
  fs.writeFileSync(target, (await archive('alt')).bytes)
  const replaces = await store.readFanoteFile(target)
  const [ours, theirs] = [await archive('hier'), await archive('fremd')]
  const came = between(t, 'renameSync', (from, to) => from === target || to === target, () => put(target, theirs.bytes))
  await assert.rejects(store.writeFanoteFile(target, ours.bytes, { replaces }), { code: 'fanote-archive-changed' })
  assert.ok(came())
  assert.equal(await textIn(), 'fremd')
  assert.deepEqual(fs.readdirSync(path.dirname(target)), ['Notiz.fanote'])
})

test('a download does not replace what another program wrote since the comparison', async (t) => {
  const dir = folder(t)
  const target = path.join(dir, 'Notiz.md')
  const host = createSyncHost({ vaultRoot: async () => dir, userDataDirectory: folder(t), safeStorage: { isEncryptionAvailable: () => false }, setsAside: true })
  const sha256 = (text) => require('node:crypto').createHash('sha256').update(text).digest('hex')
  const bytes = new TextEncoder().encode('vom Server')
  fs.writeFileSync(target, 'alt')
  const came = between(t, 'renameSync', (from, to) => from === target || to === target, () => put(target, 'fremd'))
  await assert.rejects(host.write('Notiz.md', bytes, 1_760_000_000_000, undefined, { sha256: sha256('alt') }), /SYNC_STALE/u)
  assert.ok(came())
  assert.equal(fs.readFileSync(target, 'utf8'), 'fremd')
  await host.write('Notiz.md', bytes, 1_760_000_000_000, undefined, { sha256: sha256('fremd') })
  assert.equal(fs.readFileSync(target, 'utf8'), 'vom Server')
  await assert.rejects(host.write('Notiz.md', bytes, 0, undefined, { sha256: null }), /SYNC_STALE/u)
  await host.write('Neu.md', bytes, 0, undefined, { sha256: null })
  assert.deepEqual(fs.readdirSync(dir).sort(), ['Neu.md', 'Notiz.md'])
})

test('a note listed in the middle of its save is not missing for the sync', async (t) => {
  const { dir, target } = setup(t)
  const aside = path.join(dir, '.fanotes-aside-0123456789ab.Notiz.md.tmp')
  fs.renameSync(target, aside)
  const scan = scanHere(dir, {})
  setTimeout(() => fs.renameSync(aside, target), 60)
  assert.deepEqual((await scan).map((entry) => entry.path), ['Notiz.md'])
})
