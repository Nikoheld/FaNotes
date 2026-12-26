// The web build and .fanote (docs/FANOTE_FORMAT.md 2.7, 6.2 "Web"): archive notes are listed under their logical
// names and read (text, ink page, PDF, pictures, story files), they are never written, renamed or deleted by the
// browser, no legacy file is created next to an archive, and the capability header the web sync sends is one the
// server accepts. Uses the shared fixtures in scripts/fixtures/fanote/. Synthetic data only.
//   node scripts/check-fanote-web.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createServer } from 'vite'

const require = createRequire(import.meta.url)
const appRoot = fileURLToPath(new URL('..', import.meta.url))
const fixtureDir = path.join(appRoot, 'scripts', 'fixtures', 'fanote')
const vault = JSON.parse(readFileSync(path.join(fixtureDir, 'vectors.json'), 'utf8'))
const fixture = (file) => new Uint8Array(readFileSync(path.join(fixtureDir, file)))
const utf8 = (text) => new TextEncoder().encode(text)
const text = (bytes) => new TextDecoder().decode(bytes)

const vite = await createServer({ root: appRoot, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false } })
const core = await vite.ssrLoadModule('/src/lib/fanote/index.ts')
const web = await vite.ssrLoadModule('/src/lib/fanote/webArchives.ts')
const header = await vite.ssrLoadModule('/src/lib/sync/webClientHeader.ts')
const holds = await vite.ssrLoadModule('/src/lib/useArchiveReadOnly.ts')
const hostModule = await vite.ssrLoadModule('/src/lib/sync/browserSyncHost.ts')
const { parseClientHeader, clientHasFanote } = await import(pathToFileURL(path.join(appRoot, '..', 'fanotes-site', 'fanote-migration.mjs')).href)

const results = []
const test = async (name, body) => {
  try { await body(); results.push(['PASS', name]) } catch (error) { results.push(['FAIL', name, error]) }
}

/** A store over an in-memory "blob" map; `taken` plays the real files and folders of the vault. */
const makeStore = (blobs, taken = new Set()) => new web.WebArchiveStore({
  readBytes: async (archivePath) => blobs.get(archivePath) ?? null,
  isTaken: (candidate) => taken.has(candidate),
})
const write = async (kind, entries, extra = {}) => (await core.writeFanote({
  kind, title: 'T', created: '2026-12-01T08:00:00.000Z', modified: '2026-12-01T08:00:00.000Z',
  generator: { app: 'FaNotes', version: '0.0.0-check', platform: 'test' }, entries, ...extra,
})).bytes
const indexed = async (blobs, taken) => {
  const store = makeStore(blobs, taken)
  for (const archivePath of blobs.keys()) await store.index(archivePath)
  return store
}

