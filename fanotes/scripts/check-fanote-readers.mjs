// Readers outside the editor work with .fanote notes (docs/FANOTE_FORMAT.md 11): the ranged entry reader the search
// index uses, and the local MCP vault (AI access) that lists, reads and searches archives under their logical paths,
// changes only their text and never writes a file beside one that would hide it. Temp vaults only.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const store = require(path.join(root, 'electron', 'fanote-store.cjs'))
const mcp = require(path.join(root, 'electron', 'local-mcp-vault.cjs'))
const host = fs.readFileSync(path.join(root, 'electron', 'local-mcp-host.cjs'), 'utf8')

const text = (value) => new TextEncoder().encode(value)
const generator = { app: 'FaNotes', version: '0.0.0-check', platform: 'linux' }
const vault = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'fanote-readers-'))
const results = []
const test = async (name, run) => {
  try {
    await run()
    results.push(true)
    console.log(`PASS ${name}`)
  } catch (error) {
    results.push(false)
    console.log(`FAIL ${name}\n  ${error?.stack ?? error}`)
  }
}
const archive = async (relative, kind, entries, extra = {}) => {
  const { bytes } = await store.core.writeFanote({
    kind,
    title: path.basename(relative, '.fanote'),
    created: '2026-12-01T08:00:00.000Z',
    modified: '2026-12-01T08:00:00.000Z',
    generator,
    entries: { ...entries, 'preview.pdf': store.placeholderPreviewPdf() },
    preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE },
    ...extra,
  })
  const target = path.join(vault, ...relative.split('/'))
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, bytes)
  return target
}

