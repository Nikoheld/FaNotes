// A power cut (battery empty, forced restart) while a .fanote is open (electron/fanote-sessions.cjs): files unpacked
// but not yet on the disk come back empty, short, zeroed or not at all, with their old size and time still recorded in
// session.json. None of that is an edit: the archive keeps its content, what the user wrote is kept too, and a picture
// or text the user removed stays removed. Also the order in which an archive is replaced (sync before rename).
// Synthetic data in temp directories only.
// Run: node scripts/check-fanote-power-cut.mjs
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import fs, { mkdtempSync, rmSync } from 'node:fs'
import fsp from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'

const require = createRequire(import.meta.url)
const store = require('../electron/fanote-store.cjs')
const { FanoteSessions } = require('../electron/fanote-sessions.cjs')
const famd = require('../electron/famd.cjs')
const { judgeOlderEntry } = require('../electron/fanote-damage.cjs')
const { core } = store

const results = []
const test = async (name, body) => {
  try { await body(); results.push(['PASS', name]) } catch (error) { results.push(['FAIL', name, error]) }
}
const utf8 = (text) => new TextEncoder().encode(text)
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
const scratch = mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), 'fanote-power-cut-'))
const PDF = 'document.pdf'
const FAMD = 'note.famd'
const SIDE = 'side-pages.famd'
const INK = 'assets/0f9a1c2e-1111-4222-8333-944455556677.json'
const PICTURE = 'pictures/0f9a1c2e-1111-4222-8333-944455556666.png'
const MD = 'note.md'
const LONG_TEXT = Array.from({ length: 2_000 }, (_, index) => `Zeile ${index}`).join('\n')
const CONTENT = {
  [PDF]: new Uint8Array(Buffer.concat([Buffer.from('%PDF-1.7\n'), randomBytes(64 * 1024)])),
  [FAMD]: utf8(`{"v":1,"ink":"${'a1 '.repeat(5_000)}"}`),
  [SIDE]: utf8(`{"v":1,"side":"${'b2 '.repeat(5_000)}"}`),
  [INK]: utf8(`{"schemaVersion":1,"data":"${'c3 '.repeat(5_000)}"}`),
  [PICTURE]: new Uint8Array(randomBytes(20_000)),
}
const PARTS = Object.keys(CONTENT)
const PREVIEW = utf8(`%PDF-1.4 preview ${'p'.repeat(9_000)}`)

let counter = 0
const makeArchive = async (target, entries, kind) => {
  const { bytes } = await core.writeFanote({
    kind, title: path.basename(target, '.fanote'), created: '2026-01-01T00:00:00.000Z', modified: '2026-01-01T00:00:00.000Z',
    generator: { app: 'FaNotes', version: 'test', platform: 'linux' },
    entries: new Map([...Object.entries(entries), ['preview.pdf', PREVIEW]]), preview: 'current',
  })
  await fsp.writeFile(target, bytes)
  return bytes
}
const manager = (work, extra = {}) => new FanoteSessions({ workRoot: work, appVersion: 'test', deviceName: 'Testgerät', timings: { tickMs: 1_000_000 }, ...extra })
/** A vault with one open note; `restart()` is the app's next start over the same folders. */
const opened = async (entries = CONTENT, kind = 'pdf', options = {}) => {
  counter += 1
  const directory = path.join(scratch, `case-${counter}`)
  const vault = path.join(directory, 'vault')
  const work = path.join(directory, 'work')
  await fsp.mkdir(vault, { recursive: true })
  const file = path.join(vault, 'Alles.fanote')
  await makeArchive(file, entries, kind)
  const before = await fsp.readFile(file)
  const sessions = manager(work, options)
  const session = await sessions.open(file)
  const entry = (name) => path.join(session.entriesDir, ...name.split('/'))
  const restart = (extra = {}) => { sessions.stop(); return manager(work, extra) }
  return { vault, work, file, before, sessions, session, entry, restart }
}
const hashes = async (file) => {
  const { archive } = await store.readFanoteFile(file)
  return Object.fromEntries([...await archive.readAll()].map(([name, data]) => [name, sha(data)]))
}
const notes = (vault) => fsp.readdir(vault).then((names) => names.sort())
/** A save as the app makes it: temp file, then rename. */
const save = async (target, data) => {
  await fsp.mkdir(path.dirname(target), { recursive: true })
  await fsp.writeFile(`${target}.new`, data)
  await fsp.rename(`${target}.new`, target)
}

