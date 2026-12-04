// Readers outside the editor work with .fanote notes (docs/FANOTE_FORMAT.md 11): the ranged entry reader the search
// index uses, and the local MCP vault (AI access) that lists, reads and searches archives under their logical paths
// but never writes them (a new Hausaufgaben.md beside Hausaufgaben.fanote would hide the archive). Temp vaults only.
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

  await test('MCP never writes an archive or a file that would hide one', async () => {
    await assert.rejects(ai.addTask({ title: 'Neu' }), (error) => error.code === 'unavailable')
    assert.ok(!fs.existsSync(path.join(vault, 'Hausaufgaben.md')), 'no Hausaufgaben.md beside the archive')
    await assert.rejects(ai.appendToNote({ path: 'Mathe/Vektoren.md', text: 'mehr' }), (error) => error.code === 'unavailable')
    await assert.rejects(ai.createNote({ path: 'Mathe/Vektoren.md', content: 'neu' }), (error) => error.code === 'exists')
    assert.ok(!fs.existsSync(path.join(vault, 'Mathe', 'Vektoren.md')))
    const before = fs.readFileSync(path.join(vault, 'Mathe', 'Vektoren.fanote'))
    assert.deepEqual(fs.readFileSync(path.join(vault, 'Mathe', 'Vektoren.fanote')), before)
  })

  await test('the stand-alone MCP runtime ships the archive reader', async () => {
    for (const name of ['fanote-layout.cjs', 'fanote-store.cjs', 'fanote-core.bundle.cjs', 'exclusive-publish.cjs']) {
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
