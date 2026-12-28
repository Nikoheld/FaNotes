import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createServer } from 'vite'

// Workspace navigation: visited-note history with back/forward, the split
// layout, tab ordering/pinning, the remembered workspace per vault and the
// quick-switcher ranking. Plus the read-only ink preview of the second pane:
// it paints the saved page at the saved size and text origin, so ink and text
// sit exactly where the live board shows them.

const server = await createServer({
  appType: 'custom',
  logLevel: 'error',
  optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true },
})

try {
  const nav = await server.ssrLoadModule('/src/lib/workspaceNav.ts')
  const preview = await server.ssrLoadModule('/src/components/InkPreviewLayer.tsx')

  // ── History ──────────────────────────────────────────────────────────────
  let history = nav.EMPTY_NOTE_HISTORY
  assert.equal(nav.canGoBack(history), false)
  assert.equal(nav.canGoForward(history), false)
  history = nav.visitNote(history, 'A.md')
  history = nav.visitNote(history, 'B.md')
  history = nav.visitNote(history, 'B.md') // a repeat records nothing
  history = nav.visitNote(history, 'C.md')
  assert.deepEqual(history, { entries: ['A.md', 'B.md', 'C.md'], index: 2 })
  assert.equal(nav.canGoBack(history), true)
  assert.equal(nav.canGoForward(history), false)

  let step = nav.stepNoteHistory(history, -1)
  assert.equal(step.path, 'B.md')
  assert.equal(step.history.index, 1)
  assert.equal(nav.canGoForward(step.history), true)
  // Closed notes are skipped, not lost.
  step = nav.stepNoteHistory(history, -1, (path) => path !== 'B.md')
  assert.equal(step.path, 'A.md')
  assert.equal(step.history.index, 0)
  step = nav.stepNoteHistory(step.history, 1, (path) => path !== 'B.md')
  assert.equal(step.path, 'C.md')
  // Visiting from the middle drops the forward entries.
  const branched = nav.visitNote({ entries: ['A.md', 'B.md', 'C.md'], index: 0 }, 'D.md')
  assert.deepEqual(branched, { entries: ['A.md', 'D.md'], index: 1 })
  // The list is bounded.
  let long = nav.EMPTY_NOTE_HISTORY
  for (let i = 0; i < nav.NOTE_HISTORY_LIMIT + 25; i += 1) long = nav.visitNote(long, `n${i}.md`)
  assert.equal(long.entries.length, nav.NOTE_HISTORY_LIMIT)
  assert.equal(long.index, nav.NOTE_HISTORY_LIMIT - 1)
  assert.equal(long.entries[long.index], `n${nav.NOTE_HISTORY_LIMIT + 24}.md`)

  // Rename/move follows, including notes inside a moved folder; repeats collapse.
  const moved = nav.remapNoteHistory({ entries: ['Math/a.md', 'Bio/b.md', 'Math/c.md'], index: 2 }, 'Math', 'Maths')
  assert.deepEqual(moved.entries, ['Maths/a.md', 'Bio/b.md', 'Maths/c.md'])
  const renamedOnto = nav.remapNoteHistory({ entries: ['a.md', 'b.md', 'a.md'], index: 2 }, 'b.md', 'a.md')
  assert.deepEqual(renamedOnto, { entries: ['a.md'], index: 0 })
  // Trash forgets every visit and keeps the cursor on the note still shown.
  const forgotten = nav.forgetNoteHistory({ entries: ['a.md', 'T/x.md', 'b.md', 'T/y.md'], index: 2 }, 'T')
  assert.deepEqual(forgotten, { entries: ['a.md', 'b.md'], index: 1 })
  const forgotCurrent = nav.forgetNoteHistory({ entries: ['a.md', 'b.md'], index: 1 }, 'b.md')
  assert.deepEqual(forgotCurrent, { entries: ['a.md'], index: 0 })

  // ── Paths & breadcrumbs ──────────────────────────────────────────────────
  assert.equal(nav.remapPath('Math/Notes/x.md', 'Math', 'Science'), 'Science/Notes/x.md')
  assert.equal(nav.remapPath('Mathematics/x.md', 'Math', 'Science'), null)
  assert.deepEqual(nav.breadcrumbsFor('Math/Algebra/Sets.md'), [
    { label: 'Math', path: 'Math', isNote: false },
    { label: 'Algebra', path: 'Math/Algebra', isNote: false },
    { label: 'Sets', path: 'Math/Algebra/Sets.md', isNote: true },
  ])
  assert.deepEqual(nav.breadcrumbsFor('Welcome.md'), [{ label: 'Welcome', path: 'Welcome.md', isNote: true }])

  // ── Split layout ─────────────────────────────────────────────────────────
  assert.equal(nav.editorPaneForCommand('split', true), 'split')
  assert.equal(nav.editorPaneForCommand('split', false), 'main')
  assert.equal(nav.editorPaneForCommand('main', true), 'main')
  assert.equal(nav.clampSplitRatio(0.05), nav.SPLIT_MIN_RATIO)
  assert.equal(nav.clampSplitRatio(0.95), nav.SPLIT_MAX_RATIO)
  assert.equal(nav.clampSplitRatio(Number.NaN), nav.DEFAULT_SPLIT_LAYOUT.ratio)
  const box = { left: 100, top: 50, width: 1000, height: 600 }
  assert.equal(nav.splitRatioFromPointer(box, { x: 400, y: 0 }, 'columns'), 0.3)
  assert.equal(nav.splitRatioFromPointer(box, { x: 0, y: 350 }, 'rows'), 0.5)
  assert.equal(nav.splitRatioFromPointer(box, { x: 5000, y: 0 }, 'columns'), nav.SPLIT_MAX_RATIO)
  assert.equal(nav.nudgeSplitRatio(0.5, 1), 0.55)
  assert.equal(nav.nudgeSplitRatio(0.22, -1), nav.SPLIT_MIN_RATIO)
  // Pane tracks land on whole device pixels: a half-pixel pane offset composited its text soft.
  assert.equal(nav.splitFirstPaneSize(1064, 7, 0.5, 1), 529, '(1064 - 7) / 2 = 528.5 snaps to a whole pixel')
  assert.equal(nav.splitFirstPaneSize(1064, 7, 0.5, 1.25) * 1.25, 661, 'at 125 % the track is a whole number of device pixels')
  assert.equal(nav.splitFirstPaneSize(1064, 7, 0.5, 2), 528.5, 'at 200 % a half CSS pixel is a whole device pixel')
  assert.equal(nav.splitFirstPaneSize(1064, 7, 5, 1), Math.round(1057 * nav.SPLIT_MAX_RATIO), 'ratio is clamped')
  assert.equal(nav.splitFirstPaneSize(Number.NaN, 7, 0.5, 0), 0)
  assert.equal(nav.snapToDevicePixels(7, 1.25) * 1.25, 9)
  assert.equal(nav.snapToDevicePixels(7, 1), 7)
  assert.deepEqual(nav.normalizeSplitLayout({ ratio: 0.6, orientation: 'rows' }), { ratio: 0.6, orientation: 'rows' })
  assert.deepEqual(nav.normalizeSplitLayout({ ratio: 'x', orientation: 'diagonal' }), nav.DEFAULT_SPLIT_LAYOUT)
  assert.deepEqual(nav.normalizeSplitLayout(null), nav.DEFAULT_SPLIT_LAYOUT)
  const store = new Map()
  const storage = { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => { store.set(key, value) } }
  nav.saveSplitLayout({ ratio: 0.35, orientation: 'rows' }, storage)
  assert.deepEqual(nav.loadSplitLayout(storage), { ratio: 0.35, orientation: 'rows' })
  assert.deepEqual(nav.loadSplitLayout({ getItem: () => '{not json' }), nav.DEFAULT_SPLIT_LAYOUT)
  assert.deepEqual(nav.loadSplitLayout(null), nav.DEFAULT_SPLIT_LAYOUT)

  // ── Tabs ─────────────────────────────────────────────────────────────────
  const tabs = [{ path: 'a' }, { path: 'b', pinned: true }, { path: 'c' }, { path: 'd', pinned: true }]
  assert.deepEqual(nav.sortPinnedFirst(tabs).map((tab) => tab.path), ['b', 'd', 'a', 'c'])
  const pinnedFirst = nav.sortPinnedFirst(tabs)
  assert.deepEqual(nav.reorderTabs(pinnedFirst, 'c', 'a').map((tab) => tab.path), ['b', 'd', 'c', 'a'])
  assert.deepEqual(nav.reorderTabs(pinnedFirst, 'a', null).map((tab) => tab.path), ['b', 'd', 'c', 'a'])
  // An unpinned tab cannot be dropped into the pinned block, nor a pinned one after it.
  assert.equal(nav.reorderTabs(pinnedFirst, 'c', 'b'), pinnedFirst)
  assert.equal(nav.reorderTabs(pinnedFirst, 'b', 'a'), pinnedFirst)
  assert.equal(nav.reorderTabs(pinnedFirst, 'b', null), pinnedFirst)
  assert.deepEqual(nav.reorderTabs(pinnedFirst, 'd', 'b').map((tab) => tab.path), ['d', 'b', 'a', 'c'])
  assert.deepEqual(nav.togglePinnedTab([{ path: 'a' }, { path: 'b' }], 'b').map((tab) => [tab.path, Boolean(tab.pinned)]), [['b', true], ['a', false]])
  assert.equal(nav.tabIndexForDigit(1, 3), 0)
  assert.equal(nav.tabIndexForDigit(3, 3), 2)
  assert.equal(nav.tabIndexForDigit(4, 3), null)
  assert.equal(nav.tabIndexForDigit(9, 3), 2)
  assert.equal(nav.tabIndexForDigit(9, 0), null)
  assert.deepEqual(nav.tabsToClose(pinnedFirst, 'a', 'others'), ['c'])
  assert.deepEqual(nav.tabsToClose(pinnedFirst, 'a', 'right'), ['c'])
  assert.deepEqual(nav.tabsToClose(pinnedFirst, 'c', 'right'), [])
  assert.deepEqual(nav.tabsToClose(pinnedFirst, 'zzz', 'others'), [])
  let closed = []
  for (let i = 0; i < nav.CLOSED_TABS_LIMIT + 5; i += 1) closed = nav.rememberClosedTab(closed, `t${i}`)
  assert.equal(closed.length, nav.CLOSED_TABS_LIMIT)
  assert.equal(closed[0], `t${nav.CLOSED_TABS_LIMIT + 4}`)
  assert.deepEqual(nav.rememberClosedTab(['a', 'b'], 'b'), ['b', 'a'])

  // Closing the active tab never puts the split note into the main pane too (N1-DS1).
  assert.deepEqual(nav.closeTabSuccessor(['a', 'b', 'c'], 'a', 'b'), { active: 'c', split: 'b' }, 'the neighbour is the split note: skip it')
  assert.deepEqual(nav.closeTabSuccessor(['a', 'b', 'c'], 'c', 'b'), { active: 'a', split: 'b' }, 'last tab closes: the previous one, unless it is the split note')
  assert.deepEqual(nav.closeTabSuccessor(['a', 'b'], 'a', 'b'), { active: 'b', split: null }, 'only the split note is left: it takes over and the split closes')
  assert.deepEqual(nav.closeTabSuccessor(['a', 'b', 'c'], 'b', null), { active: 'c', split: null })
  assert.deepEqual(nav.closeTabSuccessor(['a'], 'a', null), { active: null, split: null })
  assert.deepEqual(nav.closeTabSuccessor(['a', 'b', 'c'], 'a', 'zz'), { active: 'b', split: null }, 'a split note that is no tab is dropped')
  // Close-all runs closeTab back to back: the successor of the active tab is computed from the tabs still open.
  assert.deepEqual(nav.closeTabSuccessor(['p'], 'x', null).active, 'p', 'pinned tab stays the fallback')
  // A vault opens with its own remembered note, not the global last-open path (N1-DS2).
  assert.equal(nav.preferredVaultNote({ active: 'mine.md' }, 'other-vault.md'), 'mine.md')
  assert.equal(nav.preferredVaultNote(null, 'last.md'), 'last.md')
  assert.equal(nav.preferredVaultNote({ active: null }, 'last.md'), 'last.md')

  // ── Remembered workspace ─────────────────────────────────────────────────
  const memory = nav.normalizeWorkspaceMemory({ tabs: ['a', 'b', 'a', 7, ''], pinned: ['b', 'zzz'], active: 'a', split: 'b' })
  assert.deepEqual(memory, { tabs: ['a', 'b'], pinned: ['b'], active: 'a', split: 'b' })
  assert.equal(nav.normalizeWorkspaceMemory('nope'), null)
  assert.deepEqual(nav.normalizeWorkspaceMemory({ tabs: ['a'], active: 'gone', split: 'a' }).active, null)
  const pruned = nav.pruneWorkspaceMemory({ tabs: ['a', 'b', 'c'], pinned: ['a', 'c'], active: 'c', split: 'b' }, (path) => path !== 'c')
  assert.deepEqual(pruned, { tabs: ['a', 'b'], pinned: ['a'], active: null, split: 'b' })
  // The split never shows the active note twice.
  assert.equal(nav.pruneWorkspaceMemory({ tabs: ['a'], pinned: [], active: 'a', split: 'a' }, () => true).split, null)
  nav.saveWorkspaceMemory('/vault', { tabs: ['a', 'b'], pinned: [], active: 'a', split: 'b' }, storage)
  assert.deepEqual(nav.loadWorkspaceMemory('/vault', storage), { tabs: ['a', 'b'], pinned: [], active: 'a', split: 'b' })
  assert.equal(nav.loadWorkspaceMemory('/other', storage), null)
  assert.equal(nav.workspaceStorageKey(''), `${nav.WORKSPACE_STORAGE_PREFIX}default`)

  // ── Quick switcher ───────────────────────────────────────────────────────
  assert.deepEqual(nav.switcherNoteFor('Math/Algebra/Sets.md'), { path: 'Math/Algebra/Sets.md', title: 'Sets', folder: 'Math › Algebra' })
  assert.ok(nav.fuzzyScore('sets', 'Sets') > nav.fuzzyScore('sets', 'Subsets and Extras'))
  assert.ok(nav.fuzzyScore('alg', 'Algebra') > nav.fuzzyScore('alg', 'Analog'))
  assert.equal(nav.fuzzyScore('xyz', 'Sets'), 0)
  assert.equal(nav.fuzzyScore('', 'Anything'), 1)
  assert.ok(nav.fuzzyScore('ubung', 'Übung') > 0, 'umlauts match their base letters')
  assert.ok(nav.fuzzyScore('uebung', 'Übung') > 0, 'ue finds ü')
  assert.ok(nav.fuzzyScore('strasse', 'Straße') > 0 && nav.fuzzyScore('straße', 'Strasse') > 0, 'ss and ß are the same')
  assert.ok(nav.fuzzyScore('Übung', 'uebung') > 0 && nav.fuzzyScore('fruehling', 'Frühling') > nav.fuzzyScore('fruehling', 'Fruhe Lingen'), 'folding applies to both sides')
  const paths = ['Math/Sets.md', 'Bio/Cells.md', 'Inbox/Untitled Note 2.md', 'Welcome.md', 'Inbox/Untitled Note.md']
  const recentFirst = nav.rankSwitcherNotes(paths, '', ['Bio/Cells.md', 'Welcome.md']).map((note) => note.path)
  assert.deepEqual(recentFirst.slice(0, 2), ['Bio/Cells.md', 'Welcome.md'])
  assert.deepEqual(recentFirst.slice(2), ['Math/Sets.md', 'Inbox/Untitled Note.md', 'Inbox/Untitled Note 2.md'])
  assert.equal(nav.rankSwitcherNotes(paths, 'un2')[0].path, 'Inbox/Untitled Note 2.md')
  assert.equal(nav.rankSwitcherNotes(paths, 'cells')[0].path, 'Bio/Cells.md')
  assert.deepEqual(nav.rankSwitcherNotes(paths, 'zzzz'), [])
  assert.equal(nav.rankSwitcherNotes(paths, '', [], 2).length, 2)
  // A title hit beats the same letters buried in a folder name.
  assert.equal(nav.rankSwitcherNotes(['Sets/Intro.md', 'Math/Sets.md'], 'sets')[0].path, 'Math/Sets.md')

  // ── Ink preview page ─────────────────────────────────────────────────────
  const page = preview.parseInkPreviewPage(JSON.stringify({
    sourceWidth: 1252,
    sourceHeight: 476,
    sourceOriginX: 0,
    sourceOriginY: 144,
    strokes: [
      { color: '#000', baseWidth: 3, points: [{ x: 0.2, y: 0.3 }, { x: 0.4, y: 0.3 }] },
      { color: '#000', points: [{ x: 'nan', y: 0.1 }, { x: 0.5, y: 0.5 }] },
      { points: [{ x: 0.1, y: 0.1 }] }, // no colour: dropped
      null,
    ],
  }))
  assert.equal(page.width, 1252)
  assert.equal(page.height, 476)
  assert.equal(page.originY, 144, 'text origin pad travels with the page')
  assert.equal(page.originX, 0)
  assert.equal(page.strokes.length, 2)
  assert.equal(page.strokes[1].points.length, 1, 'malformed points are dropped, not thrown')
  assert.equal(page.strokes[1].baseWidth, 4)
  assert.equal(preview.parseInkPreviewPage('{not json'), null)
  assert.equal(preview.parseInkPreviewPage(JSON.stringify({ strokes: [] })), null, 'a page without a size cannot be placed')
  assert.equal(preview.parseInkPreviewPage(JSON.stringify({ sourceWidth: 100, sourceHeight: 100, sourceOriginY: -5, strokes: [] })).originY, 0)
  // Device pixels times the sheet zoom up to 4×, capped by the pixel budget for tall pages.
  assert.equal(preview.inkPreviewScale(1000, 1000, 2), 2)
  assert.equal(preview.inkPreviewScale(1000, 1000, 5), 4)
  assert.equal(preview.inkPreviewScale(1000, 1000, 1, 2.5), 2.5, 'a zoomed pane rasterises the ink at the zoom, not stretched from 1×')
  assert.equal(preview.inkPreviewScale(1000, 1000, 2, 3), 4)
  assert.equal(preview.inkPreviewScale(1000, 1000, 1, 0.5), 1, 'zoomed out never drops below device pixels')
  assert.ok(preview.inkPreviewScale(4000, 20000, 2) < 1)

  const previewSource = readFileSync(new URL('../src/components/InkPreviewLayer.tsx', import.meta.url), 'utf8')
  assert.match(previewSource, /--text-origin-y/, 'the preview applies the saved text origin like the live board')
  assert.match(previewSource, /contextrestored/, 'a lost GPU context repaints the preview')
  assert.match(previewSource, /usePaperViewController\(\)/, 'the preview follows its own pane camera')
  assert.match(previewSource, /paperView\?\.subscribe\(/, 'zoom changes re-raster the preview once settled')

  // ── App wiring ───────────────────────────────────────────────────────────
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
  // `settleHeldTyping` is `flushChanges` plus the keys that wait while a shared note is being joined: it has to book ordinary keystrokes too.
  const editorComponent = readFileSync(new URL('../src/components/MarkdownEditor.tsx', import.meta.url), 'utf8')
  assert.match(editorComponent, /settleHeldTyping: \(\) => \{\s*settleHeldTypingRef\.current\(\)\s*const view = viewRef\.current\s*if \(view\) flushTableEdits\(view\)\s*changeSchedulerRef\.current\?\.flush\(\)\s*\}/, 'settling the held typing books the ordinary pending keystrokes as well')
  /** The source of one App callback up to `end`: a pattern found somewhere else in the file proves nothing. */
  const partOf = (name, end) => {
    const from = app.indexOf(`  const ${name} = useCallback(`)
    const to = app.indexOf(end, from)
    assert.ok(from >= 0 && to > from, `${name} up to "${end}" is in App.tsx`)
    return app.slice(from, to + end.length)
  }
  const MAIN = /(?<![A-Za-z])editorRef\.current\?\.settleHeldTyping\(\)/
  const SPLIT = /splitEditorRef\.current\?\.settleHeldTyping\(\)/
  for (const [name, end, what] of [
    ['openNoteUntracked', 'if (!await flushLayersNow()) return false', 'a note switch books pending keystrokes under the leaving note'],
    ['closeTabNow', 'await saveContent(', 'closing a tab books its keystrokes first'],
    ['flushPendingWrites', 'pendingWrites.current.entries()', 'save and quit flush both panes before they decide nothing is pending'],
    ['renameEntry', 'vaultStructureRevisionRef.current += 1', 'renaming books the keystrokes first'],
    ['moveEntry', 'vaultStructureRevisionRef.current += 1', 'moving books the keystrokes first'],
    ['flushPendingEntry', 'pendingWrites.current.entries()', 'deleting an entry books its keystrokes first'],
  ]) {
    const part = partOf(name, end)
    assert.match(part, MAIN, `${what} (main pane)`)
    assert.match(part, SPLIT, `${what} (second pane)`)
  }
  const closing = partOf('closeTabNow', 'tabsRef.current = stillOpen')
  for (const [pattern, pane] of [[MAIN, 'main'], [SPLIT, 'second']]) {
    assert.equal(closing.match(new RegExp(pattern.source, 'gu'))?.length, 2, `closing a tab books what was typed while it was being saved too (${pane} pane)`)
  }
  assert.match(app, /ref=\{splitEditorRef\}/, 'the second pane exposes its editor so save can flush it')
  assert.match(app, /commandEditor\(\)\?\.format/, 'the format toolbar follows the focused pane')
  assert.match(app, /const editor = commandEditor\(\)/, 'a date stamp is inserted into the focused pane')
  assert.match(partOf('openNoteUntracked', 'if (!await flushLayersNow()) return false'), /if \(splitPathRef\.current === path\) splitEditorRef\.current\?\.settleHeldTyping\(\)/, 'activating the split note books its keystrokes first')
  assert.match(app, /drawingSessionKeyRef\.current !== noteDrawingSession\.key/, 'the ink dirty flag belongs to the mounted board')
  assert.match(app, /InkPreviewLayer load=\{loadSplitInk\}/, 'the second pane paints the saved ink')
  // Each pane drives its own camera: zooming one sheet must not move the other.
  assert.match(app, /const splitPaperViewStore = useMemo<PaperViewStore>\(\(\) => createPaperViewStore\(\), \[\]\)/, 'the split pane owns a camera store')
  assert.match(app, /viewKey=\{`split:\$\{splitTab\.path\}`\}\s+noteName=\{`split:\$\{noteName\(splitTab\.path\)\}`\}\s+showHud=\{false\}\s+store=\{splitPaperViewStore\}/, 'the split PaperView is wired to its own store')
  assert.match(app, /globalShortcuts=\{!splitTab \|\| focusedPane === 'main'\}/, 'Ctrl+/- and the pinch go to the focused pane')
  assert.match(app, /globalShortcuts=\{focusedPane === 'split'\}/)
  assert.match(app, /for \(const store of \[sharedPaperViewStore, splitPaperViewStore\]\)/, 'a new zoom limit clamps both cameras')
  assert.match(app, /'--split-first': `\$\{splitTracks\.first\}px`, '--split-divider': `\$\{splitTracks\.divider\}px`/, 'the measured, snapped tracks reach the grid')
  const paperView = readFileSync(new URL('../src/components/PaperView.tsx', import.meta.url), 'utf8')
  assert.doesNotMatch(paperView, /writeSharedPaperView|readSharedPaperView\(|subscribeSharedPaperView/, 'PaperView never touches the shared store directly; everything goes through its store prop')
  assert.match(paperView, /store = sharedPaperViewStore/, 'the main pane keeps the shared store the ink board and settings use')
  const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8')
  assert.match(css, /grid-template-columns: minmax\(0, min\(var\(--split-first, calc\(\(100% - var\(--split-divider\)\) \* var\(--split-ratio\)\)\)/, 'the snapped track wins over the percentage')
  assert.match(css, /\.unified-paper \.markdown-editor \.cm-gutters \{ padding-top: 0; background: transparent; \}/, 'the fold gutter is aligned with its lines (CodeMirror pads it itself) and lets the ruling through')
  assert.match(app, /await restoreWorkspace\(data\.vaultPath, initialTree\)/, 'a fresh vault starts remembering its workspace')
  for (const shortcut of ["event.key === 'Tab'", "/^[1-9]$/.test(event.key)", "letterKey === 't'", "letterKey === 'o'", "event.code === 'Backslash'", "event.key === 'ArrowLeft' || event.key === 'ArrowRight'"]) {
    assert.ok(app.includes(shortcut), `keyboard: ${shortcut}`)
  }
  assert.match(app, /const successor = wasActive \? closeTabSuccessor\(/, 'closeTab picks the successor with the split-aware helper')
  assert.match(app, /tabsRef\.current = stillOpen/, 'closeTab updates tabsRef at once so close-all never targets an already closed tab')
  assert.match(app, /chooseRestoredNote\(preferredVaultNote\(loadWorkspaceMemory\(selected\.vaultPath\)/, 'a vault switch restores that vault\'s remembered note')
  assert.match(app, /setSplitPath\(splitSwap\)\n\s+\/\/[^\n]*\n\s+setFocusedPane\('main'\)/, 'a pane swap through the tab bar focuses the main pane')
  const board = readFileSync(new URL('../src/components/DrawingBoard.tsx', import.meta.url), 'utf8')
  assert.match(board, /onDirtyChange\?\.\(dirty && inkPagePersists\(/, 'a page with nothing to write never reports dirty to the host')

  // Organisation round 2: pins and tag index follow or leave with their file.
  const tags = { 'a.md': ['x'], 'dir/b.md': ['y'], 'dir/c.md': ['z'] }
  assert.deepEqual(nav.remapPathKeys(tags, 'dir', 'other'), { 'a.md': ['x'], 'other/b.md': ['y'], 'other/c.md': ['z'] })
  assert.equal(nav.remapPathKeys(tags, 'nope', 'x'), tags, 'nothing to remap keeps the object')
  assert.deepEqual(nav.dropPathKeys(tags, 'dir'), { 'a.md': ['x'] })
  assert.deepEqual(nav.dropPathKeys(tags, 'a.md'), { 'dir/b.md': ['y'], 'dir/c.md': ['z'] })
  assert.equal(nav.dropPathKeys(tags, 'dir/b'), tags)
  const pins = ['a.md', 'dir/b.md', 'open.md']
  const none = new Set()
  assert.deepEqual(nav.pinsAfterExternalRemoval(pins, ['a.md'], new Set(['dir/b.md', 'open.md']), none), ['dir/b.md', 'open.md'])
  assert.deepEqual(nav.pinsAfterExternalRemoval(pins, ['dir'], new Set(['a.md', 'dir/b.md']), none), pins, 'a pin that still exists is never removed')
  assert.deepEqual(nav.pinsAfterExternalRemoval(pins, ['a.md'], new Set(['dir/b.md', 'open.md']), new Set(['a.md'])), pins, 'an open tab keeps its pin')
  assert.deepEqual(nav.pinsAfterExternalRemoval(pins, [], new Set(['a.md']), none, true), ['a.md'], 'a truncated list checks every pin')
  assert.equal(nav.pinsAfterExternalRemoval(pins, [], new Set(), none), pins, 'nothing removed keeps the array')
  assert.match(app, /inboxOpen \? noteContentFlushed\(inboxPath\)/, 'quick capture flushes an open Inbox first')
  assert.match(app, /setTagIndex\(\(current\) => remapPathKeys\(current, from, to\)\)/, 'a rename remaps the tag index')
  assert.match(app, /setTagIndex\(\(current\) => dropPathKeys\(current, path\)\)/, 'a delete drops the tag index')
  assert.match(app, /pinsAfterExternalRemoval\(current, change\.removed/, 'the watcher prunes pins of vanished files')

  console.log('workspace-nav ok')
} finally {
  await server.close()
}
