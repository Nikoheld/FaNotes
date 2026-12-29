// Writes what the desktop's handwriting-section operations do, for the Android core parity test
// (android/core/src/test/kotlin/ch/fasrv/fanotes/ink/InkSectionsParityTest.kt).
// Run from fanotes/: node scripts/generate-android-section-fixtures.mjs        (writes the fixture)
//                    node scripts/generate-android-section-fixtures.mjs --check (fails when it is out of date)
// Output: ../android/core/src/test/resources/sections/vectors.json (synthetic data only).
//
// The operations are the real functions of src/lib/inkSections.ts. Around them, `Board` repeats the steps the
// section handlers of DrawingBoard.tsx take (insertSectionAt, insertSubsectionAt, toggleSection, removeSection,
// applySectionShift, beginBodyResizeDrag, commitMerge, ensureSectionRoom, moveSectionTo, beginSectionReorderDrag,
// setSectionTitle, setSubsectionWidth/Left) with the page grow and shrink of setPageExtent and the picture and text
// box stand-ins of begin/finishSectionPictures. Keep it in step with those handlers. Text boxes are given like
// pictures (top and bottom edge in paper widths, the unit `y * aspect` of a note text field), so their moves are
// paper widths too.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const here = dirname(fileURLToPath(import.meta.url))
const out = resolve(here, '../../android/core/src/test/resources/sections/vectors.json')

const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
let S
let G
let T
let B
let N
try {
  S = await server.ssrLoadModule('/src/lib/inkSections.ts')
  G = await server.ssrLoadModule('/src/lib/inkGrowRemap.ts')
  T = await server.ssrLoadModule('/src/lib/noteTextField.ts')
  B = await server.ssrLoadModule('/src/lib/inkBoardMath.ts')
  N = await server.ssrLoadModule('/src/lib/noteCanvas.ts')
} finally {
  await server.close()
}

// DrawingBoard.tsx: WRITE_SLACK_HEIGHT, MAX_SOURCE_HEIGHT (WRITE_CAP_HEIGHT), STAY_PUT_PAD_EPSILON.
const WRITE_SLACK_HEIGHT = 144
const MAX_SOURCE_HEIGHT = 1273 * 40
const STAY_PUT_PAD_EPSILON = 1e-6

const pictureIdOf = (stroke) => stroke.sheetPictureId
const pictureStandIn = (id, top, bottom) => ({
  sheetPictureId: id,
  color: '#000000',
  baseWidth: 0,
  pressureEnabled: false,
  points: [S.sectionPoint(0.5, top), S.sectionPoint(0.5, Math.max(top, bottom))],
})
const textFieldIdOf = (stroke) => stroke.sheetTextFieldId
const textFieldStandIn = (id, top, bottom) => ({
  sheetTextFieldId: id,
  color: '#000000',
  baseWidth: 0,
  pressureEnabled: false,
  points: [S.sectionPoint(0.5, top), S.sectionPoint(0.5, Math.max(top, bottom))],
})
const isPlacedStandIn = (stroke) => Boolean(pictureIdOf(stroke) || textFieldIdOf(stroke))
const cloneSectionStroke = (stroke, points) => ({ ...stroke, points })
const copyStrokes = (raw) => (Array.isArray(raw) ? raw.map((stroke) => ({ ...stroke, points: stroke.points.map((point) => ({ ...point })) })) : [])

class Board {
  constructor(state) {
    this.width = state.width
    this.height = state.height
    this.strokes = copyStrokes(state.strokes)
    this.sections = S.deserializeSections(structuredClone(state.sections ?? []), copyStrokes)
    this.pictures = state.pictures ?? []
    this.textFields = state.textFields ?? []
    this.standIns = []
  }

  sheetPx() { return { width: this.width, height: this.height } }

  forEachTrackedStroke = (visit) => {
    const seen = new Set()
    for (const list of [this.strokes, this.standIns]) {
      for (const stroke of list) {
        if (seen.has(stroke)) continue
        seen.add(stroke)
        visit(stroke)
      }
    }
  }

  setPageExtent(targetHeight) {
    const prevH = this.height
    const nextH = Math.min(MAX_SOURCE_HEIGHT, Math.max(WRITE_SLACK_HEIGHT, Math.round(targetHeight)))
    if (nextH === prevH) return false
    this.height = nextH
    if (Math.abs(nextH - prevH) < STAY_PUT_PAD_EPSILON) return true
    const seen = new Set()
    const visit = (point) => {
      if (seen.has(point)) return
      seen.add(point)
      if (Number.isFinite(point.y)) point.y = (point.y * prevH + 0) / nextH
    }
    this.forEachTrackedStroke((stroke) => stroke.points.forEach(visit))
    for (const section of this.sections) [section.top, section.bodyTop].forEach(visit)
    return true
  }

  growSheetBy(px) {
    if (px > 0) this.setPageExtent(this.height + px)
    return this.sheetPx()
  }

