// The list of old note names (`.fanotes/fanote-aliases.json`, electron/fanote-aliases.cjs, docs/FANOTE_FORMAT.md 2.5):
// every converted and every imported note is in it before its old file goes, also after a kill at any point; an old name
// stays with the first note; a list that cannot be read is never written over and stops the run before the first archive;
// a killed run never leaves the old name with an older text; two devices (real sync engine, real server
// module) and a sync that writes in the middle lose no entry; 5,000 notes. Synthetic data in temp directories only.
// Run: node scripts/check-fanote-aliases.mjs [--bench]  (ONLY=<part of a name>: these tests)
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createServer as createHttpServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { buildVault, T0, walkFiles, write } from './lib/old-format-vault.mjs'

const require = createRequire(import.meta.url)
const fsp = require('node:fs/promises')
const { createConverter } = require('../electron/fanote-convert.cjs')
const { createImporter } = require('../electron/fanote-import.cjs')
const { createSyncHost } = require('../electron/sync.cjs')
const { ALIASES_PATH, updateAliases } = require('../electron/fanote-aliases.cjs')
const { core, placeholderPreviewPdf, PLACEHOLDER_PREVIEW_SOURCE, readFanoteFile } = require('../electron/fanote-store.cjs')

const scratch = fs.mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), 'fanote-aliases-'))
const settings = { appVersion: 'test', deviceName: 'Testgerät', now: () => T0 + 86_400_000, settleMs: 0 }
const convertAll = (root, extra = {}, options = {}) => createConverter({ ...settings, ...extra }).convertVault(root, options)
const importAll = (root, extra = {}) => createImporter({ ...settings, ...extra }).run(root, { exclude: [] })
const WAYS = { conversion: convertAll, import: importAll }
let vaults = 0
const vault = async (files = {}) => {
  const root = path.join(scratch, `vault-${vaults += 1}`)
  await fsp.mkdir(root, { recursive: true })
  await add(root, files)
  return root
}
const add = async (root, files, age = 3) => { for (const [file, text] of Object.entries(files)) await write(root, file, Buffer.from(text), age) }
const native = async (root, file, text) => {
  const { bytes } = await core.writeFanote({
    kind: 'markdown', title: path.basename(file, '.fanote'), created: '2026-02-01T00:00:00.000Z', modified: '2026-02-01T00:00:00.000Z', generator: { app: 'FaNotes', version: 'x', platform: 'linux' },
    entries: new Map([['note.md', Buffer.from(text)], ['preview.pdf', placeholderPreviewPdf()]]), preview: { source: PLACEHOLDER_PREVIEW_SOURCE },
  })
  await write(root, file, bytes, 1)
}
const listFile = (root) => path.join(root, ...ALIASES_PATH.split('/'))
const aliasesOf = (root) => (fs.existsSync(listFile(root)) ? JSON.parse(fs.readFileSync(listFile(root), 'utf8')).aliases : {})
const exists = (root, file) => fs.existsSync(path.join(root, file))

const results = []
const test = async (name, body) => {
  if (process.env.ONLY && !name.includes(process.env.ONLY)) return
  const started = Date.now()
  try { await body(); results.push(['PASS', `${name} (${Date.now() - started} ms)`]) } catch (error) { results.push(['FAIL', name, error]) }
}
/** Replaces one function of node:fs/promises, which the modules under test share, while `body` runs. */
const patched = async (name, make, body) => {
  const original = fsp[name]
  fsp[name] = make(original.bind(fsp))
  try { return await body() } finally { fsp[name] = original }
}

/** On Windows a virus scanner, the sync or a reader keeps the list open for a moment, and replacing or reading it fails until then. */
const busyOnWindows = async (each, body) => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')
  const busy = (code) => Object.assign(new Error(`${code}: the list is open elsewhere`), { code, errno: -1, syscall: 'rename' })
  Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
  try {
    let renames = 0
    let reads = 0
    return await patched('rename', (rename) => async (from, to) => {
      if (String(to).endsWith('fanote-aliases.json') && (renames += 1) % 4) { await each(renames); throw busy('EPERM') }
      return rename(from, to)
    }, () => patched('readFile', (readFile) => async (file, ...rest) => {
      if (String(file).endsWith('fanote-aliases.json') && (reads += 1) % 5 === 0) throw busy('EBUSY')
      return readFile(file, ...rest)
    }, body))
  } finally { Object.defineProperty(process, 'platform', platform) }
}

