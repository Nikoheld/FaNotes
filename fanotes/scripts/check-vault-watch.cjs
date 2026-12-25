// Unit checks for the external-change detection of the vault (electron/vault-watch.cjs)
// and for what the app does with open notes when their files change (src/lib/externalTabs.mjs).
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { isIgnoredWatchPath, isIgnoredImportWatchPath, flattenTree, diffSignatures, createVaultWatcher } = require('../electron/vault-watch.cjs')
const { watchFolders, isUnwatchedFolder } = require('../electron/folder-watch.cjs')
const { importCandidateFolders, scanImportCandidates } = require('../electron/fanote-import.cjs')

// Ignore rules
for (const ignored of ['.fanotes/state.json', 'Physik/.hidden.md', 'Physik/.note.md.123.abc.tmp', 'a/b.tmp', 'x.md~', 'a/b.sync-conflict-2026.md', 'dl.crdownload', '', null]) {
  assert.equal(isIgnoredWatchPath(ignored), true, String(ignored))
}
for (const shown of ['Physik/Optik.md', 'Bilder/foto.png', 'a b/c.famd']) assert.equal(isIgnoredWatchPath(shown), false, shown)
for (const ignored of ['.fanotes/assets/ink.famd', '.fanotes/pdf-side/.hidden.famd', '.fanotes/pdf-side/A/x.tmp']) assert.equal(isIgnoredImportWatchPath(ignored), true, ignored)
for (const shown of ['Fach/Skript.famd', '.fanotes/pdf-side/Fach/Skript.pdf.famd', 'Roman.story/scenes/a.md']) assert.equal(isIgnoredImportWatchPath(shown), false, shown)

// Diff
const tree = (files) => files.map(([p, m, s]) => ({ name: p, relativePath: p, kind: 'file', modifiedAt: m, size: s }))
const a = flattenTree([{ name: 'Physik', relativePath: 'Physik', kind: 'folder', children: tree([['Physik/a.md', 'm1', 1], ['Physik/b.md', 'm1', 2]]) }])
const b = flattenTree([{ name: 'Physik', relativePath: 'Physik', kind: 'folder', children: tree([['Physik/a.md', 'm2', 1], ['Physik/c.md', 'm1', 3]]) }])
const diff = diffSignatures(a, b)
assert.deepEqual(diff, { added: ['Physik/c.md'], removed: ['Physik/b.md'], changed: ['Physik/a.md'] })
assert.deepEqual(diffSignatures(a, a), { added: [], removed: [], changed: [] })
// A rename shows as remove + add.
const renamed = diffSignatures(flattenTree(tree([['x.md', 'm', 1]])), flattenTree(tree([['y.md', 'm', 1]])))
assert.deepEqual([renamed.added, renamed.removed], [['y.md'], ['x.md']])

// Interval policy: fast while fs.watch fails, slow when healthy, paused while hidden.
async function intervalPolicy() {
  const makeFake = () => {
    const f = { intervals: [], cleared: 0 }
    f.setIntervalFn = (fn, ms) => { const h = { fn, ms, unref() {} }; f.intervals.push(h); return h }
    f.clearIntervalFn = () => { f.cleared += 1 }
    return f
  }
  const base = { getRoots: () => ['/x'], scan: async () => [], onChange() {}, debounceMs: 1, intervalMs: 20000, healthyIntervalMs: 120000 }
  const fakeWatcher = () => ({ close() {}, on() {} })
  const broken = makeFake()
  const w1 = createVaultWatcher({ ...base, ...broken, watch: () => { throw new Error('ENOSPC') } })
  w1.start(); await w1.rescan()
  assert.equal(w1.currentIntervalMs(), 20000, 'failing fs.watch keeps 20 s')
  w1.stop()
  const ok = makeFake()
  const w2 = createVaultWatcher({ ...base, ...ok, watch: fakeWatcher })
  w2.start(); await w2.rescan()
  assert.equal(w2.currentIntervalMs(), 120000, 'healthy watchers back off to 120 s')
  w2.setActive(false)
  assert.equal(w2.currentIntervalMs(), 0, 'paused while hidden')
  w2.setActive(true)
  assert.equal(w2.currentIntervalMs(), 120000, 'resumes')
  w2.stop()
  const noWatch = makeFake()
  const w3 = createVaultWatcher({ ...base, ...noWatch })
  w3.start(); await w3.rescan()
  assert.equal(w3.currentIntervalMs(), 20000, 'no fs.watch: 20 s')
  w3.stop()
  console.log('vault watch interval checks passed')
}

// Watcher against a real temp directory (rescan path, no fs.watch dependency).
async function main() {
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'fanotes-watch-'))
  try {
    const scan = async () => {
      const out = []
      for (const name of fs.readdirSync(dir)) {
        if (isIgnoredWatchPath(name)) continue
        const stat = fs.statSync(path.join(dir, name))
        out.push({ name, relativePath: name, kind: 'file', modifiedAt: String(stat.mtimeMs), size: stat.size })
      }
      return out
    }
    const events = []
    const watcher = createVaultWatcher({ getRoots: () => [dir], scan, onChange: (d) => events.push(d), debounceMs: 5, intervalMs: 3600000 })
    fs.writeFileSync(path.join(dir, 'one.md'), 'x')
    watcher.start()
    await watcher.rescan() // baseline is silent
    assert.equal(events.length, 0)
    fs.writeFileSync(path.join(dir, 'two.md'), 'hello')
    fs.writeFileSync(path.join(dir, '.two.md.1.tmp'), 'temp')
    await watcher.rescan()
    assert.deepEqual(events.at(-1), { added: ['two.md'], removed: [], changed: [] })
    await watcher.rescan()
    assert.equal(events.length, 1, 'unchanged rescan stays silent')
    fs.unlinkSync(path.join(dir, 'one.md'))
    await watcher.rescan()
    assert.deepEqual(events.at(-1).removed, ['one.md'])
    // The renderer was handed a tree without a file that has not yet been seen leaving (own trash): when the file
    // comes back before the next walk, it is reported as added instead of vanishing as "unchanged".
    fs.writeFileSync(path.join(dir, 'back.md'), 'restore me')
    await watcher.rescan()
    const before = events.length
    watcher.adopt(await scan().then((entries) => entries.filter((entry) => entry.name !== 'back.md')))
    await watcher.rescan()
    assert.deepEqual(events.slice(before).at(-1), { added: ['back.md'], removed: [], changed: [] }, 'a file the renderer does not show is reported even though the last walk saw it')
    watcher.stop()
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
  console.log('vault watch checks passed')
}