await test('fixtures: a markdown archive shows as .md with its text and the .famd companion', async () => {
  const store = await indexed(new Map([['Bio/Zellen.fanote', fixture('markdown-basic.fanote')]]))
  const [info] = store.list()
  assert.equal(info.logicalPath, 'Bio/Zellen.md')
  assert.equal(info.archivePath, 'Bio/Zellen.fanote')
  assert.equal(info.kind, 'markdown')
  assert.equal(info.extension, 'md')
  assert.equal(info.companionPath, 'Bio/Zellen.famd')
  assert.match(await store.readText('Bio/Zellen.md'), /^# Zellbiologie/u)
  assert.match(await store.readText('Bio/Zellen.famd'), /fanotes-famd:v1/u)
  assert.equal(await store.readPdf('Bio/Zellen.md'), null)
})

await test('fixtures: a handwriting archive shows as .famd with the whole page (ink payload included)', async () => {
  const store = await indexed(new Map([['Skizze.fanote', fixture('famd-sheet.fanote')]]))
  const [info] = store.list()
  assert.equal(info.logicalPath, 'Skizze.famd')
  assert.equal(info.companionPath, null)
  const page = await store.readText('Skizze.famd')
  assert.ok(page.length > 1000)
  assert.equal(page, text(await (core.openFanote(fixture('famd-sheet.fanote'))).read('note.famd')))
})

await test('fixtures: a PDF archive shows as .pdf and yields document.pdf byte for byte', async () => {
  const archive = core.openFanote(fixture('pdf-note.fanote'))
  const store = await indexed(new Map([['Skript/Blatt.fanote', fixture('pdf-note.fanote')]]))
  const [info] = store.list()
  assert.equal(info.logicalPath, 'Skript/Blatt.pdf')
  assert.equal(info.kind, 'pdf')
  assert.deepEqual(await store.readPdf('Skript/Blatt.pdf'), await archive.read('document.pdf'))
  if (archive.has('note.famd')) assert.equal(info.companionPath, 'Skript/Blatt.famd')
})

await test('a damaged document.pdf falls back to preview.pdf', async () => {
  const documentPdf = utf8(`%PDF-1.4\n${'document body '.repeat(40)}\n%%EOF\n`)
  const previewPdf = utf8('%PDF-1.4\n% preview of the note\n%%EOF\n')
  const bytes = await write('pdf', { 'document.pdf': documentPdf, 'preview.pdf': previewPdf }, { preview: 'current' })
  const store = await indexed(new Map([['Doc.fanote', bytes]]))
  assert.deepEqual(await store.readPdf('Doc.pdf'), documentPdf)
  // document.pdf is stored: flip one byte of its data, the CRC check then fails and the preview is shown.
  const damaged = bytes.slice()
  const at = Buffer.from(damaged).indexOf(Buffer.from('document body'))
  assert.ok(at > 0)
  damaged[at] ^= 0xff
  const broken = await indexed(new Map([['Doc.fanote', damaged]]))
  assert.deepEqual(await broken.readPdf('Doc.pdf'), previewPdf)
})

await test('legacyExtension .markdown is kept; hand-edited archives (hash warnings) still open', async () => {
  const bytes = await write('markdown', { 'note.md': utf8('# alt\n') }, { legacyExtension: '.markdown' })
  const store = await indexed(new Map([['Alt.fanote', bytes], ['Hand.fanote', fixture('hand-edited.fanote')], ['Fremd.fanote', fixture('foreign-tool.fanote')]]))
  const byArchive = Object.fromEntries(store.list().map((info) => [info.archivePath, info.logicalPath]))
  assert.equal(byArchive['Alt.fanote'], 'Alt.markdown')
  assert.ok(byArchive['Hand.fanote'])
  assert.ok(byArchive['Fremd.fanote'])
  assert.equal(await store.readText('Alt.markdown'), '# alt\n')
})

await test('every invalid fixture is refused without a crash, listed as an issue, never shown', async () => {
  const blobs = new Map(vault.invalid.map((item) => [`Kaputt/${item.file}`, fixture(item.file)]))
  const store = await indexed(blobs)
  // The reader refuses these at open time (the vector list names the error); a file that only fails when an entry is read is allowed to list.
  const refusedAtOpen = vault.invalid.filter((item) => { try { core.openFanote(fixture(item.file)); return false } catch { return true } })
  assert.ok(refusedAtOpen.length >= 15)
  assert.equal(store.issues().length, refusedAtOpen.length)
  for (const item of refusedAtOpen) assert.ok(store.issues().some((issue) => issue.archivePath === `Kaputt/${item.file}`), item.name)
  // They stay in the vault: the store only reports, it has nothing to delete with.
  assert.equal(store.containsArchive('Kaputt'), true)
})

await test('a newer or unknown kind is shown as its preview only (never as editable content)', async () => {
  const preview = utf8('%PDF-1.4\n% newer note\n%%EOF\n')
  const bytes = await write('markdown', { 'note.md': utf8('# x\n'), 'preview.pdf': preview }, { preview: 'current' })
  // minReaderVersion 2 written the way a future writer would: patch the manifest through the core's own writer.
  const archive = core.openFanote(bytes)
  const manifest = { ...archive.manifest, minReaderVersion: 2 }
  const entries = Object.fromEntries(await archive.readAll())
  const future = core.writeZip([
    { name: 'mimetype', data: utf8(core.FANOTE_MIME_TYPE), method: core.METHOD_STORED },
    { name: 'manifest.json', data: utf8(core.canonicalJson(manifest)), method: core.METHOD_DEFLATED },
    ...Object.entries(entries).map(([name, data]) => ({ name, data, method: core.METHOD_STORED })),
  ])
  const store = await indexed(new Map([['Neu.fanote', future]]))
  const [info] = store.list()
  assert.equal(info.previewOnly, true)
  assert.equal(info.logicalPath, 'Neu.pdf')
  assert.equal(await store.readText('Neu.pdf'), null)
  assert.deepEqual(await store.readPdf('Neu.pdf'), preview)
})

await test('a real file keeps its path; the archive is then listed under "(Archiv)" and never replaces it', async () => {
  const blobs = new Map([['A/X.fanote', fixture('markdown-basic.fanote')], ['A/Y.fanote', fixture('markdown-basic.fanote')]])
  const store = await indexed(blobs, new Set(['A/X.md']))
  const names = Object.fromEntries(store.list().map((info) => [info.archivePath, info.logicalPath]))
  assert.equal(names['A/X.fanote'], 'A/X (Archiv).md')
  assert.equal(names['A/Y.fanote'], 'A/Y.md')
  assert.equal(store.claims('A/X.md'), false, 'the real legacy note stays editable')
  assert.equal(store.claims('A/X (Archiv).md'), true)
})

await test('claims(): every path of an archive note (and the legacy files beside it) is protected', async () => {
  const store = await indexed(new Map([['Mathe/Blatt.fanote', fixture('pdf-note.fanote')], ['Mathe/Notiz.fanote', fixture('markdown-basic.fanote')]]))
  for (const protectedPath of ['Mathe/Blatt.pdf', 'Mathe/Blatt.famd', 'Mathe/Blatt.md', 'Mathe/Notiz.md', 'Mathe/Notiz.famd', 'Mathe/Notiz.pdf', 'Mathe/notiz.MD']) {
    assert.equal(store.claims(protectedPath), true, protectedPath)
  }
  for (const free of ['Mathe/Anderes.md', 'Physik/Notiz.md', 'Mathe/Notiz 2.md', '.fanotes/x.json']) assert.equal(store.claims(free), false, free)
  assert.equal(store.containsArchive('Mathe'), true)
  assert.equal(store.containsArchive(''), true)
  assert.equal(store.containsArchive('Physik'), false)
  assert.equal(store.containsArchive('Math'), false, 'a folder prefix is not a path prefix')
  assert.equal(store.isArchiveStored('Mathe/Blatt.fanote'), true)
  store.remove('Mathe/Blatt.fanote')
  assert.equal(store.claims('Mathe/Blatt.pdf'), false)
})

await test('pictures, worksheet records and drawing records are read from the archive under their legacy paths', async () => {
  const picture = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])
  const bytes = await write('markdown', {
    'note.md': utf8('# n\n'),
    'pictures/abc123.png': picture,
    'pictures/abc123.json': utf8('{"schemaVersion":1,"id":"abc123","textBoxes":[]}'),
    'assets/def456.json': utf8('{"title":"Skizze"}'),
    'assets/def456.png': picture,
  })
  const store = await indexed(new Map([['N.fanote', bytes]]))
  assert.deepEqual(await store.readSharedFile('.fanotes/worksheets/abc123.png'), picture)
  assert.equal(text(await store.readSharedFile('.fanotes/worksheets/abc123.json')), '{"schemaVersion":1,"id":"abc123","textBoxes":[]}')
  assert.equal(text(await store.readSharedFile('.fanotes/assets/def456.json')), '{"title":"Skizze"}')
  assert.deepEqual(await store.readSharedFile('.fanotes/assets/def456.png'), picture)
  assert.equal(await store.readSharedFile('.fanotes/assets/missing.png'), null)
  assert.equal(await store.readSharedFile('Other/x.png'), null)
  assert.equal(store.hasSharedFile('.fanotes/assets/def456.png'), true)
})

