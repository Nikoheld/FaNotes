// Vault search index contract (electron/vault-search-index.cjs): the hits equal what the former per-query file
// scan returned, files are read once, changes are picked up incrementally, the saved index restores without
// reading files, and a newer query from the same caller supersedes an older one.
// Run from fanotes/: node scripts/check-vault-search-index.cjs
'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createVaultSearchIndex } = require('../electron/vault-search-index.cjs')
const { germanCount, germanIndexOf } = require('../electron/german-search.cjs')
const { noteSearchExcerpt, createExcerpt } = require('../electron/search-ink.cjs')

const root = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'fanotes-search-index-'))
const persistPath = path.join(root, '..', `${path.basename(root)}-index.json.gz`)
const write = (relative, text, seconds = 1_700_000_000) => {
  const target = path.join(root, relative)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, text)
  fs.utimesSync(target, seconds, seconds)
}
write('a/Straße Übung.md', '# Straße\nDie Strasse und die Übung. Aepfel, Äpfel und Müller.\n')
write('a/Zeit.md', 'Zeitungsartikel über die Zeit. <!-- fanotes-ink:abc -->\nZeit Zeit Zeit\n')
write('b/Lang.md', `${'Füllwort '.repeat(5000)}Quarkspeise am Ende.\n`)
write('b/Leer.md', '')
for (let index = 0; index < 60; index += 1) write(`c/Notiz ${index}.md`, `Notiz ${index} mit Text über Ableitung und Grenzwert ${index % 3 ? 'Beweis' : 'Lösung'}.\n`)

let reads = 0
const deps = () => ({
  root,
  persistPath,
  listFiles: async () => {
    const out = []
    const walk = async (directory, prefix) => {
      for (const entry of await fsp.readdir(directory, { withFileTypes: true })) {
        const absolutePath = path.join(directory, entry.name)
        const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name
        if (entry.isDirectory()) await walk(absolutePath, relativePath)
        else if (entry.name.endsWith('.md')) out.push({ absolutePath, relativePath, info: await fsp.lstat(absolutePath), kind: 'markdown' })
      }
    }
    await walk(root, '')
    return out
  },
  isShadowedFamd: () => false,
  companionPath: () => null,
  titleOf: (file) => path.basename(file.relativePath, '.md'),
  readNote: async (file) => {
    reads += 1
    const content = fs.readFileSync(file.absolutePath, 'utf8')
    const ownerIds = /fanotes-ink:(\w+)/u.exec(content) ? [/fanotes-ink:(\w+)/u.exec(content)[1]] : []
    return { content, inkTranscript: '', ownerIds }
  },
  listPdfSidecars: async () => ({ get: () => undefined }),
  listDrawings: async () => [],
  readDrawing: async () => null,
})

// The former handler, kept here as the reference.
const reference = (query) => {
  const needle = query.trim().toLocaleLowerCase('de-DE')
  const hits = []
  const walk = (directory, prefix) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const absolute = path.join(directory, entry.name)
      const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) { walk(absolute, relativePath); continue }
      if (!entry.name.endsWith('.md')) continue
      const content = fs.readFileSync(absolute, 'utf8')
      const haystack = `${relativePath}\n${content}\n`.toLocaleLowerCase('de-DE')
      if (germanIndexOf(haystack, needle) < 0) continue
      hits.push({
        relativePath,
        title: path.basename(entry.name, '.md'),
        excerpt: noteSearchExcerpt({ relativePath, content, transcript: '', needle, queryLength: query.trim().length, excerpt: createExcerpt }),
        matches: germanCount(haystack, needle),
        kind: 'note',
      })
    }
  }
  walk(root, '')
  return hits.sort((left, right) => right.matches - left.matches || left.title.localeCompare(right.title, 'de')).slice(0, 250)
}