// Open notes whose files change outside FaNotes: the pure decisions, then a run against real files and the real watcher diffs.
async function reconcileChecks() {
  const tabs = await import(pathToFileURL(path.join(__dirname, '..', 'src', 'lib', 'externalTabs.mjs')).href)
  const {
    OWN_WRITE_MEMORY, sameNoteText, rememberOwnWrite, isOwnWrite, normalizeVaultChange, tabVaultPaths, implicatedTabPaths,
    decideTabReconcile, decideUntypedSave, renameCandidates, companionToFollow, conflictCopyBase, conflictDeviceName,
  } = tabs

  // Texts are compared without line endings and trailing whitespace, nothing else.
  assert.equal(sameNoteText('a\r\nb\n\n', 'a\nb'), true)
  assert.equal(sameNoteText('a b', 'a  b'), false)
  assert.equal(sameNoteText(undefined, ''), true)

  // Own writes: newest first, bounded, matched by content.
  let own = []
  for (const body of ['1', '2', '3', '4', '5', '3']) own = rememberOwnWrite(own, body)
  assert.equal(own.length, OWN_WRITE_MEMORY)
  assert.equal(isOwnWrite(own, '3\n'), true)
  assert.equal(isOwnWrite(own, '2'), true)
  assert.equal(isOwnWrite(own, '1'), false, 'aged out')
  assert.equal(isOwnWrite(own, '33'), false)

  // A save nobody typed must never put the loaded (old) text back over a file the sync already replaced.
  {
    const old = '# Plan\n\nold text\n'
    const pulled = '# Plan\n\nnewer text from the other device\n'
    const facts = { content: old, savedContent: old, ownWrites: rememberOwnWrite([], old) }
    assert.deepEqual(decideUntypedSave({ ...facts, disk: { exists: true, content: pulled } }), { action: 'skip' }, 'pulled text must survive')
    assert.deepEqual(decideUntypedSave({ ...facts, disk: { exists: true, content: old } }), { action: 'write' })
    assert.deepEqual(decideUntypedSave({ ...facts, ownWrites: rememberOwnWrite([], 'earlier own save'), disk: { exists: true, content: 'earlier own save' } }), { action: 'write' })
    assert.deepEqual(decideUntypedSave({ ...facts, disk: { exists: false } }), { action: 'skip' }, 'a remote delete must not be undone by a stats save')
    assert.deepEqual(decideUntypedSave({ ...facts, content: `${old}typed`, disk: { exists: false } }), { action: 'write' }, 'typed text is never dropped')
    assert.deepEqual(decideUntypedSave({ ...facts, disk: null }), { action: 'write' })
    assert.deepEqual(decideUntypedSave({ ...facts, content: `${old}typed`, disk: { exists: true, content: pulled } }), { action: 'write' }, 'typed text is settled by the first-keystroke check')
    // The same facts through the reconcile decision: a typed tab over a pulled file is a conflict, a clean one reloads.
    assert.equal(decideTabReconcile({ content: `${old}typed`, savedContent: old, disk: { exists: true, content: pulled } }).action, 'conflict')
    assert.equal(decideTabReconcile({ content: old, savedContent: old, disk: { exists: true, content: pulled } }).action, 'reload')
  }

  // The IPC payload is not trusted; a full list may be incomplete.
  assert.deepEqual(normalizeVaultChange({ added: ['a.md', 5, ''], removed: 'x', changed: ['b.md'] }), { added: ['a.md'], removed: [], changed: ['b.md'], unreliable: false })
  assert.equal(normalizeVaultChange({ added: Array.from({ length: 500 }, (_, i) => `n${i}.md`), removed: [], changed: [] }).unreliable, true)
  assert.equal(normalizeVaultChange({ added: [], removed: [], changed: [], truncated: true }).unreliable, true)
  assert.equal(normalizeVaultChange(null).unreliable, true)
  assert.deepEqual(normalizeVaultChange(undefined).added, [])

  // Which open notes a change is about: the note and its .famd companion.
  assert.deepEqual(tabVaultPaths('Physik/a.md'), ['Physik/a.md', 'Physik/a.famd'])
  assert.deepEqual(tabVaultPaths('Physik/a.famd'), ['Physik/a.famd'])
  assert.deepEqual(tabVaultPaths('x.pdf'), ['x.pdf', 'x.famd'])
  const open = ['a.md', 'b.md', 'Doc/c.famd', 'p.pdf']
  const change = (parts) => normalizeVaultChange({ added: [], removed: [], changed: [], ...parts })
  assert.deepEqual(implicatedTabPaths(open, change({ changed: ['b.md'] })), ['b.md'])
  assert.deepEqual(implicatedTabPaths(open, change({ removed: ['p.famd'] })), ['p.pdf'])
  assert.deepEqual(implicatedTabPaths(open, change({ added: ['other.md'] })), [])
  assert.deepEqual(implicatedTabPaths(open, change({ truncated: true })), open)
  assert.deepEqual(implicatedTabPaths(open, null), open)

  // Decisions. Neither the typed text nor the file is ever overwritten by one of them.
  const there = (content) => ({ exists: true, content })
  const decide = (facts) => decideTabReconcile({ content: 'one', savedContent: 'one', ownWrites: [], ...facts })
  assert.deepEqual(decide({ disk: there('one\n') }), { action: 'none' }, 'unchanged')
  assert.deepEqual(decide({ disk: null }), { action: 'none' }, 'unreadable: leave alone')
  assert.deepEqual(decide({ disk: there('two') }), { action: 'reload', content: 'two' }, 'clean tab, outside edit: reload')
  assert.deepEqual(decide({ content: 'one!', disk: there('two') }), { action: 'conflict', external: 'two' }, 'dirty tab, outside edit: conflict')
  assert.deepEqual(decide({ content: 'one!', disk: there('one') }), { action: 'none' }, 'dirty tab, file untouched')
  assert.deepEqual(decide({ content: 'one!', ownWrites: rememberOwnWrite([], 'one!'), disk: there('one!') }), { action: 'none' }, 'own autosave seen before the tab was updated')
  assert.deepEqual(decide({ content: 'one!!', ownWrites: rememberOwnWrite([], 'one!'), disk: there('one!') }), { action: 'none' }, 'own autosave while typing on')
  assert.deepEqual(decide({ content: 'same', disk: there('same\n') }), { action: 'adopt' }, 'the typed text already is the file')
  assert.deepEqual(decide({ disk: { exists: false } }), { action: 'deleted' }, 'deleted outside, clean or not')
  assert.deepEqual(decide({ content: 'one!', disk: { exists: false } }), { action: 'deleted' })
  assert.deepEqual(decide({ hold: 'deleted', disk: { exists: false } }), { action: 'none' }, 'already on hold')
  assert.deepEqual(decide({ hold: 'conflict', content: 'one!', disk: { exists: false } }), { action: 'deleted' }, 'a conflicting file that then vanished')
  assert.deepEqual(decide({ hold: 'deleted', disk: there('one') }), { action: 'release' }, 'the file came back unchanged')
  assert.deepEqual(decide({ hold: 'deleted', disk: there('two') }), { action: 'reload', content: 'two' }, 'the file came back changed, nothing typed')
  assert.deepEqual(decide({ hold: 'deleted', content: 'one!', disk: there('two') }), { action: 'conflict', external: 'two' }, 'the file came back changed, text typed meanwhile')
  assert.deepEqual(decide({ hold: 'conflict', content: 'one!', heldExternal: 'two', disk: there('two') }), { action: 'none' }, 'conflict already announced')
  assert.deepEqual(decide({ hold: 'conflict', content: 'one!', heldExternal: 'two', disk: there('three') }), { action: 'conflict', external: 'three' }, 'edited again outside')
  assert.deepEqual(decide({ hold: 'conflict', content: 'one!', heldExternal: 'two', disk: there('one') }), { action: 'release' }, 'outside edit reverted')
  assert.deepEqual(decide({ content: 'a\nb', savedContent: 'a\nb', disk: there('a\r\nb\r\n') }), { action: 'none' }, 'line endings only')

  // Where a vanished note may have gone.
  const sig = (modifiedAt, size) => ({ modifiedAt, size })
  const after = new Map([['m.md', sig('t1', 5)], ['n.famd', sig('t9', 70)], ['z.md', sig('t2', 5)]])
  assert.deepEqual(renameCandidates({ from: 'n.md', added: ['m.md', 'n.famd', 'z.md'], before: sig('t1', 5), after }), ['m.md'], 'same signature')
  assert.deepEqual(renameCandidates({ from: 'n.md', added: ['m.md', 'n.famd', 'z.md'], before: sig('t8', 5), after }), ['m.md', 'z.md'], 'no signature match: a few of the same kind, the text decides')
  assert.deepEqual(renameCandidates({ from: 'n.md', added: ['m.md'], before: sig('t1', 5), after, taken: ['m.md'] }), [], 'already open as another tab')
  assert.deepEqual(renameCandidates({ from: 'n.md', added: Array.from({ length: 7 }, (_, i) => `f${i}.md`), before: null }), [], 'too many to read blindly')
  assert.deepEqual(renameCandidates({ from: 'n.md', added: ['n.famd'] }), [], 'the orphaned companion is not the note')
  assert.deepEqual(renameCandidates({ from: 'n.md', added: ['n.markdown'], before: sig('t1', 5), after: new Map([['n.markdown', sig('t1', 5)]]) }), ['n.markdown'], 'extension change')
  assert.deepEqual(renameCandidates({ from: 'x.pdf', added: ['y.pdf'], before: sig('t', 9), after: new Map([['y.pdf', sig('t', 9)]]) }), ['y.pdf'])
  assert.deepEqual(renameCandidates({ from: 'x.pdf', added: ['y.pdf'], before: sig('t', 9), after: new Map([['y.pdf', sig('t2', 9)]]) }), [], 'a PDF has no text to compare: signature or nothing')
  assert.deepEqual(companionToFollow({ from: 'a/n.md', to: 'a/m.md' }), { from: 'a/n.famd', to: 'a/m.famd' })
  assert.deepEqual(companionToFollow({ from: 'a/n.md', to: 'b/n.md' }), { from: 'a/n.famd', to: 'b/n.famd' })
  assert.equal(companionToFollow({ from: 'a/n.md', to: 'a/n.markdown' }), null, 'same stem: nothing to move')
  assert.equal(companionToFollow({ from: 'a.famd', to: 'b.famd' }), null, 'a handwriting note is its own companion')

  // Conflict copies keep the sync convention; only Markdown keeps its extension.
  assert.equal(conflictCopyBase('Physik/a.md'), 'Physik/a.md')
  assert.equal(conflictCopyBase('Physik/a.famd'), 'Physik/a.md')
  assert.equal(conflictCopyBase('x.pdf'), 'x.md')
  assert.equal(conflictDeviceName(' Laptop ', 'linux'), 'Laptop')
  assert.equal(conflictDeviceName('', 'win32'), 'Windows-Gerät')
  assert.equal(conflictDeviceName(undefined, 'something'), 'Gerät')

  // The decisions against real files and the diffs the real watcher produces.
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'fanotes-tabs-'))
  try {
    let clock = 1_700_000_000_000
    const put = (name, text) => {
      fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true })
      fs.writeFileSync(path.join(dir, name), text)
      clock += 5000
      fs.utimesSync(path.join(dir, name), clock / 1000, clock / 1000)
    }
    const stat = (name) => { const info = fs.statSync(path.join(dir, name)); return { modifiedAt: String(info.mtimeMs), size: info.size } }
    const NOTE = /\.(md|markdown|pdf)$/iu
    // Like the app's tree: a `.famd` next to a note of the same name is that note's companion and stays out of the list.
    const scan = async () => {
      const names = fs.readdirSync(dir).filter((name) => !isIgnoredWatchPath(name))
      const stems = new Set(names.filter((name) => NOTE.test(name)).map((name) => name.replace(NOTE, '')))
      return names
        .filter((name) => !(name.endsWith('.famd') && stems.has(name.slice(0, -5))))
        .map((name) => ({ name, relativePath: name, kind: 'file', ...stat(name) }))
    }
    const events = []
    const watcher = createVaultWatcher({ getRoots: () => [dir], scan, onChange: (d) => events.push(d), debounceMs: 5, intervalMs: 3600000 })
    put('a.md', 'one')
    put('a.famd', 'one\n<!-- ink payload -->')
    await watcher.rescan()

    const tab = { path: 'a.md', content: 'one', savedContent: 'one', ownWrites: [], hold: null, heldExternal: null }
    const diskOf = (name) => (fs.existsSync(path.join(dir, name)) ? { exists: true, content: fs.readFileSync(path.join(dir, name), 'utf8') } : { exists: false })
    const step = async (model = tab) => {
      const seen = events.length
      await watcher.rescan()
      const raw = events.length > seen ? events.at(-1) : null
      if (!raw) return { action: 'none', change: null }
      const change = normalizeVaultChange(raw)
      if (!implicatedTabPaths([model.path], change).length) return { action: 'none', change }
      const decision = decideTabReconcile({ content: model.content, savedContent: model.savedContent, ownWrites: model.ownWrites, disk: diskOf(model.path), hold: model.hold, heldExternal: model.heldExternal })
      return { ...decision, change }
    }

    // The app's own autosave comes back as an event and is no outside edit, even before the tab is updated.
    tab.content = 'one, then typing'
    tab.ownWrites = rememberOwnWrite(tab.ownWrites, tab.content)
    put('a.md', tab.content)
    assert.equal((await step()).action, 'none', 'own autosave')
    tab.savedContent = tab.content

    // An outside edit of an idle note (the active note too): the tab reloads.
    put('a.md', 'edited outside')
    let result = await step()
    assert.deepEqual([result.action, result.content], ['reload', 'edited outside'])
    tab.content = tab.savedContent = result.content

    // The same while the user has unsaved text: both sides survive, saving pauses.
    tab.content = 'edited outside, plus my words'
    put('a.md', 'edited outside, and again')
    result = await step()
    assert.deepEqual([result.action, result.external], ['conflict', 'edited outside, and again'])
    tab.hold = 'conflict'
    tab.heldExternal = result.external
    assert.equal(fs.readFileSync(path.join(dir, 'a.md'), 'utf8'), 'edited outside, and again', 'the file still holds the outside version')
    assert.equal(tab.content, 'edited outside, plus my words', 'the typed text is still in the tab')
    assert.equal((await step()).action, 'none', 'nothing new')
    put('a.md', 'a third version')
    result = await step()
    assert.deepEqual([result.action, result.external], ['conflict', 'a third version'])

    // Deleted outside: the text stays, nothing is written back, and the orphaned companion is no rename target.
    fs.unlinkSync(path.join(dir, 'a.md'))
    result = await step()
    assert.equal(result.action, 'deleted')
    assert.deepEqual(result.change.removed, ['a.md'])
    assert.deepEqual(result.change.added, ['a.famd'], 'the companion shows up as a note of its own')
    assert.deepEqual(renameCandidates({ from: 'a.md', added: result.change.added }), [])
    tab.hold = 'deleted'
    tab.heldExternal = null
    assert.equal(decideTabReconcile({ ...tab, disk: diskOf('a.md') }).action, 'none')
    // It comes back (restored from the trash) with the text the tab was based on: the pause lifts.
    put('a.md', tab.savedContent)
    result = await step()
    assert.equal(result.action, 'release')
    tab.hold = null

    // Renamed outside (only the note, as Explorer does): same signature, same text, and the companion is left behind.
    put('n.md', 'rename me')
    put('n.famd', 'rename me\n<!-- ink payload -->')
    await watcher.rescan()
    const second = { path: 'n.md', content: 'rename me, typed', savedContent: 'rename me', ownWrites: [], hold: null, heldExternal: null }
    const beforeSignature = stat('n.md')
    fs.renameSync(path.join(dir, 'n.md'), path.join(dir, 'm.md'))
    result = await step(second)
    assert.equal(result.action, 'deleted')
    assert.deepEqual([...result.change.added].sort(), ['m.md', 'n.famd'])
    const afterSignatures = new Map((await scan()).map((entry) => [entry.relativePath, { modifiedAt: entry.modifiedAt, size: entry.size }]))
    const candidates = renameCandidates({ from: 'n.md', added: result.change.added, before: beforeSignature, after: afterSignatures })
    assert.deepEqual(candidates, ['m.md'])
    assert.equal(sameNoteText(diskOf('m.md').content, second.savedContent), true, 'the text decides before a tab follows')
    assert.deepEqual(companionToFollow({ from: 'n.md', to: 'm.md' }), { from: 'n.famd', to: 'm.famd' })
    assert.equal(diskOf('n.famd').exists, true, 'the companion is still there, as a note of its own')

    // Two identical copies are no safe rename: the caller sees two candidates and keeps the tab on hold.
    put('twin1.md', 'same text')
    await watcher.rescan()
    const twin = { path: 'twin1.md', content: 'same text', savedContent: 'same text', ownWrites: [], hold: null, heldExternal: null }
    const twinBefore = stat('twin1.md')
    fs.copyFileSync(path.join(dir, 'twin1.md'), path.join(dir, 'twin2.md'))
    fs.copyFileSync(path.join(dir, 'twin1.md'), path.join(dir, 'twin3.md'))
    fs.utimesSync(path.join(dir, 'twin2.md'), fs.statSync(path.join(dir, 'twin1.md')).atime, fs.statSync(path.join(dir, 'twin1.md')).mtime)
    fs.utimesSync(path.join(dir, 'twin3.md'), fs.statSync(path.join(dir, 'twin1.md')).atime, fs.statSync(path.join(dir, 'twin1.md')).mtime)
    fs.unlinkSync(path.join(dir, 'twin1.md'))
    result = await step(twin)
    assert.equal(result.action, 'deleted')
    const twinAfter = new Map((await scan()).map((entry) => [entry.relativePath, { modifiedAt: entry.modifiedAt, size: entry.size }]))
    assert.equal(renameCandidates({ from: 'twin1.md', added: result.change.added, before: twinBefore, after: twinAfter }).length, 2)

    // A PDF note: removal and rename are detected by signature; the file itself is never read.
    put('x.pdf', '%PDF-1.4 not really')
    await watcher.rescan()
    const pdfBefore = stat('x.pdf')
    fs.renameSync(path.join(dir, 'x.pdf'), path.join(dir, 'y.pdf'))
    await watcher.rescan()
    const pdfChange = normalizeVaultChange(events.at(-1))
    assert.deepEqual(implicatedTabPaths(['x.pdf'], pdfChange), ['x.pdf'])
    const pdfAfter = new Map((await scan()).map((entry) => [entry.relativePath, { modifiedAt: entry.modifiedAt, size: entry.size }]))
    assert.deepEqual(renameCandidates({ from: 'x.pdf', added: pdfChange.added, before: pdfBefore, after: pdfAfter }), ['y.pdf'])
    watcher.stop()
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
  console.log('open note reconciliation checks passed')
}