await test('a story archive lists and reads its files under the .story folder', async () => {
  const bytes = await write('story', { 'story.json': utf8('{"title":"Roman"}'), 'scenes/abc123.md': utf8('Es war einmal.') })
  const store = await indexed(new Map([['Roman.fanote', bytes]]))
  const [info] = store.list()
  assert.equal(info.logicalPath, 'Roman.story')
  assert.deepEqual(store.storyFiles('Roman.story')?.sort(), ['scenes/abc123.md', 'story.json'])
  assert.equal(text(await store.readStoryFile('Roman.story/scenes/abc123.md')), 'Es war einmal.')
  assert.equal(store.claims('Roman.story/scenes/neu.md'), false, 'the browser guard checks the story root instead (refuseArchiveWrite(match[1]))')
  assert.equal(store.claims('Roman.story'), true)
  assert.equal(store.storyFiles('Anders.story'), null)
})

await test('re-indexing follows a changed blob and forgets a removed one', async () => {
  const blobs = new Map([['N.fanote', await write('markdown', { 'note.md': utf8('eins') })]])
  const store = await indexed(blobs)
  assert.equal(await store.readText('N.md'), 'eins')
  blobs.set('N.fanote', await write('markdown', { 'note.md': utf8('zwei') }))
  await store.index('N.fanote')
  assert.equal(await store.readText('N.md'), 'zwei')
  blobs.delete('N.fanote')
  await store.index('N.fanote')
  assert.equal(store.list().length, 0)
})