await test('Windows: a list that is open elsewhere for a moment is waited for, and what the sync writes then stays', async () => {
  const root = await vault()
  await updateAliases(root, [{ from: 'A.md', to: 'A.fanote' }])
  let synced = false
  const answer = await busyOnWindows(async () => {
    if (synced) return
    synced = true
    fs.writeFileSync(listFile(root), JSON.stringify({ v: 1, aliases: { 'A.md': 'A.fanote', 'Fern.md': 'Fern.fanote' } }))
  }, () => updateAliases(root, [{ from: 'B.md', to: 'B.fanote' }]))
  assert.deepEqual(answer, [true])
  assert.deepEqual(aliasesOf(root), { 'A.md': 'A.fanote', 'B.md': 'B.fanote', 'Fern.md': 'Fern.fanote' })
  assert.deepEqual(fs.readdirSync(path.dirname(listFile(root))), ['fanote-aliases.json'], 'nothing is left beside it')
})

for (const [way, run] of Object.entries(WAYS)) {
  await test(`${way}: Windows, the list is open elsewhere again and again: every note goes all the same`, async () => {
    const root = await vault({ 'Bio/X.md': '# X\n', 'Y.md': '# Y\n', 'Z.md': '# Z\n' })
    await busyOnWindows(async () => {}, () => run(root))
    assert.deepEqual(aliasesOf(root), { 'Bio/X.md': 'Bio/X.fanote', 'Y.md': 'Y.fanote', 'Z.md': 'Z.fanote' })
    for (const old of ['Bio/X.md', 'Y.md', 'Z.md']) assert.equal(exists(root, old), false, old)
  })

  await test(`${way}: every note is in the list, also when only its ending changed`, async () => {
    const root = await vault({ 'Bio/X.md': '# X\n', 'Bio/Y.markdown': '# Y\n', 'Z.pdf': '%PDF-1.4\n%%EOF\n', 'Dup.md': '# Dup\n', 'Dup.pdf': '%PDF-1.4\n%%EOF\n' })
    await run(root)
    const list = aliasesOf(root)
    assert.deepEqual(Object.keys(list), ['Bio/X.md', 'Bio/Y.markdown', 'Dup.md', 'Dup.pdf', 'Z.pdf'])
    assert.deepEqual([list['Bio/X.md'], list['Bio/Y.markdown'], list['Dup.md'], list['Z.pdf']], ['Bio/X.fanote', 'Bio/Y.fanote', 'Dup.fanote', 'Z.fanote'])
    assert.notEqual(list['Dup.pdf'], 'Dup.fanote')
    for (const archive of Object.values(list)) assert.ok(exists(root, archive), archive)
    assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(listFile(root), 'utf8'))), ['v', 'aliases'], 'the format the tablet reads')
  })

  await test(`${way}: the entry is on the disk before the old file goes`, async () => {
    const root = await vault({ 'Bio/X.md': '# X\n', 'Bio/Y.md': '# Y\n' })
    const seen = []
    const look = (original) => async (from, ...rest) => {
      const file = path.relative(root, String(from)).split(path.sep).join('/')
      if (/^Bio\/[XY]\.md$/u.test(file)) seen.push([file, aliasesOf(root)[file]])
      return original(from, ...rest)
    }
    await patched('rename', look, () => patched('unlink', look, () => run(root)))
    assert.deepEqual(seen, [['Bio/X.md', 'Bio/X.fanote'], ['Bio/Y.md', 'Bio/Y.fanote']])
  })

  const RUNS = way === 'conversion' ? { stragglers: true } : {}
  const quiet = (root) => fs.readdirSync(root, { recursive: true }).map(String).filter((file) => file.endsWith('.fanote')).sort()
  /** The list is as it was, nothing was converted and nothing was made up beside the old files. */
  const untouched = (root, content) => {
    assert.equal(fs.readFileSync(listFile(root), 'utf8'), content)
    assert.deepEqual(fs.readdirSync(path.join(root, '.fanotes')).filter((file) => file.startsWith('fanote-aliases')), ['fanote-aliases.json'], 'not set aside either: the sync would delete it everywhere')
    assert.deepEqual(quiet(root), [])
    assert.ok(exists(root, 'X.md') && exists(root, 'Y.md'))
  }
  const OTHERS = { 'Alt.md': 'Alt.fanote' }

  for (const [what, content] of [['damaged', '{"v":1,"aliases":{"Alt.md":"Alt.fan'], ['empty', ''], ['newer', '{"v":2,"aliases":{"Alt.md":{"archive":"Alt.fanote"}}}']]) {
    await test(`${way}: a ${what} list stops the run before the first archive, is never written over, and the next run goes on`, async () => {
      const root = await vault({ 'X.md': '# X\n', 'Y.md': '# Y\n', [ALIASES_PATH]: content })
      for (let round = 0; round < 3; round += 1) {
        await assert.rejects(run(root, {}, RUNS), { code: 'aliases-unreadable' })
        untouched(root, content)
      }
      if (way === 'conversion') await assert.rejects(createConverter(settings).preflight(root), { code: 'aliases-unreadable' }, 'the account is not claimed for it either')
      // The sync brought the whole list back.
      fs.writeFileSync(listFile(root), JSON.stringify({ v: 1, aliases: OTHERS }))
      await run(root, {}, RUNS)
      assert.deepEqual(aliasesOf(root), { ...OTHERS, 'X.md': 'X.fanote', 'Y.md': 'Y.fanote' })
      assert.deepEqual(quiet(root), ['X.fanote', 'Y.fanote'])
    })
  }

  await test(`${way}: a list that cannot be read right now is not taken for a missing one`, async () => {
    const content = JSON.stringify({ v: 1, aliases: OTHERS })
    const root = await vault({ 'X.md': '# X\n', 'Y.md': '# Y\n', [ALIASES_PATH]: content })
    await patched('readFile', (original) => async (file, ...rest) => {
      if (String(file) === listFile(root)) throw Object.assign(new Error('locked'), { code: 'EBUSY' })
      return original(file, ...rest)
    }, () => assert.rejects(run(root), { code: 'aliases-unreadable' }))
    untouched(root, content)
    await run(root)
    assert.deepEqual(aliasesOf(root), { ...OTHERS, 'X.md': 'X.fanote', 'Y.md': 'Y.fanote' })
  })

  for (const [what, breaks] of [
    ['gets damaged', (root) => { fs.writeFileSync(listFile(root), '{"v":1,"aliases":{"Alt.md":"Alt.fan') }],
    ['cannot be written', null],
  ]) {
    await test(`${way}: a list that ${what} during the run ends it unfinished: no old file goes without its alias, no "X (2)" later`, async () => {
      const root = await vault({ 'X.md': '# X\n', 'Y.md': '# Y\n', 'Z.md': '# Z\n', [ALIASES_PATH]: JSON.stringify({ v: 1, aliases: OTHERS }) })
      let archives = 0
      await patched('open', (original) => async (file, ...rest) => {
        if (!breaks && String(file).startsWith(`${listFile(root)}.`) && archives > 1) throw Object.assign(new Error('read-only'), { code: 'EROFS' })
        return original(file, ...rest)
      }, () => patched('rename', (original) => async (from, to) => {
        const done = await original(from, to)
        // The second note's archive is there, its old file not gone yet.
        if (String(to).endsWith('.fanote') && !String(to).includes('.fanotes') && (archives += 1) === 2) breaks?.(root)
        return done
      }, () => patched('link', (original) => async (from, to) => {
        const done = await original(from, to)
        if (String(to).endsWith('.fanote') && !String(to).includes('.fanotes') && (archives += 1) === 2) breaks?.(root)
        return done
      }, () => assert.rejects(run(root), { code: 'aliases-unreadable' }))))
      const left = ['X', 'Y', 'Z'].filter((name) => exists(root, `${name}.md`))
      assert.equal(left.length, 2, `the first note is done, ${left} are not`)
      if (breaks) assert.equal(fs.readFileSync(listFile(root), 'utf8'), '{"v":1,"aliases":{"Alt.md":"Alt.fan')
      const [first] = ['X', 'Y', 'Z'].filter((name) => !left.includes(name))
      if (breaks) fs.writeFileSync(listFile(root), JSON.stringify({ v: 1, aliases: { ...OTHERS, [`${first}.md`]: `${first}.fanote` } }))
      await run(root)
      assert.deepEqual(aliasesOf(root), { ...OTHERS, 'X.md': 'X.fanote', 'Y.md': 'Y.fanote', 'Z.md': 'Z.fanote' })
      assert.deepEqual(quiet(root).filter((file) => !file.startsWith('.fanotes')), ['X.fanote', 'Y.fanote', 'Z.fanote'])
    })
  }

  await test(`${way}: killed, the old note is edited, the run goes on: the old name leads to the edited text`, async () => {
    const script = fileURLToPath(new URL(way === 'import' ? './check-fanote-import.mjs' : './check-fanote-convert.mjs', import.meta.url))
    let both = 0
    for (let n = 1; n <= 14; n += 1) {
      for (const fn of ['rename', 'link', 'unlink']) {
        const root = await vault({ 'X.md': '# X\n\nVersion 1\n' })
        const child = spawnSync(process.execPath, [script, '--child', root, JSON.stringify({ fn, n, when: 'after' })], { env: { ...process.env, TMPDIR: scratch } })
        if (child.signal !== 'SIGKILL') continue
        if (!exists(root, 'X.md')) continue
        if (exists(root, 'X.fanote')) both += 1
        // Saved in place, or as a new file (the app): the backup is a hard link of the first.
        if (n % 2) fs.rmSync(path.join(root, 'X.md'))
        fs.writeFileSync(path.join(root, 'X.md'), '# X\n\nVersion 2\n')
        const then = new Date(T0 - 60_000)
        fs.utimesSync(path.join(root, 'X.md'), then, then)
        await run(root)
        assert.ok(!exists(root, 'X.md'), `${fn} ${n}`)
        const target = aliasesOf(root)['X.md']
        const text = target ? Buffer.from((await readFanoteFile(path.join(root, target)).then(({ archive }) => archive.readAll())).get('note.md')).toString() : 'no alias'
        assert.equal(text, '# X\n\nVersion 2\n', `${fn} ${n}: X.md -> ${target} of ${quiet(root)}`)
      }
    }
    assert.ok(both > 0, 'the kill left the finished archive beside the old file at least once')
  })

  await test(`${way}: an entry the sync writes in the middle survives`, async () => {
    const root = await vault({ 'X.md': '# X\n' })
    let once = false
    await patched('open', (original) => async (file, ...rest) => {
      // The new list is being written: the old one was read already.
      if (!once && String(file).startsWith(`${listFile(root)}.`)) { once = true; fs.writeFileSync(listFile(root), '{"v":1,"aliases":{"Tablet.md":"Tablet.fanote"}}') }
      return original(file, ...rest)
    }, () => run(root))
    assert.ok(once)
    assert.deepEqual(aliasesOf(root), { 'Tablet.md': 'Tablet.fanote', 'X.md': 'X.fanote' })
  })

  await test(`${way}: another note of the same name does not get the old name`, async () => {
    const root = await vault({ 'X.md': '# X\n\nErste\n' })
    await run(root)
    await add(root, { 'X.md': '# X\n\nZweite\n' }, 1)
    await run(root, {}, { stragglers: true })
    assert.equal((await walkFiles(root)).filter((file) => /^X.*\.fanote$/u.test(file)).length, 2)
    assert.deepEqual(aliasesOf(root), { 'X.md': 'X.fanote' }, 'it stays with the first')
    // The first one is gone and a third takes its place: the name leads to nobody rather than to the wrong note.
    for (const file of (await walkFiles(root)).filter((name) => name.endsWith('.fanote'))) fs.rmSync(path.join(root, file))
    await add(root, { 'X.md': '# X\n\nDritte\n' }, 0.5)
    await run(root, {}, { stragglers: true })
    assert.ok(exists(root, 'X.fanote'))
    assert.deepEqual(aliasesOf(root), {})
  })

  await test(`${way}: X.md beside another text X.fanote gets no alias, X.fanote keeps the name`, async () => {
    const root = await vault({ 'Alt.md': '# Alt\n' })
    await run(root)
    await native(root, 'X.fanote', '# Eine andere Notiz\n')
    await add(root, { 'X.md': '# X\n' }, 1)
    await run(root, {}, { stragglers: true })
    assert.deepEqual(aliasesOf(root), { 'Alt.md': 'Alt.fanote' })
  })

  await test(`${way}: a kill at any point leaves no note without its entry`, async () => {
    const wanted = path.join(scratch, `vault-${vaults += 1}`)
    await buildVault(wanted)
    await run(wanted)
    const script = fileURLToPath(new URL(way === 'import' ? './check-fanote-import.mjs' : './check-fanote-convert.mjs', import.meta.url))
    let killed = 0
    for (const fault of [{ fn: 'open', n: 9 }, { fn: 'open', n: 26 }, { fn: 'rename', n: 3 }, { fn: 'rename', n: 6 }, { fn: 'rename', n: 11 }, { fn: 'unlink', n: 1 }, { fn: 'unlink', n: 4 }, { fn: 'unlink', n: 9 }]) {
      for (const when of ['before', 'after']) {
        const root = path.join(scratch, `vault-${vaults += 1}`)
        await buildVault(root)
        const child = spawnSync(process.execPath, [script, '--child', root, JSON.stringify({ ...fault, when })], { env: { ...process.env, TMPDIR: scratch } })
        if (child.signal === 'SIGKILL') killed += 1
        const list = aliasesOf(root)
        for (const old of Object.keys(aliasesOf(wanted))) if (!exists(root, old)) assert.ok(list[old] && exists(root, list[old]), `${JSON.stringify(fault)} ${when}: ${old} -> ${list[old]}`)
        await run(root)
        assert.deepEqual(aliasesOf(root), aliasesOf(wanted), `${JSON.stringify(fault)} ${when}: like an uninterrupted run`)
      }
    }
    assert.ok(killed >= 12, `${killed} runs were killed`)
  })
}