// The real watch of a folder tree (the periodic rescan is disabled, so only the OS watcher can report).
async function realWatch() {
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'fanotes-watch-real-'))
  const nested = path.join(dir, 'Physik', 'Optik')
  fs.mkdirSync(nested, { recursive: true })
  const scan = async () => {
    const out = []
    const walk = (rel) => {
      for (const entry of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
        const next = rel ? `${rel}/${entry.name}` : entry.name
        if (isIgnoredWatchPath(next)) continue
        if (entry.isDirectory()) walk(next)
        else { const stat = fs.statSync(path.join(dir, next)); out.push({ name: entry.name, relativePath: next, kind: 'file', modifiedAt: String(stat.mtimeMs), size: stat.size }) }
      }
    }
    walk('')
    return out
  }
  const events = []
  const watcher = createVaultWatcher({ getRoots: () => [dir], scan, onChange: (d) => events.push(d), watch: watchFolders, debounceMs: 20, intervalMs: 3600000 })
  const waitFor = async (predicate, label) => {
    for (let i = 0; i < 200; i += 1) {
      if (predicate()) return
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    throw new Error(`the watch never reported: ${label}`)
  }
  try {
    watcher.start()
    await watcher.rescan() // baseline (also installs the watcher)
    fs.writeFileSync(path.join(nested, 'neu.md'), 'x')
    await waitFor(() => events.some((e) => e.added.includes('Physik/Optik/neu.md')), 'nested add')
    fs.writeFileSync(path.join(nested, 'neu.md'), 'longer content')
    await waitFor(() => events.some((e) => e.changed.includes('Physik/Optik/neu.md')), 'nested change')
    fs.unlinkSync(path.join(nested, 'neu.md'))
    await waitFor(() => events.some((e) => e.removed.includes('Physik/Optik/neu.md')), 'nested remove')
    // Every save puts a new file in the old one's place. What happens to that one later is reported all the same.
    const seen = async (kind, relative, change) => {
      events.length = 0
      change()
      await waitFor(() => events.some((e) => e[kind].includes(relative)), `${kind} ${relative}`)
    }
    const at = (relative) => path.join(dir, relative)
    const save = (relative, text) => { fs.writeFileSync(at(`${relative}.tmp`), text); fs.renameSync(at(`${relative}.tmp`), at(relative)) }
    for (const note of ['Notiz.md', 'Physik/Optik/Notiz.md']) {
      await seen('added', note, () => save(note, 'eins'))
      await seen('changed', note, () => save(note, 'zwei Worte'))
      await seen('changed', note, () => save(note, 'drei Worte hier'))
      await seen('changed', note, () => fs.writeFileSync(at(note), 'von einem anderen Programm'))
      await seen('removed', note, () => fs.unlinkSync(at(note)))
    }
    // Folders that are made, moved and made anew under their old name.
    await seen('added', 'Neu/Tief/a.md', () => { fs.mkdirSync(at('Neu/Tief'), { recursive: true }); fs.writeFileSync(at('Neu/Tief/a.md'), 'a') })
    await seen('changed', 'Neu/Tief/a.md', () => fs.writeFileSync(at('Neu/Tief/a.md'), 'a und b'))
    await seen('added', 'Alt/Tief/a.md', () => fs.renameSync(at('Neu'), at('Alt')))
    await seen('changed', 'Alt/Tief/a.md', () => fs.writeFileSync(at('Alt/Tief/a.md'), 'a, b und c'))
    await seen('added', 'Neu/b.md', () => { fs.mkdirSync(at('Neu')); fs.writeFileSync(at('Neu/b.md'), 'b') })
    await seen('removed', 'Neu/b.md', () => fs.unlinkSync(at('Neu/b.md')))
    await seen('removed', 'Alt/Tief/a.md', () => fs.rmSync(at('Alt'), { recursive: true }))
  } finally {
    watcher.stop()
    fs.rmSync(dir, { recursive: true, force: true })
  }
  // A system that runs out of watches says so (the watcher then looks every 20 s), and no watch stays behind.
  const crowded = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'fanotes-watch-crowded-'))
  try {
    for (const name of ['a', 'b', '.verborgen']) fs.mkdirSync(path.join(crowded, name))
    let open = 0
    const full = (limit) => () => {
      if (open >= limit) throw Object.assign(new Error('no space left'), { code: 'ENOSPC' })
      open += 1
      return { close() { open -= 1 }, on() {} }
    }
    assert.throws(() => watchFolders(crowded, {}, () => {}, { platform: 'linux', watch: full(2) }), /no space left/)
    assert.equal(open, 0, 'the watches made before are closed')
    const roomy = watchFolders(crowded, {}, () => {}, { platform: 'linux', watch: full(3) })
    assert.equal(open, 3, 'the folder and its two visible folders')
    roomy.close()
    assert.equal(open, 0)
    let asked = null
    watchFolders(crowded, { persistent: false }, () => {}, { platform: 'win32', watch: (_root, options) => { asked = options; return {} } })
    assert.deepEqual(asked, { persistent: false, recursive: true }, 'Windows and macOS watch the tree themselves')
  } finally { fs.rmSync(crowded, { recursive: true, force: true }) }
  assert.deepEqual(['.fanotes', '.fanotes/pdf-side', '.fanotes/pdf-side/Fach', 'Fach/Unter'].filter(isUnwatchedFolder), [])
  assert.deepEqual(['.git', '.fanotes/history', '.fanotes/pdf-side/.x', 'Fach/.x'].filter((name) => !isUnwatchedFolder(name)), [])
  console.log('folder tree watch checks passed')
}
/** One vault with linked folders under a real watcher; `look` is the periodic look (off unless given). */
async function watched(roots, run, { watch = watchFolders, look = 3600000 } = {}) {
  const events = []
  const scan = async () => {
    const out = []
    const walk = (root, base, rel) => {
      for (const entry of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
        const next = rel ? `${rel}/${entry.name}` : entry.name
        if (isIgnoredWatchPath(next)) continue
        const stat = fs.statSync(path.join(root, next))
        if (entry.isDirectory()) { out.push({ relativePath: base + next, kind: 'folder' }); walk(root, base, next) }
        else out.push({ relativePath: base + next, kind: 'file', modifiedAt: String(stat.mtimeMs), size: stat.size })
      }
    }
    roots.forEach((root, index) => { if (fs.existsSync(root)) walk(root, index ? `Verknüpft ${index}/` : '', '') })
    return out
  }
  const watcher = createVaultWatcher({ getRoots: () => roots, scan, onChange: (d) => events.push(d), watch, debounceMs: 20, intervalMs: look, healthyIntervalMs: look })
  const seen = async (kind, names, change) => {
    events.length = 0
    await change()
    for (let i = 0; i < 200; i += 1) {
      if (names.every((name) => events.some((e) => e[kind].includes(name)))) return
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    throw new Error(`never reported: ${kind} ${names.join(', ')}`)
  }
  try { watcher.start(); await watcher.rescan(); await run({ watcher, seen, events }) } finally { watcher.stop() }
}

/** Linux: how many watches this process holds with the system. */
const systemWatches = () => fs.readdirSync('/proc/self/fdinfo').reduce((sum, fd) => {
  try { return sum + (fs.readFileSync(`/proc/self/fdinfo/${fd}`, 'utf8').match(/^inotify /gm)?.length ?? 0) } catch { return sum }
}, 0)

async function foldersComeAndGo() {
  const base = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'fanotes-watch-folders-'))
  // Another drive where there is one (Linux keeps /dev/shm in memory).
  const drive = fs.mkdtempSync(path.join(fs.existsSync('/dev/shm') ? '/dev/shm' : base, 'fanotes-watch-linked-'))
  const vault = path.join(base, 'Tresor')
  const at = (relative) => path.join(vault, relative)
  const put = (absolute, text = 'x') => { fs.mkdirSync(path.dirname(absolute), { recursive: true }); fs.writeFileSync(absolute, text) }
  put(at('a.md')); put(path.join(drive, 'Fach/b.md')); put(path.join(base, 'Woanders/Tief/c.md'))
  try {
    await watched([vault, drive], async ({ seen }) => {
      const count = () => (process.platform === 'linux' ? systemWatches() : 0)
      const start = count()
      await seen('added', ['Voll', 'Voll/1.md', 'Voll/Tief/2.md'], () => { put(at('Voll/1.md')); put(at('Voll/Tief/2.md')) })
      await seen('added', ['Umbenannt/1.md', 'Umbenannt/Tief/2.md'], () => fs.renameSync(at('Voll'), at('Umbenannt')))
      await seen('changed', ['Umbenannt/Tief/2.md'], () => put(at('Umbenannt/Tief/2.md'), 'mehr Text'))
      await seen('added', ['Woanders/Tief/c.md'], () => fs.renameSync(path.join(base, 'Woanders'), at('Woanders')))
      await seen('changed', ['Woanders/Tief/c.md'], () => put(at('Woanders/Tief/c.md'), 'mehr Text'))
      if (process.platform === 'linux') assert.equal(count(), start + 4, 'two folders with one inside each')
      // Moved out of the vault and deleted: neither keeps a watch.
      await seen('removed', ['Woanders/Tief/c.md'], () => fs.renameSync(at('Woanders'), path.join(base, 'Woanders')))
      await seen('removed', ['Umbenannt/1.md'], () => fs.rmSync(at('Umbenannt'), { recursive: true }))
      assert.equal(count(), process.platform === 'linux' ? start : 0, 'the watches of folders that left are closed')
      // The linked folder: a save there, then an edit, a new folder with a file, a deletion.
      const linked = path.join(drive, 'Fach/b.md')
      await seen('changed', ['Verknüpft 1/Fach/b.md'], () => { fs.writeFileSync(`${linked}.tmp`, 'gesichert'); fs.renameSync(`${linked}.tmp`, linked) })
      await seen('changed', ['Verknüpft 1/Fach/b.md'], () => fs.writeFileSync(linked, 'von aussen geändert'))
      await seen('added', ['Verknüpft 1/Neu/d.md'], () => put(path.join(drive, 'Neu/d.md')))
      await seen('removed', ['Verknüpft 1/Fach/b.md'], () => fs.unlinkSync(linked))
    })
    if (process.platform === 'linux') assert.equal(systemWatches(), 0, 'nothing is watched after the end')
  } finally {
    fs.rmSync(base, { recursive: true, force: true }); fs.rmSync(drive, { recursive: true, force: true })
  }
  console.log('folders made, renamed, moved in and out, and a linked folder: passed')
}