const DAMAGE = {
  empty: (target) => fsp.truncate(target, 0),
  short: async (target) => fsp.truncate(target, Math.floor((await fsp.stat(target)).size / 3)),
  zeros: async (target) => { const { size } = await fsp.stat(target); await fsp.truncate(target, 0); await fsp.truncate(target, size) },
  hole: async (target) => { const { size } = await fsp.stat(target); await fsp.truncate(target, Math.floor(size / 8192) * 4096); await fsp.truncate(target, size) },
  missing: (target) => fsp.rm(target),
}
/** Runs `action` right after the archive `file` was written, before the session hears of it. Returns how to undo that. */
const afterArchive = (file, action) => {
  const write = store.writeFanoteFile
  store.writeFanoteFile = async (target, ...rest) => { const written = await write(target, ...rest); if (target === file) await action(); return written }
  return () => { store.writeFanoteFile = write }
}

/** Puts a file's time back, rounded down as a file system with coarser times stores it. */
const putTimeBack = (target, { mtimeMs }) => fsp.utimes(target, Math.floor(mtimeMs) / 1000, Math.floor(mtimeMs) / 1000)
/** Leaves a file as a power cut does: the inode and its time stay what they were when it was written. */
const damage = async (target, how) => {
  const info = await fsp.stat(target)
  await DAMAGE[how](target)
  if (how !== 'missing') await putTimeBack(target, info)
}

for (const how of Object.keys(DAMAGE)) {
  for (const part of [...PARTS, 'preview.pdf']) {
    await test(`not edited, ${part} ${how}: the archive is not touched`, async () => {
      const a = await opened()
      await damage(a.entry(part), how)
      const next = a.restart()
      await next.recoverAll()
      assert.ok(a.before.equals(await fsp.readFile(a.file)), 'the archive was rewritten')
      assert.deepEqual(await notes(a.vault), ['Alles.fanote'])
      assert.deepEqual(await fsp.readdir(a.work), [])
    })
    await test(`edited, ${part} ${how}: the edit is saved and the part comes back`, async () => {
      const a = await opened()
      const edited = part === FAMD ? SIDE : FAMD
      const change = utf8('{"v":1,"new":"stroke"}')
      await save(a.entry(edited), change)
      assert.equal(await a.sessions.markEdited(a.file), true)
      await damage(a.entry(part), how)
      const next = a.restart()
      await next.recoverAll()
      const after = await hashes(a.file)
      const expected = { ...CONTENT, 'preview.pdf': PREVIEW, [edited]: change }
      for (const name of Object.keys(expected)) assert.equal(after[name], sha(expected[name]), name)
      assert.deepEqual(await notes(a.vault), ['Alles.fanote'])
      assert.deepEqual(await fsp.readdir(a.work), [])
    })
  }
  await test(`opening the note before the recovery ran, PDF ${how}: the PDF is shown and kept`, async () => {
    const a = await opened()
    await save(a.entry(FAMD), '{"v":1,"new":"stroke"}')
    await a.sessions.markEdited(a.file)
    await damage(a.entry(PDF), how)
    const next = a.restart()
    const session = await next.open(a.file)
    assert.equal(sha(await fsp.readFile(next.entryPath(session, PDF))), sha(CONTENT[PDF]))
    await next.flush(a.file)
    assert.equal((await hashes(a.file))[PDF], sha(CONTENT[PDF]))
    next.stop()
  })
}

await test('a preview damaged after the note was packed once does not reach the archive', async () => {
  const a = await opened()
  for (const stroke of ['one', 'two']) {
    await save(a.entry(FAMD), `{"v":1,"new":"${stroke}"}`)
    await a.sessions.markEdited(a.file)
    if (stroke === 'one') await a.sessions.pack(a.file)
  }
  await damage(a.entry('preview.pdf'), 'hole')
  await a.restart().recoverAll()
  const after = await hashes(a.file)
  assert.equal(after['preview.pdf'], sha(PREVIEW))
  assert.equal(after[FAMD], sha(utf8('{"v":1,"new":"two"}')))
})

