// Bug hunt 3 regression checks (web build, writing mode, main process). Everything is synthetic, in a temp dir.
// Part 2 (FANOTES_BUGHUNT_BROWSER=1, needs chromium and playwright-core in PLAYWRIGHT_CORE) drives the real web vault.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8')
const results = []
const test = async (name, body) => {
  try { await body(); results.push(['PASS', name]) } catch (error) { results.push(['FAIL', name, error]) }
}

const vite = await createServer({ root, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false } })
const tmp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'bughunt-3-app-'))
try {
  const names = await vite.ssrLoadModule('/src/lib/webNoteNames.ts')
  const commands = await vite.ssrLoadModule('/src/writing/editor/commands.ts')
  const docMod = await vite.ssrLoadModule('/src/writing/editor/doc.ts')
  const defaults = await vite.ssrLoadModule('/src/writing/model/defaults.ts')
  const runs = await vite.ssrLoadModule('/src/writing/model/runs.ts')
  const text = await vite.ssrLoadModule('/src/writing/ui/text.ts')

  await test('W7 a .famd is hidden only behind a note or PDF of its own folder', () => {
    const hidden = names.hiddenCompanionFamds(['A/Foo.famd', 'B/Foo.famd', 'B/Bar.famd', 'C/Baz.famd'], ['A/Foo.md', 'B/Bar.pdf', 'C/BAZ.markdown'])
    assert.deepEqual([...hidden].sort(), ['A/Foo.famd', 'B/Bar.famd', 'C/Baz.famd'])
    assert.ok(!hidden.has('B/Foo.famd'), 'B/Foo.famd has no note next to it')
  })

  await test('W3/W4 companion path and rename extension rules', () => {
    assert.equal(names.companionFamdPath('Fach/Skizze.pdf'), 'Fach/Skizze.famd')
    assert.equal(names.companionFamdPath('Fach/Skizze.markdown'), 'Fach/Skizze.famd')
    assert.equal(names.companionFamdPath('Fach/Skizze.famd'), '')
    const clean = (raw, fallback) => raw.trim() || fallback
    assert.equal(names.renamedFileName('Foo.md', 'Bar', 'Foo', clean), 'Bar.md')
    assert.equal(names.renamedFileName('Foo.markdown', 'Bar', 'Foo', clean), 'Bar.markdown')
    assert.equal(names.renamedFileName('Foo.markdown', 'Bar.markdown', 'Foo', clean), 'Bar.markdown')
    assert.equal(names.renamedFileName('Foo.md', 'Bar.markdown', 'Foo', clean), 'Bar.markdown')
    assert.equal(names.renamedFileName('Foo.md', '.md', 'Foo', clean), 'Foo.md')
    assert.equal(names.renamedFileName('Foo.famd', 'Bar', 'Foo', clean), 'Bar.famd')
  })

  await test('W6 the service worker never caches a failed navigation as the offline shell', () => {
    const source = read('scripts/build-web-pwa.mjs')
    const navigation = /request\.mode === 'navigate'[\s\S]*?\.catch\(/u.exec(source)?.[0] ?? ''
    assert.match(navigation, /(?:if \(|isShell && )response\.ok/u)
    assert.ok(navigation.indexOf('response.ok') < navigation.indexOf("put('./index.html'"))
  })

  const freshScenes = () => {
    const created = defaults.newStory({ title: 'Probe', language: 'de', deviceId: 'dev1' })
    return created
  }
  const sceneWith = (id, textValue, extra = {}) => ({ ...defaults.emptyScene('dev1', 'first', textValue), id, ...extra })

  await test('WM1 splitting at a scene inside a folder inside a chapter keeps the reading order', () => {
    const created = freshScenes()
    const ids = ['s1', 's2', 's3', 's4'].map((name) => `${name}${'x'.repeat(10)}`)
    const scenes = new Map(ids.map((id, index) => [id, sceneWith(id, `Text ${index + 1}`)]))
    const node = (id, index) => ({ id, kind: 'scene', title: `S${index + 1}`, status: 'draft' })
    const binder = [{ id: 'chapter1', kind: 'chapter', title: 'K1', children: [
      { id: 'folder1', kind: 'folder', title: 'F', children: [node(ids[0], 0), node(ids[1], 1), node(ids[2], 2)] },
      node(ids[3], 3),
    ] }]
    const doc = docMod.makeDoc({ ...created.manifest, binder }, scenes)
    const block = doc.flow.find((entry) => entry.ref.kind === 'para' && runs.runsText(entry.runs) === 'Text 2')
    const result = commands.splitScene({ doc, selection: docMod.caret({ block: block.key, offset: 4 }), storedMarks: null }, { chapter: true, titles: { scene: 'Szene', chapter: 'Kapitel 2' } })
    const order = result.doc.flow.filter((entry) => entry.ref.kind === 'para').map((entry) => runs.runsText(entry.runs))
    assert.deepEqual(order, ['Text 1', 'Text', ' 2', 'Text 3', 'Text 4'])
    const [first, second] = result.doc.manifest.binder
    assert.equal(first.children.length, 1, 'the first chapter keeps its folder')
    assert.deepEqual(first.children[0].children.map((child) => child.id), [ids[0], ids[1]])
    assert.equal(second.kind, 'chapter')
    assert.equal(second.children.length, 3)
    assert.equal(second.children[1].kind, 'folder')
    assert.deepEqual(second.children[1].children.map((child) => child.id), [ids[2]])
    assert.equal(second.children[2].id, ids[3])
  })

  await test('WM6 splitting a scene moves the footnotes and comments of the moved text', () => {
    const created = freshScenes()
    const scene = sceneWith('sceneAAAAAAAA', 'Vorher')
    scene.paragraphs = [
      { ...scene.paragraphs[0], runs: [{ text: 'Vo' }, { text: '', m: { fn: 'fnAAAAAAAA' } }, { text: 'rher' }] },
      { ...scene.paragraphs[0], id: 'paraBBBBBBBB', key: 'a5', runs: [{ text: 'Nachher' }, { text: '', m: { fn: 'fnBBBBBBBB' } }, { text: 'x', m: { cm: 'cmBBBBBBBB' } }] },
    ]
    scene.footnotes = { fnAAAAAAAA: { id: 'fnAAAAAAAA', runs: [{ text: 'bleibt' }] }, fnBBBBBBBB: { id: 'fnBBBBBBBB', runs: [{ text: 'geht' }] } }
    scene.comments = { cmBBBBBBBB: { id: 'cmBBBBBBBB', author: 'a', at: 'now', text: 'geht' } }
    const binder = [{ id: 'chapter1', kind: 'chapter', title: 'K1', children: [{ id: scene.id, kind: 'scene', title: 'S', status: 'draft' }] }]
    const doc = docMod.makeDoc({ ...created.manifest, binder }, new Map([[scene.id, scene]]))
    const block = doc.flow.find((entry) => entry.ref.kind === 'para')
    const result = commands.splitScene({ doc, selection: docMod.caret({ block: block.key, offset: 4 }), storedMarks: null }, { titles: { scene: 'Szene', chapter: 'Kapitel' } })
    const [kept, moved] = [...result.doc.scenes.values()]
    assert.deepEqual(Object.keys(kept.footnotes ?? {}), ['fnAAAAAAAA'])
    assert.deepEqual(Object.keys(moved.footnotes ?? {}), ['fnBBBBBBBB'])
    assert.equal(kept.comments, undefined)
    assert.deepEqual(Object.keys(moved.comments ?? {}), ['cmBBBBBBBB'])
  })

  await test('FE1 splitting a scene inside a comment keeps ONE record, owned by the head scene', () => {
    const created = freshScenes()
    const scene = sceneWith('sceneAAAAAAAA', 'x')
    scene.paragraphs = [
      { ...scene.paragraphs[0], runs: [{ text: 'Vor ' }, { text: 'Mittendrin', m: { cm: 'cmSpanAAAAA' } }, { text: ' Rest' }] },
      { ...scene.paragraphs[0], id: 'paraBBBBBBBB', key: 'a5', runs: [{ text: 'Nur hinten', m: { cm: 'cmBackBBBBB' } }] },
    ]
    scene.comments = {
      cmSpanAAAAA: { id: 'cmSpanAAAAA', author: 'a', at: 'now', text: 'span' },
      cmBackBBBBB: { id: 'cmBackBBBBB', author: 'a', at: 'now', text: 'back' },
    }
    const binder = [{ id: 'chapter1', kind: 'chapter', title: 'K1', children: [{ id: scene.id, kind: 'scene', title: 'S', status: 'draft' }] }]
    const doc = docMod.makeDoc({ ...created.manifest, binder }, new Map([[scene.id, scene]]))
    const block = doc.flow.find((entry) => entry.ref.kind === 'para')
    const result = commands.splitScene({ doc, selection: docMod.caret({ block: block.key, offset: 8 }), storedMarks: null }, { titles: { scene: 'Szene', chapter: 'Kapitel' } })
    const [kept, moved] = [...result.doc.scenes.values()]
    assert.deepEqual(Object.keys(kept.comments ?? {}), ['cmSpanAAAAA'], 'the head still anchors the straddling comment')
    assert.deepEqual(Object.keys(moved.comments ?? {}), ['cmBackBBBBB'], 'no second record (the Inspector would list it twice)')
  })

  await test('FI2 the prepared PDF carries the placeholder ratio of the legacy frame too', async () => {
    const prep = await vite.ssrLoadModule('/src/lib/pdfPrepare.ts')
    const page = { rotate: 90, getViewport: ({ rotation }) => (rotation % 180 ? { width: 100, height: 141 } : { width: 141, height: 100 }) }
    const open = async () => ({ pdf: { getPage: async () => page }, task: { destroy: async () => {} } })
    const prepared = await prep.preparePdfDocument('Rot.pdf', open, async () => new Uint8Array([1, 2, 3]), () => 1)
    assert.ok(Math.abs(prepared.ratio - 141 / 100) < 1e-9 || Math.abs(prepared.ratio - 100 / 141) < 1e-9)
    assert.ok(prepared.legacyRatio != null && Math.abs(prepared.legacyRatio - prepared.ratio) > 0.1, 'legacy frame ignores /Rotate')
  })

  await test('FW4 the web trash keeps the linked-folder mapping for the undo', () => {
    const api = read('src/lib/browserApi.ts')
    assert.match(api, /forgottenLocations \? \{ locations: forgottenLocations \}/u)
    assert.match(api, /if \(snapshot\.locations\)[\s\S]*?persistFolderLocations\(\)/u)
  })

  await test('N1-W4 a failed web trash write is reported apart from "too large"', () => {
    const api = read('src/lib/browserApi.ts')
    assert.match(api, /let undoToken: string \| null = ''/u, 'too large yields the empty token')
    assert.match(api, /catch \{ undoToken = null \}/u, 'a failed write yields null')
    const app = read('src/App.tsx')
    assert.match(app, /copyFailed: undoToken === null && isWeb/u)
    assert.match(app, /items\.some\(\(item\) => item\.copyFailed\)/u)
  })

  await test('WM2 a popover replacement is skipped once the paragraph changed', () => {
    const created = freshScenes()
    const doc = docMod.makeDoc(created.manifest, new Map(created.scenes.map((entry) => [entry.id, entry])))
    const block = doc.flow.find((entry) => entry.ref.kind === 'para')
    let state = { doc, selection: docMod.caret({ block: block.key, offset: 0 }), storedMarks: null }
    state = commands.insertText(state, 'Das Haus ist rot')
    const key = state.doc.flow.find((entry) => entry.ref.kind === 'para').key
    const opened = runs.runsText(state.doc.flow.find((entry) => entry.ref.kind === 'para').runs)
    assert.ok(commands.replaceInBlockRange(state, key, 4, 8, 'Auto', 'after', opened), 'unchanged text is replaced')
    const edited = commands.deleteBackward({ ...state, selection: docMod.caret({ block: key, offset: 3 }) })
    assert.equal(commands.replaceInBlockRange(edited, key, 4, 8, 'Auto', 'after', opened), null)
  })

  await test('WM3 crash recovery keeps a footnote-only edit', async () => {
    const storage = await vite.ssrLoadModule('/src/writing/storage.ts')
    const merge = await vite.ssrLoadModule('/src/writing/model/merge.ts')
    const disk = sceneWith('sceneCCCCCCCC', 'Gleicher Absatz')
    disk.footnotes = { fnCCCCCCCC: { id: 'fnCCCCCCCC', runs: [{ text: 'alt' }] } }
    const journal = { ...disk, footnotes: { fnCCCCCCCC: { id: 'fnCCCCCCCC', runs: [{ text: 'neu' }] } } }
    assert.equal(merge.mergeScenes(journal, disk).changedFromRight, false, 'precondition: the paragraph comparison sees no change')
    assert.equal(storage.sidecarsDiffer(merge.mergeScenes(journal, disk).scene, disk), true)
    assert.equal(storage.sidecarsDiffer(disk, { ...disk, footnotes: { ...disk.footnotes } }), false)
    const store = new Map()
    globalThis.localStorage = { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, value), removeItem: (key) => store.delete(key) }
    try {
      const source = storage.journalKey ? storage.journalKey('story.story') : null
      if (source) {
        store.set(source, JSON.stringify({ scenes: [journal] }))
        const project = { manifest: freshScenes().manifest, scenes: new Map([[disk.id, disk]]) }
        const recovered = storage.recoverJournal('story.story', project)
        assert.equal(recovered.recovered, 1)
        assert.equal(recovered.scenes.get(disk.id).footnotes.fnCCCCCCCC.runs[0].text, 'neu')
      }
    } finally { delete globalThis.localStorage }
  })

  await test('WM5 hyphen-joined compounds count as one word', () => {
    assert.equal(text.countText('Hals-Nasen-Ohren-Arzt').words, 1)
    assert.equal(text.countText('Der Hals-Nasen-Ohren-Arzt kam').words, 3)
    assert.equal(text.countText('ein Wort - und noch eins').words, 5)
    assert.equal(text.countText('Satz – Gedankenstrich').words, 2)
    assert.equal(text.countText('Hals- und Nasenarzt').words, 3)
    assert.equal(text.countText('Seite 10-12').words, 2)
    assert.equal(text.countRuns([{ text: 'E-Mail-Adresse und mehr' }]).words, 3)
  })

  await test('WM4 the scene panel reads the live binder, not the throttled copy', () => {
    const source = read('src/writing/ui/WritingMode.tsx')
    const block = /const scenePanel = useMemo\(\(\) => \{[\s\S]*?\}, \[headSceneId[^\]]*\]\)/u.exec(source)?.[0] ?? ''
    assert.ok(block, 'scene panel memo found')
    assert.ok(!block.includes('slowDoc'), 'no throttled doc in the scene panel')
  })

  await test('MP1 page statistics are written synchronously on quit', async () => {
    const { createLocalPageStats } = require('../electron/page-stats-local.cjs')
    const directory = path.join(tmp, 'stats')
    const store = createLocalPageStats({ directory, atomicWrite: async () => { throw new Error('async write must not be needed') }, delayMs: 60_000 })
    store.set('/vault', 'a.md', { words: 3 })
    store.flushAllSync()
    const fresh = createLocalPageStats({ directory, atomicWrite: async () => {} })
    assert.deepEqual(fresh.get('/vault', 'a.md'), { words: 3 })
    assert.deepEqual(fs.readdirSync(directory).filter((name) => name.endsWith('.tmp')), [])
  })

  await test('MP2 an unreadable config.json is saved before it can be replaced', async () => {
    const { preserveUnreadableConfig } = require('../electron/config-recovery.cjs')
    const file = path.join(tmp, 'config.json')
    fs.writeFileSync(file, '{ "vaultPath": "/meine/Notizen", ')
    const backup = await preserveUnreadableConfig(file, Date.UTC(2026, 10, 29, 12, 0, 0))
    assert.match(path.basename(backup), /^config\.json\.corrupt-2026-11-29T12-00-00-000Z$/u)
    assert.equal(fs.readFileSync(backup, 'utf8'), '{ "vaultPath": "/meine/Notizen", ')
    assert.equal(await preserveUnreadableConfig(path.join(tmp, 'missing.json')), null)
    const main = read('electron/main.cjs')
    assert.match(main, /const backupPath = await preserveUnreadableConfig\(configPath\(\)\)/u)
    assert.match(main, /if \(!isPlainObject\(parsed\)\) throw/u)
  })

  await test('MP3 an unreadable worksheet journal is never treated as empty', async () => {
    const { createWorksheetJournal } = require('../electron/worksheet-journal.cjs')
    const file = path.join(tmp, 'journal.json')
    const writes = []
    const journal = createWorksheetJournal({ filePath: () => file, atomicWrite: async (target, data) => { writes.push(data); fs.writeFileSync(target, data) }, retryDelayMs: 1 })
    assert.deepEqual(await journal.read(), [], 'a missing file is an empty journal')
    await journal.mutate((entries) => [...entries, { vault: '/v', id: 'abc', notePath: 'n.md', at: 1 }])
    await journal.mutate((entries) => [...entries, { vault: '/v', id: 'def', notePath: 'n.md', at: 2 }])
    assert.deepEqual((await journal.read()).map((entry) => entry.id), ['abc', 'def'])
    fs.rmSync(file)
    fs.mkdirSync(file) // EISDIR: unreadable, not missing
    writes.length = 0
    await assert.rejects(journal.mutate(() => [{ vault: '/v', id: 'new', notePath: '', at: 3 }]))
    assert.equal(writes.length, 0, 'nothing was written over the unreadable journal')
    fs.rmdirSync(file)
    fs.writeFileSync(file, '{ not json')
    assert.deepEqual(await journal.read(), [])
    assert.ok(fs.readdirSync(tmp).some((name) => name.startsWith('journal.json.corrupt-')), 'damaged JSON is kept')
  })

  await test('MP4 persistConfig claims the write queue before it awaits anything', () => {
    const main = read('electron/main.cjs')
    const body = /async function persistConfig\([\s\S]*?\n\}\n/u.exec(main)?.[0] ?? ''
    assert.ok(body.includes('configWriteQueue = configWriteQueue'))
    assert.ok(body.indexOf('configWriteQueue = configWriteQueue') < body.indexOf('await fsp.mkdir'), 'queue slot before the first await')
    assert.ok(!/\bawait\b/u.test(body.slice(0, body.indexOf('configWriteQueue = configWriteQueue')).replace(/\/\/.*$/gmu, '')), 'no await before the slot')
  })

  if (process.env.FANOTES_BUGHUNT_BROWSER === '1') await import('./check-bughunt-3-app-browser.mjs').then((module) => module.run(vite, test, tmp))
} finally {
  await vite.close()
  fs.rmSync(tmp, { recursive: true, force: true })
}

let failed = 0
for (const [state, name, error] of results) {
  console.log(`${state} ${name}`)
  if (state === 'FAIL') { failed += 1; console.log(error?.stack ?? error) }
}
if (failed) process.exit(1)
console.log(`${results.length} checks passed`)