const run = async () => {
  const index = createVaultSearchIndex(deps())
  const queries = ['strasse', 'straße', 'übung', 'uebung', 'aepfel', 'äpfel', 'zeit', 'ableitung grenzwert', 'quark', 'notiz 1', 'ss', 'müller', 'nichtvorhanden', 'e']
  for (const query of queries) assert.deepEqual(await index.search(query), reference(query), `same hits as the file scan: ${query}`)
  const firstReads = index.stats().indexReads
  assert.ok(firstReads >= 64, 'every note is read once')
  for (const query of queries) await index.search(query)
  assert.equal(index.stats().indexReads, firstReads, 'repeated queries read no file for the index')

  // Incremental: change, add, delete.
  write('c/Notiz 1.md', 'Neuer Text mit Quarkspeise.\n', 1_700_000_100)
  write('c/Neu.md', 'Brandneue Notiz Quarkspeise.\n')
  fs.rmSync(path.join(root, 'c/Notiz 2.md'))
  index.markDirty()
  const seen = []
  index.subscribe((change) => seen.push(change))
  assert.deepEqual(await index.search('quarkspeise'), reference('quarkspeise'))
  assert.deepEqual(await index.search('notiz 2'), reference('notiz 2'))
  assert.equal(index.stats().indexReads - firstReads, 2, 'only the changed and the new file are read')
  assert.equal(seen.length, 1)
  assert.deepEqual([seen[0].added, seen[0].changed, seen[0].removed], [['note:c/Neu.md'], ['note:c/Notiz 1.md'], ['note:c/Notiz 2.md']])
  const listed = [...index.documents()].find((doc) => doc.key === 'note:c/Neu.md')
  assert.ok(listed && /brandneue/u.test(listed.foldedText()), 'documents() lists the new note (folded text)')
  assert.match(await listed.readText(), /Brandneue Notiz/u, 'readText() reads the original text')

  // This device read the ink of one note: only that note is read again, and its hit names the place on the page.
  let transcript = '0.1000\talt'
  const inky = { ...deps(), persistPath: null }
  const readings = new Set()
  inky.listReadings = async () => readings
  const plain = inky.readNote
  inky.readNote = async (file) => ({ ...await plain(file), ...(file.relativePath === 'a/Zeit.md' ? { inkTranscript: transcript, inkKey: transcript.includes('Fluss') ? null : 'k1' } : {}) })
  const read = createVaultSearchIndex(inky)
  assert.equal((await read.search('alt')).length > 0, true)
  assert.deepEqual(await read.search('fluss'), [])
  const before = read.stats().indexReads
  transcript = '0.4000\tDer Fluss ist lang'
  readings.add('other')
  read.markDirty()
  assert.deepEqual(await read.search('fluss'), [], 'a reading of other ink changes nothing')
  readings.add('k1')
  read.markDirty()
  const [hit] = await read.search('fluss')
  assert.deepEqual([hit.relativePath, hit.inkAnchor], ['a/Zeit.md', { y: 0.4 }])
  assert.equal(read.stats().indexReads - before, 1)
  await read.search('fluss')
  read.markDirty()
  await read.search('fluss')
  assert.equal(read.stats().indexReads - before, 1, 'and not again')
  read.dispose()

  await handwritingCheck(plain)

  // Saved index: restored without reading any file.
  await index.flush()
  assert.ok(fs.existsSync(persistPath), 'index saved')
  const restored = createVaultSearchIndex(deps())
  await restored.whenReady()
  assert.equal(restored.stats().loadedFromDisk, true)
  assert.equal(restored.stats().indexReads, 0, 'restored without reading files')
  for (const query of queries) assert.deepEqual(await restored.search(query), reference(query), `restored index: ${query}`)
  // A file changed while the app was closed is read again.
  write('c/Notiz 3.md', 'Geändert während geschlossen Quarkspeise.\n', 1_700_000_200)
  const later = createVaultSearchIndex(deps())
  assert.deepEqual(await later.search('quarkspeise'), reference('quarkspeise'))
  assert.equal(later.stats().indexReads, 1)

  // A newer query with the same key replaces the older one.
  const slow = createVaultSearchIndex(deps())
  const [older, newer] = await Promise.all([slow.search('zeit', { supersede: 'sidebar' }), slow.search('zeitung', { supersede: 'sidebar' })])
  assert.deepEqual(older, [])
  assert.deepEqual(newer, reference('zeitung'))
  assert.deepEqual(await slow.search('zeit'), reference('zeit'), 'without a key nothing is superseded')
  // A companion above the text limit is only listed as 'stat-only': its change still changes the note's fingerprint.
  const withBig = createVaultSearchIndex({ ...deps(), listFiles: async () => {
    const files = await deps().listFiles()
    return [...files, { absolutePath: path.join(root, 'c', 'Notiz 4.famd'), relativePath: 'c/Notiz 4.famd', info: { size: 17_000_000 + reads, mtimeMs: 1 + reads }, kind: 'stat-only' }]
  }, companionPath: (relative) => (relative === 'c/Notiz 4.md' ? 'c/Notiz 4.famd' : null) })
  await withBig.search('notiz')
  const readsBefore = withBig.stats().indexReads
  withBig.markDirty()
  await withBig.search('notiz')
  assert.equal(withBig.stats().indexReads - readsBefore, 1, 'only the note whose oversized companion changed is read again')
  withBig.dispose()
  for (const handle of [index, restored, later, slow]) handle.dispose()
  await memoryCheck()
}