try {
  const pdf = Buffer.from('%PDF-1.4\n% synthetic\n'.padEnd(4000, 'x'))
  const homework = mcp.serializeHomework({ tasks: [{ id: 't1', title: 'Vokabeln lernen', dueDate: '2026-12-03', done: false }] })
  await archive('Mathe/Vektoren.fanote', 'markdown', { 'note.md': text('# Vektoren\n\nSkalarprodukt und Kreuzprodukt\n') })
  await archive('Mathe/Skizze.fanote', 'famd', { 'note.famd': text('Handschrift Parabel\n') })
  await archive('Mathe/Blatt.fanote', 'pdf', { 'document.pdf': new Uint8Array(pdf), 'note.famd': text('Randnotiz zum Blatt\n') })
  await archive('Deutsch/Roman.fanote', 'story', {
    'story.json': text(JSON.stringify({ title: 'Roman', binder: [{ id: 'abc123', kind: 'scene', title: 'Anfang' }] })),
    'scenes/abc123.json': text(JSON.stringify({ paragraphs: [{ runs: [{ text: 'Es war einmal ein Drache.' }] }] })),
    'bible/characters/def456.json': text(JSON.stringify({ name: 'Drache' })),
  })
  await archive('Hausaufgaben.fanote', 'markdown', { 'note.md': text(homework) })
  // A plain file wins its path: the archive of the same name is the app's collision case.
  fs.writeFileSync(path.join(vault, 'Mathe', 'Doppelt.md'), '# Doppelt\n\nlegacy\n')
  await archive('Mathe/Doppelt.fanote', 'markdown', { 'note.md': text('# Doppelt\n\narchiv\n') })

  await test('ranged entry reader matches the full reader (stored and deflated entries)', async () => {
    const big = path.join(vault, 'Mathe', 'Blatt.fanote')
    const full = await store.readFanoteFile(big)
    const ranged = await store.readFanoteEntries(big, ['note.famd', 'document.pdf', 'missing'])
    assert.deepEqual([...ranged.entries.keys()].sort(), ['document.pdf', 'note.famd'])
    assert.deepEqual(Buffer.from(ranged.entries.get('document.pdf')), Buffer.from(await full.archive.read('document.pdf')))
    assert.equal(Buffer.from(ranged.entries.get('note.famd')).toString('utf8'), 'Randnotiz zum Blatt\n')
    assert.ok(ranged.names.includes('manifest.json') && ranged.names.includes('preview.pdf'))
  })

  await test('ranged entry reader refuses a damaged entry', async () => {
    const source = path.join(vault, 'Mathe', 'Vektoren.fanote')
    const bytes = fs.readFileSync(source)
    const at = bytes.indexOf(Buffer.from('Skalarprodukt'))
    const damaged = path.join(vault, 'damaged.bin')
    const copy = Buffer.from(bytes)
    if (at >= 0) copy[at] ^= 0xff
    else copy[Math.floor(copy.length / 2)] ^= 0xff
    fs.writeFileSync(damaged, copy)
    await assert.rejects(store.readFanoteEntries(damaged, ['note.md']))
    fs.rmSync(damaged)
  })

  const ai = mcp.createVault({ root: vault })

  await test('MCP lists archives under their logical paths (legacy wins a shared path)', async () => {
    const listing = await ai.listNotes({ sort: 'path', limit: 100 })
    const byPath = new Map(listing.notes.map((note) => [note.path, note]))
    assert.equal(byPath.get('Mathe/Vektoren.md')?.kind, 'markdown')
    assert.equal(byPath.get('Mathe/Skizze.famd')?.kind, 'handwriting')
    assert.equal(byPath.get('Mathe/Blatt.pdf')?.kind, 'pdf')
    assert.equal(byPath.get('Deutsch/Roman.story')?.kind, 'story')
    assert.ok(!listing.notes.some((note) => note.path.endsWith('.fanote')), 'no raw archive names')
    assert.equal(listing.notes.filter((note) => note.path === 'Mathe/Doppelt.md').length, 1)
  })

  await test('MCP reads text, handwriting and PDF notes from archives', async () => {
    assert.match((await ai.noteContent('Mathe/Vektoren.md')).text, /Kreuzprodukt/u)
    assert.match((await ai.noteContent('Mathe/Skizze.famd')).text, /Parabel/u)
    const blatt = await ai.noteContent('Mathe/Blatt.pdf')
    assert.equal(blatt.kind, 'pdf')
    assert.deepEqual(blatt.companions, ['Mathe/Blatt.famd'])
    assert.match((await ai.noteContent('Mathe/Blatt.famd')).text, /Randnotiz/u)
    assert.match((await ai.noteContent('Mathe/Doppelt.md')).text, /legacy/u, 'the plain file is the note at that path')
  })

  await test('MCP search finds archive text', async () => {
    const hits = await ai.searchNotes({ query: 'kreuzprodukt' })
    assert.ok(hits.matches.some((hit) => hit.path === 'Mathe/Vektoren.md'), JSON.stringify(hits))
  })

  await test('MCP reads a story stored in an archive (scenes and bible)', async () => {
    const stories = await ai.listStories()
    assert.ok(stories.stories.some((story) => story.path === 'Deutsch/Roman.story' && story.title === 'Roman'))
    const story = await ai.readStory('Deutsch/Roman.story')
    assert.match(story.outline[0].text, /Drache/u)
    assert.ok(story.bible.some((entry) => entry.name === 'Drache'))
  })

  await test('MCP reads homework from Hausaufgaben.fanote', async () => {
    const tasks = await ai.listTasks({})
    assert.ok(tasks.tasks.some((task) => task.title === 'Vokabeln lernen'), JSON.stringify(tasks))
  })

  await test('MCP changes only the text of an archive, keeps the version before, and writes no file that would hide one', async () => {
    const archiveOf = async (name) => { const { archive } = await store.readFanoteFile(path.join(vault, name)); return { archive, entries: await archive.readAll() } }
    const tasksBefore = await archiveOf('Hausaufgaben.fanote')
    assert.equal((await ai.addTask({ title: 'Neu' })).task?.title ?? 'Neu', 'Neu')
    assert.deepEqual((await ai.listTasks({})).tasks.map((task) => task.title).sort(), ['Neu', 'Vokabeln lernen'])
    const tasksAfter = await archiveOf('Hausaufgaben.fanote')
    assert.equal(tasksAfter.archive.manifest.created, tasksBefore.archive.manifest.created, 'it is the same note')
    assert.ok(!fs.existsSync(path.join(vault, 'Hausaufgaben.md')), 'no Hausaufgaben.md beside the archive')
    const before = await archiveOf('Mathe/Vektoren.fanote')
    await ai.appendToNote({ path: 'Mathe/Vektoren.md', text: 'Skalarprodukt' })
    const after = await archiveOf('Mathe/Vektoren.fanote')
    assert.match((await ai.noteContent('Mathe/Vektoren.md')).text, /Kreuzprodukt[\s\S]*Skalarprodukt/u)
    assert.deepEqual([...after.entries.keys()].sort(), [...before.entries.keys()].sort())
    for (const [name, data] of before.entries) if (name !== 'note.md') assert.deepEqual(after.entries.get(name), data, name)
    const kept = fs.readdirSync(path.join(vault, '.fanotes', 'history'), { recursive: true }).filter((name) => name.endsWith('.fanote-snapshot'))
    assert.equal(kept.length, 2, 'the version before each change is in the history')
    const bytes = fs.readFileSync(path.join(vault, 'Mathe', 'Vektoren.fanote'))
    await assert.rejects(ai.createNote({ path: 'Mathe/Vektoren.md', content: 'neu' }), (error) => error.code === 'exists')
    assert.ok(!fs.existsSync(path.join(vault, 'Mathe', 'Vektoren.md')))
    assert.deepEqual(fs.readFileSync(path.join(vault, 'Mathe', 'Vektoren.fanote')), bytes)
  })

  await test('MCP keeps the state right before its change, however new the last version is, and ten changes in a row add one', async () => {
    const history = require(path.join(root, 'electron', 'fanote-history.cjs'))
    const file = path.join(vault, 'Verlauf', 'Notiz.fanote')
    fs.mkdirSync(path.dirname(file))
    const write = async (content) => {
      const { bytes, manifest } = await store.core.writeFanote({
        kind: 'markdown', title: 'Notiz', created: '2026-05-01T08:00:00.000Z', modified: '2026-05-01T08:00:00.000Z', generator,
        entries: new Map([['note.md', text(content)], ['preview.pdf', store.placeholderPreviewPdf()]]), preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE },
      })
      fs.writeFileSync(file, bytes)
      return { bytes, manifest }
    }
    const versions = async () => {
      const folder = (await history.catalog(vault)).find((item) => item.path === 'Verlauf/Notiz.fanote')
      return Promise.all((folder?.entries ?? []).map(async ({ id }) => new TextDecoder().decode((await history.readVersion(vault, folder.folder, id)).entries.get('note.md')).trim()))
    }
    // The app kept a version three minutes ago, then the owner wrote on.
    await history.recordSnapshot({ root: vault, relative: 'Verlauf/Notiz.fanote', ...await write('alt'), force: true })
    const index = path.join(vault, '.fanotes', 'history', (await history.catalog(vault)).find((item) => item.path === 'Verlauf/Notiz.fanote').folder, 'fanote-index.json')
    const kept = JSON.parse(fs.readFileSync(index, 'utf8'))
    kept.snapshots[0].at = new Date(Date.now() - 3 * 60_000).toISOString()
    fs.writeFileSync(index, JSON.stringify(kept))
    await write('weitergeschrieben')
    for (let step = 1; step <= 10; step += 1) await ai.appendToNote({ path: 'Verlauf/Notiz.md', text: `KI ${step}` })
    assert.deepEqual(await versions(), ['alt', 'weitergeschrieben'])
    // The owner writes again: that state is kept too.
    await write('von Hand')
    await ai.appendToNote({ path: 'Verlauf/Notiz.md', text: 'KI 11' })
    assert.deepEqual(await versions(), ['alt', 'weitergeschrieben', 'von Hand'])
  })

  await test('MCP keeps the state right before its change of a loose note and of the task list, for good', async () => {
    const loose = path.join(vault, 'Lose')
    fs.mkdirSync(loose)
    const history = require(path.join(root, 'electron', 'note-history.cjs'))
    const own = mcp.createVault({ root: loose })
    const versions = async (name, now) => Promise.all((await history.listNoteHistory(loose, name, now)).reverse().map(async ({ id }) => (await history.readNoteHistory(loose, name, id)).content))
    const tasks = (title) => mcp.serializeHomework({ ok: true, tasks: [{ id: title, title, notes: '', subject: '', dueDate: null, dueTime: null, done: false, createdAt: '2026-05-01T08:00:00.000Z', updatedAt: '2026-05-01T08:00:00.000Z' }] })
    const cases = [
      ['Notiz.md', ['alt\n', 'weitergeschrieben\n', 'von Hand\n'], (step) => own.appendToNote({ path: 'Notiz.md', text: `KI ${step}` })],
      ['Hausaufgaben.md', ['alt', 'weitergeschrieben', 'von Hand'].map(tasks), (step) => own.addTask({ title: `KI ${step}` })],
    ]
    for (const [name, [old, current, byHand], change] of cases) {
      // The app kept two versions, the last one three minutes ago, then the owner wrote on.
      await history.recordNoteHistorySnapshot(loose, name, `${old}früher\n`, { now: Date.now() - 13 * 3600_000 })
      await history.recordNoteHistorySnapshot(loose, name, old, { now: Date.now() - 3 * 60_000 })
      fs.writeFileSync(path.join(loose, name), current)
      for (let step = 1; step <= 10; step += 1) await change(step)
      assert.deepEqual(await versions(name), [`${old}früher\n`, old, current], `${name}: ten changes in a row add one version and replace none`)
      fs.writeFileSync(path.join(loose, name), byHand)
      await change(11)
      assert.deepEqual(await versions(name), [`${old}früher\n`, old, current, byHand], name)
      // The app saves again, now and much later: its thinning takes its own 12-hour version, never these.
      await history.recordNoteHistorySnapshot(loose, name, `${byHand}gespeichert\n`)
      const later = Date.now() + 30 * 24 * 3600_000
      await history.recordNoteHistorySnapshot(loose, name, `${byHand}später\n`, { now: later })
      const left = await versions(name, later)
      assert.ok(left.includes(current) && left.includes(byHand) && !left.includes(old), `${name}: ${left.length} left`)
    }
  })

  await test('MCP makes a new note a .fanote where the app does, and a loose file elsewhere', async () => {
    const own = mcp.createVault({ root: vault, newNotes: { archives: true, excluded: ['Geteilt'] } })
    assert.deepEqual(await own.createNote({ path: 'Neu/Version 1.2.md', content: 'eins' }), { path: 'Neu/Version 1.2.md', created: true })
    assert.ok(fs.existsSync(path.join(vault, 'Neu', 'Version 1.2.fanote')) && !fs.existsSync(path.join(vault, 'Neu', 'Version 1.2.md')))
    await own.appendToNote({ path: 'Neu/Version 1.2.md', text: 'zwei' })
    assert.equal((await own.noteContent('Neu/Version 1.2.md')).text.trim(), 'eins\n\nzwei')
    await assert.rejects(own.createNote({ path: 'Neu/Version 1.2.md', content: 'drei' }), (error) => error.code === 'exists')
    for (const folder of ['Geteilt', 'Mit mir geteilt']) {
      await own.createNote({ path: `${folder}/Text.md`, content: 'x' })
      assert.ok(fs.existsSync(path.join(vault, folder, 'Text.md')), folder)
    }
  })

  await test('the stand-alone MCP runtime ships the archive reader', async () => {
    for (const name of ['fanote-layout.cjs', 'fanote-store.cjs', 'fanote-core.bundle.cjs', 'exclusive-publish.cjs', 'replace-read.cjs', 'replace-read-worker.cjs', 'conflict-copy.cjs']) {
      assert.ok(host.includes(`'${name}'`), name)
      assert.ok(fs.existsSync(path.join(root, 'electron', name)), name)
    }
  })

  await test('main indexes archives for search and reads them with ranged reads', async () => {
    const main = fs.readFileSync(path.join(root, 'electron', 'main.cjs'), 'utf8')
    const collect = main.slice(main.indexOf('async function collectMarkdownFiles'), main.indexOf('function assertDrawingId'))
    assert.match(collect, /fanoteLayout\.FANOTE_EXTENSION/u)
    assert.match(main, /async function readSearchableFanote[\s\S]{0,400}readFanoteEntries/u)
  })
} finally {
  fs.rmSync(vault, { recursive: true, force: true })
}

const failed = results.filter((value) => !value).length
console.log(`\nfanote readers: ${results.length - failed}/${results.length} passed`)
if (failed) process.exit(1)
