import assert from 'node:assert/strict'
import { createServer } from 'vite'

// Book-pane PDFs reopen at the page and the offset inside the page.
const server = await createServer({
  appType: 'custom',
  logLevel: 'error',
  optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true },
})
const spot = await server.ssrLoadModule('/src/lib/pdfReadingSpot.ts')
const turn = await server.ssrLoadModule('/src/lib/pdfTurnMemory.ts')
const camera = await server.ssrLoadModule('/src/lib/paperViewMemory.ts')

const boxes = [{ page: 1, top: -900, height: 800 }, { page: 2, top: -100, height: 800 }, { page: 3, top: 700, height: 800 }]
const found = spot.pdfSpotFromBoxes(0, boxes)
assert.equal(found.page, 2)
assert.equal(found.frac, 0.125)
assert.equal(spot.pdfScrollDeltaForSpot(0, { top: -100, height: 800 }, 0.125), 0)
assert.equal(spot.pdfScrollDeltaForSpot(0, { top: 300, height: 800 }, 0.5), 700)

let store = {}
for (let i = 0; i < 5; i += 1) store = spot.rememberPdfReadingSpot(store, `/b${i}.pdf`, { page: i + 1, frac: 0.5 }, 1000 + i, 3)
assert.deepEqual(Object.keys(store).sort(), ['/b2.pdf', '/b3.pdf', '/b4.pdf'])
assert.equal(spot.parsePdfReadingSpots('{"a":{"page":0,"frac":1}}').a, undefined)
assert.deepEqual(Object.keys(spot.parsePdfReadingSpots(JSON.stringify(store))).length, 3)

// Page turn of a PDF note: kept per note path, quarter turns only, 0 is not stored.
assert.equal(turn.normalizePdfTurn(450), 90)
assert.equal(turn.normalizePdfTurn(-90), 270)
assert.equal(turn.normalizePdfTurn(45), 0)
assert.equal(turn.normalizePdfTurn('x'), 0)
let turns = turn.rememberPdfTurn({}, '/a.pdf', 90, 1000)
turns = turn.rememberPdfTurn(turns, '/b.pdf', 270, 1001)
assert.equal(turn.parsePdfTurns(JSON.stringify(turns))['/a.pdf'].turn, 90)
assert.deepEqual(Object.keys(turn.rememberPdfTurn(turns, '/a.pdf', 0)), ['/b.pdf'], 'turning back to 0 drops the entry')
assert.deepEqual(turn.parsePdfTurns('{"/o.pdf":{"at":1}}'), {}, 'an entry without a turn opens upright')
assert.deepEqual(turn.parsePdfTurns('not json'), {})
let many = {}
for (let i = 0; i < 5; i += 1) many = turn.rememberPdfTurn(many, `/n${i}.pdf`, 90, 1000 + i, 3)
assert.deepEqual(Object.keys(many).sort(), ['/n2.pdf', '/n3.pdf', '/n4.pdf'])
const moved = turn.remapPdfTurns({ 'Uni/a.pdf': { turn: 90, at: 1 }, 'Uni/sub/b.pdf': { turn: 180, at: 2 }, 'Other/c.pdf': { turn: 270, at: 3 } }, 'Uni', 'School')
assert.equal(moved['School/a.pdf'].turn, 90, 'a moved folder keeps the turn of its notes')
assert.equal(moved['School/sub/b.pdf'].turn, 180)
assert.equal(moved['Other/c.pdf'].turn, 270)
assert.equal(moved['Uni/a.pdf'], undefined)

// Sheet camera memory: the sheet rotation survives, follows a rename (main and split pane), old entries open at 0.
const entry = { zoom: 1.5, rotation: 90, centreX: 10, centreY: 20 }
let cams = camera.rememberPaperView({}, 'Uni/a.pdf', entry, 5)
cams = camera.rememberPaperView(cams, 'split:Uni/a.pdf', entry, 6)
assert.equal(camera.recallPaperView(camera.parsePaperViewMemory(camera.serializePaperViewMemory(cams)), 'Uni/a.pdf').rotation, 90)
assert.equal(camera.paperViewFromMemory(camera.recallPaperView(cams, 'Uni/a.pdf')).rotation, 90)
const renamed = camera.remapPaperViewMemory(cams, 'Uni/a.pdf', 'Uni/b.pdf')
assert.equal(camera.recallPaperView(renamed, 'Uni/b.pdf').rotation, 90)
assert.equal(camera.recallPaperView(renamed, 'split:Uni/b.pdf').rotation, 90)
assert.equal(camera.recallPaperView(renamed, 'Uni/a.pdf'), null)
assert.equal(camera.remapPaperViewMemory(cams, 'Nope', 'X'), cams)
assert.equal(camera.parsePaperViewMemory('{"old":{"zoom":1.2,"centreX":1,"centreY":2}}').old.rotation, 0, 'an old entry without rotation opens at 0')

await server.close()
console.log('pdf reading spot and turn ok')