// Memory: the index keeps the folded text once (a UTF-8 buffer), nothing else per note that grows with its size.
/** The background reader's questions: every unread page once, none twice, also after a restart and with an older index. */
const handwritingCheck = async (plain) => {
  const saved = path.join(root, '..', `${path.basename(root)}-ink.json.gz`)
  const inkOf = { 'a/Zeit.md': 'k1', 'b/Lang.md': 'k2', 'c/Notiz 5.md': 'k2', 'c/Notiz 6.md': 'k3' }
  const store = new Map()
  const open = () => createVaultSearchIndex({
    ...deps(),
    persistPath: saved,
    listReadings: async () => store,
    readNote: async (file) => {
      const key = inkOf[file.relativePath]
      return { ...await plain(file), ...(key ? { inkTranscript: store.get(key) ?? '', inkKey: store.has(key) ? null : key, readKey: store.has(key) ? key : null, ink: { of: key } } : {}) }
    },
  })
  const all = async (index, skip) => {
    const keys = []
    for (;;) {
      const next = await index.nextUnread(skip)
      if (!next) return keys
      if (next.more) continue
      assert.equal((await next.read()).ink.of, next.inkKey)
      keys.push(next.inkKey)
      store.set(next.inkKey, `0.5000\tgelesen${next.inkKey}`)
      await index.readingSaved(next.inkKey)
    }
  }
  const index = open()
  assert.deepEqual(await index.search('gelesenk'), [])
  store.set('k3', '0.5000\tgelesenk3')
  const events = []
  index.subscribe((change) => events.push(...change.changed))
  assert.deepEqual(await all(index), ['k1', 'k2'], 'every page once; one that has a reading already is not read')
  assert.deepEqual((await index.search('gelesenk2')).map((hit) => hit.relativePath).sort(), ['b/Lang.md', 'c/Notiz 5.md'], 'two notes with the same ink share the reading')
  assert.equal((await index.search('gelesenk3')).length, 1)
  assert.deepEqual(events.sort(), ['note:a/Zeit.md', 'note:b/Lang.md', 'note:c/Notiz 5.md', 'note:c/Notiz 6.md'])
  assert.deepEqual([...await index.readKeys()].sort(), ['k1', 'k2', 'k3'], 'the readings in use')
  await index.flush()
  index.dispose()
  const restarted = open()
  assert.deepEqual(await all(restarted), [], 'nothing is read again after a restart')
  assert.equal(restarted.stats().indexReads, 0)
  assert.equal((await restarted.search('gelesenk1')).length, 1)
  restarted.dispose()

  // The index of an app from before the readings: it answers at once, then its notes are looked at in small steps.
  const zlib = require('node:zlib')
  const [head, ...records] = zlib.gunzipSync(fs.readFileSync(saved)).toString('utf8').trim().split('\n').map((line) => JSON.parse(line))
  delete head.reader
  for (const record of records) { delete record.inkKey; record.text = record.text.replace(/gelesenk\d/gu, '') }
  fs.writeFileSync(saved, zlib.gzipSync([head, ...records].map((value) => JSON.stringify(value)).join('\n')))
  store.clear()
  const old = open()
  assert.equal((await old.search('quarkspeise')).length > 0, true)
  assert.equal(old.stats().indexReads, 0, 'the older index answers without reading files')
  assert.deepEqual(await old.nextUnread(() => true, 3), { more: true }, 'a few notes per question')
  assert.deepEqual(await all(old, (key) => key === 'k2'), ['k1', 'k3'], 'ink that could not be read is passed over')
  const looked = old.stats().indexReads
  assert.deepEqual(await all(old), ['k2'])
  assert.ok(old.stats().indexReads - looked <= 2, 'the others are not looked at again')
  // Written on: only the reading of the ink as it is now is in use.
  inkOf['a/Zeit.md'] = 'k4'
  store.set('k4', '0.5000\tgelesenk4')
  const time = fs.statSync(path.join(root, 'a/Zeit.md')).mtimeMs / 1000
  fs.utimesSync(path.join(root, 'a/Zeit.md'), time + 500, time + 500)
  old.markDirty()
  assert.deepEqual([...await old.readKeys()].sort(), ['k2', 'k3', 'k4'])
  fs.utimesSync(path.join(root, 'a/Zeit.md'), time, time)
  old.dispose()
  fs.rmSync(saved, { force: true })
}