  beginSectionPictures() {
    this.standIns = this.readStandIns()
  }

  readStandIns() {
    const folded = new Set(S.hiddenSectionPictureIds(this.sections))
    const foldedFields = new Set(S.hiddenSectionTextFieldIds(this.sections))
    const unit = this.width / Math.max(1, this.height)
    return [
      ...this.pictures.filter((picture) => !folded.has(picture.id)).map((picture) => pictureStandIn(picture.id, picture.top * unit, picture.bottom * unit)),
      ...this.textFields.filter((field) => !foldedFields.has(field.id)).map((field) => textFieldStandIn(field.id, field.top * unit, field.bottom * unit)),
    ]
  }

  withSectionPictures(strokes) { return this.standIns.length ? [...strokes, ...this.standIns] : strokes }

  revealSectionPictures(section) {
    const hidden = section.hidden
    if (!hidden?.pictures?.length && !hidden?.textFields?.length) return
    hidden.strokes = [
      ...hidden.strokes,
      ...(hidden.pictures ?? []).map((picture) => pictureStandIn(picture.id, picture.y, picture.y)),
      ...(hidden.textFields ?? []).map((field) => textFieldStandIn(field.id, field.y, field.y)),
    ]
    delete hidden.pictures
    delete hidden.textFields
  }

  finishSectionPictures(live) {
    const before = this.standIns
    this.standIns = []
    const place = (stroke) => Math.min(1, Math.max(0, S.strokeTop(stroke)))
    const settle = (list) => {
      for (const section of list) {
        const hidden = section.hidden
        if (!hidden) continue
        const inside = hidden.strokes.filter(isPlacedStandIn)
        if (inside.length) {
          hidden.strokes = hidden.strokes.filter((stroke) => !isPlacedStandIn(stroke))
          const pictures = new Map((hidden.pictures ?? []).map((picture) => [picture.id, picture]))
          const fields = new Map((hidden.textFields ?? []).map((field) => [field.id, field]))
          for (const stroke of inside) {
            if (pictureIdOf(stroke)) pictures.set(pictureIdOf(stroke), { id: pictureIdOf(stroke), y: place(stroke) })
            else fields.set(textFieldIdOf(stroke), { id: textFieldIdOf(stroke), y: place(stroke) })
          }
          if (pictures.size) hidden.pictures = [...pictures.values()]
          if (fields.size) hidden.textFields = [...fields.values()]
        }
        settle(hidden.sections)
      }
    }
    settle(this.sections)
    const kept = live.some(isPlacedStandIn) ? live.filter((stroke) => !isPlacedStandIn(stroke)) : live
    const hidden = S.hiddenSectionPictureIds(this.sections)
    const hiddenFields = S.hiddenSectionTextFieldIds(this.sections)
    const folded = new Set(hidden)
    const foldedFields = new Set(hiddenFields)
    for (const stroke of [...before, ...live.filter(isPlacedStandIn)]) {
      const id = pictureIdOf(stroke)
      const fieldId = textFieldIdOf(stroke)
      if (id && !folded.has(id)) this.moves[id] = S.strokeTop(stroke) * this.height / this.width
      if (fieldId && !foldedFields.has(fieldId)) this.textMoves[fieldId] = S.strokeTop(stroke) * this.height / this.width
    }
    this.hidden = hidden
    this.hiddenTextFields = hiddenFields
    return kept
  }

  commitSections(next) { this.sections = S.sortSections(next) }

  /**
   * DrawingBoard `fitPageToInk`, which every section handler but title and edges ends with (`afterSectionChange`):
   * the page reaches below the lowest stroke and never shrinks. Only the height is taken over: a section edit moves no
   * ink sideways, and Android's section operations keep the width.
   */
  fitPageToInk() {
    const box = B.inkAbsoluteBounds(this.strokes, this.width, this.height)
    const extent = N.writeExtentFromContent({ minX: 0, minY: 0, maxX: box.maxX, maxY: box.maxY })
    if (extent.height > this.height) this.setPageExtent(extent.height)
  }

  // ── DrawingBoard handlers ──

  insert(y, id, nested) {
    const plan = S.planInsertSection(this.sections, y, this.sheetPx(), id, nested ? { nested: true } : undefined)
    if (!plan) return false
    this.beginSectionPictures()
    this.sections = [...this.sections, plan.section]
    const sheet = this.growSheetBy(plan.growPx)
    S.insertSection(plan, this.sections, sheet, this.forEachTrackedStroke)
    this.strokes = this.finishSectionPictures(this.strokes)
    this.commitSections(this.sections)
    this.fitPageToInk()
    return true
  }

