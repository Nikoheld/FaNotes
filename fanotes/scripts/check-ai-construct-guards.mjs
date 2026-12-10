// AI construction placement guards (#1935), pure modules plus the board wiring:
//   - a page that could not be read (read-only) or is still loading refuses a placement, like pen input
//   - with two boards open (split view) closing the newer one leaves the other registered; the most recently
//     focused board is the target
//   - the ghost places a finger touch only on a tap (the Electron flow drives it: check-ai-construct-electron.mjs)
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const server = await createServer({ root, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
let passed = 0
const ok = (name, fn) => {
  try { fn(); passed += 1 } catch (error) { console.error(`FAIL ${name}: ${error.message}`); process.exitCode = 1 }
}
try {
  const bridge = await server.ssrLoadModule('/src/lib/aiConstruct/bridge.ts')

  ok('placement guard: read-only, loading, ready', () => {
    assert.equal(typeof bridge.placementBlock, 'function', 'placementBlock exists')
    assert.equal(bridge.placementBlock({ loadFailed: true, ready: true, busy: false }), 'read-only')
    assert.equal(bridge.placementBlock({ loadFailed: true, ready: false, busy: true }), 'read-only')
    assert.equal(bridge.placementBlock({ loadFailed: false, ready: false, busy: false }), 'loading')
    assert.equal(bridge.placementBlock({ loadFailed: false, ready: true, busy: true }), 'loading')
    assert.equal(bridge.placementBlock({ loadFailed: false, ready: true, busy: false }), null)
  })

  ok('the board checks the guard before it places', () => {
    const board = readFileSync(join(root, 'src/components/DrawingBoard.tsx'), 'utf8')
    const onPlace = board.slice(board.indexOf('onPlace={(center) => {'), board.indexOf('onCancel={() => {', board.indexOf('onPlace={(center) => {')))
    assert.ok(onPlace.length > 0, 'onPlace found')
    const guard = onPlace.indexOf('placementBlock({')
    const place = onPlace.indexOf('placeAiConstruction(')
    assert.ok(guard >= 0 && place > guard, 'placementBlock runs before placeAiConstruction')
    assert.match(onPlace, /loadFailed: inkLoadFailedRef\.current/)
    assert.match(onPlace, /ready: inkReadyRef\.current/)
    assert.match(onPlace, /'read-only'[\s\S]*Die gespeicherte Zeichnung konnte nicht gelesen werden\.[\s\S]*finish\(\{ placed: false \}\)/, 'read-only shows the pen-input message and ends the placement')
  })

  ok('split view: closing the newer board keeps the older one', () => {
    const make = (name) => ({ name, room: () => ({ width: 1, height: 1 }), place: async () => ({ placed: false }) })
    const a = make('a')
    const b = make('b')
    let changes = 0
    const unsubscribe = bridge.subscribeConstructionBoard(() => { changes += 1 })
    const dropA = bridge.registerConstructionBoard(a)
    const dropB = bridge.registerConstructionBoard(b)
    assert.equal(bridge.constructionBoard(), b, 'the newer board is the target')
    bridge.activateConstructionBoard(a)
    assert.equal(bridge.constructionBoard(), a, 'focusing the older board makes it the target')
    bridge.activateConstructionBoard(b)
    assert.equal(bridge.constructionBoard(), b)
    dropB()
    assert.equal(bridge.constructionBoard(), a, 'the older board stays registered when the newer one unmounts')
    dropB()
    assert.equal(bridge.constructionBoard(), a, 'unregistering twice changes nothing')
    const dropB2 = bridge.registerConstructionBoard(b)
    bridge.activateConstructionBoard(a)
    dropB2()
    assert.equal(bridge.constructionBoard(), a, 'closing an inactive board keeps the active one')
    dropA()
    assert.equal(bridge.constructionBoard(), null, 'no board once both are gone')
    bridge.activateConstructionBoard(a)
    assert.equal(bridge.constructionBoard(), null, 'an unregistered board cannot become the target')
    assert.ok(changes >= 4, `listeners hear the changes (${changes})`)
    unsubscribe()
  })

  ok('the board activates itself on pointer or focus inside its note', () => {
    const board = readFileSync(join(root, 'src/components/DrawingBoard.tsx'), 'utf8')
    assert.match(board, /window\.addEventListener\('pointerdown', onActivity, true\)/)
    assert.match(board, /window\.addEventListener\('focusin', onActivity, true\)/)
    assert.match(board, /activateConstructionBoard\(entry\)/)
  })
} finally {
  await server.close()
}
if (!process.exitCode) console.log(`AI construct guards: ${passed} checks passed`)