await test('notes converted by an earlier version are added once, unless the archive is another note by now', async () => {
  const root = await vault({ 'Bleibt.md': '# Bleibt\n', 'Weg.md': '# Weg\n', 'Anders.md': '# Anders\n' })
  await convertAll(root)
  // As the earlier version left it: only numbered names were in the list, and the journal says nothing.
  const journalFile = path.join(root, '.fanotes/fanote-migration.json')
  const journal = JSON.parse(fs.readFileSync(journalFile, 'utf8'))
  for (const item of journal.items) delete item.alias
  fs.writeFileSync(journalFile, JSON.stringify(journal))
  fs.rmSync(listFile(root))
  fs.rmSync(path.join(root, 'Weg.fanote'))
  await native(root, 'Anders.fanote', '# Eine neue Notiz\n')
  await convertAll(root, {}, { stragglers: true })
  assert.deepEqual(aliasesOf(root), { 'Bleibt.md': 'Bleibt.fanote' })
  // A new note that is called like the deleted one does not get its name.
  await native(root, 'Weg.fanote', '# Noch eine neue Notiz\n')
  await convertAll(root, {}, { stragglers: true })
  assert.deepEqual(aliasesOf(root), { 'Bleibt.md': 'Bleibt.fanote' })
})

// A look that fails says nothing: nothing is decided with it.
const drive = (code) => Object.assign(new Error(code), { code, syscall: 'synthetic' })
await test('import: the list cannot be read once: that note waits, the others come in, and the next run brings it too', async () => {
  // Read 1 is the run's own look, 2 the one before the first note, 3 that for its entry.
  for (const failing of [2, 3]) {
    const at = await vault({ 'X.md': '# X\n', 'Y.md': '# Y\n', 'Z.md': '# Z\n' })
    let reads = 0
    const result = await patched('readFile', (original) => async (file, ...rest) => {
      if (String(file) === listFile(at) && (reads += 1) === failing) throw drive('EIO')
      return original(file, ...rest)
    }, () => importAll(at))
    assert.equal(result.left.length, 1, `read ${failing}`)
    assert.equal(result.imported, 2)
    const [{ path: waiting }] = result.left
    assert.ok(exists(at, waiting) && !exists(at, waiting.replace('.md', '.fanote')), 'it stays as it was')
    assert.equal(aliasesOf(at)[waiting], undefined)
    await importAll(at)
    assert.deepEqual(aliasesOf(at), { 'X.md': 'X.fanote', 'Y.md': 'Y.fanote', 'Z.md': 'Z.fanote' })
  }
})