async function withoutWatches() {
  if (process.platform !== 'linux') return // the folder-by-folder watch is Linux only
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'fanotes-watch-limit-'))
  const at = (relative) => path.join(dir, relative)
  for (const name of ['A', 'B', 'C']) { fs.mkdirSync(at(name)); fs.writeFileSync(at(`${name}/n.md`), 'x') }
  const linux = (watch) => (root, options, listener) => watchFolders(root, options, listener, { platform: 'linux', watch })
  const changes = async ({ watcher, seen }, periodic) => {
    assert.equal(watcher.currentIntervalMs(), periodic)
    await seen('changed', ['C/n.md'], () => fs.writeFileSync(at('C/n.md'), 'geändert'))
    await seen('added', ['D/neu.md'], () => { fs.mkdirSync(at('D')); fs.writeFileSync(at('D/neu.md'), 'x') })
    await seen('removed', ['D/neu.md'], () => fs.rmSync(at('D'), { recursive: true }))
    await seen('changed', ['C/n.md'], () => fs.writeFileSync(at('C/n.md'), 'x'))
  }
  const enospc = () => Object.assign(new Error('System limit for number of file watchers reached'), { code: 'ENOSPC' })
  try {
    // The limit is reached while the vault opens: no watch at all, the periodic look finds everything.
    let made = 0
    await watched([dir], (run) => changes(run, 60), { look: 60, watch: linux((...args) => { if (made >= 2) throw enospc(); made += 1; return fs.watch(...args) }) })
    // It is reached later, by a new folder: the watcher turns to the fast periodic look by itself.
    const left = { count: 4 }
    const events = []
    let files = [{ relativePath: 'x.md', kind: 'file', modifiedAt: '1', size: 1 }]
    const late = createVaultWatcher({ getRoots: () => [dir], scan: async () => files, onChange: (d) => events.push(d), debounceMs: 5, intervalMs: 200, healthyIntervalMs: 3600000,
      watch: linux((...args) => { if (left.count <= 0) throw enospc(); left.count -= 1; return fs.watch(...args) }) })
    late.start(); await late.rescan()
    assert.equal(late.currentIntervalMs(), 3600000, 'all watches stand: the slow look')
    fs.mkdirSync(at('E'))
    for (let i = 0; i < 100 && late.currentIntervalMs() !== 200; i += 1) await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(late.currentIntervalMs(), 200, 'no watch for the new folder: the fast look')
    await new Promise((resolve) => setTimeout(resolve, 100))
    files = [...files, { relativePath: 'E/still.md', kind: 'file', modifiedAt: '1', size: 1 }]
    for (let i = 0; i < 100 && !events.length; i += 1) await new Promise((resolve) => setTimeout(resolve, 20))
    late.stop()
    assert.deepEqual(events.map((e) => e.added), [['E/still.md']], 'and it reports what no watch saw')
    fs.rmdirSync(at('E'))
    // A network folder: the watches stand and never say a word about what another computer does.
    await watched([dir], (run) => changes(run, 60), { look: 60, watch: linux(() => ({ close() {}, on() {} })) })
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  console.log('watch limit reached and a silent network folder: the periodic look finds everything')
}