  toggle(id) {
    const section = this.sections.find((entry) => entry.id === id)
    if (!section) return false
    this.beginSectionPictures()
    if (section.collapsed) {
      const hiddenPx = section.hidden?.heightPx ?? 0
      this.revealSectionPictures(section)
      const sheet = this.growSheetBy(hiddenPx)
      this.strokes = S.expandSection(this.strokes, this.sections, section, sheet, this.forEachTrackedStroke, cloneSectionStroke)
    } else {
      const sheet = this.sheetPx()
      const plan = S.planCollapse(this.withSectionPictures(this.strokes), this.sections, section, sheet)
      if (!plan) {
        this.finishSectionPictures(this.strokes)
        return false
      }
      this.strokes = S.collapseSection(plan, this.withSectionPictures(this.strokes), this.sections, sheet, this.forEachTrackedStroke, cloneSectionStroke)
      if (plan.hiddenPx > 0) this.setPageExtent(Math.max(WRITE_SLACK_HEIGHT, this.height - plan.hiddenPx))
    }
    this.strokes = this.finishSectionPictures(this.strokes)
    this.commitSections([...this.sections])
    this.fitPageToInk()
    return true
  }

  release(target) {
    if (!target.collapsed) return
    this.revealSectionPictures(target)
    const sheet = this.growSheetBy(target.hidden?.heightPx ?? 0)
    this.strokes = S.expandSection(this.strokes, this.sections, target, sheet, this.forEachTrackedStroke, cloneSectionStroke)
  }

  remove(id) {
    const section = this.sections.find((entry) => entry.id === id)
    if (!section) return false
    this.beginSectionPictures()
    this.release(section)
    const children = () => this.sections.filter((entry) => entry.parentId === section.id)
    for (const child of children()) this.release(child)
    this.strokes = this.finishSectionPictures(this.strokes)
    const drop = new Set([section.id, ...children().map((entry) => entry.id)])
    this.commitSections(this.sections.filter((entry) => !drop.has(entry.id)))
    this.fitPageToInk()
    return true
  }

  merge(ids) {
    if (!S.planMergeSections(this.sections, ids)) return false
    this.beginSectionPictures()
    const expandTree = (target) => {
      this.release(target)
      for (const child of this.sections.filter((entry) => entry.parentId === target.id)) expandTree(child)
    }
    const chosen = () => ids.filter((id) => this.sections.some((entry) => entry.id === id))
    for (const id of chosen()) {
      const section = this.sections.find((entry) => entry.id === id)
      if (section) expandTree(section)
    }
    let plan = S.planMergeSections(this.sections, chosen())
    if (plan) {
      for (const id of plan.removeIds) {
        const section = this.sections.find((entry) => entry.id === id)
        if (section) expandTree(section)
      }
      const keeperId = plan.keeperId
      const keeper = this.sections.find((entry) => entry.id === keeperId)
      if (keeper) expandTree(keeper)
      plan = S.planMergeSections(this.sections, chosen())
    }
    this.strokes = this.finishSectionPictures(this.strokes)
    if (plan) this.commitSections(S.sectionsAfterMerge(this.sections, plan.removeIds))
    this.fitPageToInk()
    return true
  }

  shift(sectionId, deltaPx, header) {
    const section = this.sections.find((entry) => entry.id === sectionId)
    if (!section) return 0
    const sheet = this.sheetPx()
    const edge = header ? section.top.y : S.nextSectionTop(this.sections, section)
    if (edge === null) return 0
    const target = edge + deltaPx / sheet.height
    const room = MAX_SOURCE_HEIGHT - this.height
    this.beginSectionPictures()
    const content = this.withSectionPictures(this.strokes)
    const plan = !header
      ? S.planBodyResize(content, this.sections, section, target, sheet, room)
      : deltaPx < 0
        ? S.planSectionRaise(content, this.sections, section, target, sheet)
        : Math.min(deltaPx, room) > 0 ? { deltaPx: Math.min(deltaPx, room), next: section } : null
    if (!plan) {
      this.finishSectionPictures(this.strokes)
      return 0
    }
    if (plan.deltaPx > 0) {
      S.applyBodyResize(plan, this.sections, this.growSheetBy(plan.deltaPx), this.forEachTrackedStroke)
    } else {
      S.applyBodyResize(plan, this.sections, sheet, this.forEachTrackedStroke)
      this.setPageExtent(Math.max(WRITE_SLACK_HEIGHT, this.height + plan.deltaPx))
    }
    this.strokes = this.finishSectionPictures(this.strokes)
    this.commitSections([...this.sections])
    this.fitPageToInk()
    return plan.deltaPx
  }

  /** beginBodyResizeDrag → targetFor, then the drop. */
  resizeTo(id, endY) {
    const section = this.sections.find((entry) => entry.id === id)
    if (!section) return null
    const sheet = this.sheetPx()
    const standIns = this.readStandIns()
    const dragMinBodyPx = S.minBodyHeightPx(standIns.length ? [...this.strokes, ...standIns] : this.strokes, this.sections, section, sheet)
    const plan = S.planBodyResize(this.strokes, this.sections, section, endY, sheet, MAX_SOURCE_HEIGHT - this.height, dragMinBodyPx)
    const nextTop = S.nextSectionTop(this.sections, section)
    const target = nextTop === null ? null : { deltaPx: plan?.deltaPx ?? 0, y: nextTop + (plan?.deltaPx ?? 0) / sheet.height }
    if (target && target.deltaPx !== 0) this.shift(id, target.deltaPx, false)
    return target
  }