await test('isArchivePath ignores hidden folders and story internals', () => {
  assert.equal(web.WebArchiveStore.isArchivePath('A/X.fanote'), true)
  assert.equal(web.WebArchiveStore.isArchivePath('A/X.FANOTE'), true)
  assert.equal(web.WebArchiveStore.isArchivePath('.fanotes/legacy-backup/X.fanote'), false)
  assert.equal(web.WebArchiveStore.isArchivePath('Roman.story/x.fanote'), false)
  assert.equal(web.WebArchiveStore.isArchivePath('A/X.pdf'), false)
})

await test('capability header: the web sends formats=fanote1 and the server accepts it', () => {
  assert.equal(header.WEB_SENDS_FANOTE1, true)
  const sent = header.webClientHeader('web')
  assert.match(sent, /^web\/\d+(\.\d+)*(-[0-9A-Za-z.]+)?(\+[0-9A-Za-z.]+)? \(web\); formats=fanote1$/u)
  const parsed = parseClientHeader(sent)
  assert.equal(parsed.product, 'web')
  assert.equal(parsed.platform, 'web')
  assert.equal(clientHasFanote(parsed), true)
  // Other builds (desktop, preview) build their own header or none: the web one is only for the web.
  assert.equal(header.webClientHeader('linux'), null)
  assert.equal(header.webClientHeader('browser-preview'), null)
  assert.equal(header.webClientHeader(undefined), null)
})

await test('sync host: an archive arrives and leaves as the exact bytes, never as a legacy file', async () => {
  const bytes = fixture('markdown-basic.fanote')
  const calls = []
  const files = new Map()
  const assets = new Map()
  const meta = new Map()
  const vaultApi = {
    files, folders: new Map(), assets, drawings: new Map(), worksheets: new Map(),
    getSubjectBooks: () => [], setSubjectBooks: async () => {},
    putFile: async (record) => { calls.push(['putFile', record.path]); files.set(record.path, record) },
    deleteFile: async (p) => { calls.push(['deleteFile', p]); files.delete(p) },
    putAsset: async (p, blob) => { calls.push(['putAsset', p, blob.type]); assets.set(p, blob) },
    deleteAsset: async (p) => { calls.push(['deleteAsset', p]); assets.delete(p) },
    putDrawing: async () => {}, deleteDrawing: async () => {}, putWorksheet: async () => {}, deleteWorksheet: async () => {},
    putFolders: async () => {}, readMeta: async (key) => meta.get(key), writeMeta: async (key, value) => { meta.set(key, value) }, invalidateTree: () => {},
  }
  const host = hostModule.createBrowserSyncHost(vaultApi)
  const entry = await host.write('Bio/Zellen.fanote', bytes, 1_700_000_000_000)
  assert.deepEqual(calls.map((call) => call[0]), ['putAsset'])
  assert.equal(calls[0][2], core.FANOTE_MIME_TYPE)
  assert.equal(entry.size, bytes.byteLength)
  assert.deepEqual(await host.read('Bio/Zellen.fanote'), bytes)
  assert.deepEqual((await host.scan()).map((item) => item.path), ['Bio/Zellen.fanote'])
  assert.equal(files.size, 0, 'no legacy note file next to the archive')
})