/** The vault goes away and comes back as another folder: the look fails, then says so, also when nothing changed, and watches again. */
async function vaultBack() {
  if (process.platform === 'win32') return // a watched folder cannot be taken away there
  const base = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'fanotes-watch-back-'))
  const root = path.join(base, 'Tresor')
  const fill = () => { fs.mkdirSync(root); fs.writeFileSync(path.join(root, 'n.md'), 'x') }
  fill()
  const events = []
  const watcher = createVaultWatcher({ getRoots: () => [root], scan: async () => fs.readdirSync(root).map((name) => ({ relativePath: name, kind: 'file', modifiedAt: '1', size: fs.statSync(path.join(root, name)).size })), onChange: (diff) => events.push(diff), watch: watchFolders, debounceMs: 20, intervalMs: 100, healthyIntervalMs: 3600000 })
  const until = async (done, what) => { for (let i = 0; i < 200; i += 1) { if (done()) return; await new Promise((resolve) => setTimeout(resolve, 25)) } throw new Error(`never: ${what}`) }
  try {
    watcher.start(); await watcher.rescan()
    fs.rmSync(root, { recursive: true })
    await until(() => watcher.currentIntervalMs() === 100, 'the fast look while the vault is away')
    assert.deepEqual(events, [], 'a vault that is away is no list of deleted notes')
    fill()
    await until(() => events.some((diff) => diff.returned), 'the report that it is back')
    events.length = 0
    assert.equal(watcher.currentIntervalMs(), 3600000, 'watched again')
    fs.writeFileSync(path.join(root, 'n.md'), 'länger')
    await until(() => events.some((diff) => diff.changed.includes('n.md') && !diff.returned), 'a change in the vault that is back')
  } finally { watcher.stop(); fs.rmSync(base, { recursive: true, force: true }) }
  console.log('a vault that was away and came back: passed')
}