  reorder(id, toIndex) {
    this.beginSectionPictures()
    const moved = S.reorderSection(this.withSectionPictures(this.strokes), this.sections, id, toIndex, this.sheetPx(), this.forEachTrackedStroke)
    this.strokes = this.finishSectionPictures(this.strokes)
    if (!moved) return false
    this.commitSections([...this.sections])
    this.fitPageToInk()
    return true
  }

  /** beginSectionReorderDrag → dropFor, then the drop. */
  drag(id, pointerY, topY) {
    const section = this.sections.find((entry) => entry.id === id)
    if (!section) return null
    const sheet = this.sheetPx()
    const limit = S.sectionRaiseLimit(this.strokes, this.sections, section, sheet)
    const drop = S.planSectionDrag(this.strokes, this.sections, id, pointerY, topY, sheet, limit)
    if (!drop) return null
    let target
    if (drop.kind === 'raise') {
      target = { reorderTo: null, raisePx: drop.plan.deltaPx, markY: section.top.y + drop.plan.deltaPx / sheet.height }
    } else {
      const layout = S.sectionMoveLayout(this.strokes, this.sections, id, sheet)
      target = { reorderTo: drop.toIndex, raisePx: null, markY: layout ? S.sectionReorderMark(layout.spans, layout.fromIndex, drop.toIndex) : null }
    }
    if (drop.kind === 'reorder') this.reorder(id, drop.toIndex)
    else this.shift(id, drop.plan.deltaPx, true)
    return target
  }

  room(strokeIndex) {
    const stroke = this.strokes[strokeIndex]
    if (!stroke || !this.sections.length) return false
    const plan = S.planBodyRoom(stroke, this.sections, this.sheetPx())
    if (!plan) return false
    this.beginSectionPictures()
    const sheet = this.growSheetBy(plan.growPx)
    S.growBodyRoom(plan, this.sections, sheet, this.forEachTrackedStroke)
    this.strokes = this.finishSectionPictures(this.strokes)
    this.commitSections([...this.sections])
    this.fitPageToInk()
    return true
  }

  edges(id, left, right) {
    const patch = {}
    if (right !== undefined) patch.width = right
    if (left !== undefined) patch.left = left
    const next = S.applySharedSectionEdges(this.sections, id, patch)
    if (next.changed) this.commitSections([...this.sections])
    return next.changed
  }

  title(id, value) {
    const section = this.sections.find((entry) => entry.id === id)
    if (!section) return false
    const next = value.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, S.SECTION_TITLE_MAX)
    if (section.title === next) return false
    section.title = next
    this.commitSections([...this.sections])
    return true
  }

  run(op) {
    this.moves = {}
    this.textMoves = {}
    this.hidden = S.hiddenSectionPictureIds(this.sections)
    this.hiddenTextFields = S.hiddenSectionTextFieldIds(this.sections)
    const result = this.dispatch(op)
    // The worksheet records take the places the edit reported (FaNotesViewModel.applySectionPictures does the same).
    this.pictures = this.pictures.map((picture) => (
      this.moves[picture.id] === undefined ? picture : { id: picture.id, top: this.moves[picture.id], bottom: this.moves[picture.id] + picture.bottom - picture.top }
    ))
    // The note's text fields likewise (DrawingBoard finishSectionPictures → noteTextFieldsAfterSectionMoves).
    this.textFields = this.textFields.map((field) => (
      this.textMoves[field.id] === undefined ? field : { id: field.id, top: this.textMoves[field.id], bottom: this.textMoves[field.id] + field.bottom - field.top }
    ))
    return result
  }

  dispatch(op) {
    switch (op.kind) {
      case 'insert': return this.insert(op.y, op.id, op.nested === true)
      case 'toggle': return this.toggle(op.id)
      case 'remove': return this.remove(op.id)
      case 'merge': return this.merge(op.ids)
      case 'resize': return this.shift(op.id, op.deltaPx, false)
      case 'resizeTo': return this.resizeTo(op.id, op.endY)
      case 'header': return this.shift(op.id, op.deltaPx, true)
      case 'reorder': return this.reorder(op.id, op.toIndex)
      case 'drag': return this.drag(op.id, op.pointerY, op.topY)
      case 'room': return this.room(op.strokeIndex)
      case 'edges': return this.edges(op.id, op.left, op.right)
      case 'title': return this.title(op.id, op.value)
      case 'page':
      case 'extend': return this.page(op.width, op.height, op.padX ?? 0, op.padY ?? 0)
      default: throw new Error(`unknown op ${op.kind}`)
    }
  }

  /**
   * DrawingBoard's page grow (the handler that sets the new source extent) with the painted page the size of the
   * sheet: every tracked point takes x' = (x * prev + padX) / next (y likewise), a left pad moves folded ink with
   * the paper, and the band edges take the x remap.
   */
  page(width, height, padX, padY) {
    const remapX = G.keepMarkOnPageAxis(this.width, width, padX)
    const remapY = G.keepMarkOnPageAxis(this.height, height, padY)
    const seen = new Set()
    const visit = (point) => {
      if (seen.has(point)) return
      seen.add(point)
      if (remapX && Number.isFinite(point.x)) point.x = (point.x * remapX.prev + remapX.pad) / remapX.next
      if (remapY && Number.isFinite(point.y)) point.y = (point.y * remapY.prev + remapY.pad) / remapY.next
    }
    this.forEachTrackedStroke((stroke) => stroke.points.forEach(visit))
    for (const section of this.sections) [section.top, section.bodyTop].forEach(visit)
    if (padX > 0) S.keepHiddenSectionInkOnPage(this.sections, padX)
    if (remapX) S.keepSectionEdgesOnPage(this.sections, remapX)
    this.width = width
    this.height = height
    return true
  }

  /** The saved shape: strokes as the board keeps them, sections as `serializeSections` writes them. */
  state() {
    return {
      width: this.width,
      height: this.height,
      strokes: this.strokes.map(({ points, color, baseWidth, pressureEnabled }) => ({ color, baseWidth, pressureEnabled, points: points.map(({ x, y }) => ({ x, y, t: 0, pressure: 0.5 })) })),
      sections: JSON.parse(JSON.stringify(S.serializeSections(this.sections))),
      pictures: this.pictures,
      ...(this.textFields.length ? { textFields: this.textFields } : {}),
    }
  }
}