await test('an archive that is not there for a moment (its share is away) is asked for again, not given up', async () => {
  const root = await vault({ 'S/A.md': '# A\n' })
  await convertAll(root)
  const journalFile = path.join(root, '.fanotes/fanote-migration.json')
  const journal = JSON.parse(fs.readFileSync(journalFile, 'utf8'))
  for (const item of journal.items) delete item.alias
  fs.writeFileSync(journalFile, JSON.stringify(journal))
  fs.rmSync(listFile(root))
  fs.renameSync(path.join(root, 'S'), path.join(scratch, 'away'))
  await convertAll(root, {}, { stragglers: true })
  assert.deepEqual(aliasesOf(root), {})
  fs.rmSync(path.join(root, 'S'), { recursive: true, force: true })
  fs.renameSync(path.join(scratch, 'away'), path.join(root, 'S'))
  await convertAll(root, {}, { stragglers: true })
  assert.deepEqual(aliasesOf(root), { 'S/A.md': 'S/A.fanote' })
})

await test('old files an earlier run could not delete go only once the entry is on disk, and an edited one keeps its name to itself', async () => {
  for (const later of ['same', 'damaged list', 'edited']) {
    const root = await vault({ 'X.md': '# X\n', 'X.famd': '# X\n', 'Y.md': '# Y\n' })
    await patched('unlink', (original) => async (file) => {
      if (String(file) === path.join(root, 'X.famd')) throw drive('EBUSY')
      return original(file)
    }, () => convertAll(root))
    assert.ok(exists(root, 'X.famd') && exists(root, 'X.fanote'), later)
    // As the earlier version left it: no entry, and the journal says nothing.
    const journalFile = path.join(root, '.fanotes/fanote-migration.json')
    const journal = JSON.parse(fs.readFileSync(journalFile, 'utf8'))
    assert.equal(journal.items.find((item) => item.mainPath === 'X.md').failedAt, 'verified')
    if (later !== 'edited') {
      for (const item of journal.items) delete item.alias
      fs.writeFileSync(journalFile, JSON.stringify(journal))
      fs.rmSync(listFile(root))
    }
    if (later === 'damaged list') {
      fs.writeFileSync(listFile(root), '{"v":1,"ali')
      await convertAll(root, {}, { stragglers: true }).catch((error) => { if (error.code !== 'aliases-unreadable') throw error })
      assert.ok(exists(root, 'X.famd') && exists(root, 'X.fanote'), 'it stays, and gets no second archive')
      assert.equal(fs.readFileSync(listFile(root), 'utf8'), '{"v":1,"ali')
      fs.rmSync(listFile(root))
    }
    // An old version of the note, put back and edited.
    if (later === 'edited') await add(root, { 'X.md': '# X\n\nEdited\n' })
    let seen
    await patched('unlink', (original) => async (file) => {
      if (String(file) === path.join(root, 'X.famd')) seen = aliasesOf(root)['X.md']
      return original(file)
    }, () => convertAll(root, {}, { stragglers: true }))
    assert.ok(!exists(root, 'X.md') && !exists(root, 'X.famd'), later)
    if (later === 'edited') {
      assert.notEqual(aliasesOf(root)['X.md'], 'X.fanote', 'the archive has the text before the edit')
      const items = JSON.parse(fs.readFileSync(journalFile, 'utf8')).items.filter((item) => item.target === 'X.fanote')
      assert.deepEqual(items.map((item) => item.alias), [false], 'finishFailed gave the name up itself')
    }
    else {
      assert.equal(seen, 'X.fanote', `${later}: before the delete`)
      assert.deepEqual(aliasesOf(root), { 'X.md': 'X.fanote', 'Y.md': 'Y.fanote' })
    }
  }
})