async function largeVault() {
  if (process.platform !== 'linux') return
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'fanotes-watch-large-'))
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  try {
    for (let i = 0; i < 1000; i += 1) {
      const folder = path.join(dir, `Fach ${i % 40}`, `Thema ${i}`)
      fs.mkdirSync(folder, { recursive: true })
      for (let n = 0; n < 5; n += 1) fs.writeFileSync(path.join(folder, `${n}.md`), 'x')
    }
    const measure = async (name, open) => {
      const before = performance.now()
      let events = 0
      // The app has two of them on the vault: the tree's and the one for files to take over.
      const both = [open(() => { events += 1 }), open(() => { events += 1 })]
      const ms = performance.now() - before
      await wait(100)
      const watches = systemWatches()
      const cpu = process.cpuUsage(); const switches = process.resourceUsage().voluntaryContextSwitches; events = 0
      await wait(1000)
      const used = process.cpuUsage(cpu)
      const idle = { events, cpuMs: Math.round((used.user + used.system) / 100) / 10, wakeUps: process.resourceUsage().voluntaryContextSwitches - switches }
      for (const watcher of both) watcher.close()
      console.log(`${name}: ${watches} watches, ready after ${Math.round(ms)} ms, idle for 1 s: ${JSON.stringify(idle)}`)
      return { watches, idle }
    }
    if (process.env.WATCH_COMPARE === '1') await measure('Node, every file', (tell) => fs.watch(dir, { recursive: true, persistent: false }, tell))
    const mine = await measure('every folder', (tell) => watchFolders(dir, { persistent: false }, tell))
    assert.equal(mine.watches, 1041, '1000 folders in 40, and the vault: one watch each, however many files they hold')
    assert.equal(mine.idle.events, 0, 'nothing happens in an idle vault')
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
}