// ── Synthetic notes ──
const stroke = (x, ...ys) => ({ color: '#202333', baseWidth: 3, pressureEnabled: false, points: ys.map((y) => ({ x, y, t: 0, pressure: 0.5 })) })
const at = (px, height) => px / height

const build = (start, ops) => {
  let board = new Board(start)
  for (const op of ops) {
    board.run(op)
    // Every step starts from the saved shape, as the Android test does.
    board = new Board(board.state())
  }
  return board.state()
}

const H = 2400
const plain = {
  width: 900,
  height: H,
  strokes: [
    stroke(0.2, at(150, H), at(170, H)),
    stroke(0.3, at(420, H), at(470, H)),
    stroke(0.5, at(700, H), at(760, H)),
    stroke(0.4, at(1100, H), at(1180, H)),
    stroke(0.6, at(1500, H), at(1530, H)),
    stroke(0.3, at(1900, H), at(1950, H)),
  ],
  sections: [],
  pictures: [],
}
const threeBands = build(plain, [
  { kind: 'insert', y: at(300, H), id: 'a' },
  { kind: 'insert', y: at(1000 + 72, H + 72), id: 'b' },
  { kind: 'insert', y: at(1700 + 144, H + 144), id: 'c' },
])
const withSub = build(threeBands, [{ kind: 'insert', y: at(640, H + 216), id: 'a1', nested: true }])
const narrow = build(withSub, [{ kind: 'edges', id: 'a', left: 0.12, right: 0.7 }, { kind: 'title', id: 'a', value: 'Kapitel 1' }, { kind: 'title', id: 'a1', value: 'Teil' }])
const withPictures = { ...narrow, pictures: [{ id: 'p1', top: 760 / 900, bottom: 900 / 900 }, { id: 'p2', top: 1700 / 900, bottom: 1800 / 900 }] }
const subFolded = build(withPictures, [{ kind: 'toggle', id: 'a1' }])
const parentFolded = build(subFolded, [{ kind: 'toggle', id: 'a' }])
const lastFolded = build(narrow, [{ kind: 'toggle', id: 'c' }])
const emptyLast = build({ ...plain, strokes: plain.strokes.slice(0, 2) }, [{ kind: 'insert', y: at(1200, H), id: 'z' }])
const unknownFields = (() => {
  const state = structuredClone(parentFolded)
  for (const section of state.sections) section.futureField = { kept: section.id }
  const folded = state.sections.find((section) => section.id === 'a')
  folded.hidden.futureBox = [1, 2, 3]
  for (const parked of folded.hidden.sections ?? []) parked.futureParked = 'yes'
  return state
})()

