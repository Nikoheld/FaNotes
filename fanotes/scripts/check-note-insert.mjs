// "Insert a note into this note": the pure rules (electron/note-insert/core.mjs): places, new ids, limits, undo/redo.
// The real window is checked by scripts/check-note-insert-desktop.mjs.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {
  LIMITS, NoteInsertError, applyPlaced, beforeAgain, checkCounts, fitOf, fitPlaced, insertionOffset, linkTargetsIn, movePlacedPart, partFromNote, partIsEmpty,
  placedWorksheets, planNoteInsert, removePlaced, resizeSheet, retargetLinks, sheetOf, strokeBounds, strokeRhythm, withoutOther, worksheetIdsIn,
} from '../electron/note-insert/core.mjs'
import { applyPages, marksIn, notePartFromPages, pageFrame, pagesFromNote, partFromPdf, placedPageWorksheets, planPagesInsert, removePages } from '../electron/note-insert/pages.mjs'

let count = 0
const check = async (name, run) => { await run(); count += 1; console.log(`ok - ${name}`) }
const clone = (value) => JSON.parse(JSON.stringify(value))
const near = (actual, expected, message, tolerance = 0.05) => assert.ok(Math.abs(actual - expected) <= tolerance, `${message}: ${actual} instead of ${expected}`)
const codeOf = (run) => { try { run() } catch (error) { assert.ok(error instanceof NoteInsertError, String(error?.stack)); return error.code } return null }

const stroke = (px, sheet, extra = {}) => ({ baseWidth: 4, color: '#112233', ...extra, points: px.map(([x, y], index) => ({ x: x / sheet.sourceWidth, y: y / sheet.sourceHeight, pressure: 0.5, t: index * 7 })) })
const ink = (strokes, extra = {}) => {
  const sheet = { sourceWidth: 900, sourceHeight: 1273, ...extra }
  return { schemaVersion: 1, title: 'Handschrift', searchTranscript: '', ...sheet, strokes: strokes.map((entry) => stroke(entry.px, sheet, entry.extra)) }
}
const payload = (extra = {}) => ({ schema: 'fanotes-famd-v1', updatedAt: '2026-01-01T00:00:00.000Z', ink: null, worksheets: [], ...extra })
const box = (id, x, y, text, width = 0.3) => ({ id, page: 1, x: x / 900, y: y / 1273, width, fontSize: 16, text, color: '#222222', bold: false, updatedAt: 5, aspect: 1273 / 900 })
const geometry = (extra = {}) => ({ pane: 900, sheetHeight: 1273, lineHeight: 27.52, textBottom: 78 + 27.52, contentBottom: 78 + 27.52, ...extra })
const pxOf = (document, index) => { const sheet = sheetOf(document); return document.strokes[index].points.map((point) => [point.x * sheet.width - sheet.originX, point.y * sheet.height - sheet.originY]) }
const picture = (id, x, y, width = 0.3) => ({ id, kind: 'image', title: id, aspect: 0.5, placement: { x, y, width }, textBoxes: [], highlights: [] })
const plan = (target, source, geo = geometry(), extra = {}) => {
  const part = partFromNote(source)
  const worksheetIds = new Map(part.worksheets.map((item, index) => [item.document.id, `new-${index}-${Math.random().toString(36).slice(2, 8)}`]))
  return planNoteInsert({ target: { worksheets: [], ...target }, part, geometry: geo, worksheetIds, ...extra })
}

const targetNote = () => ({ body: 'Ziel\n\nzweite Zeile\n\n<!-- fanotes-ink:ziel-1 -->\n', payload: payload({ ink: ink([{ px: [[100, 200], [300, 420]] }]), textFields: [box('tf-a', 80, 500, 'Kasten')] }) })
const sourceNote = () => ({
  body: '# Quelle\n\nText mit [[Ziel]] und ![Bild](bild.png)\n\n<!-- fanotes-worksheet:pic -->\n\n<!-- fanotes-ink:q-1 -->\n',
  payload: payload({
    ink: ink([{ px: [[90, 100], [200, 140], [260, 120]] }, { px: [[400, 300], [410, 330]], extra: { construction: true, layerId: 'hilfe' } }], {
      constructionLayers: [{ id: 'hilfe', name: 'Hilfslinien', visible: false, locked: true, order: 0, color: '#ff0000' }], activeConstructionLayer: 'hilfe',
    }),
    textFields: [box('tf-a', 500, 220, 'Quellkasten')],
    noteLinks: [{ id: 'nl-1', page: 1, x: 0.5, y: 0.4, aspect: 1273 / 900, target: 'A/B.md', label: 'B' }],
  }),
  worksheets: [picture('pic', 0.1, 0.5)],
})

await check('text goes after the last written line and before the hidden markers', () => {
  assert.equal(insertionOffset('a\n\nb\n\n<!-- fanotes-ink:x -->\n'), 4)
  assert.equal(insertionOffset('<!-- fanotes-ink:x -->\n'), 0)
  assert.equal(insertionOffset('a\n<!-- fanotes-worksheet:w -->\nb'), 32)
})

await check('ink keeps its place beside its text, at the same size, below everything that is there', () => {
  const target = targetNote()
  const source = sourceNote()
  const before = clone(source)
  const placed = plan(target, source, geometry({ textBottom: 160, contentBottom: 540 }))
  const after = applyPlaced(target, placed)
  const doc = after.payload.ink
  const dy = placed.dy
  assert.ok(dy + 98 >= 540, 'the highest inserted ink starts below the lowest old content')
  const moved = pxOf(doc, 1)
  ;[[90, 100], [200, 140], [260, 120]].forEach(([x, y], index) => { near(moved[index][0], x, 'x'); near(moved[index][1], y + dy, 'y') })
  ;[[100, 200], [300, 420]].forEach(([x, y], index) => { near(pxOf(doc, 0)[index][0], x, 'own x'); near(pxOf(doc, 0)[index][1], y, 'own y') })
  assert.equal(doc.strokes[1].baseWidth, 4)
  const newBox = after.payload.textFields[1]
  near(newBox.y * newBox.aspect * 900, 220 + dy, 'box y')
  near(newBox.x * 900, 500, 'box x')
  const oldBox = after.payload.textFields[0]
  near(oldBox.y * oldBox.aspect * 900, 500, 'the old box stays')
  const [sheet] = placedWorksheets(placed, after.payload)
  near(sheet.placement.y * 900, 450 + dy, 'picture y')
  near(sheet.placement.x * 900, 90, 'picture x')
  assert.deepEqual(source, before, 'the source is not changed')
  assert.ok(after.body.startsWith('Ziel\n\nzweite Zeile\n'))
  assert.ok(after.body.trimEnd().endsWith('<!-- fanotes-ink:ziel-1 -->'))
  assert.equal((after.body.match(/fanotes-ink:/gu) ?? []).length, 1)
  assert.equal(after.body.slice(placed.anchor.offset, placed.anchor.offset + 8), '# Quelle')
})