async function newArrivalStore() {
  const { loadArrivals, saveArrivals, externalArrivals, ARRIVAL_CAP, ARRIVAL_TTL_MS, SYNC_GRACE_MS } = await import('../src/lib/newArrivals.mjs')
  const mem = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => { m.set(k, v) }, removeItem: (k) => { m.delete(k) } } }
  const now = 1_800_000_000_000
  const storage = mem()
  saveArrivals(storage, '/v1', new Map([['a.md', now - 1000], ['old.md', now - ARRIVAL_TTL_MS - 1]]))
  assert.deepEqual([...loadArrivals(storage, '/v1', now).keys()], ['a.md'], 'persisted across restart, expired dropped')
  assert.equal(loadArrivals(storage, '/v2', now).size, 0, 'per vault')
  const many = new Map(Array.from({ length: ARRIVAL_CAP + 50 }, (_, i) => [`f${i}.md`, now - i]))
  saveArrivals(storage, '/v1', many)
  assert.equal(loadArrivals(storage, '/v1', now).size, ARRIVAL_CAP, 'capped')
  saveArrivals(storage, '/v1', new Map())
  assert.equal(loadArrivals(storage, '/v1', now).size, 0, 'cleared')
  storage.setItem('fanotes.newArrivals.v1:/v3', '{broken')
  assert.equal(loadArrivals(storage, '/v3', now).size, 0, 'corrupt store tolerated')
  assert.equal(loadArrivals(null, '/v1', now).size, 0)
  // Only files from outside count: not during/after sync, not sync-written, not our own.
  const base = { files: ['a.md', 'b.md'], now, syncBusy: false, syncEndedAt: 0, syncWritten: new Map(), ownRecently: false }
  assert.deepEqual(externalArrivals(base), ['a.md', 'b.md'])
  assert.deepEqual(externalArrivals({ ...base, syncBusy: true }), [], 'mid-pull rescan')
  assert.deepEqual(externalArrivals({ ...base, syncEndedAt: now - SYNC_GRACE_MS + 1 }), [], 'just after sync')
  assert.deepEqual(externalArrivals({ ...base, syncEndedAt: now - SYNC_GRACE_MS - 1 }), ['a.md', 'b.md'])
  assert.deepEqual(externalArrivals({ ...base, syncWritten: new Map([['a.md', now - 60_000]]) }), ['b.md'], 'sync-written path')
  assert.deepEqual(externalArrivals({ ...base, ownRecently: true }), [])
  console.log('new-arrival store checks passed')
}

