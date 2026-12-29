'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const history = require('./note-history.cjs')

const DAY = 24 * 60 * 60 * 1000
const BASE = Date.parse('2026-03-01T10:00:00Z')

const withVault = async (run) => {
  const root = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'note-history-'))
  try {
    await run(root)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

const onlyHistoryDir = (root) => {
  const base = path.join(root, '.fanotes', 'history')
  const [name] = fs.readdirSync(base)
  return path.join(base, name)
}

test('concurrent snapshots of one note are all recorded', async () => {
  await withVault(async (root) => {
    // Two writes 13 hours apart: the weekly one and a 12-hour one. Both are due, neither may overwrite the other.
    await Promise.all([
      history.recordNoteHistorySnapshot(root, 'a.md', 'first', { now: BASE }),
      history.recordNoteHistorySnapshot(root, 'a.md', 'second', { now: BASE + 13 * 60 * 60 * 1000 }),
      history.listNoteHistory(root, 'a.md', BASE),
    ])
    const list = await history.listNoteHistory(root, 'a.md', BASE + 14 * 60 * 60 * 1000)
    assert.equal(list.length, 2)
    const files = fs.readdirSync(onlyHistoryDir(root)).filter((name) => name.endsWith('.md'))
    assert.equal(files.length, 2, 'no orphaned snapshot file')
    assert.deepEqual(fs.readdirSync(onlyHistoryDir(root)).filter((name) => name.endsWith('.tmp')), [])
  })
})

test('the index is flushed before it replaces the old one', async () => {
  await withVault(async (root) => {
    const fsp = require('node:fs/promises')
    const realOpen = fsp.open
    let syncs = 0
    fsp.open = async (...args) => {
      const handle = await realOpen.apply(fsp, args)
      const realSync = handle.sync.bind(handle)
      handle.sync = () => { syncs += 1; return realSync() }
      return handle
    }
    try {
      await history.recordNoteHistorySnapshot(root, 'a.md', 'text', { now: BASE })
    } finally {
      fsp.open = realOpen
    }
    assert.ok(syncs >= 2, `snapshot and index are both synced (${syncs})`)
  })
})

test('an index with junk entries does not break the history', async () => {
  await withVault(async (root) => {
    await history.recordNoteHistorySnapshot(root, 'a.md', 'one', { now: BASE })
    const directory = onlyHistoryDir(root)
    const indexFile = path.join(directory, 'index.json')
    const index = JSON.parse(fs.readFileSync(indexFile, 'utf8'))
    index.snapshots.push(null, 7, { id: '../../escape', createdAt: new Date(BASE).toISOString() })
    fs.writeFileSync(indexFile, JSON.stringify(index))
    const victim = path.join(root, '.fanotes', 'escape.md')
    fs.writeFileSync(victim, 'keep')
    const list = await history.listNoteHistory(root, 'a.md', BASE + 1000)
    assert.equal(list.length, 1)
    await history.recordNoteHistorySnapshot(root, 'a.md', 'two', { now: BASE + 2 * DAY, force: true })
    assert.equal(fs.readFileSync(victim, 'utf8'), 'keep')
  })
})

test('relocate and copy keep the history readable', async () => {
  await withVault(async (root) => {
    await history.recordNoteHistorySnapshot(root, 'old/a.md', 'text', { now: BASE })
    assert.equal(await history.copyNoteHistory(root, 'old/a.md', 'copy/a.md'), 1)
    assert.equal(await history.relocateNoteHistory(root, 'old', 'new', true), 1)
    const moved = await history.listNoteHistory(root, 'new/a.md', BASE)
    const copied = await history.listNoteHistory(root, 'copy/a.md', BASE)
    assert.equal(moved.length, 1)
    assert.equal((await history.readNoteHistory(root, 'copy/a.md', copied[0].id)).content, 'text')
    assert.equal((await history.listNoteHistory(root, 'old/a.md', BASE)).length, 0)
  })
})

test('FN-04: the state a restore replaces is kept whatever its size, or the restore stops', async () => {
  await withVault(async (root) => {
    const ink = `{"ink":"${'x'.repeat(17 * 1024 * 1024)}"}`
    await history.recordNoteHistorySnapshot(root, 'a.md', 'text', { companion: ink, force: true })
    const [entry] = await history.listNoteHistory(root, 'a.md')
    assert.equal((await history.readNoteHistory(root, 'a.md', entry.id)).companion, ink)
    await history.recordNoteHistorySnapshot(root, 'b.famd', ink, { force: true })
    assert.equal((await history.listNoteHistory(root, 'b.famd')).length, 1)
    await assert.rejects(history.recordNoteHistorySnapshot(root, 'c.md', 'text', { companion: 'x'.repeat(128 * 1024 * 1024 + 1), force: true }))
  })
})

test('a damaged index is made anew from the files and kept beside the new one', async () => {
  await withVault(async (root) => {
    await history.recordNoteHistorySnapshot(root, 'a.md', 'one', { companion: 'ink', now: BASE })
    await history.recordNoteHistorySnapshot(root, 'a.md', 'two', { now: BASE + 8 * DAY })
    const directory = onlyHistoryDir(root)
    fs.writeFileSync(path.join(directory, 'index.json'), '{"format":"fanotes-hi')
    const list = await history.listNoteHistory(root, 'a.md', BASE + 40 * DAY)
    assert.equal(list.length, 2)
    assert.equal((await history.readNoteHistory(root, 'a.md', list[1].id)).companion, 'ink')
    await history.recordNoteHistorySnapshot(root, 'a.md', 'three', { now: BASE + 41 * DAY })
    assert.equal((await history.listNoteHistory(root, 'a.md', BASE + 41 * DAY)).length, 3)
    assert.equal(fs.readFileSync(path.join(directory, 'index.unreadable.json'), 'utf8'), '{"format":"fanotes-hi')
  })
})

test('a save that leaves nothing of a text takes much of it away, also of a single line', () => {
  const mark = '<!-- fanotes-ink:abc-1 -->\n'
  assert.equal(history.losesMuch('Ein einziger langer Absatz.\n', mark), true)
  assert.equal(history.losesMuch('Ein einziger langer Absatz.\n', 'Ein einziger langer Absatz. Und mehr.\n'), false, 'typing on in it does not')
  assert.equal(history.losesMuch(mark, mark), false, 'there was no text')
  assert.equal(history.losesMuch('', 'Neu.\n'), false)
})

test('the same emptied file that arrives again and again keeps the text once, and nothing of a note without text', async () => {
  await withVault(async (root) => {
    const text = 'Ein einziger langer Absatz.\n'
    const mark = '<!-- fanotes-ink:abc-1 -->\n'
    const minute = 60 * 1000
    const arrives = (here, next, now) => history.recordNoteHistorySnapshot(root, 'a.md', here, { now, force: history.losesMuch(here, next) })
    await arrives('Früher.\nEin Anfang.\n', `Früher.\nEin Anfang.\nMehr.\n`, BASE)
    for (let round = 1; round <= 5; round += 1) {
      await arrives(text, mark, BASE + round * minute)
      await arrives(mark, mark, BASE + round * minute + 1000)
    }
    const kept = fs.readdirSync(onlyHistoryDir(root)).filter((name) => name.endsWith('.md')).map((name) => fs.readFileSync(path.join(onlyHistoryDir(root), name), 'utf8'))
    assert.deepEqual(kept.filter((version) => version === text).length, 1)
    assert.equal(kept.length, 2)
    for (const blank of ['', ' \n\n', mark, `\n${mark}\n`]) assert.equal(history.losesMuch(blank, ''), false, JSON.stringify(blank))
  })
})

test('a version that takes much of a note away is kept at once, not after 12 hours', async () => {
  await withVault(async (root) => {
    const old = Array.from({ length: 20 }, (_, line) => `Zeile ${line}`).join('\n')
    const edited = `${old}\nGerade getippt.`
    const minute = 60 * 1000
    await history.recordNoteHistorySnapshot(root, 'a.md', old, { now: BASE })
    await history.recordNoteHistorySnapshot(root, 'a.md', edited, { now: BASE + minute, force: history.losesMuch(edited, `${edited}\nMehr.`) })
    assert.equal((await history.listNoteHistory(root, 'a.md', BASE + minute)).length, 1, 'an ordinary merge keeps the 12 hours')
    await history.recordNoteHistorySnapshot(root, 'a.md', edited, { now: BASE + minute, force: history.losesMuch(edited, 'Eine andere Notiz.') })
    const files = fs.readdirSync(onlyHistoryDir(root)).filter((name) => name.endsWith('.md'))
    assert.ok(files.some((name) => fs.readFileSync(path.join(onlyHistoryDir(root), name), 'utf8') === edited), 'what was typed is in the history, whole')
  })
})

const A = '2026-01-01T08:00:00.000Z'
const B = '2026-03-01T08:00:00.000Z'
const HOUR = 60 * 60 * 1000
const texts = async (root, folder) => Promise.all((await history.listAllNoteHistories(root)).filter((item) => item.folder === folder).flatMap((item) => item.snapshots).map(async ({ id }) => (await history.readNoteHistoryIn(root, folder, id)).content))

const shared = require('../scripts/fixtures/text-version-cases.json')
for (const item of shared.cases) {
  test(`clean-up, shared with the tablet: ${item.name}`, async () => {
    await withVault(async (root) => {
      const now = Date.parse(shared.now)
      const directory = path.join(root, '.fanotes', 'history', history.historyFolderName('X.md'))
      const read = () => JSON.parse(fs.readFileSync(path.join(directory, 'index.json'), 'utf8')).snapshots
      const reset = () => {
        fs.mkdirSync(directory, { recursive: true })
        for (const { id } of item.versions) fs.writeFileSync(path.join(directory, `${id}.md`), id)
        fs.writeFileSync(path.join(directory, 'index.json'), JSON.stringify({ format: 'fanotes-history-v1', path: 'X.md', snapshots: item.versions }))
      }
      const right = (what) => {
        const left = read()
        assert.deepEqual(left.map(({ id }) => id).sort(), [...item.kept].sort(), what)
        for (const entry of left) {
          const { tier, ...before } = item.versions.find(({ id }) => id === entry.id)
          for (const [name, value] of Object.entries(before)) assert.deepEqual(entry[name], value, `${what}: ${entry.id}.${name}`)
          if (tier) assert.equal(entry.tier, tier)
        }
        assert.deepEqual(fs.readdirSync(directory).filter((name) => name.endsWith('.md')).sort(), item.kept.map((id) => `${id}.md`).sort())
      }
      reset()
      await history.pruneVaultHistory(root, now, async (notePath) => ({ there: notePath === 'X.md' && item.note !== null, noteCreated: item.note?.created }))
      right('at the start')
      reset()
      const shown = await history.listNoteHistory(root, 'X.md', now, { there: item.note !== null, noteCreated: item.note?.created })
      assert.deepEqual(shown.map(({ id }) => id).sort(), item.kept.filter((id) => !item.elsewhere?.includes(id)).sort(), 'in the history of the note')
      right('when it is listed')
      if (item.next === undefined) return
      await history.recordNoteHistorySnapshot(root, 'X.md', 'something new', { now, noteCreated: item.note.created })
      const added = read().filter(({ id }) => !item.versions.some((version) => version.id === id))
      assert.deepEqual(added.map(({ tier }) => tier), item.next ? [item.next] : [])
      if (added.length) assert.equal(added[0].noteCreated, item.note.created === 'gestern' ? undefined : item.note.created)
    })
  })
}

test('a gone note keeps every text version, whoever cleans up', async () => {
  await withVault(async (root) => {
    const now = Date.now()
    await history.recordNoteHistorySnapshot(root, 'A.md', 'Montag', { now: now - 9 * DAY })
    await history.recordNoteHistorySnapshot(root, 'A.md', 'Dienstag', { now: now - 8 * DAY })
    await history.recordNoteHistorySnapshot(root, 'A.md', 'Mittwoch', { now: now - 7 * DAY - 4 * HOUR })
    await history.pruneVaultHistory(root)
    await history.pruneVaultHistory(root, now, async () => { throw new Error('the drive does not answer') })
    assert.deepEqual(await texts(root, history.historyFolderName('A.md')), ['Montag', 'Dienstag', 'Mittwoch'])
  })
})

test('a version saved while the note cannot be read thins out nothing', async () => {
  await withVault(async (root) => {
    const now = Date.now()
    await history.recordNoteHistorySnapshot(root, 'A.md', 'Montag', { now: now - 9 * DAY })
    await history.recordNoteHistorySnapshot(root, 'A.md', 'Dienstag', { now: now - 8 * DAY })
    await history.recordNoteHistorySnapshot(root, 'A.md', 'Mittwoch', { now: now - 7 * DAY })
    await history.recordNoteHistorySnapshot(root, 'A.md', 'heute', { now, there: false })
    assert.equal((await texts(root, history.historyFolderName('A.md'))).length, 4)
  })
})

test('undo: what another note kept under the name meanwhile goes into a folder of its own', async () => {
  await withVault(async (root) => {
    const now = Date.now()
    await history.recordNoteHistorySnapshot(root, 'A.md', 'A alt', { now: now - 3 * HOUR, companion: 'A Tinte' })
    const [{ ids }] = await history.versionIdsOf(await history.historyFoldersFor(root, 'A.md'))
    await history.recordNoteHistorySnapshot(root, 'A.md', 'B alt', { now, force: true, companion: 'B Tinte', noteCreated: B })
    await history.setLaterApart(root, 'A.md', ids)
    const own = history.historyFolderName('A.md')
    assert.deepEqual(await texts(root, own), ['A alt'])
    const [apart] = (await history.listAllNoteHistories(root)).filter((item) => item.folder !== own)
    assert.deepEqual([apart.path, await texts(root, apart.folder)], ['A.md', ['B alt']])
    assert.equal((await history.readNoteHistoryIn(root, apart.folder, apart.snapshots[0].id)).companion, 'B Tinte')
    await history.setLaterApart(root, 'A.md', ids)
    assert.equal((await history.listAllNoteHistories(root)).length, 2, 'nothing more to set apart')
    await history.pruneVaultHistory(root, now + 40 * DAY, async () => ({}))
    assert.deepEqual(await texts(root, apart.folder), ['B alt'], 'a folder set apart is never cleaned up')
  })
})

test('a note that gets the name of a gone one brings its versions; those of the gone one stay in a folder of their own', async () => {
  await withVault(async (root) => {
    await history.recordNoteHistorySnapshot(root, 'A.md', 'A alt')
    await history.recordNoteHistorySnapshot(root, 'B.md', 'B alt')
    assert.equal(await history.relocateNoteHistory(root, 'B.md', 'A.md'), 1)
    const own = history.historyFolderName('A.md')
    assert.deepEqual(await texts(root, own), ['B alt'])
    const others = (await history.listAllNoteHistories(root)).filter((item) => item.folder !== own)
    assert.deepEqual(others.map((item) => item.path), ['A.md'])
    assert.deepEqual(await texts(root, others[0].folder), ['A alt'])
  })
})