await test('converting back takes the entries out, those of other notes stay', async () => {
  const root = await vault({ 'A.md': '# A\n', 'B.md': '# B\n', [ALIASES_PATH]: '{"v":1,"aliases":{"Tablet.md":"Tablet.fanote"}}' })
  const { migrationId } = await convertAll(root)
  assert.equal(Object.keys(aliasesOf(root)).length, 3)
  await createConverter(settings).revertVault(root, migrationId)
  assert.deepEqual(aliasesOf(root), { 'Tablet.md': 'Tablet.fanote' })
})

// Two devices --------------------------------------------------------------------------------------------------------
globalThis.window = Object.assign(Object.create(null), {
  setTimeout: (...args) => setTimeout(...args), clearTimeout: (...args) => clearTimeout(...args), addEventListener: () => undefined, removeEventListener: () => undefined,
  fanotes: { platform: 'test' }, location: { origin: 'http://127.0.0.1' },
})
process.env.FANOTES_SYNC_DIR = path.join(scratch, 'server')
const originalLog = console.log
console.log = (...args) => { if (typeof args[0] === 'string' && args[0].startsWith('{"time"')) return; originalLog(...args) }
let handleSyncRequest = null
const server = createHttpServer(async (request, response) => {
  if (await handleSyncRequest(request, response, new URL(request.url, 'http://localhost'))) return
  response.writeHead(404)
  response.end()
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const origin = `http://127.0.0.1:${server.address().port}`
process.env.FANOTES_PUBLIC_ORIGIN = origin
;({ handleSyncRequest } = await import('../../fanotes-site/sync-api.mjs'))
const nodeFetch = globalThis.fetch
globalThis.fetch = (input, init = {}) => nodeFetch(input, { ...init, headers: { 'accept-language': 'de-CH,de;q=0.9', ...Object.fromEntries(new Headers(init.headers)) } })
const vite = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false, watch: null } })
const { SyncApi } = await vite.ssrLoadModule('/src/lib/sync/api.ts')
const { SyncEngine } = await vite.ssrLoadModule('/src/lib/sync/engine.ts')
const device = async (name) => {
  const root = await vault()
  const userData = path.join(scratch, `userdata-${name}`)
  fs.mkdirSync(userData)
  const host = createSyncHost({ vaultRoot: async () => root, userDataDirectory: userData, safeStorage: { isEncryptionAvailable: () => false }, trashItem: async (target) => { fs.rmSync(target, { recursive: true, force: true }) } })
  const engine = new SyncEngine(new SyncApi(origin))
  engine.attach(host, { platform: 'linux', deviceName: () => name, automatic: () => false, vaultSync: () => true, setVaultSync: () => {}, mergeBases: true, appVersion: () => '2026.12.1' })
  await engine.start()
  return { root, engine }
}
const sync = async (...devices) => {
  for (const { engine } of devices) {
    await engine.syncNow('manual')
    assert.equal(engine.getState().status, 'idle', engine.getState().error)
  }
}