await test('a damaged part does not go over a newer version from sync', async () => {
  const a = await opened()
  const drawn = utf8('{"v":1,"new":"stroke"}')
  await save(a.entry(FAMD), drawn)
  await a.sessions.markEdited(a.file)
  const newer = { ...CONTENT, [PICTURE]: new Uint8Array(9_000).fill(5) }
  await makeArchive(a.file, newer, 'pdf')
  await damage(a.entry(PICTURE), 'empty')
  await damage(a.entry(PDF), 'empty')
  await a.restart().recoverAll()
  const after = await hashes(a.file)
  assert.equal(after[PICTURE], sha(newer[PICTURE]))
  assert.equal(after[PDF], sha(CONTENT[PDF]))
  assert.equal(after[FAMD], sha(drawn))
  assert.deepEqual(await notes(a.vault), ['Alles.fanote'])
})

await test('a deleted picture stays deleted, also right after another edit', async () => {
  const a = await opened()
  await save(a.entry(FAMD), '{"v":1,"new":"stroke"}')
  await a.sessions.markEdited(a.file)
  await fsp.rm(a.entry(PICTURE))
  await a.sessions.markEdited(a.file)
  await a.restart().recoverAll()
  assert.equal(PICTURE in await hashes(a.file), false)
})

for (const [name, left] of [['all the text', ''], ['the end of the text', LONG_TEXT.slice(0, 5_000)]]) {
  await test(`${name} deleted by the user stays deleted, also right after another edit`, async () => {
    const a = await opened({ [MD]: utf8(LONG_TEXT), [PICTURE]: CONTENT[PICTURE] }, 'markdown')
    await save(a.entry(MD), `${LONG_TEXT} x`)
    await a.sessions.markEdited(a.file)
    await save(a.entry(MD), left)
    await a.sessions.markEdited(a.file)
    await a.restart().recoverAll()
    assert.equal((await hashes(a.file))[MD], sha(utf8(left)))
    assert.deepEqual(await notes(a.vault), ['Alles.fanote'])
  })
}

await test('an edit saved just before the cut is kept even without its mark', async () => {
  const a = await opened({ [MD]: utf8(LONG_TEXT) }, 'markdown')
  await save(a.entry(MD), 'Neu geschrieben')
  await a.restart().recoverAll()
  assert.equal((await hashes(a.file))[MD], sha(utf8('Neu geschrieben')))
  assert.deepEqual(await notes(a.vault), ['Alles.fanote'])
})

