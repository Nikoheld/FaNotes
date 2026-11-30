// Night QoL round 2 for the writing mode: quick switcher ranking, keyboard
// reordering in the binder, comment navigation, scene template, export of one scene.
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const appRoot = fileURLToPath(new URL('..', import.meta.url))
const vite = await createServer({ root: appRoot, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
const results = []
const test = async (name, body) => {
  try { await body(); results.push(['PASS', name]) } catch (error) { results.push(['FAIL', name, error]) }
}

try {
  const quick = await vite.ssrLoadModule('/src/writing/ui/quickTools.ts')
  const binder = await vite.ssrLoadModule('/src/writing/model/binder.ts')
  const docs = await vite.ssrLoadModule('/src/writing/editor/doc.ts')
  const exp = await vite.ssrLoadModule('/src/writing/export/index.ts')

  const tree = () => [
    { id: 'chapter1', kind: 'chapter', title: 'Eins', children: [{ id: 'scene11', kind: 'scene', title: 'Ankunft am Bahnhof', synopsis: 'Anna reist an' }, { id: 'scene12', kind: 'scene', title: 'Älteres Haus' }] },
    { id: 'chapter2', kind: 'chapter', title: 'Zwei', children: [{ id: 'scene21', kind: 'scene', title: 'Nacht', exclude: true }, { id: 'chapter3', kind: 'chapter', title: 'Leer', children: [] }] },
    { id: 'trashbin', kind: 'folder', title: 'Papierkorb', exclude: true, children: [{ id: 'scene31', kind: 'scene', title: 'Alt' }] },
  ]
  const shape = (nodes) => nodes.map((node) => (node.children ? `${node.id}[${shape(node.children)}]` : node.id)).join(',')

  await test('switcher: entries skip the trash, carry chapter and exclusion', () => {
    const entries = quick.switchEntries(tree())
    assert.deepEqual(entries.map((entry) => entry.id), ['chapter1', 'scene11', 'scene12', 'chapter2', 'scene21', 'chapter3'])
    assert.equal(entries.find((entry) => entry.id === 'scene11').chapter, 'Eins')
    assert.equal(entries.find((entry) => entry.id === 'scene21').excluded, true)
  })

  await test('switcher: ranks title starts first, matches synopsis and chapter, folds accents, all words must match', () => {
    const entries = quick.switchEntries(tree())
    assert.equal(quick.rankEntries(entries, '').length, entries.length)
    assert.equal(quick.rankEntries(entries, 'ank')[0].id, 'scene11')
    assert.deepEqual(quick.rankEntries(entries, 'alteres').map((entry) => entry.id), ['scene12'])
    assert.deepEqual(quick.rankEntries(entries, 'anna reist').map((entry) => entry.id), ['scene11'], 'synopsis words count')
    assert.deepEqual(quick.rankEntries(entries, 'zwei nacht').map((entry) => entry.id), ['scene21'], 'chapter title counts')
    assert.deepEqual(quick.rankEntries(entries, 'haus xyz'), [])
  })

  await test('binder keyboard move: siblings, into the neighbouring chapter, never into the trash', () => {
    const nodes = tree()
    assert.deepEqual(quick.keyboardMove(nodes, 'scene12', -1), { targetId: 'scene11', position: 'before' })
    assert.equal(shape(binder.moveNode(nodes, 'scene12', 'scene11', 'before')), 'chapter1[scene12,scene11],chapter2[scene21,chapter3[]],trashbin[scene31]')
    const down = quick.keyboardMove(nodes, 'scene12', 1)
    assert.deepEqual(down, { targetId: 'scene21', position: 'before' }, 'last scene goes to the start of the next chapter')
    assert.equal(shape(binder.moveNode(nodes, 'scene12', down.targetId, down.position)), 'chapter1[scene11],chapter2[scene12,scene21,chapter3[]],trashbin[scene31]')
    assert.deepEqual(quick.keyboardMove(nodes, 'scene11', -1), null, 'nothing above the first scene')
    assert.equal(quick.keyboardMove(nodes, 'chapter2', 1), null, 'a chapter does not move into the trash')
    assert.equal(quick.keyboardMove(nodes, 'trashbin', -1), null)
    const up = quick.keyboardMove(nodes, 'scene21', -1)
    assert.deepEqual(up, { targetId: 'scene12', position: 'after' }, 'first scene goes to the end of the previous chapter')
  })

  await test('comment navigation: next and previous open comment, wraps, skips resolved and deleted', async () => {
    const defaults = await vite.ssrLoadModule('/src/writing/model/defaults.ts')
    const story = defaults.newStory({ title: 'T', language: 'de', deviceId: 'device01' })
    const scene = story.scenes[0]
    const para = (id, key, text, cm) => ({ id, key, v: { device01: 1 }, style: 'body', runs: cm ? [{ text: 'a ' }, { text, m: { cm } }, { text: ' z' }] : [{ text }] })
    const filled = {
      ...scene,
      paragraphs: [para('para01', 'a0', 'eins', 'cm1'), para('para02', 'a1', 'zwei', 'cm2'), para('para03', 'a2', 'drei', 'cm3'), para('para04', 'a3', 'vier', 'cm4'), para('para05', 'a4', 'fuenf')],
      comments: {
        cm1: { id: 'cm1', author: 'x', at: '2026-01-01', text: 'one' },
        cm2: { id: 'cm2', author: 'x', at: '2026-01-01', text: 'two', resolved: true },
        cm3: { id: 'cm3', author: 'x', at: '2026-01-01', text: 'three' },
        cm4: { id: 'cm4', author: 'x', at: '2026-01-01', text: 'four', deleted: true },
      },
    }
    const doc = docs.makeDoc(story.manifest, new Map([[filled.id, filled]]))
    const spots = quick.commentSpots(doc)
    assert.deepEqual(spots.map((spot) => spot.id), ['cm1', 'cm3'])
    assert.deepEqual([spots[0].from, spots[0].to], [2, 6])
    const at = (id, offset) => docs.caret({ block: `p:${id}`, offset })
    const next = (selection, direction) => quick.stepComment(doc, selection, direction)
    assert.equal(next(at('para05', 1), 1).spot.id, 'cm1', 'wraps to the first')
    assert.equal(next(at('para01', 0), 1).spot.id, 'cm1', 'a comment that starts at the caret is not skipped when the caret is before it')
    assert.equal(next(at('para01', 3), 1).spot.id, 'cm3')
    const range = (id, from, to) => ({ anchor: { block: `p:${id}`, offset: from }, head: { block: `p:${id}`, offset: to } })
    assert.equal(next(range('para03', 2, 6), -1).spot.id, 'cm1', 'right after jumping to a comment, previous goes to the one before')
    assert.equal(next(range('para01', 2, 6), 1).spot.id, 'cm3', 'and next to the one after')
    assert.equal(next(at('para01', 0), -1).spot.id, 'cm3', 'wraps backwards')
    assert.equal(next(at('para01', 3), 1).total, 2)
    const none = docs.makeDoc(story.manifest, new Map([[scene.id, scene]]))
    assert.equal(quick.stepComment(none, at('para05', 0), 1), null)
  })

  await test('scene template: a new scene takes pov, characters, places, label and goal only', () => {
    const meta = quick.inheritedSceneMeta({ id: 's', kind: 'scene', title: 'T', synopsis: 'S', status: 'final', pov: 'abc', characters: ['c1'], places: ['p1'], label: '#ff0000', goal: 800, links: ['x.md'], exclude: true })
    assert.deepEqual(meta, { pov: 'abc', characters: ['c1'], places: ['p1'], label: '#ff0000', goal: 800 })
    assert.deepEqual(quick.inheritedSceneMeta({ id: 's', kind: 'scene', title: 'T' }), {})
    const before = new Set(['chapter1', 'scene11', 'scene12'])
    assert.deepEqual(quick.newNodeIds(tree(), before).sort(), ['chapter2', 'chapter3', 'scene21', 'scene31', 'trashbin'])
  })

  await test('export: one scene is a valid scope and names the file after it', async () => {
    const defaults = await vite.ssrLoadModule('/src/writing/model/defaults.ts')
    const story = defaults.newStory({ title: 'Buch', language: 'de', deviceId: 'device01' })
    const sceneNode = story.manifest.binder[0].children[0]
    const result = await exp.exportStory({ manifest: story.manifest, scenes: story.scenes }, 'txt', { scope: 'chapter', chapterId: sceneNode.id })
    assert.equal(result.fileName, `Buch - ${sceneNode.title}.txt`)
  })
} finally {
  await vite.close()
}

for (const [status, name, error] of results) {
  console.log(`${status}  ${name}`)
  if (error) console.log(`      ${String(error?.stack ?? error).split('\n').slice(0, 6).join('\n      ')}`)
}
const failed = results.filter(([status]) => status === 'FAIL').length
console.log(`${results.length - failed}/${results.length} passed`)
if (failed) process.exit(1)