await test('two devices that write the list at the same time keep every entry, also of a list nobody had before', async () => {
  const A = await device('Laptop')
  const B = await device('PC')
  await A.engine.register('aliases-1@example.com', 'korrektes pferd batterie')
  await B.engine.login('aliases-1@example.com', 'korrektes pferd batterie')
  A.engine.vaultSyncChanged()
  B.engine.vaultSyncChanged()
  await sync(A, B)
  const pairs = (from, count) => Array.from({ length: count }, (_, index) => ({ from: `${from}/${index}.md`, to: `${from}/${index}.fanote` }))
  let expected = []
  for (const round of ['Erste', 'Zweite', 'Dritte']) {
    const mine = pairs(`${round} A`, 40)
    const theirs = pairs(`${round} B`, 40)
    const both = { from: `${round}/Beide.md`, to: `${round}/Beide.fanote` }
    await updateAliases(A.root, [...mine, both])
    await updateAliases(B.root, [...theirs, both])
    // Whoever syncs first, and again while the other is not done yet.
    await sync(...(round === 'Zweite' ? [B, A, B] : [A, B, A]))
    expected = [...expected, ...mine, ...theirs, both]
    const wanted = Object.fromEntries(expected.map(({ from, to }) => [from, to]))
    assert.deepEqual({ ...aliasesOf(A.root) }, wanted, `${round}: A`)
    assert.deepEqual({ ...aliasesOf(B.root) }, wanted, `${round}: B`)
  }
  // One device takes entries out (converted back) while the other adds: both changes hold.
  await updateAliases(A.root, [{ from: 'Erste A/0.md', to: 'Erste A/0.fanote', drop: true }])
  await updateAliases(B.root, [{ from: 'Neu.md', to: 'Neu.fanote' }])
  await sync(A, B, A)
  for (const { root } of [A, B]) {
    assert.equal(Object.keys(aliasesOf(root)).length, expected.length)
    assert.equal(aliasesOf(root)['Neu.md'], 'Neu.fanote')
    assert.deepEqual((await walkFiles(root)).filter((file) => file.includes('Konflikt')), [])
  }
})
await vite.close()
server.close()
server.closeAllConnections?.()