// Normal saves, then the app is killed (no power cut: every file is whole) around each write of session.json. Every
// save replaces the file, whatever its content has in common with the one before. Never a conflict copy, never a lost
// edit, and nothing is left for another start.
const famdText = (updatedAt, strokes) => utf8(famd.serializeFamd('', { updatedAt, ink: { version: 1, strokes } }))
const STROKES = Array.from({ length: 300 }, (_, index) => ({ id: `s${index}`, points: [[index, 0], [index, 1]] }))
const START = {
  ...CONTENT,
  [FAMD]: famdText('2026-01-01T00:00:00.000Z', STROKES),
  [SIDE]: famdText('2026-01-01T00:00:00.000Z', STROKES.slice(0, 2)),
  'files/toggle.json': utf8('{"open":true,"pages":[1,2,3]}'),
}
const SAVES = {
  'only the time of the last change': { [FAMD]: famdText('2026-02-02T00:00:00.000Z', STROKES) },
  'a stroke': { [FAMD]: famdText('2026-02-02T00:00:00.000Z', [...STROKES, { id: 'new', points: [[0, 0]] }]) },
  'an undone stroke': { [FAMD]: famdText('2026-01-01T00:00:00.000Z', STROKES.slice(0, -1)) },
  'content that is the beginning of the one before': { [FAMD]: START[FAMD].slice(0, 5_000), [INK]: CONTENT[INK].slice(0, 4_096) },
  'a switch turned off': { 'files/toggle.json': utf8('{"open":false}') },
  'a file emptied on purpose': { 'files/toggle.json': utf8('') },
  'a picture with blocks of zeros': { [PICTURE]: (() => { const data = new Uint8Array(CONTENT[PICTURE]); data.fill(0, 4_096, 12_288); return data })() },
  'a new picture': { 'pictures/0f9a1c2e-1111-4222-8333-944455550000.png': utf8('new') },
  'side pages and handwriting': { [SIDE]: famdText('2026-02-02T00:00:00.000Z', STROKES.slice(0, 1)), [FAMD]: famdText('2026-02-02T00:00:00.000Z', []) },
}
const logical = (name, data) => (/\.famd$/u.test(name) ? (() => { try { return famd.famdLogicalText(Buffer.from(data).toString('utf8')) } catch { return sha(data) } })() : sha(data))
for (const [what, change] of Object.entries(SAVES)) {
  // `kill` gets the note with the first save on the disk, works on, and returns the session.json the kill leaves.
  const KILLS = {
    'before it is marked': async (a, record) => record(),
    'after it is marked': async (a, record) => { await a.sessions.markEdited(a.file); return record() },
    'after another save that session.json does not know yet': async (a, record) => {
      await save(a.entry('files/other.json'), '{}')
      await a.sessions.markEdited(a.file)
      const left = await record()
      for (const [name, data] of Object.entries(change)) await save(a.entry(name), data)
      await a.sessions.markEdited(a.file)
      return left
    },
    'after the archive was written, before session.json was': async (a, record) => {
      await a.sessions.markEdited(a.file)
      const left = await record()
      await a.sessions.pack(a.file)
      return left
    },
    'after a pack': async (a, record) => { await a.sessions.markEdited(a.file); await a.sessions.pack(a.file); return record() },
    'after a pack and the same save going back': async (a, record) => {
      await a.sessions.markEdited(a.file)
      await a.sessions.pack(a.file)
      const left = await record()
      for (const name of Object.keys(change)) if (START[name]) await save(a.entry(name), START[name])
      a.wanted = { ...START, ...Object.fromEntries(Object.entries(change).filter(([name]) => !START[name])) }
      return left
    },
  }
  for (const [when, kill] of Object.entries(KILLS)) {
    await test(`saved ${what}, killed ${when}: kept in the note, nothing beside it`, async () => {
      const a = await opened(START)
      a.wanted = { ...START, ...change }
      const recordFile = path.join(a.session.directory, 'session.json')
      for (const [name, data] of Object.entries(change)) await save(a.entry(name), data)
      const left = await kill(a, () => fsp.readFile(recordFile))
      await fsp.writeFile(recordFile, left)
      const next = a.restart()
      await next.recoverAll()
      assert.deepEqual(await notes(a.vault), ['Alles.fanote'])
      const { archive } = await store.readFanoteFile(a.file)
      for (const [name, data] of Object.entries(a.wanted)) assert.equal(logical(name, await archive.read(name)), logical(name, data), name)
      assert.deepEqual(await fsp.readdir(a.work), [])
    })
  }
}
await test('content nobody can explain is kept beside the note, and the window is told', async () => {
  const a = await opened()
  const info = await fsp.stat(a.entry(PICTURE))
  const { size } = info
  const handle = await fsp.open(a.entry(PICTURE), 'r+')
  await handle.write(Buffer.alloc(size, 9), 0, size, 0)
  await handle.close()
  await putTimeBack(a.entry(PICTURE), info)
  const told = []
  const next = a.restart({ onConflict: (info) => told.push(info.conflictPath) })
  await next.recoverAll()
  assert.ok(a.before.equals(await fsp.readFile(a.file)), 'the archive was rewritten')
  assert.equal(told.length, 1)
  assert.equal((await hashes(told[0]))[PICTURE], sha(Buffer.alloc(size, 9)))
  assert.deepEqual(await fsp.readdir(a.work), [])
})

await test('a damaged part whose archive is gone comes back from the copy in base/', async () => {
  const a = await opened()
  await save(a.entry(FAMD), '{"v":1,"new":"stroke"}')
  await a.sessions.markEdited(a.file)
  await damage(a.entry(PDF), 'empty')
  await fsp.rm(a.file)
  await a.restart().recoverAll()
  const after = await hashes(a.file)
  assert.equal(after[PDF], sha(CONTENT[PDF]))
  assert.equal(after[FAMD], sha(utf8('{"v":1,"new":"stroke"}')))
})

await test('a damaged part with no copy left: no blank note is written, the working copy stays', async () => {
  const a = await opened()
  await fsp.truncate(path.join(a.session.baseDir, PDF), 0)
  await save(a.entry(FAMD), '{"v":1,"new":"stroke"}')
  await a.sessions.markEdited(a.file)
  await damage(a.entry(PDF), 'empty')
  await fsp.rm(a.file)
  const [result] = await a.restart().recoverAll()
  assert.equal(result.action, 'kept-error')
  assert.deepEqual(await notes(a.vault), [])
  assert.equal(await fsp.readFile(a.entry(FAMD), 'utf8'), '{"v":1,"new":"stroke"}')
})

