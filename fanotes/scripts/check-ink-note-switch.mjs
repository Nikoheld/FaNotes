// Saved handwriting survives a note switch in both input modes.
//
// Report: “The Handwritten notes just disapear when i switch documents.”
// Three causes, all guarded here:
//   1. Keyboard-mode switches skipped the FAMD/ink read and kept the overlay
//      unmounted, so the note's ink only showed once Stift was on.
//   2. Mounting the overlay with a saved document looped: the first-paint
//      absorb measured the canvas surface (sheet + camera room), grew the page
//      by the room, the sheet followed, and fitPageToInk's identity re-armed
//      the pass after every grow until React gave up. The Handschrift boundary
//      swallowed the crash — no overlay, no ink.
//   3. Stift-on for an unmounted session read the drawing-library record the
//      note's marker points at; FAMD-embedded ink came back as 'famd-ink' and
//      later saves went to that shared record, so the marker's record went
//      stale and the pen resumed an old page.
//   4. The render right after a switch still held the previous note's session
//      under the next note's path (the switch effect runs a commit later), so
//      a board with the previous note's ink mounted on the next note's sheet.
//      A taller sheet grew that page, marked it dirty, and the unmount save
//      wrote the ink under the next note (marker + `.famd`) while the previous
//      note's own record was overwritten with the remapped strokes.
//   5. A board mounted inert (keyboard mode showing saved ink) kept a pen-down
//      handler that still saw inputActive=false after Stift turned on — every
//      pen-down was refused until an unrelated page grow rebuilt the handler.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const server = await createServer({
  appType: 'custom',
  logLevel: 'error',
  optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true },
})

const {
  FAMD_INK_ID,
  inkSaveNote,
  noteInkDocument,
  overlayInert,
  overlaySessionAfterInkReady,
  overlaySessionAfterNoteSwitch,
  overlaySessionForNote,
} = await server.ssrLoadModule('/src/lib/overlayInteract.ts')
const { SCROLL_ROOM, paintedStayExtent, writePageStayExtent } = await server.ssrLoadModule('/src/lib/noteCanvas.ts')
await server.close()

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const app = readFileSync(join(root, 'src/App.tsx'), 'utf8')
const board = readFileSync(join(root, 'src/components/DrawingBoard.tsx'), 'utf8')
const main = readFileSync(join(root, 'electron/main.cjs'), 'utf8')

const section = (source, start, end, label) => {
  const from = source.indexOf(start)
  assert.ok(from >= 0, `${label}: missing ${start}`)
  const to = source.indexOf(end, from + start.length)
  assert.ok(to > from, `${label}: missing ${end}`)
  return source.slice(from, to)
}

// 1. Session lifecycle: ink loads and mounts in keyboard mode, inert, only for notes with ink.
const document = { id: 'a1', drawingJson: '{}' }
assert.deepEqual(overlaySessionAfterInkReady(false, { key: 4, document }), { key: 4, document })
assert.deepEqual(overlaySessionAfterInkReady(false, { key: 4, document: null }), { key: 0, document: null })
assert.deepEqual(overlaySessionAfterInkReady(true, { key: 4, document: null }), { key: 4, document: null })
assert.deepEqual(overlaySessionAfterInkReady(true, { key: 4, document }), { key: 4, document })
assert.deepEqual(overlaySessionAfterNoteSwitch({ drawingOpen: false, session: { key: 4, document: null } }), { key: 0, document: null })
assert.deepEqual(overlaySessionAfterNoteSwitch({ drawingOpen: true, session: { key: 4, document: null } }), { key: 4, document: null })
assert.equal(overlayInert(true, false), true, 'keyboard-mode overlay stays inert')
assert.equal(overlayInert(true, true), false)