const memoryCheck = async () => {
  require('node:v8').setFlagsFromString('--expose-gc')
  const gc = require('node:vm').runInNewContext('gc')
  const used = () => { gc(); gc(); const m = process.memoryUsage(); return m.heapUsed + m.external }
  const big = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'fanotes-search-mem-'))
  const words = Array.from({ length: 3000 }, (_, index) => `wort${index.toString(36)}${index % 7 ? '' : 'ung'}`)
  let state = 12345
  const next = () => { state = (Math.imul(state, 1103515245) + 12345) >>> 0; return state }
  let bytes = 0
  for (let index = 0; index < 1500; index += 1) {
    const text = Array.from({ length: 700 + (index % 40 === 0 ? 8000 : 0) }, () => words[next() % words.length]).join(' ')
    bytes += text.length
    fs.mkdirSync(path.join(big, `d${index % 9}`), { recursive: true })
    fs.writeFileSync(path.join(big, `d${index % 9}`, `n${index}.md`), `# N ${index}\n${text}\n`)
  }
  const bigDeps = { ...deps(), root: big, persistPath: null }
  bigDeps.listFiles = async () => fs.readdirSync(big, { withFileTypes: true }).flatMap((dir) => fs.readdirSync(path.join(big, dir.name)).map((name) => {
    const absolutePath = path.join(big, dir.name, name)
    return { absolutePath, relativePath: `${dir.name}/${name}`, info: fs.lstatSync(absolutePath), kind: 'markdown' }
  }))
  const before = used()
  const index = createVaultSearchIndex(bigDeps)
  await index.whenReady()
  const afterBuild = used()
  for (let round = 0; round < 3; round += 1) for (let query = 0; query < 60; query += 1) await index.search(`${words[(round * 61 + query * 7) % words.length]} ${query % 2 ? 'wort' : ''}`.trim())
  const afterQueries = used()
  const mb = (value) => (value / 1048576).toFixed(1)
  console.log(`index memory: ${mb(afterBuild - before)} MB for ${mb(bytes)} MB of text; after 180 queries ${mb(afterQueries - afterBuild)} MB more`)
  assert.ok(afterBuild - before < bytes * 1.15 + 3 * 1048576, 'the index holds the text once (plus small per-note records)')
  assert.ok(afterQueries - afterBuild < 6 * 1048576, 'queries do not grow the index')
  index.dispose()
  fs.rmSync(big, { recursive: true, force: true })
}

run().then(() => { console.log('vault search index: ok') }).catch((error) => { console.error(error); process.exitCode = 1 }).finally(() => {
  fs.rmSync(root, { recursive: true, force: true })
  fs.rmSync(persistPath, { force: true })
})