// Size ---------------------------------------------------------------------------------------------------------------
await test('5,000 notes: size, and the time of one entry', async () => {
  const root = await vault()
  const path_ = (index) => `Gymnasium/3. Semester/Biologie und Chemie/Kapitel ${index % 40}/Zusammenfassung ${index}`
  const change = (index) => ({ from: `${path_(index)}.md`, to: `${path_(index)}.fanote` })
  await updateAliases(root, Array.from({ length: 4900 }, (_, index) => change(index)))
  const started = performance.now()
  for (let index = 4900; index < 5000; index += 1) assert.deepEqual(await updateAliases(root, [change(index)]), [true])
  const each = (performance.now() - started) / 100
  const { size } = fs.statSync(listFile(root))
  assert.equal(Object.keys(aliasesOf(root)).length, 5000)
  results.push(['INFO', `5,000 notes: ${(size / 1024).toFixed(0)} KB, ${each.toFixed(1)} ms for one more entry at the end`])
  // Files of `.fanotes/` merge up to 4 MB (metaMerge.ts); the runner may be slow, a rewrite per note must still be cheap.
  assert.ok(size < 1024 * 1024, `${size} bytes`)
  assert.ok(each < 250, `${each} ms`)
})
if (process.argv.includes('--bench')) {
  const count = 5000
  const bench = async (label, build) => {
    const root = await vault()
    for (let index = 0; index < count; index += 1) await write(root, `Fach ${index % 40}/Zusammenfassung ${index}.md`, Buffer.from(`# Notiz ${index}\n\n${'Text '.repeat(200)}\n`), 3)
    const started = performance.now()
    await build(root)
    results.push(['INFO', `${label}: ${count} notes in ${((performance.now() - started) / 1000).toFixed(1)} s, ${Object.keys(aliasesOf(root)).length} entries`])
  }
  for (const [way, run] of Object.entries(WAYS)) if (!process.env.ONLY || process.env.ONLY === way) await bench(way, run)
}

fs.rmSync(scratch, { recursive: true, force: true })
for (const [status, name, error] of results) console.log(`${status} ${name}${error ? `\n    ${String(error.stack || error).split('\n').slice(0, 24).join('\n    ')}` : ''}`)
const failed = results.filter(([status]) => status === 'FAIL').length
console.log(`\n${results.filter(([status]) => status === 'PASS').length} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