const switchEffect = section(app, 'const requestId = ++drawingLoadRequestRef.current\n    drawingDirtyRef.current = false', '}, [activeNote])', 'note-switch effect')
assert.doesNotMatch(switchEffect, /overlayInkLoadOnNoteSwitch/, 'keyboard-mode switch must not skip the ink read')
assert.doesNotMatch(app, /overlayInkLoadOnNoteSwitch/)
// One read for a note that opens; only its own page or another note ends it.
const openingRead = section(app, 'readOpeningPageRef.current = (requestId, from, content) => {', '\n  }\n', 'the read of an opening note')
assert.match(openingRead, /const wanted = \(\) => requestId === drawingLoadRequestRef\.current && activePathRef\.current === pathOfNote\(note\)\n/)
assert.match(openingRead, /for \(let attempt = 0; wanted\(\); attempt \+= 1\)[\s\S]*await readNoteInk\(path, [^\n]*\{ sure: true \}\)[^\n]*\n\s+if \(!wanted\(\)\) return/)
assert.match(openingRead, /\.\.\.overlaySessionAfterInkReady\(drawingOpenRef\.current \|\| drawingDirtyRef\.current, drawingSessionFromLoad\(requestId, document\)\), path \}/)
assert.match(switchEffect, /setDrawingSession\(\{ \.\.\.overlaySessionAfterNoteSwitch\(switched\), path, pending: true \}\)/)
// Prepared ink (prepareDocumentOpen) mounts in the switch commit, the start note's too;
// an unprepared read starts at once instead of when the window is next idle.
assert.doesNotMatch(switchEffect, /initialNoteLoad|requestIdleCallback\(load/, 'the ink read never waits for idle time')
assert.match(switchEffect, /\n    readOpeningPageRef\.current\(requestId, path, content\)\n/, 'an unprepared read starts with the switch')

// 4. A session renders only for the note it was loaded for.
const docA = { id: 'a1', drawingJson: '{}' }
const sessionA = { key: 4, document: docA, path: 'Inbox/A.md' }
assert.equal(overlaySessionForNote(sessionA, 'Inbox/A.md'), sessionA)
assert.deepEqual(overlaySessionForNote(sessionA, 'Welcome.md'), { key: 0, document: null, path: 'Welcome.md' }, 'the previous note\'s ink never mounts under the next note')
assert.deepEqual(overlaySessionForNote(sessionA, null), { key: 0, document: null, path: null })
assert.deepEqual(overlaySessionForNote({ key: 0, document: null, path: null }, 'Welcome.md'), { key: 0, document: null, path: 'Welcome.md' })
assert.match(app, /const noteDrawingSession = overlaySessionForNote\(drawingSession, activeTab\?\.path \?\? null\)/)
const overlayRender = section(app, '{inkBoard.key > 0 && <Suspense', 'onDirtyChange={handleDrawingDirtyChange}', 'overlay render')
assert.match(overlayRender, /key=\{inkBoard\.key\}/)
assert.match(overlayRender, /drawingId=\{inkBoard\.document\?\.id\}/)
assert.match(overlayRender, /initialDrawingJson=\{inkBoard\.document\?\.drawingJson\}/)
assert.doesNotMatch(overlayRender, /[^e]drawingSession\./, 'the render never reads the raw session')
assert.match(app, /drawingOpen && inkBoard\.key === 0 && <div className="inline-ink-loading"/)
for (const write of app.matchAll(/setDrawingSession\(([^\n]*)\n?/g)) {
  const line = write[0]
  assert.ok(
    /path[,:} ]/.test(line) || /EMPTY_DRAWING_SESSION/.test(line) || /current\.path === notePath/.test(line) || /\{\n$/.test(line) || /^setDrawingSession\(nextSession\)/.test(line.trim()),
    `every session write names its note: ${line.trim()}`,
  )
}
// The live-share ink refresh keeps the open session's path: it spreads the
// session it checked against the note it is painting.
assert.match(app, /openDrawing\.path === tab\.path && openDrawing\.document\)[\s\S]{0,400}const nextSession = \{ \.\.\.openDrawing, document: painted \}\s*drawingSessionRef\.current = nextSession\s*setDrawingSession\(nextSession\)/, 'the share refresh writes only the note it checked')
assert.match(app, /setDrawingSession\(\(current\) => current\.path === notePath \? \{ \.\.\.current, document \} : current\)/, 'a finished save updates only its own note\'s session')
// The unmount save is what carried the ink over; it stays (a closed board must
// not lose unsaved strokes), so the mismatched mount is what has to go. A board
// whose page the app wrote meanwhile hands its strokes to the next board instead,
// and strokes on a page that was never read go to whoever keeps them, never into the file.
assert.match(board, /useEffect\(\(\) => \(\) => \{\s*(?:if \(saveRetryTimerRef\.current !== null\) window\.clearTimeout\(saveRetryTimerRef\.current\)\s*)?(?:if \(handedOverRef\.current\) \{[\s\S]{0,420}?if \(heldRef\.current\?\.carried\.length\) handedOverRef\.current\(heldRef\.current\.carried\)\s*return\s*\}\s*)?(?:\/\/[^\n]*\s*)?if \(drawnBeforePage\(\)\) onUnsavedInkRef\.current\?\.\(drawingPayloadRef\.current\(\), 'unread'\)\s*else if \(dirtyRef\.current && inkPagePersists\(strokesRef\.current\.length, inkRecordExists\(\)\)\) void saveLatestRef\.current\(\)\s*\}, \[(?:carryStroke, )?drawnBeforePage, inkRecordExists\]\)/)

// 3. One FAMD-first read for every path that opens ink; embedded ink carries the note's marker id.
const reader = section(app, 'const readNoteInk = async (path: string, content: string', '\n}\n', 'readNoteInk')
assert.ok(reader.indexOf('readFamdInk(path)') < reader.indexOf('readDrawing(markerId)'), 'FAMD companion is read before the library record')
assert.match(reader, /noteInkDocument\(embedded, markerId\)/)
const openDrawing = section(app, 'const openDrawing = useCallback(() => {', '}, [activeTab, closeMainViews, noteDrawingKey, pageStillRead, toast])', 'openDrawing')
// #1458 hoisted the session key into noteDrawingKey so the closure does not capture the whole session.
assert.match(openDrawing, /if \(noteDrawingKey > 0\) return/, 'a mounted session is reused — no remount when Stift turns on')
assert.match(openDrawing, /if \(pageStillRead\(path\)\) \{[\s\S]*?return\n/, 'the read of a note that is still opening is not replaced')
assert.match(openDrawing, /setDrawingSession\(\{ key: requestId, document: null, path, pending: true \}\)\n\s+readOpeningPageRef\.current\(requestId, path, content\)/)
assert.doesNotMatch(openDrawing, /window\.fanotes\.readDrawing\(/, 'Stift-on must not resume from the library record alone')

assert.equal(FAMD_INK_ID, 'famd-ink')
assert.deepEqual(noteInkDocument({ id: 'famd-ink', drawingJson: '{}' }, 'note-7'), { id: 'note-7', drawingJson: '{}' })
assert.deepEqual(noteInkDocument({ id: 'famd-ink', drawingJson: '{}' }, null), { id: '', drawingJson: '{}' }, 'no marker: Main assigns a fresh id on save')
assert.deepEqual(noteInkDocument({ id: 'lib-1', drawingJson: '{}' }, 'note-7'), { id: 'lib-1', drawingJson: '{}' })
const famdRead = section(main, 'handle(IPC.readFamdInk', 'handle(IPC.readNotePaperStyle', 'readFamdInk handler')
assert.match(famdRead, /noteInkMarkerId\(parsed\.markdown\)/, 'Main reports embedded ink under the note marker id')
assert.match(famdRead, /markerId \?\? /)
assert.match(main, /const NOTE_INK_MARKER = \/<!--\\s\*fanotes-ink:\(\[a-zA-Z0-9_-\]\{1,96\}\)\\s\*-->\/u/)

// 2. The first-paint absorb measures the sheet, grows through setPageExtent, and cannot loop.
const absorb = section(board, 'const absorbPaintedOneCanvas = useCallback(() => {', '}, [inline, inputActive, resolvePaperElement, setPageExtent])', 'absorbPaintedOneCanvas')
assert.doesNotMatch(absorb, /surface(Ref\.current)?\??\.offset(Width|Height)/, 'the canvas surface (sheet + camera room) is not the 0–1 box')
assert.match(absorb, /paintedStayExtent\(sourceWidthRef\.current, paper\.offsetWidth\)/)
assert.match(absorb, /paintedStayExtent\(sourceHeightRef\.current, paper\.offsetHeight\)/)
assert.match(absorb, /if \(!setPageExtent\(/, 'grow through setPageExtent so loaded ink keeps its paper position')
assert.match(absorb, /textAbsorbTargetHeight\(paintedH, sourceHeightRef\.current, reserveTypingRoom\)/, 'keyboard absorb keeps a write step under the text')
assert.match(absorb, /const reserveTypingRoom = !inputActive && !activeStrokeRef\.current/, 'the pen path does not reserve typing room')
assert.match(absorb, /for \(let pass = 0; pass < 3; pass \+= 1\)/, 'bounded passes')
assert.doesNotMatch(absorb, /setSourceWidth\(|setSourceHeight\(/, 'no raw source assignment without a remap')
assert.doesNotMatch(board, /absorbOneCanvasRef/, 'no one-shot flag that a churning effect can re-arm')
assert.match(board, /useEffect\(\(\) => \{\s*fitLoadedPageRef\.current\(\)\s*\}, \[drawingId, initialDrawingJson\]\)/, 'fit-to-ink runs once per loaded document')
// Both the JSON and the packed (chunked) open go through applyLoaded.
const load = section(board, 'const applyPageBox = (', 'loadedDrawingIdRef.current = sourceId', 'document load')
// A packed page takes its saved page box before its strokes are restored.
assert.match(board, /applyPageBox\(packedRaw\)\s*const restore = restorePacked\(packedRaw\)/, 'the page box lands before the packed restore')
// A board that shows nothing yet restores the page in one pass, before the note's first frame
// (check-ink-open-flicker); only a page above the one-pass limit still restores across frames.
assert.match(board, /const openInOnePass = loadedDrawingIdRef\.current === undefined[\s\S]*?packedInkPoints\(columns\) <= INK_OPEN_ONE_PASS_POINTS/, 'an opening board restores a packed page in one pass')
assert.match(board, /if \(openInOnePass\) \{\s*try \{\s*while \(!restore\.next\(\)\.done\)/, 'the one-pass restore runs without waiting for frames')
assert.match(load, /const applyLoaded = \([\s\S]*?applyPageBox\(raw\)/, 'applyLoaded re-applies the page box')
assert.ok((board.match(/applyLoaded\(raw, /g) ?? []).length >= 2, 'JSON and packed opens share applyLoaded')
assert.match(load, /paintedLayoutRef\.current = \{ w: sourceWidthRef\.current, h: sourceHeightRef\.current \}/, 'loaded 0–1 ink is relative to the saved page')
assert.match(load, /applyInkExtentStylesRef\.current\(sourceHeightRef\.current, sourceWidthRef\.current\)/, 'the sheet takes the saved page before the first redraw')
assert.match(board, /applyInkExtentStyles\(sourceHeightRef\.current, sourceWidthRef\.current\)\s*\}, \[applyInkExtentStyles, sourceHeight, sourceWidth\]\)/)

// 5. Stift-on after an inert mount: the pen-down handler reads inputActive, so it
// must be rebuilt when inputActive changes. Every handler that reads it lists it.
const pointerDown = section(board, 'const handlePointerDown = useCallback((event: ReactPointerEvent<HTMLElement>) => {', '\n  const handlePointerMove = useCallback(', 'handlePointerDown')
assert.match(pointerDown, /overlayInert\(inline, inputActive\) \|\| !overlayHitEnabled\(inputActive\)/, 'the handler gates on inputActive')
const pointerDownDeps = pointerDown.slice(pointerDown.lastIndexOf('}, [') + 4, pointerDown.lastIndexOf('])')).split(',').map((dep) => dep.trim())
assert.ok(pointerDownDeps.includes('inputActive'), 'handlePointerDown lists inputActive — an inert-mounted board must accept the pen once it turns on')
assert.ok(pointerDownDeps.includes('inline'))
for (const match of board.matchAll(/useCallback\(\(([^)]*)\) => \{([\s\S]*?)\n  \}, \[([^\]]*)\]\)/g)) {
  const [, , body, deps] = match
  if (!/\binputActive\b/.test(body)) continue
  assert.ok(deps.split(',').map((dep) => dep.trim()).includes('inputActive'), `a callback reads inputActive without listing it: ${body.trim().slice(0, 80)}`)
}

// Geometry: with the sheet as the measure, a sheet that equals the page never grows it,
// while the surface (sheet + 2·room) always did — by exactly the room, every pass.
const page = { w: 1252, h: 680 }
const room = 2 * SCROLL_ROOM
assert.equal(paintedStayExtent(page.w, page.w), page.w)
assert.equal(paintedStayExtent(page.h, page.h), page.h)
assert.equal(paintedStayExtent(page.h, page.h + room), page.h + room, 'the surface measure would have grown the page by the room')
assert.equal(writePageStayExtent(page.h, page.h + room), page.h, 'the room guard only helps when sheet === page exactly')
assert.equal(writePageStayExtent(page.h, page.h + room + 49), page.h + room + 49, '…and fails as soon as the sheet is a few px larger')
// A sheet larger than the page (viewport minimum) is adopted in one pass and then stable.
let source = 343
for (let pass = 0; pass < 3; pass += 1) {
  const sheet = Math.max(858, source)
  const painted = paintedStayExtent(source, sheet)
  if (painted <= source + 1) break
  source = painted
}
assert.equal(source, 858)

// A save goes to the note its board was made for, not to the one that is open when it runs. Boards of every host name their note.
assert.equal(inkSaveNote('Links.famd', 'Rechts.famd'), 'Links.famd')
assert.equal(inkSaveNote('Links.famd', null), 'Links.famd')
assert.equal(inkSaveNote(undefined, 'Rechts.famd'), 'Rechts.famd', 'a host whose board does not name its note')
const read = (file) => readFileSync(join(root, file), 'utf8')
for (const [file, source] of [['App', app], ['PDF side pages', read('src/components/usePdfSidePages.ts')]]) assert.match(source, /notePathOverride \?\? inkSaveNote\(payload\.notePath,/u, file)
for (const [file, source] of [['App', app], ['split and book', read('src/components/SplitInkEditor.tsx')]]) assert.match(source, /\n\s+notePath=\{(?:inkBoard\.path|path)\}\n/u, `${file}: its board names its note`)
assert.match(read('src/components/SubjectBookPane.tsx'), /<SplitInkEditor\s+path=\{book\.bookPath\}\s+noteName=\{book\.bookPath\}/u, 'book: its board is that of the second pane, and names the book')
assert.match(read('src/components/SplitInkEditor.tsx'), /<DrawingBoard\s+key=\{noteName\}/u, 'split: another note is another board')

console.log(JSON.stringify({
  keyboardModeShowsInk: true,
  keyboardModeInert: true,
  famdFirstRead: true,
  embeddedInkKeepsMarkerId: true,
  sessionBoundToNote: true,
  penAcceptsInputAfterInertMount: true,
  absorbMeasuresSheet: true,
  fitOncePerDocument: true,
}))
