// Construction layers: the stroke and document format, the migration of old construction strokes, what painting
// and exports see, the eraser and lasso rules, the commands, the per-device view state and a .fanote save and load.
// Synthetic data in a temp directory only.  Run: node scripts/check-construction-layers.mjs
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createServer } from 'vite'

const require = createRequire(import.meta.url)
const famd = require('../electron/famd.cjs')
const store = require('../electron/fanote-store.cjs')
const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
const temporary = fs.mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), 'fanotes-construction-layers-'))
let failed = 0
const test = async (name, run) => {
  try { await run(); console.log(`ok   ${name}`) } catch (error) { failed += 1; console.log(`FAIL ${name}\n${error?.stack ?? error}`) }
}

try {
  // A tiny localStorage for the view state.
  const memory = new Map()
  globalThis.localStorage = { getItem: (key) => memory.get(key) ?? null, setItem: (key, value) => { memory.set(key, String(value)) }, removeItem: (key) => { memory.delete(key) } }
  const doc = await server.ssrLoadModule('/src/lib/inkDocument.ts')
  const layers = await server.ssrLoadModule('/src/lib/constructionLayers.ts')
  const view = await server.ssrLoadModule('/src/lib/inkConstruction.ts')
  const commands = await server.ssrLoadModule('/src/lib/constructionCommands.ts')
  const json = await server.ssrLoadModule('/src/lib/drawingJson.ts')

  const point = (x, y) => ({ x, y, t: 0, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen' })
  const stroke = (extra = {}) => ({ color: '#123456', baseWidth: 4, pressureEnabled: false, purpose: 'handwriting', brush: 'fineliner', points: [point(0.1, 0.1), point(0.4, 0.1)], ...extra })
  const read = (list) => doc.readSavedInkStrokes(list, '#000000')

  await test('unknown stroke fields survive a load (generic pass-through)', () => {
    const [one] = read([stroke({ futureField: { a: [1, 2] }, note: 'x', construction: true, layerId: 'l1', __proto__: undefined })])
    assert.deepEqual(one.futureField, { a: [1, 2] })
    assert.equal(one.note, 'x')
    assert.equal(one.layerId, 'l1')
    assert.equal(one.construction, true)
    const written = JSON.parse(JSON.stringify(one))
    assert.deepEqual(written.futureField, { a: [1, 2] })
  })

  await test('a stroke with a layer id is always a construction stroke; bad ids are dropped', () => {
    const [tagged] = read([stroke({ layerId: 'abc' })])
    assert.equal(tagged.construction, true)
    assert.equal(read([stroke({ layerId: 42 })])[0].layerId, undefined)
    assert.equal(read([stroke({ layerId: 'x'.repeat(200) })])[0].layerId, undefined)
    assert.equal(read([stroke()])[0].construction, undefined)
  })

  await test('polluting keys never become stroke fields', () => {
    const raw = JSON.parse('{"points":[{"x":0.1,"y":0.1},{"x":0.2,"y":0.2}],"__proto__":{"polluted":true},"constructor":"x"}')
    const [one] = read([raw])
    assert.equal(one.polluted, undefined)
    assert.equal(Object.prototype.hasOwnProperty.call(one, 'constructor'), false)
    assert.equal({}.polluted, undefined)
  })

  await test('a note without layers keeps working and writes no layer fields', () => {
    const loaded = layers.reconcileConstructionLayers(layers.readConstructionLayers(undefined), read([stroke()]))
    assert.equal(loaded.length, 1)
    assert.equal(loaded[0].id, layers.DEFAULT_CONSTRUCTION_LAYER_ID)
    assert.deepEqual(layers.constructionLayerFields(loaded, loaded[0].id, read([stroke()])), {})
  })

  await test('old construction strokes map to the default layer, which stays implicit until used', () => {
    const old = read([stroke({ construction: true })])
    const loaded = layers.reconcileConstructionLayers(layers.readConstructionLayers(undefined), old)
    assert.equal(layers.layerIdOfStroke(loaded, old[0]), layers.DEFAULT_CONSTRUCTION_LAYER_ID)
    assert.deepEqual(layers.constructionLayerFields(loaded, loaded[0].id, old), {})
  })

  await test('layer definitions are validated, deduplicated and ordered', () => {
    const list = layers.readConstructionLayers([
      { id: 'b', name: ' Lösung\n', visible: false, locked: true, order: 5, color: '#ABCDEF' },
      { id: 'a', name: 'Hilfslinien', order: 1, color: 'red' },
      { id: 'a', name: 'dupe' },
      { name: 'no id' },
      null,
    ])
    assert.deepEqual(list.map((layer) => layer.id), ['a', 'b'])
    assert.equal(list[1].name, 'Lösung')
    assert.equal(list[1].color, '#abcdef')
    assert.equal(list[0].color, undefined)
    assert.equal(list[1].visible, false)
    assert.equal(list[1].locked, true)
    assert.deepEqual(list.map((layer) => layer.order), [0, 1])
    assert.equal(layers.readConstructionLayers('nope').length, 1)
  })

  await test('a stroke layer id the list lacks gets an implicit layer (an older app dropped the list)', () => {
    const strokes = read([stroke({ layerId: 'zz' }), stroke({ construction: true })])
    const loaded = layers.reconcileConstructionLayers(layers.readConstructionLayers(undefined), strokes)
    assert.deepEqual(loaded.map((layer) => layer.id).sort(), [layers.DEFAULT_CONSTRUCTION_LAYER_ID, 'zz'].sort())
    assert.equal(layers.layerIdOfStroke(loaded, strokes[0]), 'zz')
    assert.equal(layers.layerIdOfStroke(loaded, strokes[1]), layers.DEFAULT_CONSTRUCTION_LAYER_ID)
  })

  await test('layer edits: add, rename, colour, reorder, remove, show and hide all', () => {
    let list = layers.readConstructionLayers(undefined)
    const added = layers.addLayer(list, 'Hilfslinien')
    list = added.layers
    assert.equal(list.length, 2)
    list = layers.patchLayer(list, added.id, { name: '  Lösung ', color: '#FF0000', locked: true })
    assert.equal(list[1].name, 'Lösung')
    assert.equal(list[1].color, '#ff0000')
    list = layers.patchLayer(list, added.id, { color: undefined })
    assert.equal(list[1].color, undefined)
    list = layers.moveLayer(list, added.id, 0)
    assert.deepEqual(list.map((layer) => layer.order), [0, 1])
    assert.equal(list[0].id, added.id)
    list = layers.setAllVisible(list, false)
    assert.ok(list.every((layer) => !layer.visible))
    list = layers.setAllVisible(list, true)
    assert.ok(list.every((layer) => layer.visible))
    assert.equal(layers.removeLayer(list, added.id).length, 1)
    assert.equal(layers.neighbourLayerId(list, list[0].id, 1), list[1].id)
    assert.equal(layers.neighbourLayerId(list, list[0].id, -1), list[1].id)
    let many = layers.readConstructionLayers(undefined)
    for (let i = 0; i < 60; i += 1) many = layers.addLayer(many, `n${i}`)?.layers ?? many
    assert.equal(many.length, layers.MAX_CONSTRUCTION_LAYERS)
  })

  await test('layered notes write the layer fields and keep construction: true next to layerId', () => {
    let list = layers.readConstructionLayers(undefined)
    const added = layers.addLayer(list, 'Lösung')
    list = layers.patchLayer(added.layers, added.id, { color: '#aa0000', visible: false })
    const strokes = read([stroke({ layerId: added.id }), stroke({ construction: true })])
    const fields = layers.constructionLayerFields(list, added.id, strokes)
    assert.equal(fields.activeConstructionLayer, added.id)
    assert.equal(fields.constructionLayers.length, 2)
    assert.equal(fields.constructionLayers[1].visible, false)
    assert.equal(fields.constructionLayers[1].color, '#aa0000')
    assert.equal(strokes[0].construction, true)
    assert.equal(strokes[0].layerId, added.id)
  })

  await test('painting and exports follow layer visibility and colour', () => {
    const list = [
      { id: 'construction', name: '', visible: true, locked: false, order: 0 },
      { id: 'a', name: 'A', visible: true, locked: false, order: 1, color: '#ff0000' },
      { id: 'b', name: 'B', visible: false, locked: false, order: 2 },
    ]
    view.setConstructionView({ visible: true, color: '#9aa3b0', layers: list.map((layer) => ({ id: layer.id, visible: layer.visible, color: layer.color })) })
    const resolve = view.resolveConstructionStroke
    assert.equal(resolve({ color: '#111111' }).color, '#111111')
    assert.equal(resolve({ color: '#111111', construction: true }).color, '#9aa3b0')
    assert.equal(resolve({ color: '#111111', construction: true, layerId: 'a' }).color, '#ff0000')
    assert.equal(resolve({ color: '#111111', construction: true, layerId: 'b' }), null)
    assert.equal(resolve({ color: '#111111', construction: true, layerId: 'unknown' }).color, '#9aa3b0')
    assert.equal(resolve({ color: '#111111' , layerId: 'b' }).color, '#111111')
    view.setConstructionView({ visible: false })
    assert.equal(resolve({ color: '#111111', construction: true, layerId: 'a' }), null)
    view.setConstructionView({ visible: true, layers: [] })
    assert.equal(resolve({ color: '#111111', construction: true, layerId: 'a' }).color, '#9aa3b0')
  })

  await test('the eraser and the lasso leave hidden and locked layers alone', () => {
    const list = [
      { id: 'construction', name: '', visible: true, locked: false, order: 0 },
      { id: 'lock', name: '', visible: true, locked: true, order: 1 },
      { id: 'hid', name: '', visible: false, locked: false, order: 2 },
    ]
    const plain = { color: '#000000', name: 'plain' }
    const open = { color: '#9aa3b0', construction: true, name: 'open' }
    const locked = { color: '#9aa3b0', construction: true, layerId: 'lock', name: 'locked' }
    const hidden = { color: '#9aa3b0', construction: true, layerId: 'hid', name: 'hidden' }
    const all = [plain, locked, open, hidden]
    const isProtected = (s) => layers.strokeIsProtected(s, list)
    assert.deepEqual(all.map(isProtected), [false, true, false, true])
    assert.equal(layers.strokeIsProtected(open, list, false), true)
    assert.equal(layers.strokeIsProtected(plain, list, false), false)
    // An eraser that removes every stroke it is given and splits none.
    const eraseAll = () => []
    assert.deepEqual(layers.eraseSkippingProtected(all, isProtected, eraseAll).map((s) => s.name), ['locked', 'hidden'])
    // An eraser that replaces `open` by two pieces keeps the order and the protected strokes.
    const piece1 = { ...open, name: 'p1' }
    const piece2 = { ...open, name: 'p2' }
    const split = (strokes) => strokes.flatMap((s) => (s === open ? [piece1, piece2] : [s]))
    assert.deepEqual(layers.eraseSkippingProtected(all, isProtected, split).map((s) => s.name), ['plain', 'locked', 'p1', 'p2', 'hidden'])
    // Nothing changed: the very same array comes back.
    assert.equal(layers.eraseSkippingProtected(all, isProtected, (s) => s), all)
    assert.deepEqual(layers.selectableIndexes(all, [0, 1, 2, 3], list), [0, 2])
    assert.deepEqual(layers.selectableIndexes(all, [0, 1, 2, 3], list.map((l) => ({ ...l, locked: false, visible: true }))), [0, 1, 2, 3])
  })

  await test('moving to a layer, deleting a layer with move or with strokes, and the counts', () => {
    const list = layers.addLayer(layers.readConstructionLayers(undefined), 'B')
    const stroker = (extra) => ({ color: '#9aa3b0', ...extra })
    const strokes = [stroker({}), stroker({ construction: true }), stroker({ construction: true, layerId: list.id })]
    assert.deepEqual(layers.countStrokesPerLayer(strokes, list.layers), { construction: 1, [list.id]: 1 })
    const moved = layers.assignStrokesToLayer(strokes, [0], list.id, '#abcdef')
    assert.equal(moved[0].construction, true)
    assert.equal(moved[0].layerId, list.id)
    assert.equal(moved[0].color, '#abcdef')
    assert.equal(moved[1], strokes[1])
    const toOther = layers.dropLayerStrokes(strokes, list.layers, 'construction', { id: list.id, color: '#abcdef' })
    assert.equal(toOther.length, 3)
    assert.equal(toOther[1].layerId, list.id)
    const gone = layers.dropLayerStrokes(strokes, list.layers, list.id, null)
    assert.equal(gone.length, 2)
  })

  await test('what a device shows is a per-device view state, not part of the note', () => {
    const list = layers.readConstructionLayers([{ id: 'a', visible: true }, { id: 'b', visible: true }])
    layers.writeLayerView('note-1', { a: false, b: true })
    const shown = layers.applyLayerView(list, layers.readLayerView('note-1'))
    assert.deepEqual(shown.map((layer) => layer.visible), [false, true])
    assert.deepEqual(layers.applyLayerView(list, layers.readLayerView('note-2')).map((layer) => layer.visible), [true, true])
    for (let i = 0; i < 400; i += 1) layers.writeLayerView(`n${i}`, { a: false })
    assert.ok(Object.keys(JSON.parse(memory.get('fanotes.constructionLayerView.v1'))).length <= 300)
  })

  await test('commands: the five ids run the board handlers, unknown ids and a closed board do nothing', () => {
    assert.deepEqual([...commands.CONSTRUCTION_COMMAND_IDS], ['toggleConstructionMode', 'nextConstructionLayer', 'previousConstructionLayer', 'toggleActiveLayerVisibility', 'toggleAllConstructionVisibility'])
    assert.equal(commands.runConstructionCommand('toggleConstructionMode'), false)
    const calls = []
    const off = commands.registerConstructionCommands(Object.fromEntries(commands.CONSTRUCTION_COMMAND_IDS.map((id) => [id, () => calls.push(id)])))
    for (const id of commands.CONSTRUCTION_COMMAND_IDS) assert.equal(commands.runConstructionCommand(id), true)
    assert.equal(commands.runConstructionCommand('nope'), false)
    assert.deepEqual(calls, [...commands.CONSTRUCTION_COMMAND_IDS])
    off()
    assert.equal(commands.runConstructionCommand('nextConstructionLayer'), false)
  })

  await test('the saved-stroke JSON cache notices a layer change that leaves the points alone', () => {
    const points = [point(0.1, 0.1), point(0.4, 0.1)]
    const base = { color: '#9aa3b0', points, construction: true, layerId: 'a' }
    const first = json.drawingDocumentJson({ strokes: [base] })
    const second = json.drawingDocumentJson({ strokes: [{ ...base, layerId: 'b' }] })
    assert.notEqual(first, second)
    assert.equal(JSON.parse(second).strokes[0].layerId, 'b')
  })

  await test('round trip through a real .fanote file keeps layers, layer ids and unknown fields', async () => {
    const list = layers.addLayer(layers.readConstructionLayers(undefined), 'Lösung')
    const ls = layers.patchLayer(list.layers, list.id, { color: '#aa0000', locked: true, visible: false })
    const strokes = read([
      stroke(),
      stroke({ construction: true }),
      stroke({ layerId: list.id, futureField: [1, 2, 3] }),
    ])
    const ink = {
      schemaVersion: 1, title: 'Konstruktion', paperStyle: 'plain', sourceWidth: 900, sourceHeight: 1273,
      createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
      strokes, ...layers.constructionLayerFields(ls, list.id, strokes),
    }
    const text = famd.serializeFamd('# Konstruktion\n\n', { ...famd.emptyFamdPayload('2026-12-01T00:00:00.000Z'), ink, paperStyle: 'plain', textFields: [] })
    const { bytes } = await store.core.writeFanote({
      kind: 'famd', title: 'Konstruktion', created: '2026-12-01T00:00:00.000Z', modified: '2026-12-01T00:00:00.000Z',
      generator: { app: 'test', version: '0', platform: 'linux' },
      entries: { 'note.famd': Buffer.from(text, 'utf8') },
    })
    const file = path.join(temporary, 'Konstruktion.fanote')
    await store.writeFanoteFile(file, bytes)
    const back = await store.readFanoteFile(file)
    const parsed = famd.parseFamd(await back.archive.readText('note.famd')).payload.ink
    assert.equal(parsed.constructionLayers.length, 2)
    assert.equal(parsed.activeConstructionLayer, list.id)
    const reloaded = read(parsed.strokes)
    assert.equal(reloaded[2].layerId, list.id)
    assert.equal(reloaded[2].construction, true)
    assert.deepEqual(reloaded[2].futureField, [1, 2, 3])
    const again = layers.reconcileConstructionLayers(layers.readConstructionLayers(parsed.constructionLayers), reloaded)
    assert.deepEqual(again.map((layer) => [layer.id, layer.name, layer.color, layer.visible, layer.locked]), ls.map((layer) => [layer.id, layer.name, layer.color, layer.visible, layer.locked]))
    // A second save of the loaded strokes is the same document.
    const resaved = JSON.parse(json.drawingDocumentJson({ ...parsed, strokes: reloaded }))
    assert.deepEqual(resaved.strokes.map((s) => [s.construction ?? null, s.layerId ?? null]), strokes.map((s) => [s.construction ?? null, s.layerId ?? null]))
    assert.deepEqual(resaved.constructionLayers, parsed.constructionLayers)
  })

  await test('a plain legacy .famd note is byte-stable: no layer fields appear', () => {
    const strokes = read([stroke(), stroke({ construction: true })])
    const fields = layers.constructionLayerFields(layers.reconcileConstructionLayers(layers.readConstructionLayers(undefined), strokes), layers.DEFAULT_CONSTRUCTION_LAYER_ID, strokes)
    assert.deepEqual(Object.keys(fields), [])
  })
} finally {
  await server.close()
  fs.rmSync(temporary, { recursive: true, force: true })
}
if (failed) { console.log(`${failed} check(s) failed`); process.exit(1) }
console.log('construction layers: all checks passed')