await check('every id is new, layers keep name, colour, visibility and lock', () => {
  const target = targetNote()
  const placed = plan(target, sourceNote())
  const after = applyPlaced(target, placed)
  const ids = [...after.payload.textFields, ...after.payload.noteLinks].map((item) => item.id)
  assert.equal(new Set(ids).size, ids.length)
  assert.ok(!worksheetIdsIn(after.body).includes('pic'))
  const layers = after.payload.ink.constructionLayers
  const added = layers.find((layer) => layer.name === 'Hilfslinien')
  assert.ok(added && added.id !== 'hilfe')
  assert.deepEqual([added.visible, added.locked, added.color], [false, true, '#ff0000'])
  assert.equal(after.payload.ink.strokes[2].layerId, added.id)
})

await check('undo gives the note back, redo brings the same part again', () => {
  const target = targetNote()
  target.payload.ink.inkHistory = { version: 1, extras: [], undo: [[], [{ live: 0 }]], redo: [] }
  const placed = plan(target, sourceNote())
  const after = applyPlaced(clone(target), placed)
  assert.equal(after.payload.ink.inkHistory.undo[0].length, 2, 'an older step back keeps the inserted ink')
  const undone = removePlaced(clone(after), placed)
  assert.equal(undone.body, target.body)
  assert.equal(undone.payload.ink.strokes.length, 1)
  assert.deepEqual(undone.payload.ink.inkHistory.undo, target.payload.ink.inkHistory.undo)
  assert.equal(undone.payload.ink.sourceHeight, 1273)
  assert.equal(undone.payload.ink.constructionLayers, undefined)
  pxOf(undone.payload.ink, 0).forEach(([x, y], index) => { near(x, [100, 300][index], 'x', 1e-6); near(y, [200, 420][index], 'y', 1e-6) })
  assert.deepEqual(undone.payload.textFields.map((item) => item.id), ['tf-a'])
  assert.equal(undone.payload.noteLinks.length, 0)
  const again = applyPlaced(clone(undone), placed, 99)
  assert.equal(again.body, after.body)
  assert.deepEqual(again.payload.ink.strokes.map((entry) => entry.points.length), after.payload.ink.strokes.map((entry) => entry.points.length))
  assert.ok(!again.payload.textFieldTombstones.some((entry) => entry.id === placed.boxes[0].id), 'a box that came back is not deleted by its own tombstone')
})

await check('undo keeps what was written since, also ink on the inserted part', () => {
  const target = targetNote()
  const placed = plan(target, sourceNote())
  const after = applyPlaced(clone(target), placed)
  const sheet = after.payload.ink
  sheet.strokes.push(stroke([[50, 900], [60, 905]], sheet, { color: '#00ff00' }))
  after.body = after.body.replace('zweite Zeile', 'zweite Zeile und mehr')
  const undone = removePlaced(after, placed)
  assert.equal(undone.body, target.body.replace('zweite Zeile', 'zweite Zeile und mehr'))
  assert.equal(undone.payload.ink.strokes.length, 2)
  near(pxOf(undone.payload.ink, 1)[0][1], 900, 'the later stroke stays')
})

await check('inserted text that was edited is never thrown away by undo', () => {
  const target = targetNote()
  const placed = plan(target, sourceNote())
  const after = applyPlaced(clone(target), placed)
  after.body = after.body.replace('# Quelle', '# Quelle neu')
  assert.equal(codeOf(() => removePlaced(after, placed)), 'changed')
})

await check('a note into itself, the same note twice, and a source that holds an insertion', () => {
  const self = sourceNote()
  const first = plan(self, self, geometry({ contentBottom: 800 }))
  const once = applyPlaced(self, first)
  const onceState = { ...once, worksheets: [...self.worksheets, ...placedWorksheets(first, once.payload)] }
  const second = plan(onceState, onceState, geometry({ contentBottom: 1600, textBottom: 1200 }))
  const twice = applyPlaced(onceState, second)
  assert.equal(twice.payload.ink.strokes.length, 8)
  const ids = worksheetIdsIn(twice.body)
  assert.equal(ids.length, 4)
  const boxes = twice.payload.textFields.map((item) => item.id)
  assert.equal(new Set(boxes).size, 4)
  const layers = twice.payload.ink.constructionLayers
  assert.equal(new Set(layers.map((layer) => layer.id)).size, layers.length)
  assert.equal(new Set(layers.map((layer) => layer.name)).size, layers.length, 'names are told apart')
  const undone = removePlaced(clone(twice), second)
  assert.equal(undone.body, once.body)
  assert.equal(undone.payload.ink.strokes.length, 4)
  const bounds = strokeBounds(undone.payload.ink.strokes)
  assert.ok(Number.isFinite(bounds.minX))
})