const recordOf = async (a) => JSON.parse(await fsp.readFile(path.join(a.session.directory, 'session.json'), 'utf8'))

await test('the first edit after a pack is written down at once, not some seconds later', async () => {
  const a = await opened()
  await save(a.entry(FAMD), '{"v":1,"new":"stroke"}')
  await a.sessions.markEdited(a.file)
  await a.sessions.pack(a.file)
  assert.equal((await recordOf(a)).dirty, false)
  await save(a.entry(FAMD), '{"v":1,"new":"second stroke"}')
  await a.sessions.markEdited(a.file)
  assert.equal((await recordOf(a)).dirty, true)
})

await test('an edit two callers notice at once is on the disk when either of them returns', async () => {
  const a = await opened()
  const rename = fsp.rename
  let writing = false
  fsp.rename = async (from, to) => {
    if (to.endsWith('session.json')) { writing = true; await new Promise((resolve) => setTimeout(resolve, 300)) }
    return rename(from, to)
  }
  let recorded
  try {
    // The timer notices the removal first and is still writing it down when the editor reports it.
    await fsp.unlink(a.entry(PICTURE))
    const timer = a.sessions.markEdited(a.file)
    while (!writing) await new Promise((resolve) => setImmediate(resolve))
    await a.sessions.markEdited(a.file)
    recorded = await recordOf(a)
    await timer
  } finally { fsp.rename = rename }
  assert.equal(recorded.dirty, true)
  assert.equal(PICTURE in recorded.unpacked, false)
})

await test('a picture removed while the note is written, then killed: it stays removed', async () => {
  const a = await opened()
  await save(a.entry(FAMD), '{"v":1,"new":"stroke"}')
  await a.sessions.markEdited(a.file)
  const undo = afterArchive(a.file, () => fsp.unlink(a.entry(PICTURE)))
  try { await a.sessions.pack(a.file) } finally { undo() }
  await a.sessions.markEdited(a.file)
  assert.equal(PICTURE in (await recordOf(a)).unpacked, false)
  await a.restart().recoverAll()
  const after = await hashes(a.file)
  assert.equal(PICTURE in after, false)
  assert.equal(after[FAMD], sha(utf8('{"v":1,"new":"stroke"}')))
  assert.deepEqual(await notes(a.vault), ['Alles.fanote'])
})

await test('a slow write of session.json never ends up over a newer one', async () => {
  const a = await opened()
  const rename = fsp.rename
  let slow = true
  fsp.rename = async (from, to) => {
    if (to.endsWith('session.json') && slow) { slow = false; await new Promise((resolve) => setTimeout(resolve, 300)) }
    return rename(from, to)
  }
  try {
    await save(a.entry(FAMD), '{"v":1,"new":"stroke"}')
    const first = a.sessions.markEdited(a.file)
    while (slow) await new Promise((resolve) => setImmediate(resolve))
    await fsp.unlink(a.entry(PICTURE))
    await Promise.all([first, a.sessions.markEdited(a.file)])
  } finally { fsp.rename = rename }
  const { unpacked } = await recordOf(a)
  assert.equal(PICTURE in unpacked || FAMD in unpacked, false)
})

for (const name of [PICTURE, SIDE, FAMD]) {
  await test(`${name} removed, then killed at once: it stays removed`, async () => {
    const a = await opened()
    let recorded = null
    await a.sessions.removeEntry(a.file, name, async () => { recorded = await recordOf(a); await fsp.unlink(a.entry(name)) })
    assert.equal(name in recorded.unpacked, false, 'written down before the file goes')
    await fsp.writeFile(path.join(a.session.directory, 'session.json'), JSON.stringify(recorded))
    await a.restart().recoverAll()
    assert.equal(name in await hashes(a.file), false)
    assert.deepEqual(await notes(a.vault), ['Alles.fanote'])
  })
}

await test('a clock set back and a reused inode: shortened text stays shortened', async () => {
  const a = await opened({ [MD]: utf8(LONG_TEXT) }, 'markdown')
  const info = await fsp.stat(a.entry(MD))
  // The same inode with an older time, as two quick saves after the clock was set back can leave it.
  await a.sessions.saveEntry(a.file, MD, async () => {
    await fsp.truncate(a.entry(MD), 5_000)
    await fsp.utimes(a.entry(MD), info.mtimeMs / 1000 - 3_600, info.mtimeMs / 1000 - 3_600)
  })
  await a.restart().recoverAll()
  assert.equal((await hashes(a.file))[MD], sha(utf8(LONG_TEXT.slice(0, 5_000))))
  assert.deepEqual(await notes(a.vault), ['Alles.fanote'])
})

