// Website viewer: opening a folded section moves placed pictures like the ink and brings folded ones back
// (src/siteViewer/ink.ts openSections, mirroring the board's pictureStandIn logic). No browser needed.
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { noFileWatcher } from './lib/vite-no-watch.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const server = await createServer({ root, logLevel: 'error', optimizeDeps: { noDiscovery: true, include: [] }, server: { ws: false, middlewareMode: true, hmr: false }, appType: 'custom', plugins: [noFileWatcher()] })
try {
  const { buildViewInk } = await server.ssrLoadModule('/src/siteViewer/ink.ts')
  const pen = (y) => ({ color: '#20222b', baseWidth: 3, points: [0.1, 0.3, 0.5].map((x, i) => ({ x, y: y + i * 0.001, t: i * 10, pressure: 0.5 })) })
  const W = 900
  const H = 1000
  const doc = (pictures) => ({
    sourceWidth: W,
    sourceHeight: H,
    strokes: [pen(0.1), pen(0.6)],
    sections: [{
      id: 's1', top: 0.2, bodyTop: 0.25, collapsed: true,
      hidden: { widthPx: W, heightPx: 400, strokes: [pen(0.5)], ...(pictures ? { pictures } : {}) },
    }],
  })
  // Placed pictures in page widths (x 900 px): above the fold, below it, and one folded into the section.
  const spans = [
    { id: 'above', top: 0.05, bottom: 0.15 },
    { id: 'below', top: 0.7, bottom: 0.9 },
    { id: 'inside', top: 0.2, bottom: 0.3 },
  ]
  const ink = buildViewInk(doc([{ id: 'inside', y: 0.25 }]), undefined, spans)
  assert.equal(Math.round(ink.height), 1400)
  const tops = ink.pictureTops
  const px = (id) => Math.round(tops[id] * W)
  assert.equal(px('above'), 45, 'a picture above the fold stays')
  assert.equal(px('below'), 630 + 400, 'a picture below the fold moves down with the content')
  assert.equal(px('inside'), 250 + 0.25 * 400, 'a folded picture returns to its stored place in the body')
  // The ink below the section moved by the same amount, so the picture keeps its distance from it.
  const lowInk = ink.strokes.map((stroke) => stroke.points[0].y * ink.height).sort((a, b) => a - b)
  assert.ok(Math.abs(lowInk[lowInk.length - 1] - 1000) < 0.5, 'ink below moved by the hidden height')
  assert.ok(Math.abs(px('below') - lowInk[lowInk.length - 1] - 30) < 0.5, 'picture and ink keep their distance')
  // Old notes: no hidden.pictures, no picture of the note is touched by the fold except by position.
  const old = buildViewInk(doc(null), undefined, spans)
  assert.equal(Math.round(old.pictureTops.below * W), 1030)
  assert.equal(Math.round(old.pictureTops.inside * W), 180, 'without hidden.pictures a picture keeps its place')
  // No sections and no pictures: nothing changes.
  const plain = buildViewInk({ sourceWidth: W, sourceHeight: H, strokes: [pen(0.1)] })
  assert.deepEqual(plain.pictureTops, {})
  // Text boxes follow sections the same way (desktop #2055): hidden.textFields come back at their stored place, boxes
  // below the fold move down, and a box above stays. The fixture folds a section that holds a text box.
  const box = (id, y, extra = {}) => ({ id, page: 1, x: 0.1, y, width: 0.4, text: id, fontSize: 16, color: '#20222b', bold: false, aspect: H / W, ...extra })
  const fields = [box('above', 0.05), box('below', 0.7), box('inside', 0.22), box('side', 0.7, { side: true })]
  const foldedDoc = (textFields) => ({
    ...doc(null),
    sections: [{ id: 's1', top: 0.2, bodyTop: 0.25, collapsed: true, hidden: { widthPx: W, heightPx: 400, strokes: [pen(0.5)], ...(textFields ? { textFields } : {}) } }],
  })
  const opened = buildViewInk(foldedDoc([{ id: 'inside', y: 0.25 }]), undefined, [], fields)
  const place = (list, id) => {
    const field = list.find((candidate) => candidate.id === id)
    return field.y * field.aspect * W
  }
  assert.ok(Math.abs(place(opened.textFields, 'above') - 50) < 0.5, 'a box above the fold stays')
  assert.ok(Math.abs(place(opened.textFields, 'below') - (700 + 400)) < 0.5, 'a box below the fold moves down with the ink')
  assert.ok(Math.abs(place(opened.textFields, 'inside') - (250 + 0.25 * 400)) < 0.5, 'a folded box returns to its stored place in the body')
  assert.equal(opened.textFields.find((field) => field.id === 'side').y, 0.7, 'a box on a side page is never moved')
  assert.equal(opened.textFields.find((field) => field.id === 'inside').text, 'inside', 'the text is untouched')
  const oldFields = buildViewInk(foldedDoc(null), undefined, [], fields)
  assert.ok(Math.abs(place(oldFields.textFields, 'inside') - 220) < 0.5, 'without hidden.textFields a box keeps its place')
  assert.equal(buildViewInk({ sourceWidth: W, sourceHeight: H, strokes: [pen(0.1)] }, undefined, [], fields).textFields, fields, 'no sections: the boxes are the note\'s own')
  console.log('site viewer pictures and text boxes follow sections: ok')
} finally {
  await server.close()
}