// Text boxes (paper widths, like pictures; the sheet is 900 px wide): t0 above every band, t1 in the body of a1, t2 in
// the header of b, t3 in the body of c. withBoth adds the pictures too.
const paper = (px) => px / 900
const withText = { ...narrow, textFields: [
  { id: 't0', top: paper(100), bottom: paper(130) },
  { id: 'tf-1.x', top: paper(900), bottom: paper(960) },
  { id: 't2', top: paper(1130), bottom: paper(1160) },
  { id: 't3', top: paper(2000), bottom: paper(2040) },
] }
const withBoth = { ...withText, pictures: withPictures.pictures }
const textSubFolded = build(withBoth, [{ kind: 'toggle', id: 'a1' }])
const textParentFolded = build(textSubFolded, [{ kind: 'toggle', id: 'a' }])
const textUnknown = (() => {
  const state = structuredClone(textSubFolded)
  const a1 = state.sections.find((section) => section.id === 'a1')
  a1.hidden.textFields = a1.hidden.textFields.map((field) => ({ ...field, futureField: 'kept' }))
  return state
})()

const cases = [
  ['insert into a plain page', plain, { kind: 'insert', y: at(300, H), id: 's1' }],
  ['insert right above a header keeps the minimum body', threeBands, { kind: 'insert', y: at(1000, H + 216), id: 's2' }],
  ['insert inside a header is refused', threeBands, { kind: 'insert', y: at(310, H + 216), id: 's3' }],
  ['insert a section through a body adopts its subsections', withSub, { kind: 'insert', y: at(500, H + 264), id: 's4' }],
  ['insert a subsection in a body', threeBands, { kind: 'insert', y: at(640, H + 216), id: 'n1', nested: true }],
  ['insert a subsection against the next header', narrow, { kind: 'insert', y: at(1050, H + 264), id: 'n2', nested: true }],
  ['insert a subsection above every section is refused', narrow, { kind: 'insert', y: at(100, H + 264), id: 'n3', nested: true }],
  ['insert into a narrowed note copies the edges', narrow, { kind: 'insert', y: at(2300, H + 264), id: 's5' }],
  ['collapse a section with a subsection and pictures', withPictures, { kind: 'toggle', id: 'a' }],
  ['collapse a subsection', withPictures, { kind: 'toggle', id: 'a1' }],
  ['collapse the last section', narrow, { kind: 'toggle', id: 'c' }],
  ['collapse an empty last section', emptyLast, { kind: 'toggle', id: 'z' }],
  ['expand a section with a parked collapsed subsection', parentFolded, { kind: 'toggle', id: 'a' }],
  ['expand the last section', lastFolded, { kind: 'toggle', id: 'c' }],
  ['remove a collapsed section with its subsection', parentFolded, { kind: 'remove', id: 'a' }],
  ['remove a subsection', narrow, { kind: 'remove', id: 'a1' }],
  ['merge three bands, one collapsed', build(narrow, [{ kind: 'toggle', id: 'b' }]), { kind: 'merge', ids: ['c', 'a'] }],
  ['merge two bands with a picture folded in one', parentFolded, { kind: 'merge', ids: ['a', 'b'] }],
  ['merge needs two bands', narrow, { kind: 'merge', ids: ['a'] }],
  ['grow a body', withPictures, { kind: 'resize', id: 'b', deltaPx: 100 }],
  ['shrink a body stops at the ink', withPictures, { kind: 'resize', id: 'b', deltaPx: -900 }],
  ['shrink a grown body back to its ink', build(withPictures, [{ kind: 'resize', id: 'b', deltaPx: 400 }]), { kind: 'resize', id: 'b', deltaPx: -900 }],
  ['shrink a body stops at a picture', withPictures, { kind: 'resize', id: 'a1', deltaPx: -900 }],
  ['drag the height bar', withPictures, { kind: 'resizeTo', id: 'a1', endY: at(1050, H + 264) }],
  ['move a header up into free room', build(plain, [{ kind: 'insert', y: at(1300, H), id: 'r' }]), { kind: 'header', id: 'r', deltaPx: -200 }],
  ['move a header down', narrow, { kind: 'header', id: 'b', deltaPx: 50 }],
  ['reorder the top section to the bottom', withPictures, { kind: 'reorder', id: 'a', toIndex: 2 }],
  ['reorder the bottom section to the top', narrow, { kind: 'reorder', id: 'c', toIndex: 0 }],
  ['drag a header down past a sibling', narrow, { kind: 'drag', id: 'a', pointerY: at(1600, H + 264), topY: at(1580, H + 264) }],
  ['drag a header up into free room', build(plain, [{ kind: 'insert', y: at(1300, H), id: 'r' }]), { kind: 'drag', id: 'r', pointerY: at(1250, H + 72), topY: at(1240, H + 72) }],
  ['writing near the next header makes room', build(narrow, []), { kind: 'room', strokeIndex: 3 }],
  ['set the right edge', narrow, { kind: 'edges', id: 'b', right: 0.55 }],
  ['set the left edge past the minimum span', narrow, { kind: 'edges', id: 'a1', left: 0.6 }],
  ['set the right edge left of the minimum span', narrow, { kind: 'edges', id: 'c', right: 0.2 }],
  ['edges reach parked bands', parentFolded, { kind: 'edges', id: 'b', left: 0.05, right: 0.95 }],
  ['typed title with control characters', narrow, { kind: 'title', id: 'b', value: 'Zwei\u0007te\tSeite' }],
  ['typed title is capped', narrow, { kind: 'title', id: 'c', value: `${'x'.repeat(119)}\u{1F600}tail` }],
  ['unknown fields: a fold elsewhere', unknownFields, { kind: 'toggle', id: 'b' }],
  ['unknown fields: expand with parked fields', unknownFields, { kind: 'toggle', id: 'a' }],
  // Page grows (Android: growDocument after growPageFromMark, extendPage). The bands keep their paper pixels.
  ['page: a left pad moves narrowed bands and folded ink with the paper', parentFolded, { kind: 'page', width: 1020, height: parentFolded.height, padX: 120, padY: 0 }],
  ['page: a top and left pad at once', lastFolded, { kind: 'page', width: 1044, height: lastFolded.height + 288, padX: 144, padY: 288 }],
  ['page: a wider sheet keeps the band edges on their paper', narrow, { kind: 'page', width: 1500, height: narrow.height, padX: 0, padY: 0 }],
  ['page: extending right and down keeps every band', parentFolded, { kind: 'extend', width: 1300, height: parentFolded.height + 600 }],
  ['page: unknown fields survive a left pad', unknownFields, { kind: 'page', width: 1000, height: unknownFields.height, padX: 100, padY: 0 }],
  // Edges exactly at 0 or 1 (the untouched full width) stay on the sheet's edges; a narrowed edge follows the ink and
  // the 0.28 minimum span is kept after the remap (desktop keepSectionEdgesOnPage).
  ['page: full-width bands stay on both sheet edges through a left pad', withSub, { kind: 'page', width: 1020, height: withSub.height, padX: 120, padY: 0 }],
  ['page: a right-only narrowed band keeps its left edge on the sheet edge', build(withSub, [{ kind: 'edges', id: 'a', right: 0.6 }]), { kind: 'page', width: 1300, height: withSub.height, padX: 0, padY: 0 }],
  // Text boxes go with the ink like pictures: a box whose top is in a header or body moves with that band.
  ['text boxes: insert a section above a box moves it down', withBoth, { kind: 'insert', y: at(1500, H + 264), id: 'tx1' }],
  ['text boxes: insert a section above every box', withText, { kind: 'insert', y: at(60, H + 264), id: 'tx2' }],
  ['text boxes: fold a body; a box in its header stays, the one below moves up', withBoth, { kind: 'toggle', id: 'b' }],
  ['text boxes: fold a subsection folds its box', withBoth, { kind: 'toggle', id: 'a1' }],
  ['text boxes: unfold brings the box back', textSubFolded, { kind: 'toggle', id: 'a1' }],
  ['text boxes: fold the section around a folded subsection', textSubFolded, { kind: 'toggle', id: 'a' }],
  ['text boxes: unfold the section, the subsection stays folded', textParentFolded, { kind: 'toggle', id: 'a' }],
  ['text boxes: remove a folded section brings its boxes back', textParentFolded, { kind: 'remove', id: 'a' }],
  ['text boxes: merge with a folded subsection', textSubFolded, { kind: 'merge', ids: ['a', 'b'] }],
  ['text boxes: grow a body', withText, { kind: 'resize', id: 'b', deltaPx: 100 }],
  ['text boxes: shrink a body stops at a box', withText, { kind: 'resize', id: 'a1', deltaPx: -900 }],
  ['text boxes: drag the height bar', withText, { kind: 'resizeTo', id: 'a1', endY: at(800, H + 264) }],
  ['text boxes: move a header down', withText, { kind: 'header', id: 'b', deltaPx: 50 }],
  ['text boxes: reorder the top section to the bottom', withBoth, { kind: 'reorder', id: 'a', toIndex: 2 }],
  ['text boxes: drag a header down past a sibling', withText, { kind: 'drag', id: 'a', pointerY: at(1600, H + 264), topY: at(1580, H + 264) }],
  ['text boxes: unknown fields of a folded box place', textUnknown, { kind: 'toggle', id: 'b' }],
  ['page: a minimum-span band keeps its left edge and the minimum span', build(withSub, [{ kind: 'edges', id: 'a', left: 0.3, right: 0.58 }]), { kind: 'page', width: 1500, height: withSub.height, padX: 0, padY: 0 }],
]