await test('the same for text that was emptied, killed before anything says so', async () => {
  const a = await opened({ [MD]: utf8(LONG_TEXT) }, 'markdown')
  const info = await fsp.stat(a.entry(MD))
  await fsp.truncate(a.entry(MD), 0)
  await fsp.utimes(a.entry(MD), info.mtimeMs / 1000 - 3_600, info.mtimeMs / 1000 - 3_600)
  await a.restart().recoverAll()
  assert.equal((await hashes(a.file))[MD], sha(utf8('')))
  assert.deepEqual(await notes(a.vault), ['Alles.fanote'])
})

await test('the same, noticed only with the mark of the edit', async () => {
  const a = await opened({ [MD]: utf8(LONG_TEXT) }, 'markdown')
  const info = await fsp.stat(a.entry(MD))
  // The same inode with an older time, as two quick saves after the clock was set back can leave it.
  {
    await fsp.truncate(a.entry(MD), 5_000)
    await fsp.utimes(a.entry(MD), info.mtimeMs / 1000 - 3_600, info.mtimeMs / 1000 - 3_600)
  }
  await a.sessions.markEdited(a.file)
  await a.restart().recoverAll()
  assert.equal((await hashes(a.file))[MD], sha(utf8(LONG_TEXT.slice(0, 5_000))))
  assert.deepEqual(await notes(a.vault), ['Alles.fanote'])
})

await test('a picture taken from the other side in a save, then zeroed by a power cut: it comes back', async () => {
  const a = await opened()
  const newer = { ...CONTENT, [PICTURE]: new Uint8Array(randomBytes(9_000)) }
  await makeArchive(a.file, newer, 'pdf')
  await save(a.entry(FAMD), '{"v":1,"new":"stroke"}')
  await a.sessions.markEdited(a.file)
  await a.sessions.pack(a.file)
  assert.equal(sha(await fsp.readFile(a.entry(PICTURE))), sha(newer[PICTURE]), 'the other side\'s picture is in the working copy')
  const info = await fsp.stat(a.entry(PICTURE))
  const handle = await fsp.open(a.entry(PICTURE), 'r+')
  await handle.write(Buffer.alloc(4_904), 0, 4_904, 4_096)
  await handle.close()
  await fsp.utimes(a.entry(PICTURE), info.mtimeMs / 1000, info.mtimeMs / 1000)
  await a.restart().recoverAll()
  const after = await hashes(a.file)
  assert.equal(after[PICTURE], sha(newer[PICTURE]))
  assert.equal(after[FAMD], sha(utf8('{"v":1,"new":"stroke"}')))
  assert.deepEqual(await notes(a.vault), ['Alles.fanote'])
})

await test('file times rounded by the file system, then a power cut: no file counts as saved', async () => {
  const a = await opened()
  for (const name of [PICTURE, FAMD]) {
    const seconds = Math.floor((await fsp.stat(a.entry(name))).mtimeMs / 1000)
    await fsp.utimes(a.entry(name), seconds, seconds)
  }
  await a.sessions.markEdited(a.file)
  for (const name of [PICTURE, FAMD]) {
    const { mtimeMs } = await fsp.stat(a.entry(name))
    await fsp.truncate(a.entry(name), 0)
    await fsp.utimes(a.entry(name), mtimeMs / 1000, mtimeMs / 1000)
  }
  await a.restart().recoverAll()
  const after = await hashes(a.file)
  for (const name of [PICTURE, FAMD]) assert.equal(after[name], sha(CONTENT[name]))
  assert.deepEqual(await notes(a.vault), ['Alles.fanote'])
})