await test('handwriting is read from the note itself: without its record, and when the record is older', async () => {
  const link = await vite.ssrLoadModule('/src/lib/noteInkLink.ts')
  const famd = require('../electron/famd.cjs')
  const { packV2Ink } = require('../electron/famdV2.mjs')
  const at = (hour) => `2026-12-01T0${hour}:00:00.000Z`
  const page = (count, hour) => ({ schemaVersion: 1, title: 'Blatt', sourceWidth: 1000, sourceHeight: 1400, createdAt: at(8), updatedAt: at(hour), strokes: Array.from({ length: count }, (_, index) => ({ id: `s${index}`, color: '#112233', baseWidth: 3, points: [{ x: 0.1, y: 0.1, pressure: 0.5, t: 0 }, { x: 0.2, y: 0.2 + index / 100, pressure: 0.5, t: 8 }] })) })
  const record = (count, hour) => ({ id: 'blatt-1', title: 'Blatt', updatedAt: at(hour), imageRelativePath: 'x.png', dataRelativePath: 'x.json', drawingJson: JSON.stringify(page(count, hour)) })
  const strokesOf = (found) => JSON.parse(found.drawingJson).strokes
  for (const ink of [page(3, 9), packV2Ink(page(3, 9))]) {
    const text = famd.serializeFamd('# Blatt\n<!-- fanotes-ink:blatt-1 -->\n', { updatedAt: at(9), ink }, 'v2')
    const found = link.archivedNoteInk(text, null, 'blatt-1', 'Blatt')
    assert.equal(found.id, 'blatt-1')
    assert.equal(strokesOf(found).length, 3)
    assert.ok(strokesOf(found).every((stroke) => stroke.points.length === 2 && Math.abs(stroke.points[0].x - 0.1) < 0.001), 'every point')
    assert.equal(strokesOf(link.archivedNoteInk(text, record(1, 8), 'blatt-1', 'Blatt')).length, 3, 'an older record does not hide newer strokes')
    assert.equal(strokesOf(link.archivedNoteInk(text, record(5, 9), 'blatt-1', 'Blatt')).length, 3, 'the same age: the note')
    const newer = { ...record(5, 9), updatedAt: '2026-12-01T09:30:00.000Z' }
    assert.equal(strokesOf(link.archivedNoteInk(text, newer, 'blatt-1', 'Blatt')).length, 5, 'a record that came before its archive')
  }
  const empty = famd.serializeFamd('# Blatt\n', { updatedAt: at(9), ink: page(0, 9) }, 'v2')
  assert.equal(strokesOf(link.archivedNoteInk(empty, record(2, 8), 'blatt-1', 'Blatt')).length, 2, 'an old note whose handwriting is only in the record')
  assert.equal(link.archivedNoteInk('# Text\n', null, null, 'Blatt'), null)
})