await check('the same text twice and a sync in between: undo takes the copy it put in, with its own ink', () => {
  const source = { body: '# Quelle\n\nAus der Quelle.\n', payload: payload({ ink: ink([{ px: [[90, 100], [200, 140]] }]) }) }
  const first = plan(targetNote(), source, geometry({ textBottom: 160, contentBottom: 700 }))
  const one = applyPlaced(targetNote(), first)
  const second = plan(one, source, geometry({ textBottom: 900, contentBottom: 960 }))
  const two = applyPlaced(one, second)
  const synced = { ...two, body: two.body.replace('zweite Zeile', 'zweite Zeile\n\nvom anderen Gerät') }
  const undone = removePlaced(synced, second)
  assert.equal(undone.body, one.body.replace('zweite Zeile', 'zweite Zeile\n\nvom anderen Gerät'))
  near(pxOf(undone.payload.ink, 1)[0][1], 100 + first.dy, 'the first copy keeps its ink')
  const other = removePlaced(synced, first)
  assert.equal(other.body.match(/# Quelle/gu).length, 1)
  near(pxOf(other.payload.ink, 1)[0][1], 100 + second.dy, 'the first one can go as well')
})

await check('two notes with the same strokes: undo takes the inserted one, not the old one', () => {
  const same = { body: 'x\n', payload: payload({ ink: ink([{ px: [[100, 200], [300, 420]] }]) }) }
  const placed = plan(same, same, geometry({ contentBottom: 430 }))
  const after = applyPlaced(clone(same), placed)
  const undone = removePlaced(after, placed)
  assert.equal(undone.payload.ink.strokes.length, 1)
  near(pxOf(undone.payload.ink, 0)[0][1], 200, 'the old stroke is the one that stays')
})

await check('sections with a head above the page, and those nobody can read, keep every stroke through insert, resize and undo', () => {
  const { cases } = JSON.parse(fs.readFileSync(new URL('./fixtures/section-read-cases.json', import.meta.url), 'utf8'))
  const colours = (value) => (Array.isArray(value) ? value.flatMap(colours) : value && typeof value === 'object'
    ? [...(Array.isArray(value.strokes) ? value.strokes.map((item) => item.color) : []), ...colours(value.hidden), ...colours(value.sections)] : [])
  for (const { name, sections, read, handwriting } of cases) {
    const every = colours(sections).sort()
    const target = targetNote()
    target.payload.ink.sections = clone(sections)
    const stored = JSON.stringify(target)
    const kept = (ink, step) => {
      const own = colours(ink.sections).filter((color) => every.includes(color)).sort()
      assert.deepEqual(own, every, `${name}: ${step}`)
      assert.doesNotMatch(JSON.stringify(ink.sections.filter((entry) => entry?.id !== 'a')), /"(?:x|y|widthPx)":null/u, `${name}: ${step}: every place is a number`)
    }
    // Further to the left than the sheet goes: it gets wider on that side, and everything on it moves, folded ink as well.
    const source = { body: 'Q\n', payload: payload({ ink: ink([{ px: [[20, 100], [200, 140]] }], { sourceOriginX: 60 }) }) }
    source.payload.ink.sections = [{ id: 'new', top: 300 / 1273, bodyTop: 340 / 1273, collapsed: true, hidden: { widthPx: 900, heightPx: 200, strokes: [stroke([[10, 20], [30, 40]], { sourceWidth: 900, sourceHeight: 200 })] } }]
    const placed = plan(target, source, geometry({ textBottom: 160, contentBottom: 540 }))
    const after = applyPlaced(target, placed)
    assert.equal(JSON.stringify(target), stored, `${name}: the note itself is not changed`)
    kept(after.payload.ink, 'after the insertion')
    kept(removePlaced(after, placed).payload.ink, 'after its undo')
    const sheet = after.payload.ink
    for (const section of read) {
      const now = sheet.sections.find((entry) => entry?.id === section.id)
      near(now.top * sheet.sourceHeight, section.top * 1273, `${name}: the head of ${section.id} stays`)
      near(now.bodyTop * sheet.sourceHeight, section.bodyTop * 1273, `${name}: the body of ${section.id} stays`)
    }
    // The other way round: a note with such a section inserted into another one shows it, and as pages it has no place that is no number.
    const inserted = applyPlaced(targetNote(), plan(targetNote(), { body: 'Q\n', payload: clone(target.payload) })).payload.ink
    // Exactly what the app shows comes along; the rest stays in the note it is stored in.
    assert.equal(inserted.sections.length, read.length, `${name}: the sections that are shown come along, no other entry`)
    assert.equal(colours(inserted.sections).length, handwriting.shown, `${name}: and the handwriting they show`)
    assert.ok(inserted.sections.every((entry) => typeof entry.id === 'string' && entry.top >= 0), `${name}: each with an id and a place`)
    const pages = pagesFromNote(partFromNote({ body: '', payload: clone(target.payload) }), [])
    assert.equal(pages.strokes.length, handwriting.shown + 1, `${name}: what the app shows is on the pages, nothing else`)
    for (const item of [...inserted.strokes, ...pages.strokes]) for (const point of item.points) assert.ok(Number.isFinite(point.x) && Number.isFinite(point.y), `${name}: a point that is no number`)
  }
})

await check('an entry without id and edges is no content of an inserted part, and no undo takes it away', () => {
  const lost = { hidden: { widthPx: 900, heightPx: 200, strokes: [stroke([[50, 20], [60, 40]], { sourceWidth: 900, sourceHeight: 200 })] } }
  const only = { ...ink([]), sections: [lost] }
  assert.equal(partIsEmpty(partFromNote({ body: '', payload: payload({ ink: only }) })), true, 'a note with nothing else has nothing to insert')
  assert.equal(pagesFromNote(partFromNote({ body: '', payload: payload({ ink: { ...ink([{ px: [[10, 20], [30, 40]] }]), sections: [lost] } }) }), []).strokes.length, 1, 'its handwriting is not on the pages')
  // Both notes hold such entries; an older insertion could have been recorded with a section without an id.
  const target = targetNote()
  target.payload.ink.sections = [clone(lost), 'a section', clone(lost)]
  const source = { body: 'Q\n', payload: payload({ ink: { ...ink([{ px: [[10, 20], [30, 40]] }]), sections: [lost, { id: 's', top: 0.2, bodyTop: 0.25, collapsed: false, hidden: null }] } }) }
  const placed = plan(target, source)
  assert.equal(placed.sections.length, 1)
  const after = applyPlaced(target, placed)
  assert.deepEqual(after.payload.ink.sections.slice(1), target.payload.ink.sections, 'word for word behind the sections')
  assert.deepEqual(removePlaced(after, placed).payload.ink.sections, target.payload.ink.sections)
  assert.deepEqual(removePlaced(after, { ...placed, sections: [...placed.sections, { ...placed.sections[0], id: undefined }] }).payload.ink.sections, target.payload.ink.sections)
})

await check('folded sections keep their hidden ink and point to the new pictures and boxes', () => {
  const source = sourceNote()
  source.payload.ink.sections = [{ id: 's1', top: 600 / 1273, bodyTop: 640 / 1273, collapsed: true, hidden: { widthPx: 900, heightPx: 200, strokes: [stroke([[10, 20], [30, 40]], { sourceWidth: 900, sourceHeight: 200 })], pictures: [{ id: 'pic', y: 0.05 }, { id: 'weg', y: 0.05 }], textFields: [{ id: 'tf-a', y: 0.025 }] } }]
  const target = targetNote()
  const placed = plan(target, source)
  const after = applyPlaced(target, placed)
  const [section] = after.payload.ink.sections
  assert.notEqual(section.id, 's1')
  assert.equal(section.hidden.strokes.length, 1)
  assert.deepEqual(section.hidden.pictures.map((entry) => entry.id), [placed.worksheetIds[0]])
  assert.deepEqual(section.hidden.textFields.map((entry) => entry.id), [placed.boxes[0].id])
  near(section.top * after.payload.ink.sourceHeight, 600 + placed.dy, 'fold line')
  assert.equal(removePlaced(after, placed).payload.ink.sections, undefined)
})

await check('a sheet with a picture is drawn in the width of its text column: ink stays beside its text, the own ink where it was', () => {
  // styles.css [data-sheet-images]: the app draws such a sheet 820 / 900 as high as it is stored, every other one in full.
  const column = 820
  const drawn = (state, index) => pxOf(state.payload.ink, index).map(([x, y]) => [x, y * (worksheetIdsIn(state.body).length ? column / 900 : 1)])
  const withColumn = (target, source, extra) => {
    const part = partFromNote({ ...source, column })
    return planNoteInsert({ target: { worksheets: [], ...target }, part, geometry: geometry({ column, ...extra }), worksheetIds: new Map(part.worksheets.map((item) => [item.document.id, `new-${item.document.id}-${Math.random().toString(36).slice(2, 8)}`])) })
  }
  const target = targetNote()
  const source = sourceNote()
  const placed = withColumn(target, source, { contentBottom: 540 })
  const after = applyPlaced(target, placed)
  near(drawn(after, 0)[1][1], 420, 'the own ink does not move when the first picture arrives')
  near(drawn(after, 1)[0][1], 100 * column / 900 + placed.dy, 'ink as far from its text as it is shown in the source')
  const [document] = placedWorksheets(placed, after.payload)
  near(document.placement.y * column, 0.5 * column + placed.dy, 'the picture too')
  near(document.placement.width, 0.3, 'as wide as before')
  const undone = removePlaced(after, placed)
  near(undone.payload.ink.sourceHeight, 1273, 'the sheet is as high as before')
  near(pxOf(undone.payload.ink, 0)[1][1], 420, 'and the own ink back in its stored place')
  // A second one onto the sheet that has a picture now, and a note without a picture onto it.
  const withPicture = { ...after, worksheets: [document] }
  const twice = applyPlaced(after, withColumn(withPicture, source, { contentBottom: 1400, textBottom: 1200 }))
  near(drawn(twice, 1)[0][1], drawn(after, 1)[0][1], 'what is there stays')
  const plain = { body: 'Text\n', payload: payload({ ink: ink([{ px: [[90, 100], [200, 140]] }]) }) }
  const third = withColumn(withPicture, plain, { contentBottom: 1400, textBottom: 1200 })
  near(drawn(applyPlaced(after, third), 3)[0][1], 100 + third.dy, 'a source without a picture is shown in full height')
})

await check('a sheet that got higher than planned stretches the ink with it: an undo puts the own strokes back, and what was drawn on it stays where it was drawn', () => {
  const column = 820
  const target = targetNote()
  target.payload.ink = ink([{ px: [[100, 200], [300, 420]] }, { px: [[90, 1000], [200, 1011]] }, { px: [[90, 600], [200, 610]] }])
  const part = partFromNote({ ...sourceNote(), column })
  const placed = planNoteInsert({ target: { worksheets: [], ...target }, part, geometry: geometry({ column, contentBottom: 1040 }), worksheetIds: new Map(part.worksheets.map((item) => [item.document.id, `new-${item.document.id}`])) })
  let state = target
  let added = 0
  for (let step = 0; step < 4; step += 1) {
    state = applyPlaced(clone(state), placed)
    const { sourceHeight } = state.payload.ink
    const shown = sourceHeight * column / 900 * 1.02
    if (!step) {
      // Drawn at 700 px of the sheet as it is shown; the third own stroke is dragged to 650 there.
      state.payload.ink.strokes.push({ ...clone(state.payload.ink.strokes[0]), points: [{ x: 0.2, y: 700 / shown, t: 1 }, { x: 0.3, y: 710 / shown, t: 9 }] })
      state.payload.ink.strokes[2].points.forEach((point) => { point.y += 650 / shown - 600 * 900 / column / sourceHeight })
      added = 1
    }
    state = removePlaced(clone(state), placed, Date.now(), { shown, height: shown })
    const at = (index) => pxOf(state.payload.ink, index).map(([, y]) => y)
    assert.equal(state.payload.ink.strokes.length, 3 + added)
    near(at(0)[0], 200, 'first own stroke'); near(at(0)[1], 420, 'first own stroke, end')
    near(at(1)[0], 1000, 'last own stroke'); near(at(1)[1], 1011, 'last own stroke, end')
    near(at(2)[0], 650, 'dragged stroke')
    near(at(3)[0], 700, 'drawn stroke'); near(at(3)[1], 710, 'drawn stroke, end')
  }
})

await check('a note with PDF pages that the app saved: its ink is taken in the px it is shown in, and the result shows the same whatever loads first', () => {
  // The pages made the sheet 3570 px high and the app stored it like that: nothing of it is shown smaller.
  const column = 820
  const least = column / 900
  const pdf = { id: 'pdf-1', kind: 'pdf' }
  const body = `Zeile\n<!-- fanotes-worksheet:pdf-1 -->\n`
  const stored = { body, payload: payload({ ink: ink([{ px: [[90, 162], [200, 170]] }], { sourceHeight: 3570 }) }), worksheets: [pdf] }
  near(partFromNote({ ...stored, column, sheetHeight: 3570 }).strokes[0].points[0].y, 162, 'as high as its content: shown 1:1')
  near(partFromNote({ ...stored, column, sheetHeight: 900 }).strokes[0].points[0].y, 162, 'little content: the sheet keeps the height of its ink')
  near(partFromNote({ ...stored, column, sheetHeight: 5000 }).strokes[0].points[0].y, 162, 'content it was never saved with')
  const part = partFromNote({ ...stored, column, sheetHeight: 3570 })
  const target = targetNote()
  const geo = geometry({ column, contentBottom: 540 })
  const placed = planNoteInsert({ target: { worksheets: [], ...target }, part, geometry: geo, worksheetIds: new Map([['pdf-1', 'new-pdf']]), flowHeight: 2600, textBottom: 190 })
  const after = applyPlaced(target, placed)
  const height = after.payload.ink.sourceHeight
  assert.ok(height >= placed.dy + 190 + 34 + 2600 + 24, 'the ink page is long enough for the pages below the text')
  near(pxOf(after.payload.ink, 0)[1][1], 420, 'the own ink stays')
  near(pxOf(after.payload.ink, 1)[0][1], 162 + placed.dy, 'the inserted ink stands beside its text')
  const outgrown = applyPlaced(after, plan({ ...after, worksheets: [pdf] }, sourceNote(), geometry({ column, contentBottom: 3600, flowBottom: 3626 }), { textBlocks: [{ text: 'x', top: 80, height: 20 }] }), 5, after.payload.ink.sourceHeight)
  near(pxOf(outgrown.payload.ink, 0)[1][1] * least, pxOf(after.payload.ink, 0)[1][1], 'what is there stays where it is shown')
  const undone = removePlaced(after, placed)
  near(undone.payload.ink.sourceHeight, 1273, 'undo: the sheet is as high as before')
  near(pxOf(undone.payload.ink, 0)[1][1], 420, 'undo: the own ink in its place')
  assert.equal(codeOf(() => applyPlaced(target, planNoteInsert({ target: { worksheets: [], ...target }, part, geometry: geo, worksheetIds: new Map([['pdf-1', 'new-pdf']]), flowHeight: 1273 * 41, textBottom: 190 }))), 'sheet-too-long')
})

await check('a wider source, and ink left of the text, widen the sheet without moving the old content', () => {
  const wide = { body: '', payload: payload({ ink: ink([{ px: [[40, 100], [1700, 160]] }], { sourceWidth: 1800, sourceOriginX: 120 }) }) }
  const target = targetNote()
  const placed = plan(target, wide, geometry({ contentBottom: 600 }))
  const after = applyPlaced(clone(target), placed)
  const sheet = sheetOf(after.payload.ink)
  assert.ok(sheet.originX >= 80)
  near(pxOf(after.payload.ink, 0)[0][0], 100, 'own x from the text origin')
  near(pxOf(after.payload.ink, 1)[0][0], -80, 'inserted x from the text origin')
  near(after.payload.textFields[0].x * sheet.width - sheet.originX, 80, 'own box')
  const undone = removePlaced(after, placed)
  assert.equal(undone.payload.ink.sourceWidth, 900)
  near(pxOf(undone.payload.ink, 0)[0][0], 100, 'back')
})

await check('an empty note takes the part at its own place', () => {
  const target = { body: '', payload: payload() }
  const placed = plan(target, sourceNote())
  assert.equal(placed.dy, 0)
  const after = applyPlaced(target, placed)
  assert.ok(after.body.startsWith('# Quelle'))
  near(pxOf(after.payload.ink, 0)[0][1], 100, 'y')
  const undone = removePlaced(after, placed)
  assert.equal(undone.payload.ink, null)
  assert.equal(undone.body, '')
})

await check('a correction after measuring moves the part only', () => {
  const target = targetNote()
  const placed = plan(target, sourceNote())
  const moved = movePlacedPart(placed, 13)
  const after = applyPlaced(target, moved)
  near(pxOf(after.payload.ink, 1)[0][1], 100 + placed.dy + 13, 'moved')
  near(pxOf(after.payload.ink, 0)[0][1], 200, 'own')
})

await check('blocks below the text: the other note comes as text boxes, two such notes are refused', () => {
  const block = { id: 'blk', kind: 'pdf', title: 'PDF', textBoxes: [], highlights: [] }
  const target = { body: 'Text\n\n<!-- fanotes-worksheet:blk -->\n', payload: payload(), worksheets: [block] }
  const source = { body: 'Zeile eins\n\nZeile zwei\n', payload: payload() }
  const placed = plan(target, source, geometry({ contentBottom: 2000, flowBottom: 2000 }), { textBlocks: [{ text: 'Zeile eins', top: 78, height: 28 }, { text: 'Zeile zwei', top: 134, height: 28 }] })
  const after = applyPlaced(target, placed)
  assert.equal(after.body, target.body, 'no line pushes the block')
  assert.deepEqual(after.payload.textFields.map((item) => item.text), ['Zeile eins', 'Zeile zwei'])
  const both = { body: 'Kopf\n\n<!-- fanotes-worksheet:b2 -->\n', payload: payload(), worksheets: [{ ...block, id: 'b2' }] }
  assert.equal(codeOf(() => plan(target, both, geometry({ contentBottom: 2000, flowBottom: 2000 }))), 'blocks-in-both')
  const onlyBlock = { body: '<!-- fanotes-worksheet:b2 -->\n', payload: payload(), worksheets: [{ ...block, id: 'b2' }] }
  const next = plan(target, onlyBlock, geometry({ contentBottom: 2000, flowBottom: 2024 }))
  assert.ok(applyPlaced(target, next).body.startsWith(target.body.trimEnd().split('\n')[0]))
  assert.equal(worksheetIdsIn(applyPlaced(target, next).body).length, 2)
})

await check('limits are checked before anything changes', () => {
  const target = targetNote()
  target.payload.textFields = Array.from({ length: 195 }, (_, index) => box(`b${index}`, 10, 10, 'x'))
  const before = clone(target)
  const source = sourceNote()
  source.payload.textFields = Array.from({ length: 6 }, (_, index) => box(`q${index}`, 10, 10, 'x'))
  assert.equal(codeOf(() => plan(target, source)), 'too-many-boxes')
  assert.deepEqual(target, before)
  source.payload.textFields.length = 5
  assert.equal(applyPlaced(target, plan(target, source)).payload.textFields.length, LIMITS.boxes)
  const layered = sourceNote()
  layered.payload.ink.constructionLayers = Array.from({ length: 32 }, (_, index) => ({ id: `e${index}`, name: `E${index}`, visible: true, locked: false, order: index }))
  assert.equal(codeOf(() => plan(targetNote(), layered)), 'too-many-layers')
  const tall = { body: '', payload: payload({ ink: ink([{ px: [[10, 10], [20, 50_000]] }], { sourceHeight: 50_100 }) }) }
  assert.equal(codeOf(() => applyPlaced(targetNote(), plan(targetNote(), tall, geometry({ contentBottom: 1200 })))), 'sheet-too-long')
  assert.equal(codeOf(() => plan(targetNote(), { body: '\n', payload: payload() })), 'empty')
  assert.equal(codeOf(() => plan(targetNote(), { body: '<!-- fanotes-worksheet:weg -->', payload: payload() })), 'missing-picture')
  const many = partFromNote({ body: 'x', payload: payload({ annotations: Array.from({ length: 600 }, (_, index) => ({ id: `a${index}`, kind: 'legend', x: 0.1, y: 0.1 })) }) })
  assert.equal(codeOf(() => checkCounts(payload({ annotations: [{ id: 'z', kind: 'legend', x: 0, y: 0 }] }), many)), 'too-many-annotations')
})

await check('links keep pointing to the same thing; code and unknown links stay as written', () => {
  const text = '![Bild](bild.png) [Datei](<a b.pdf>) [[Plan#Teil|P]] `[[Plan]]`\n```\n[[Plan]]\n```\n[x](https://a.ch)'
  assert.deepEqual(linkTargetsIn(text).sort(), ['[[Plan#Teil', 'a b.pdf', 'bild.png', 'https://a.ch'].sort())
  const next = retargetLinks(text, new Map([['bild.png', '/Fach/bild eins.png'], ['a b.pdf', '/Fach/a b.pdf'], ['[[Plan#Teil', 'Fach/Plan#Teil']]))
  assert.equal(next, '![Bild](</Fach/bild eins.png>) [Datei](</Fach/a b.pdf>) [[Fach/Plan#Teil|P]] `[[Plan]]`\n```\n[[Plan]]\n```\n[x](https://a.ch)')
})

await check('a bigger sheet moves nothing', () => {
  const state = targetNote().payload
  state.ink.sourceOriginX = 0
  const grown = resizeSheet(state, { width: 1300, height: 2600, padX: 100 }, 900, 0)
  near(pxOf(grown.ink, 0)[0][0], 100, 'x')
  near(pxOf(grown.ink, 0)[0][1], 200, 'y')
  near(grown.textFields[0].x * 1300 - 100, 80, 'box x')
  near(grown.textFields[0].y * grown.textFields[0].aspect * 1300, 500, 'box y')
  assert.equal(partIsEmpty(partFromNote({ body: ' \n', payload: payload() })), true)
})

// ---- PDF notes ----
const R = 1.4
const frameFor = (pages, width = 900, column = 820) => pageFrame({ sourceWidth: width, pdfLayout: { column, top: 18, gap: 16, border: 1 } }, pages)
/** Ink of a PDF note: every stroke given as page and place in page widths. */
const pageInk = (ratios, strokes, { width = 900, column = 820, layout = true } = {}) => {
  const frame = frameFor(ratios, width, column)
  const height = Math.ceil(frame.bottom + 36)
  return { schemaVersion: 1, sourceWidth: width, sourceHeight: height, ...(layout ? { pdfLayout: { column, top: 18, gap: 16, border: 1 } } : {}), searchTranscript: '', strokes: strokes.map(({ page, at, ...extra }, index) => ({
    baseWidth: 4, color: `#0000${index}0`, ...extra,
    points: at.map(([u, v], t) => ({ x: (frame.left + 1 + u * frame.inner) / width, y: (frame.tops[page - 1] + 1 + v * frame.inner) / height, pressure: 0.5, t })),
  })) }
}
const spots = (document, ratios) => partFromPdf({ body: '', payload: { ink: document }, ratios }).strokes.map((entry) => [entry.page, ...entry.points.flatMap((point) => [Math.round(point.x * 1e4) / 1e4, Math.round(point.y * 1e4) / 1e4])])
const pageBox = (id, page, text = 'x') => ({ id, page, x: 0.1, y: 0.2, width: 0.3, fontSize: 16, text, color: '#111111', bold: false, updatedAt: 3 })
const marksBlock = (marks) => `<!-- fanotes-pdf-marks-v1\n${JSON.stringify({ marks }, null, 2)}\n-->\n`
const pdfTarget = () => ({
  body: marksBlock([{ id: 'm1', page: 1, quote: 'eins', kind: 'highlight', color: 'green' }, { id: 'm3', page: 3, quote: 'drei', kind: 'underline' }]),
  payload: payload({ ink: pageInk([R, R, R], [{ page: 1, at: [[0.1, 0.1], [0.2, 0.2]] }, { page: 3, at: [[0.5, 1.2], [0.6, 1.3]] }]), textFields: [pageBox('b1', 1), pageBox('b3', 3)], noteLinks: [{ id: 'l3', page: 3, x: 0.5, y: 0.5, target: 'A.md' }] }),
  side: { pdf: 'Z.pdf', ink: [{ page: 2, width: 595, height: 842, ink: { sourceWidth: 900, sourceHeight: 1273, strokes: [{ points: [{ x: 0.1, y: 0.1 }] }] } }] },
  ratios: [R, R, R],
})
const pdfSource = (options) => ({
  body: marksBlock([{ id: 'm1', page: 2, quote: 'zwei', kind: 'highlight', pre: 'vor', post: 'nach' }]),
  payload: payload({ ink: pageInk([0.7, R], [{ page: 1, at: [[0.3, 0.1], [0.4, 0.5]] }, { page: 2, at: [[0.8, 0.9], [0.9, 1.0]] }], options), textFields: [pageBox('b1', 2, 'Quelle')], annotations: [{ id: 'a', kind: 'stamp', page: 1, x: 0.2, y: 0.2 }] }),
  side: { ink: [{ page: 1, width: 842, height: 595, ink: { sourceWidth: 900, sourceHeight: 700, strokes: [{ points: [{ x: 0.2, y: 0.2 }] }] } }] },
  ratios: [0.7, R],
})
const planPages = (target, source, after) => planPagesInsert({ target, part: partFromPdf(source), after, frame: 2 })

await check('pages after the current page: everything stays on its own page, on both sides of the seam', () => {
  const target = pdfTarget()
  const source = pdfSource({ width: 1400, column: 700 })
  const before = clone([target, source])
  const placed = planPages(target, source, 2)
  const after = applyPages(target, placed)
  assert.deepEqual([target, source], before, 'neither input is changed')
  const all = [R, R, 0.7, R, R]
  const got = spots(after.payload.ink, all)
  assert.deepEqual(got[0], [1, 0.1, 0.1, 0.2, 0.2])
  assert.deepEqual(got[1], [5, 0.5, 1.2, 0.6, 1.3], 'page 3 is page 5 now')
  assert.deepEqual(got[2], [3, 0.3, 0.1, 0.4, 0.5])
  assert.deepEqual(got[3], [4, 0.8, 0.9, 0.9, 1])
  near(after.payload.ink.strokes[2].baseWidth, 4 * 818 / 698, 'the pen is as wide on the page as before', 1e-6)
  assert.deepEqual(after.payload.textFields.map((item) => [item.page, item.text]), [[1, 'x'], [5, 'x'], [4, 'Quelle']])
  assert.deepEqual(marksIn(after.body).marks.map((mark) => [mark.page, mark.quote, mark.color ?? mark.pre]), [[1, 'eins', 'green'], [5, 'drei', undefined], [4, 'zwei', 'vor']], 'unknown mark keys stay')
  assert.deepEqual(after.side.ink.map((entry) => entry.page), [2, 3])
  assert.equal(after.payload.noteLinks[0].page, 5)
  assert.equal(after.payload.pdfFrame, 2)
  assert.equal(new Set(after.payload.textFields.map((item) => item.id)).size, 3)
  const undone = removePages(after, placed)
  assert.deepEqual(spots(undone.payload.ink, target.ratios), spots(target.payload.ink, target.ratios))
  assert.deepEqual(marksIn(undone.body).marks, marksIn(target.body).marks)
  assert.deepEqual(undone.payload.textFields, target.payload.textFields)
  assert.deepEqual(undone.side.ink, target.side.ink)
  assert.equal(undone.payload.pdfFrame, undefined)
  const again = applyPages(undone, placed)
  assert.deepEqual(spots(again.payload.ink, all), got)
})

await check('pages at the end, into a PDF note without ink, and a source saved without a layout', () => {
  const target = { body: '', payload: payload(), side: null, ratios: [R] }
  const source = pdfSource({ layout: false })
  const placed = planPages(target, source, 1)
  const after = applyPages(target, placed)
  assert.deepEqual(spots(after.payload.ink, [R, 0.7, R]), [[2, 0.3, 0.1, 0.4, 0.5], [3, 0.8, 0.9, 0.9, 1]])
  const undone = removePages(after, placed)
  assert.equal(undone.payload.ink, null)
  assert.equal(undone.body.trim(), '')
})

await check('margin notes beside a page widen the sheet instead of being squeezed', () => {
  const source = { body: '', payload: payload({ ink: pageInk([R], [{ page: 1, at: [[-0.4, 0.1], [1.5, 0.2]] }], { width: 2000 }) }), ratios: [R] }
  const target = pdfTarget()
  const placed = planPages(target, source, 3)
  const after = applyPages(target, placed)
  const got = spots(after.payload.ink, [R, R, R, R])
  assert.deepEqual(got[2], [4, -0.4, 0.1, 1.5, 0.2])
  assert.deepEqual(got[0], [1, 0.1, 0.1, 0.2, 0.2])
  assert.equal(removePages(after, placed).payload.ink.sourceWidth, 900)
})

await check('undo refuses to delete pages that carry something written since', () => {
  const target = pdfTarget()
  const placed = planPages(target, pdfSource(), 2)
  const after = applyPages(target, placed)
  assert.equal(codeOf(() => removePages({ ...after, payload: { ...after.payload, textFields: [...after.payload.textFields, pageBox('neu', 3)] } }, placed)), 'changed')
  const inked = clone(after)
  const extra = pageInk([R, R, 0.7, R, R], [{ page: 3, at: [[0.5, 0.3], [0.5, 0.4]], color: '#abcdef' }])
  inked.payload.ink.strokes.push({ ...extra.strokes[0], points: extra.strokes[0].points.map((point) => ({ ...point, y: point.y * extra.sourceHeight / inked.payload.ink.sourceHeight })) })
  assert.equal(codeOf(() => removePages(inked, placed)), 'changed')
  const elsewhere = { ...after, payload: { ...after.payload, textFields: [...after.payload.textFields, pageBox('neu', 5)] } }
  assert.deepEqual(removePages(elsewhere, placed).payload.textFields.map((item) => [item.id, item.page]), [['b1', 1], ['b3', 3], ['neu', 3]])
})

await check('more than 300 text marks together are refused before anything changes', () => {
  const target = pdfTarget()
  target.body = marksBlock(Array.from({ length: 300 }, (_, index) => ({ id: `m${index}`, page: 1, quote: 'q', kind: 'highlight' })))
  assert.equal(codeOf(() => planPages(target, pdfSource(), 1)), 'too-many-marks')
})

await check('pictures of PDF pages follow their page', () => {
  const picturePage = (id, page) => ({ id, kind: 'image', aspect: 0.5, placement: { x: 0.1, y: 0.2, width: 0.4, page } })
  const target = { ...pdfTarget(), worksheets: [picturePage('alt', 3)] }
  const source = { ...pdfSource(), worksheets: [picturePage('neu', 2)] }
  source.body += '<!-- fanotes-worksheet:neu -->\n'
  const placed = planPagesInsert({ target, part: partFromPdf(source), after: 1, worksheetIds: new Map([['neu', 'frisch']]), frame: 2 })
  const after = applyPages(target, placed)
  assert.deepEqual(placedPageWorksheets(placed).map((item) => [item.id, item.placement.page]), [['frisch', 3]])
  assert.equal(after.moveWorksheet(target.worksheets[0]).placement.page, 5)
  assert.deepEqual(worksheetIdsIn(after.body), ['frisch'])
  assert.deepEqual(worksheetIdsIn(removePages(after, placed).body), [])
})

await check('a PDF note in a typed note: its pages are one block, everything written on them at the same spot', () => {
  const source = pdfSource()
  source.side = null
  const part = notePartFromPages(partFromPdf(source), { documentId: 'q', document: { kind: 'pdf', title: 'Q', textBoxes: [] }, pane: 1200, markRects: [{ page: 2, x: 0.1, y: 0.1, width: 0.2, height: 0.02 }] })
  const target = targetNote()
  const placed = planNoteInsert({ target: { ...target, worksheets: [] }, part, geometry: geometry({ pane: 1200, contentBottom: 600, textBottom: 160 }), worksheetIds: new Map([['q', 'block']]) })
  const after = applyPlaced(target, placed)
  assert.deepEqual(worksheetIdsIn(after.body), ['block'])
  const block = placed.worksheets.find((item) => item.flow)
  assert.equal(block.document.highlights.length, 1)
  const top = placed.anchor.y
  assert.ok(top >= 600)
  const [first] = pxOf(after.payload.ink, 1)
  near(first[0], 1 + 0.3 * 898, 'x on the page')
  near(first[1], top + 1 + 0.1 * 898, 'y on page 1')
  const [second] = pxOf(after.payload.ink, 2)
  near(second[1], top + 898 * 0.7 + 2 + 24 + 1 + 0.9 * 898, 'y on page 2')
  assert.equal(removePlaced(after, placed).body, target.body)
})

await check('a typed note on pages of a PDF note: breaks cut nothing, text becomes boxes', () => {
  const source = partFromNote({ body: 'Absatz 1\n\nAbsatz 2\n', payload: payload({ ink: ink([{ px: [[100, 300], [200, 340]] }, { px: [[100, 1240], [200, 1330]] }, { px: [[10, 2000], [20, 4200]] }], { sourceHeight: 4400 }) }) })
  const part = pagesFromNote(source, [{ text: 'Absatz 1', top: 78, height: 28 }, { text: 'Absatz 2', top: 1250, height: 60 }], 16)
  assert.deepEqual(part.strokes.map((entry) => entry.page), [1, 2, 3])
  assert.deepEqual(part.boxes.map((entry) => [entry.page, entry.text]), [[1, 'Absatz 1'], [2, 'Absatz 2']])
  part.strokes.forEach((entry) => entry.points.forEach((point) => assert.ok(point.y >= 0 && point.y <= part.ratios[entry.page - 1] + 1e-6, 'nothing hangs over a page')))
  assert.ok(part.ratios[2] > 2, 'a drawing higher than a sheet gets a longer page')
  near(part.boxes[0].fontSize, 14.6, 'same size on the page', 0.06)
  const target = pdfTarget()
  const placed = planPagesInsert({ target, part, after: 3, frame: 2 })
  const after = applyPages(target, placed)
  assert.deepEqual(after.payload.textFields.slice(2).map((item) => item.page), [4, 5])
  assert.equal(removePages(after, placed).payload.ink.strokes.length, 2)
})

await check('a folded section opens on PDF pages and pushes what is below it', () => {
  const doc = ink([{ px: [[100, 300], [120, 320]] }])
  doc.sections = [{ id: 's', top: 100 / 1273, bodyTop: 150 / 1273, collapsed: true, hidden: { widthPx: 900, heightPx: 200, strokes: [stroke([[50, 20], [60, 40]], { sourceWidth: 900, sourceHeight: 200 })] } }]
  const part = pagesFromNote(partFromNote({ body: '', payload: payload({ ink: doc }) }), [])
  near(part.strokes[0].points[0].y * 900, 500, 'pushed down')
  near(part.strokes[1].points[0].y * 900, 170, 'shown again')
})

await check('undo gives the own boxes, links and marks of a note without ink back to the last digit', () => {
  const source = partFromNote({ body: 'Unten\n', payload: payload({ ink: ink([{ px: [[100, 1500], [200, 1900]] }], { sourceHeight: 2000 }), textFields: [{ id: 'q', page: 1, x: 0.2, y: 0.5, width: 0.3, text: 'Kasten', fontSize: 16, aspect: 2000 / 900, updatedAt: 1 }] }) })
  const target = { body: 'Oben\n', payload: payload({
    ink: null,
    textFields: [{ id: 'eigen', page: 1, x: 0.51234567, y: 0.31234567, width: 0.3, text: 'Eigener', fontSize: 16, aspect: 1.41444, updatedAt: 1 }],
    noteLinks: [{ id: 'verweis', page: 1, x: 0.4, y: 0.41234567, aspect: 1.41444, target: 'A.md' }],
    annotations: [{ id: 'marke', kind: 'legend', x: 0.2, y: 0.21234567 }],
  }) }
  const placed = planNoteInsert({ target: { ...structuredClone(target), worksheets: [] }, part: source, geometry: geometry(), worksheetIds: new Map() })
  let state = applyPlaced(structuredClone(target), placed)
  for (let round = 0; round < 3; round += 1) {
    const back = removePlaced(state, placed)
    assert.equal(back.payload.ink, null)
    for (const key of ['textFields', 'noteLinks', 'annotations']) assert.deepEqual(back.payload[key], target.payload[key], `${key}, round ${round + 1}`)
    state = applyPlaced(back, placed)
  }
})

await check('undo is refused once somebody wrote in an inserted text box; a moved one goes with the rest', () => {
  const source = partFromNote({ body: 'Unten\n', payload: payload({ ink: null, textFields: [{ id: 'q', page: 1, x: 0.2, y: 0.2, width: 0.3, text: 'Kasten', fontSize: 16, aspect: 1.414, updatedAt: 1 }] }) })
  const target = targetNote()
  const placed = planNoteInsert({ target: { ...target, worksheets: [] }, part: source, geometry: geometry(), worksheetIds: new Map() })
  const edited = applyPlaced(target, placed)
  const change = (with_) => ({ ...edited, payload: { ...edited.payload, textFields: edited.payload.textFields.map((item) => (item.id === placed.boxes[0].id ? { ...item, ...with_, updatedAt: 99 } : item)) } })
  assert.throws(() => removePlaced(change({ text: 'Kasten, ergänzt' }), placed), (error) => error.code === 'changed')
  assert.equal(removePlaced(change({ x: 0.6, y: 0.7 }), placed).payload.textFields.some((item) => item.id === placed.boxes[0].id), false)

  const pages = partFromPdf(pdfSource())
  const pdf = pdfTarget()
  const inserted = planPagesInsert({ target: pdf, part: pages, after: 3, frame: 2 })
  const after = applyPages(pdf, inserted)
  const own = inserted.boxes[0].id
  assert.throws(() => removePages({ ...after, payload: { ...after.payload, textFields: after.payload.textFields.map((item) => (item.id === own ? { ...item, text: 'neu' } : item)) } }, inserted), (error) => error.code === 'changed')
})

/** A handwritten note with the source and its placed picture in it, on a window whose column is 820 px wide. */
const withPicture = (target, extra = {}) => {
  const placed = plan(target, sourceNote(), geometry({ pane: 1154, column: 820, textBottom: 160, contentBottom: 540, ...extra }))
  return { placed, state: { ...applyPlaced(target, placed), worksheets: [...(target.worksheets ?? []), ...placedWorksheets(placed, applyPlaced(target, placed).payload)] } }
}

await check('a sheet that came out higher than its page: what is stored keeps its place, what was drawn on it moves to where it was seen', () => {
  const { placed, state } = withPicture(targetNote())
  const [before, page] = [pxOf(state.payload.ink, 0), state.payload.ink.sourceHeight]
  const fit = fitOf(state.payload, placed)
  const sheet = state.payload.ink
  const drawn = { ...stroke([[500, 1000], [560, 1000]], sheet), color: '#000000' }
  drawn.points.forEach((point, index) => { point.t = 1000 + index })
  const friend = { ...stroke([[600, 1000], [660, 1000]], sheet), color: '#ff0000' }
  friend.points.forEach((point, index) => { point.t = 2000 + index })
  sheet.strokes.push(drawn, friend)
  const [least, high] = [820 / 900, page * 820 / 900 + 60]
  const now = fitPlaced(state, fit, { shown: high, height: high, column: 820, drawn: [strokeRhythm(drawn)] })
  near(now.payload.ink.sourceHeight, high / least, 'the page is as high as the sheet', 2)
  before.forEach(([x, y], index) => { near(pxOf(now.payload.ink, 0)[index][0], x, 'own x'); near(pxOf(now.payload.ink, 0)[index][1], y, 'own y') })
  const at = sheet.strokes.length
  near(pxOf(now.payload.ink, at - 2)[0][1], 1000 / page * high / least, 'drawn here: where it was seen', 0.5)
  near(pxOf(now.payload.ink, at - 1)[0][1], 1000, 'from another device: where it is stored')
  // The window got narrower meanwhile: the page is shown in a smaller part, the places in it are the same.
  const narrow = fitPlaced({ ...state, payload: { ...state.payload, ink: { ...sheet, strokes: sheet.strokes.slice(0, at - 2) } } }, fit, { shown: high, height: high, column: 600, drawn: [] })
  near(narrow.payload.ink.sourceHeight, high / (600 / 900), 'page for the narrow window', 2)
  near(pxOf(narrow.payload.ink, 0)[1][1], before[1][1], 'own y in the narrow window')
})

await check('own ink that got another colour goes back exactly', () => {
  const { placed, state } = withPicture(targetNote())
  const own = pxOf(targetNote().payload.ink, 0)
  const { ink: page } = state.payload
  // Shown stretched, as before the page was measured.
  const sheet = { shown: page.sourceHeight * 820 / 900 + 40, height: page.sourceHeight * 820 / 900 + 40 }
  page.strokes[0] = { ...page.strokes[0], color: '#ff0000' }
  const back = removePlaced(state, placed, 1, sheet)
  own.forEach(([, y], index) => near(pxOf(back.payload.ink, 0)[index][1], y, 'recoloured'))
})

await check('two insertions: whichever goes first, ink and page are as before', () => {
  for (const order of [['second', 'first'], ['first', 'second']]) {
    const target = targetNote()
    const own = pxOf(target.payload.ink, 0)
    const first = withPicture(target)
    const second = withPicture(first.state, { sheetHeight: first.state.payload.ink.sourceHeight * 820 / 900, textBottom: 900, contentBottom: 1100 })
    const steps = { first: first.placed, second: second.placed }
    let state = second.state
    for (const name of order) {
      state = { ...state, ...removePlaced(state, steps[name]) }
      if (name === 'first' && order[0] === 'first') steps.second = withoutOther(steps.second, steps.first)
    }
    near(state.payload.ink.sourceHeight, 1273, `page after ${order}`)
    assert.equal(state.payload.ink.strokes.length, 1)
    own.forEach(([, y], index) => near(pxOf(state.payload.ink, 0)[index][1], y, `own y after ${order}`))
  }
})

await check('a redo goes back to the note as it was before the redo, not before the first insertion', () => {
  const target = targetNote()
  const { placed, state } = withPicture(target)
  const back = removePlaced(state, placed)
  back.payload.ink.sourceHeight = 2546
  back.payload.ink.strokes.forEach((entry) => entry.points.forEach((point) => { point.y /= 2 }))
  const again = beforeAgain({ ...back, worksheets: [] }, placed, { height: 2546 })
  const redone = { ...applyPlaced(back, again), worksheets: state.worksheets }
  near(removePlaced(redone, again).payload.ink.sourceHeight, 2546, 'the page that grew in between')
})

await check('CI runs every part of the ink check, in every format', () => {
  const runs = JSON.parse(fs.readFileSync(new URL('./desktop-flows.json', import.meta.url), 'utf8')).filter(({ run }) => run.includes('check:note-insert-ink-desktop'))
  for (const format of ['md', 'famd', 'fanote', 'pdf']) {
    const found = runs.map(({ run }) => run).filter((run) => run.startsWith(`NOTE_INSERT_INK=${format} `)).map((run) => /NOTE_INSERT_INK_PART=(\d+\/\d+) /u.exec(run)?.[1] ?? '1/1').sort()
    const parts = Number(found[0]?.split('/')[1])
    assert.deepEqual(found, Array.from({ length: parts }, (_unused, index) => `${index + 1}/${parts}`), format)
  }
})

console.log(`note insert ok: ${count} checks`)