await test('killed after the archive was replaced, with newer ink here and a picture from sync in it: both are kept', async () => {
  const a = await opened()
  const recordFile = path.join(a.session.directory, 'session.json')
  const newer = { ...CONTENT, [PICTURE]: new Uint8Array(randomBytes(9_000)) }
  await makeArchive(a.file, newer, 'pdf')
  await save(a.entry(FAMD), '{"v":1,"new":"stroke"}')
  await a.sessions.markEdited(a.file)
  // The kill comes right after the rename of the archive: nothing after it happened.
  let left = null
  const undo = afterArchive(a.file, async () => { left = await fsp.readFile(recordFile); throw Object.assign(new Error('killed'), { code: 'EIO' }) })
  try { await a.sessions.pack(a.file).catch(() => {}) } finally { undo() }
  await fsp.writeFile(recordFile, left)
  await save(a.entry(FAMD), '{"v":1,"new":"later stroke"}')
  await a.restart().recoverAll()
  const after = await hashes(a.file)
  assert.equal(after[FAMD], sha(utf8('{"v":1,"new":"later stroke"}')))
  assert.equal(after[PICTURE], sha(newer[PICTURE]))
  assert.deepEqual(await notes(a.vault), ['Alles.fanote'])
})

await test('killed after the archive was replaced, with the ink undone to what the note was opened with: the undo is kept', async () => {
  const a = await opened()
  const recordFile = path.join(a.session.directory, 'session.json')
  await save(a.entry(FAMD), '{"v":1,"new":"stroke"}')
  await a.sessions.markEdited(a.file)
  // The kill comes right after the rename of the archive: nothing after it happened.
  let left = null
  const undo = afterArchive(a.file, async () => { left = await fsp.readFile(recordFile); throw Object.assign(new Error('killed'), { code: 'EIO' }) })
  try { await a.sessions.pack(a.file).catch(() => {}) } finally { undo() }
  await fsp.writeFile(recordFile, left)
  await save(a.entry(FAMD), CONTENT[FAMD])
  await a.restart().recoverAll()
  const after = await hashes(a.file)
  assert.equal(after[FAMD], sha(CONTENT[FAMD]))
  assert.equal(after[PICTURE], sha(CONTENT[PICTURE]))
  assert.deepEqual(await notes(a.vault), ['Alles.fanote'])
})

await test('the archive is synced to the disk before it takes the place of the note, and the folder after it', async () => {
  const a = await opened()
  const events = []
  const open = fsp.open
  const rename = fs.renameSync
  fsp.open = async (target, ...rest) => {
    const handle = await open(target, ...rest)
    const sync = handle.sync.bind(handle)
    handle.sync = async () => { events.push(`sync ${path.resolve(target) === a.vault ? 'folder' : path.dirname(target) === a.vault ? 'temp' : 'other'}`); return sync() }
    return handle
  }
  // The finished file gets the name of the note (replace-read-worker.cjs).
  fs.renameSync = (from, to) => { if (to === a.file) events.push('name'); return rename(from, to) }
  try {
    await save(a.entry(FAMD), '{"v":1,"new":"stroke"}')
    events.length = 0
    await a.sessions.pack(a.file)
  } finally {
    fsp.open = open
    fs.renameSync = rename
  }
  // First session.json says which archive is about to be written (other), then the archive itself.
  assert.deepEqual(events.slice(0, 4), ['sync other', 'sync temp', 'name', 'sync folder'])
})

// ---- session.json of the versions before the stamps (up to 2026.12.2-beta.4) ------------------------------------
/** Leaves session.json as those versions wrote it: `files` is the last file state they noticed. */
const asOlderVersion = async (a, change = () => {}) => {
  const record = await recordOf(a)
  delete record.unpacked
  delete record.pending
  change(record)
  await fsp.writeFile(path.join(a.session.directory, 'session.json'), JSON.stringify(record))
}
const stateOf = (info) => ({ size: info.size, mtimeMs: info.mtimeMs, ino: info.ino })

