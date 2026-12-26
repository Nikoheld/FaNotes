'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const store = require('./fanote-store.cjs')
const { createNoteTags } = require('./note-tags.cjs')

const setup = (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'note-tags-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const file = path.join(root, 'memory.json')
  const world = { root, file, reads: [], open: new Map(), saves: 0 }
  world.start = (appVersion = '1.0.0') => createNoteTags({
    appVersion,
    fileFor: () => file,
    locate: async (relative) => {
      const archive = path.join(root, relative.replace(/\.md$/u, '.fanote'))
      return fs.existsSync(archive) ? { target: archive, archive: true, live: world.open.get(relative) ?? null } : { target: path.join(root, relative), archive: false, live: null }
    },
    readText: async (target) => { world.reads.push(path.basename(target)); return fs.promises.readFile(target, 'utf8') },
    readArchiveText: async (target) => {
      world.reads.push(path.basename(target))
      const { entries, info } = await store.readFanoteEntries(target, ['note.md'])
      return { text: Buffer.from(entries.get('note.md')).toString('utf8'), info }
    },
    save: (target, produce) => { world.saves += 1; fs.writeFileSync(target, produce().body) },
  })
  world.archive = async (name, text) => {
    const { bytes } = await store.core.writeFanote({
      kind: 'markdown', title: name, created: '2026-12-01T08:00:00.000Z', modified: '2026-12-01T08:00:00.000Z', generator: store.generatorFor('0'),
      entries: { 'note.md': new TextEncoder().encode(text), 'assets/big.png': new Uint8Array(300_000).fill(7) },
    })
    fs.writeFileSync(path.join(root, `${name}.fanote`), bytes)
  }
  return world
}

test('an unchanged note is answered from memory after a restart, a changed one is read again', async (t) => {
  const world = setup(t)
  await world.archive('A', 'text #eins')
  fs.writeFileSync(path.join(world.root, 'B.md'), 'text #zwei')
  const first = world.start()
  const [a, b, gone] = await first.sources(world.root, ['A.md', 'B.md', 'Weg.md'])
  assert.equal(a.text, 'text #eins')
  assert.equal(b.text, 'text #zwei')
  assert.equal(gone, null, 'a note that cannot be read has no tags, it does not get an empty list')
  await first.remember(world.root, [{ path: 'A.md', key: a.key, tags: ['eins'] }, { path: 'B.md', key: b.key, tags: ['zwei'] }])
  assert.deepEqual(world.reads.sort(), ['A.fanote', 'B.md'])

  world.reads.length = 0
  assert.deepEqual(await world.start().sources(world.root, ['A.md', 'B.md']), [{ tags: ['eins'] }, { tags: ['zwei'] }])
  assert.deepEqual(world.reads, [], 'nothing is read for unchanged notes')

  await world.archive('A', 'text #eins #neu')
  const [changed, same] = await world.start().sources(world.root, ['A.md', 'B.md'])
  assert.equal(changed.text, 'text #eins #neu')
  assert.deepEqual(same, { tags: ['zwei'] })
})

test('an open note is read as it is now and is remembered only when its archive says the same', async (t) => {
  const world = setup(t)
  await world.archive('A', 'alt #alt')
  const live = path.join(world.root, 'live.md')
  fs.writeFileSync(live, 'neu #neu')
  world.open.set('A.md', live)
  assert.deepEqual(await world.start().sources(world.root, ['A.md']), [{ text: 'neu #neu', key: null }])
  fs.writeFileSync(live, 'alt #alt')
  const info = fs.statSync(path.join(world.root, 'A.fanote'))
  assert.deepEqual(await world.start().sources(world.root, ['A.md']), [{ text: 'alt #alt', key: `${info.size}:${Math.trunc(info.mtimeMs)}` }])
})

test('another version of the app, a damaged memory and wrong records read the notes again', async (t) => {
  const world = setup(t)
  await world.archive('A', 'text #eins')
  const tags = world.start()
  const [{ key }] = await tags.sources(world.root, ['A.md'])
  await tags.remember(world.root, [{ path: 'A.md', key: 'x', tags: ['falsch'] }, { path: 'A.md', key, tags: 'falsch' }, { path: 7, key, tags: [] }])
  assert.equal(world.saves, 0)
  await tags.remember(world.root, [{ path: 'A.md', key, tags: ['eins'] }])
  assert.deepEqual(await world.start().sources(world.root, ['A.md']), [{ tags: ['eins'] }])
  assert.equal((await world.start('1.0.1').sources(world.root, ['A.md']))[0].text, 'text #eins')
  fs.writeFileSync(world.file, '{"version":1,')
  assert.equal((await world.start().sources(world.root, ['A.md']))[0].text, 'text #eins')
})