// Long strokes that stay where they are while the page gets shorter (a margin line, a frame side, an arrow): the page
// must reach below them (`fitPageToInk`).
const marginLine = { ...narrow, strokes: [...narrow.strokes, stroke(0.08, at(60, narrow.height), at(narrow.height - 144, narrow.height))] }
const marginLineFolded = build(marginLine, [{ kind: 'toggle', id: 'a' }])
const arrowIntoLast = { ...narrow, strokes: [...narrow.strokes, stroke(0.85, at(1700, narrow.height), at(2500, narrow.height))] }
const hanging = (() => {
  // A page as an earlier Android version left it: a stroke reaching below the end.
  const state = structuredClone(build(narrow, [{ kind: 'toggle', id: 'c' }]))
  state.strokes.push(stroke(0.08, at(60, state.height), 1.2))
  return state
})()
cases.push(
  ['long stroke: fold the first section under a margin line', marginLine, { kind: 'toggle', id: 'a' }],
  ['long stroke: fold the last section under an arrow into it', arrowIntoLast, { kind: 'toggle', id: 'c' }],
  ['long stroke: unfold under a margin line', marginLineFolded, { kind: 'toggle', id: 'a' }],
  ['long stroke: a body made shorter', marginLine, { kind: 'resize', id: 'b', deltaPx: -900 }],
  ['long stroke: a header moved up', marginLine, { kind: 'header', id: 'b', deltaPx: -200 }],
  ['long stroke: a section moved down with a stroke that reaches past its end', { ...narrow, strokes: [...narrow.strokes, stroke(0.08, at(450, narrow.height), at(2100, narrow.height))] }, { kind: 'reorder', id: 'a', toIndex: 2 }],
  ['long stroke: already below the end, the next edit takes it in', hanging, { kind: 'toggle', id: 'a' }],
  ['long stroke: a title edit leaves the page as it is', hanging, { kind: 'title', id: 'b', value: 'Neu' }],
)