await test('browserApi: every write path refuses archive notes and no archive writer is linked in', () => {
  const source = readFileSync(path.join(appRoot, 'src', 'lib', 'browserApi.ts'), 'utf8')
  assert.doesNotMatch(source, /writeFanote|writeZip|FanoteWriteInput/u, 'the web build never builds an archive')
  const method = (name) => {
    const start = source.indexOf(`    ${name}: async`)
    assert.ok(start > 0, name)
    const next = source.slice(start + 10).search(/\n    [a-zA-Z]+: /u)
    return source.slice(start, start + 10 + next)
  }
  for (const name of ['writeFile', 'saveDrawing', 'writeNoteLinks', 'writeNoteBackups', 'writeNoteAnnotations', 'writeNoteTextFields', 'mergeNoteTextFields', 'storyWrite']) {
    assert.match(method(name), /refuseArchiveWrite\(/u, name)
  }
  for (const name of ['renameEntry', 'moveEntry', 'trashEntry']) assert.match(method(name), /refuseArchiveStructure\(/u, name)
  // Name collisions: a new note, folder, PDF or story never takes an archive note's name.
  assert.match(source, /const storedExists = [^\n]*archives\.claims\(candidate\)/u)
  assert.match(source, /const taken = \(candidate: string\) => folders\.has\(candidate\) \|\| files\.has\(candidate\) \|\| archives\.claims\(candidate\)/u)
  // A server-backup restore keeps the archives it does not know.
  assert.match(source, /keptArchives/u)
})

await test('N2: saveDrawing for an archive note is refused before anything is written, and no other writer slipped through', () => {
  const source = readFileSync(path.join(appRoot, 'src', 'lib', 'browserApi.ts'), 'utf8')
  const start = source.indexOf('    saveDrawing: async')
  const body = source.slice(start, source.indexOf('\n    listDrawings:', start))
  const guard = body.indexOf('refuseArchiveWrite(logical)')
  assert.ok(guard > 0)
  assert.ok(guard < body.indexOf('await writeMany('), 'the guard comes before the first write')
  // Audit: every method of the api object that puts a note/companion record into `files` is either guarded or only ever creates a fresh, unclaimed name.
  const methods = source.slice(source.indexOf('  return {\n    platform: \'web\'')).split(/\n    (?=[a-zA-Z]+: )/u)
  const writers = methods.filter((chunk) => /stores\.get\('files'\)!\.put\(|store\.put\((record|famdRecord|link)\)|files\.set\((famdPath|path|link)/u.test(chunk))
  const names = writers.map((chunk) => /^([a-zA-Z]+):/u.exec(chunk)?.[1]).filter(Boolean)
  const fresh = new Set(['createNote', 'createFolder', 'storyCreate', 'setFolderColor', 'writeSubjectBooks', 'importSubjectBook', 'sync', 'importPdfNote', 'importWorksheet', 'importWorksheetFromData', 'writeRecognitionModel', 'restoreTrashed', 'setFolderLocations', 'resetAppData', 'restoreServerBackup'])
  const guarded = new Set(['writeFile', 'saveDrawing', 'writeNoteLinks', 'writeNoteBackups', 'writeNoteAnnotations', 'writeNoteTextFields', 'mergeNoteTextFields', 'renameEntry', 'moveEntry', 'trashEntry'])
  for (const name of names) assert.ok(fresh.has(name) || guarded.has(name), `unreviewed writer ${name}`)
  for (const name of names.filter((item) => guarded.has(item))) assert.match(methods.find((chunk) => chunk.startsWith(`${name}:`)), /refuseArchive(Write|Structure)\(/u, name)
})

await test('M3: an archive hold never replaces a deleted/conflict hold; saving the text as a copy works from the archive banner', () => {
  const { archiveHoldAction } = holds
  assert.equal(archiveHoldAction(true, undefined), 'set')
  assert.equal(archiveHoldAction(true, { kind: 'deleted', at: 1 }), 'keep')
  assert.equal(archiveHoldAction(true, { kind: 'conflict', at: 1, external: 'x' }), 'keep')
  assert.equal(archiveHoldAction(true, { kind: 'archive', at: 0 }), 'keep')
  assert.equal(archiveHoldAction(false, { kind: 'archive', at: 0 }), 'clear')
  assert.equal(archiveHoldAction(false, { kind: 'deleted', at: 1 }), 'keep')
  const tabs = readFileSync(path.join(appRoot, 'src', 'lib', 'useExternalTabChanges.ts'), 'utf8')
  assert.match(tabs, /holdKind !== 'deleted' && holdKind !== 'archive'/u, 'save-as accepts the archive hold')
  const banner = readFileSync(path.join(appRoot, 'src', 'components', 'ExternalChangeBanner.tsx'), 'utf8')
  assert.match(banner, /Text als Kopie speichern/u)
})

await test('M4: a server-backup restore drops the pre-conversion legacy files an archive note claims', async () => {
  const store = await indexed(new Map([['Mathe/Notiz.fanote', fixture('markdown-basic.fanote')], ['Skript/Blatt.fanote', fixture('pdf-note.fanote')]]))
  const rows = ['Mathe/Notiz.md', 'Mathe/Notiz.famd', 'Mathe/Anderes.md', 'Skript/Blatt.pdf', 'Skript/Blatt.famd', 'Skript/Neu.pdf'].map((p) => ({ path: p }))
  assert.deepEqual(web.dropRestoredShadows(store, rows).map((row) => row.path), ['Mathe/Anderes.md', 'Skript/Neu.pdf'])
  const source = readFileSync(path.join(appRoot, 'src', 'lib', 'browserApi.ts'), 'utf8')
  assert.match(source, /filesToRestore = dropRestoredShadows\(archives, restoredFiles\)/u)
  assert.match(source, /assetsToRestore = \[\.\.\.dropRestoredShadows\(archives, assetRows\), \.\.\.keptArchives\]/u)
})

await test('api: a web SyncApi request carries the header, a desktop one does not (its own hook decides)', async () => {
  const apiModule = await vite.ssrLoadModule('/src/lib/sync/api.ts')
  const seen = []
  const fetchStub = async (_url, init) => {
    seen.push(new Headers(init.headers).get('X-FaNotes-Client'))
    return new Response(JSON.stringify({ kdf: { name: 'x' } }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }
  globalThis.window = { fanotes: { platform: 'web' }, location: { origin: 'http://localhost' } }
  await new apiModule.SyncApi(null, fetchStub).prelogin('a@example.org')
  globalThis.window = { fanotes: { platform: 'linux' }, location: { origin: 'http://localhost' } }
  await new apiModule.SyncApi(null, fetchStub).prelogin('a@example.org')
  const hooked = new apiModule.SyncApi(null, fetchStub)
  hooked.clientHeader = () => 'desktop/1.0.0 (linux); formats=fanote1'
  await hooked.prelogin('a@example.org')
  delete globalThis.window
  assert.match(seen[0], /^web\/.* \(web\); formats=fanote1$/u)
  assert.equal(seen[1], null)
  assert.equal(seen[2], 'desktop/1.0.0 (linux); formats=fanote1')
})

await test('api: the sync client sends the web header on every request and the desktop hook keeps working', () => {
  const source = readFileSync(path.join(appRoot, 'src', 'lib', 'sync', 'api.ts'), 'utf8')
  assert.match(source, /headers\.set\('X-FaNotes-Client', client\)/u)
  assert.match(source, /this\.clientHeader\?\.\(\) \?\? webClientHeader\(\)/u)
})

await test('a re-index during an in-flight read is not overwritten by the older bytes', async () => {
  const a = await write('markdown', { 'note.md': utf8('v1') })
  const b = await write('markdown', { 'note.md': utf8('v2') })
  let serve = a
  let hold = null
  const store = new web.WebArchiveStore({
    readBytes: async () => { const bytes = serve; if (hold) await hold; return bytes },
    isTaken: () => false,
  })
  await store.index('M.fanote')
  store.cache.clear() // a cold cache, as after an eviction
  let open
  hold = new Promise((resolve) => { open = resolve })
  const reading = store.readText('M.md') // reads the old bytes and stalls
  serve = b
  hold = null
  await store.index('M.fanote') // a sync update re-indexes the archive meanwhile
  open()
  await reading
  assert.equal(await store.readText('M.md'), 'v2')
})

await vite.close()
let failed = 0
for (const [state, name, error] of results) {
  console.log(`${state} ${name}`)
  if (state === 'FAIL') { failed += 1; console.log(`  ${error?.stack ?? error}`) }
}
console.log(`${results.length - failed}/${results.length} passed`)
process.exit(failed ? 1 : 0)