for (const how of Object.keys(DAMAGE)) {
  for (const part of PARTS) {
    // A missing part could as well have been removed: that version wrote a removal down later, or never.
    const back = how !== 'missing' || part === PDF
    await test(`older session.json, ${part} ${how}: ${back ? 'the part comes back' : 'taken as removed'}, the edit is saved`, async () => {
      const a = await opened()
      const edited = part === FAMD ? SIDE : FAMD
      const change = utf8('{"v":1,"new":"stroke"}')
      await save(a.entry(edited), change)
      await a.sessions.markEdited(a.file)
      await asOlderVersion(a)
      await damage(a.entry(part), how)
      await a.restart().recoverAll()
      const after = await hashes(a.file)
      const expected = { ...CONTENT, [edited]: change }
      if (!back) delete expected[part]
      for (const name of PARTS) assert.equal(after[name], expected[name] && sha(expected[name]), name)
      assert.deepEqual(await notes(a.vault), ['Alles.fanote'])
      assert.deepEqual(await fsp.readdir(a.work), [])
    })
  }
}
const ZEROED = Uint8Array.from(CONTENT[PICTURE])
ZEROED.fill(0, 4096, 8192)
/** Edits that look like damage; `when` is the time of the save, as the clock showed it. */
const LIKE_DAMAGE = { 'the end of the text deleted': [MD, utf8(LONG_TEXT.slice(0, 5_000))], 'a picture with a block of zeros': [PICTURE, ZEROED], 'the text emptied': [MD, utf8('')] }
for (const [what, [name, data]] of Object.entries(LIKE_DAMAGE)) {
  for (const when of ['now', 'an hour back', 'a second back']) {
    for (const recorded of [true, false]) {
      await test(`older session.json, ${what}, clock ${when}, ${recorded ? 'written down' : 'killed before that'}: the edit is kept`, async () => {
        const a = await opened({ [MD]: utf8(LONG_TEXT), [PICTURE]: CONTENT[PICTURE] }, 'markdown')
        const target = a.entry(name)
        const unpacked = await fsp.stat(target)
        // File times move in steps of up to 10 ms.
        await new Promise((resolve) => setTimeout(resolve, 20))
        await save(target, data)
        const back = { now: 0, 'an hour back': 3_600_000, 'a second back': 1_000 }[when]
        if (back) await fsp.utimes(target, (unpacked.mtimeMs - back) / 1000, (unpacked.mtimeMs - back) / 1000)
        const info = await fsp.stat(target)
        await a.sessions.markEdited(a.file)
        // Not written down: the old state stands, and the file system gave the same inode again.
        await asOlderVersion(a, (record) => { record.fileState[name] = recorded ? stateOf(info) : { ...stateOf(unpacked), ino: info.ino } })
        await a.restart().recoverAll()
        assert.equal((await hashes(a.file))[name], sha(data))
        assert.deepEqual(await notes(a.vault), ['Alles.fanote'])
      })
    }
  }
}

await test('older session.json, the time put back in whole milliseconds, a little below it by rounding: still the same file', async () => {
  const from = 1_797_927_948_970
  const original = CONTENT[PICTURE]
  const verdict = (mtimeMs) => judgeOlderEntry({
    name: PICTURE, data: original.subarray(0, 6_000), recorded: { size: original.length, mtimeMs: from + 11.999, ino: 7 }, current: { size: 6_000, mtimeMs, ino: 7 },
    unpacking: { from, to: from + 20 }, required: false, original: async () => original,
  })
  assert.equal(await verdict(from + 10.999), 'lost')
  assert.equal(await verdict(from + 10.9), 'edit')
})

// File times in whole seconds, the inode used again: two saves in the second in which the note was opened. The first one,
// as long as the original, is written down; the second one is the text without its end. It looks like a cut off file.
await test('older session.json, whole seconds, two saves in the second of the opening: the shortened text is kept', async () => {
  const a = await opened({ [MD]: utf8(LONG_TEXT) }, 'markdown')
  const target = a.entry(MD)
  const second = Math.floor((await fsp.stat(target)).mtimeMs / 1000)
  const short = utf8(LONG_TEXT.slice(0, 5_000))
  await save(target, short)
  await fsp.utimes(target, second, second)
  const info = await fsp.stat(target)
  await a.sessions.markEdited(a.file)
  await asOlderVersion(a, (record) => { record.fileState[MD] = { size: utf8(LONG_TEXT).length, mtimeMs: second * 1000, ino: info.ino } })
  await a.restart().recoverAll()
  const kept = []
  for (const note of await notes(a.vault)) kept.push((await hashes(path.join(a.vault, note)))[MD])
  assert.ok(kept.includes(sha(short)), 'the edit is in a note')
  assert.ok(kept.includes(sha(utf8(LONG_TEXT))), 'and the version before it as well')
})

rmSync(scratch, { recursive: true, force: true })
for (const [state, name, error] of results) if (state === 'FAIL' || process.argv.includes('--verbose')) console.log(`${state} ${name}${error ? `\n     ${String(error.message).split('\n')[0]}` : ''}`)
const failed = results.filter(([state]) => state === 'FAIL').length
console.log(`${results.length - failed}/${results.length} passed`)
process.exit(failed ? 1 : 0)