// The room case needs a stroke near the next header: the fourth stroke (1100–1180 px before the inserts) is moved down.
{
  const entry = cases.find(([name]) => name === 'writing near the next header makes room')
  const state = structuredClone(entry[1])
  const b = state.sections.find((section) => section.id === 'b')
  const bottom = b.top - 40 / state.height
  state.strokes[3].points = [{ x: 0.4, y: bottom - 60 / state.height, t: 0, pressure: 0.5 }, { x: 0.4, y: bottom, t: 0, pressure: 0.5 }]
  entry[1] = state
}

const vectors = cases.map(([name, input, op]) => {
  const board = new Board(structuredClone(input))
  const result = board.run(op)
  return {
    name,
    input,
    op,
    result: result && typeof result === 'object' ? result : null,
    output: { ...board.state(), pictures: undefined, textFields: undefined, moves: board.moves, hidden: board.hidden, textMoves: board.textMoves, hiddenTextFields: board.hiddenTextFields },
  }
})

// The note's text fields take the places a section edit gave their boxes (DrawingBoard finishSectionPictures →
// noteTextFieldsAfterSectionMoves; Android noteTextFieldsAfterSectionMoves). Tops are sheet px here; Android gets
// them as paper widths (top / sheet width).
const box = (id, y, extra = {}) => ({ id, page: 1, x: 0.1, y, width: 0.32, text: `Text ${id}`, fontSize: 16, ...extra })
const textFieldMoveCases = [
  ['a box with a basis moves down', [box('a', 0.2, { aspect: 2.5 })], { a: 900 }, { width: 900, height: 2400 }],
  ['a box with a basis moves up', [box('a', 0.4, { aspect: 2.5 })], { a: 100 }, { width: 900, height: 2400 }],
  ['a box without a basis gets the sheet one', [box('a', 0.25)], { a: 1200 }, { width: 900, height: 2400 }],
  ['a box below its basis gets a taller basis', [box('a', 0.9, { aspect: 1.2 })], { a: 2000 }, { width: 900, height: 2600 }],
  ['an unmoved box keeps its stored y and missing basis', [box('a', 0.25), box('b', 0.5, { aspect: 2 })], { a: 600, b: 900.2 }, { width: 900, height: 2400 }],
  ['only the named boxes move; text and style stay', [box('a', 0.1, { aspect: 2, color: '#c62f4a', bold: true, updatedAt: 1700000000000 }), box('b', 0.3, { aspect: 2 })], { a: 450 }, { width: 900, height: 1800 }],
  ['a top above the sheet clamps to it', [box('a', 0.1, { aspect: 2 })], { a: -40 }, { width: 900, height: 1800 }],
]
const textFieldMoves = textFieldMoveCases.map(([name, fields, tops, sheet]) => ({
  name, fields, tops, sheet, output: T.noteTextFieldsAfterSectionMoves(fields, tops, sheet),
}))

const text = `${JSON.stringify({ generatedBy: 'fanotes/scripts/generate-android-section-fixtures.mjs', vectors, textFieldMoves }, null, 1)}\n`
if (process.argv.includes('--check')) {
  const current = readFileSync(out, 'utf8')
  if (current !== text) {
    console.error(`${out} is out of date: run node scripts/generate-android-section-fixtures.mjs`)
    process.exit(1)
  }
  console.log(`section fixtures up to date (${vectors.length} cases)`)
} else {
  mkdirSync(dirname(out), { recursive: true })
  writeFileSync(out, text)
  console.log(`wrote ${vectors.length} section cases to ${out}`)
}
