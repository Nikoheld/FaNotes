// A note's ink read that answers after the 10 s pen fallback must not be overwritten by the strokes
// drawn on the empty board meanwhile: nothing is saved until the read answered, and the strokes drawn
// meanwhile are put on top of the loaded page.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
const { inkSaveBlocked, inkStrokesAfterSlowLoad } = await server.ssrLoadModule('/src/lib/overlayInteract.ts')
await server.close()

const none = { loadPending: false, hydrating: false, failed: false, readOutstanding: false }
assert.equal(inkSaveBlocked(none), false)
for (const key of Object.keys(none)) assert.equal(inkSaveBlocked({ ...none, [key]: true }), true, key)

// Model of the board across a slow read: the fallback marks the pen ready, the user draws, autosave asks.
const disk = ['old-1', 'old-2']
const board = { strokes: [], readOutstanding: true, penReady: false }
const autosave = () => { if (!inkSaveBlocked({ ...none, readOutstanding: board.readOutstanding })) disk.splice(0, disk.length, ...board.strokes) }
board.penReady = true // 10 s fallback
board.strokes.push('new-1')
autosave()
assert.deepEqual(disk, ['old-1', 'old-2'], 'a save during the outstanding read leaves the page alone')
const drawn = board.strokes
board.readOutstanding = false // the read answers with the page
board.strokes = inkStrokesAfterSlowLoad(['old-1', 'old-2'], drawn)
autosave()
assert.deepEqual(disk, ['old-1', 'old-2', 'new-1'], 'loaded page plus the new strokes')
// A read with no ink: the empty page plus the new strokes becomes the note's page.
const empty = { strokes: ['n'], readOutstanding: false }
assert.deepEqual(inkStrokesAfterSlowLoad([], empty.strokes), ['n'])

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const src = readFileSync(join(root, 'src/components/DrawingBoard.tsx'), 'utf8')
assert.match(src, /readOutstanding: inkPendingRef\.current/u)
assert.match(src, /const drawnMeanwhile = loadedDrawingIdRef\.current === undefined \? strokesRef\.current : \[\]/u)
assert.match(src, /strokesRef\.current = inkStrokesAfterSlowLoad\(strokes, drawnMeanwhile\)/u)
assert.match(src, /setDirty\(drawnMeanwhile\.length > 0\)/u)
console.log('ink slow load checks passed')