// A save names one folder: the watcher re-reads that folder only; everything it cannot place walks the whole vault.
async function targetedScan() {
  const files = new Map([['A/x.md', 'f:1:1'], ['A/y.md', 'f:1:2'], ['B/z.md', 'f:1:3'], ['A/Sub', 'd'], ['A', 'd'], ['B', 'd']])
  const entriesOf = (folder) => [...files].filter(([key]) => key.startsWith(folder ? `${folder}/` : '') && !key.includes('/', folder ? folder.length + 1 : 0))
    .map(([key, value]) => (value === 'd' ? { name: key, relativePath: key, kind: 'folder', children: [] } : { name: key, relativePath: key, kind: 'file', modifiedAt: value.split(':')[1], size: Number(value.split(':')[2]) }))
  let walks = 0
  let listings = []
  const walkTree = () => {
    walks += 1
    const build = (folder) => entriesOf(folder).map((entry) => (entry.kind === 'folder' ? { ...entry, children: build(entry.relativePath) } : entry))
    return build('')
  }
  let handler = null
  const changes = []
  const watcher = createVaultWatcher({
    getRoots: () => ['/vault', '/linked'],
    scan: async () => walkTree(),
    scanFolders: async (folders) => { listings.push(folders); return new Map(folders.map((folder) => [folder, entriesOf(folder)])) },
    onChange: (diff) => changes.push(diff),
    watch: (root, _options, callback) => { if (root === '/vault') handler = callback; return { close() {}, on() {} } },
    debounceMs: 1, setIntervalFn: () => ({ unref() {} }), clearIntervalFn() {},
  })
  const settle = () => new Promise((resolve) => setTimeout(resolve, 15))
  await watcher.rescan()
  assert.equal(walks, 1, 'the first pass walks the vault')
  // A note in A was saved: one folder is listed, the walk does not run again.
  files.set('A/x.md', 'f:2:1')
  handler('change', 'A/x.md')
  await settle()
  assert.equal(walks, 1, 'a save does not walk the vault')
  assert.deepEqual(listings, [['A']])
  assert.deepEqual(changes.at(-1), { added: [], removed: [], changed: ['A/x.md'] })
  // Several saves in the same folder name it once.
  files.set('A/x.md', 'f:3:1')
  handler('change', 'A/x.md'); handler('change', 'A/x.md'); handler('rename', 'A/new.md')
  files.set('A/new.md', 'f:3:9')
  await settle()
  assert.equal(walks, 1)
  assert.deepEqual(changes.at(-1), { added: ['A/new.md'], removed: [], changed: ['A/x.md'] })
  // A new folder is a structure change: the full walk.
  files.set('A/Neu', 'd')
  handler('rename', 'A/Neu')
  await settle()
  assert.equal(walks, 2, 'a new folder walks the vault')
  assert.deepEqual(changes.at(-1).added, ['A/Neu'])
  // An event without a name, and an event from a linked location, cannot be placed.
  files.set('B/z.md', 'f:9:3')
  handler('change', null)
  await settle()
  assert.equal(walks, 3, 'an event without a name walks the vault')
  assert.deepEqual(changes.at(-1).changed, ['B/z.md'])
  // The periodic / focus rescan always walks.
  await watcher.rescan()
  assert.equal(walks, 4)
  // Settled: events work and nothing is queued; not while a change waits for its pass.
  assert.equal(watcher.isSettled(), true, 'nothing queued')
  handler('change', 'B/z.md'); files.set('B/z.md', 'f:10:3')
  assert.equal(watcher.isSettled(), false, 'a change waits for its pass')
  await settle()
  assert.equal(watcher.isSettled(), true)
  // A folder that cannot be listed falls back to the walk.
  files.set('B/z.md', 'f:10:3')
  const failing = createVaultWatcher({ getRoots: () => ['/vault'], scan: async () => walkTree(), scanFolders: async () => null, onChange: (diff) => changes.push(diff), watch: (_root, _options, callback) => { handler = callback; return { close() {}, on() {} } }, debounceMs: 1, setIntervalFn: () => ({ unref() {} }), clearIntervalFn() {} })
  await failing.rescan()
  const before = walks
  files.set('B/z.md', 'f:11:3')
  handler('change', 'B/z.md')
  await settle()
  assert.equal(walks, before + 1, 'an unlistable folder falls back to the walk')
  assert.deepEqual(changes.at(-1).changed, ['B/z.md'])
  watcher.stop(); failing.stop()
  console.log('targeted vault scan checks passed')
}
// Real physical scans: parity, added-only hints, periodic fallback, and events that must force a full scan.
async function importArrivalWatcher() {
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'fanotes-import-arrivals-'))
  const put = (name, content = 'x') => {
    const target = path.join(dir, ...name.split('/'))
    fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, content)
    const when = new Date(Date.now() - 3600_000); fs.utimesSync(target, when, when)
  }
  const atomic = (name, content) => {
    const target = path.join(dir, ...name.split('/'))
    fs.writeFileSync(`${target}.tmp`, content); fs.renameSync(`${target}.tmp`, target)
  }
  const waitFor = async (predicate, label) => {
    for (let attempt = 0; attempt < 150 && !predicate(); attempt += 1) await new Promise((resolve) => setTimeout(resolve, 20))
    assert.ok(predicate(), label)
  }
  const events = []
  const hints = () => events.flatMap((event) => event.added)
  const options = (onChange) => ({
    getRoots: () => [dir], scan: () => scanImportCandidates(dir),
    scanFolders: async (folders) => importCandidateFolders(await scanImportCandidates(dir, null, folders), folders),
    isIgnoredPath: isIgnoredImportWatchPath, fileChangesOnly: true, onChange, debounceMs: 5, intervalMs: 20, healthyIntervalMs: 20,
  })
  let periodic = null
  let targeted = null
  try {
    for (const name of ['Root.md', 'Fach/Existing.famd', 'Fach/Skript.fanote', 'Fach/Skript.famd', 'Fach/Sub/Deep.famd', '.fanotes/pdf-side/Fach/Baseline.pdf.famd', '.fanotes/assets/Ignored.famd', 'Roman.story/story.json', 'Roman.story/scenes/old.md', 'image.png']) put(name)
    fs.mkdirSync(path.join(dir, 'Fach', 'Replace.famd'))
    const all = (await scanImportCandidates(dir)).map((entry) => entry.relativePath)
    assert.ok(all.includes('Fach/Skript.famd') && all.includes('.fanotes/pdf-side/Fach/Baseline.pdf.famd'))
    assert.ok(!all.includes('Fach/Skript.fanote') && !all.includes('.fanotes/assets/Ignored.famd') && !all.includes('image.png'))
    for (const folder of ['', 'Fach', 'Fach/Sub', '.fanotes', '.fanotes/pdf-side', '.fanotes/pdf-side/Fach', 'Roman.story']) {
      const full = importCandidateFolders(await scanImportCandidates(dir), [folder])
      const targeted = importCandidateFolders(await scanImportCandidates(dir, null, [folder]), [folder])
      assert.deepEqual(targeted, full, `targeted/full parity for ${folder || '<root>'}`)
    }
    for (const folder of ['fach', 'Missing', 'Roman.story/scenes']) assert.equal(importCandidateFolders(await scanImportCandidates(dir, null, [folder]), [folder]), null, folder)

    periodic = createVaultWatcher(options((diff) => events.push(diff)))
    await periodic.rescan()
    assert.equal(periodic.currentIntervalMs(), 20, 'no fs.watch keeps the fallback armed')
    assert.deepEqual(hints(), [], 'initial baseline is silent')
    atomic('Fach/Existing.famd', 'one, edited')
    await waitFor(() => events.some((event) => event.changed.includes('Fach/Existing.famd')), 'existing autosave')
    assert.ok(!hints().includes('Fach/Existing.famd'))
    put('Fach/New.famd', 'new')
    await waitFor(() => hints().includes('Fach/New.famd'), 'first creation')
    atomic('Fach/New.famd', 'new, then autosaved'); await periodic.rescan()
    assert.equal(hints().filter((file) => file === 'Fach/New.famd').length, 1, 'no autosave loop')
    put('.fanotes/pdf-side/Fach/Skript.pdf.famd', 'side')
    await waitFor(() => hints().includes('.fanotes/pdf-side/Fach/Skript.pdf.famd'), 'periodic hidden backdated arrival')
    periodic.stop()

    let handler = null
    let fullScans = 0
    targeted = createVaultWatcher({
      ...options((diff) => events.push(diff)),
      scan: async () => { fullScans += 1; return scanImportCandidates(dir) },
      watch: (_root, _options, callback) => { handler = callback; return { close() {}, on() {} } },
      intervalMs: 3600000, healthyIntervalMs: 3600000,
    })
    await targeted.rescan()
    put('Fach/Case.famd'); handler('rename', 'fach/Case.famd')
    await waitFor(() => hints().includes('Fach/Case.famd'), 'case-varied event')
    const originalReaddir = fs.promises.readdir
    let storyRootListings = 0
    try {
      fs.promises.readdir = async (target, ...args) => {
        if (path.resolve(String(target)) === path.resolve(dir)) storyRootListings += 1
        return originalReaddir.call(fs.promises, target, ...args)
      }
      put('Roman.story/scenes/new.md'); handler('rename', 'Roman.story/scenes/new.md')
      await waitFor(() => hints().includes('Roman.story/scenes/new.md'), 'story-inner event')
      assert.equal(fullScans, 3, 'case variation and story-inner events forced full scans')
      assert.equal(storyRootListings, 1, 'story-inner targeting returns null before walking; exactly one fallback lists the root')
    } finally {
      fs.promises.readdir = originalReaddir
    }
    fs.rmSync(path.join(dir, 'Fach', 'Replace.famd'), { recursive: true })
    put('Fach/Replace.famd', 'now a file'); handler('rename', 'Fach/Replace.famd')
    await waitFor(() => hints().includes('Fach/Replace.famd'), 'directory to file replacement')
    put('Fach/Nudged.famd'); targeted.nudge()
    await waitFor(() => hints().includes('Fach/Nudged.famd'), 'structural nudge')
    assert.equal(fullScans, 5, 'type replacement and structural nudge used full scans')
  } finally {
    periodic?.stop(); targeted?.stop()
    fs.rmSync(dir, { recursive: true, force: true })
  }
  console.log('import candidate and arrival watcher checks passed')
}

main().then(targetedScan).then(importArrivalWatcher).then(newArrivalStore).then(reconcileChecks).then(intervalPolicy).then(realWatch).then(foldersComeAndGo).then(withoutWatches).then(vaultBack).then(largeVault).catch((error) => { console.error(error); process.exit(1) })
