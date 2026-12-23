'use strict'

/**
 * An ink save writes the whole page as the window has it. The file can hold strokes that window never saw: another device's
 * arrived while the save was being composed, or while the board had something unsaved. This puts the two together against the
 * page the window started from (`known`), so nothing of either side is written away.
 *
 *  - a stroke the other side added joins the page, at the end, in the page's frame;
 *  - a stroke the other side removed goes, unless it was changed here: in doubt a stroke stays;
 *  - anything that cannot be put together safely (sections, construction layers, another PDF column) is `conflict`: the
 *    caller keeps the other version as a file of its own.
 *
 * Strokes are told apart by what they are. Their positions are fractions of the page, and a page that grew has moved every
 * one of them, so positions are compared on the page box, in pixels.
 */

const POINT_KEYS = ['pressure', 't', 'tiltX', 'tiltY']
/** Saving rounds the page box to whole pixels and a position to 1/65535 of the page. */
const SAME_PX = 0.75
/** For a stroke that came here on two ways (a note shared live and its file): the numbers can have been rounded twice. */
const NEAR_PX = 1.5
/** A file keeps a position as one of so many steps of the page. */
const STEPS = 65535
const CELL_PX = 4
/** Beside the rounding of both, in thousandths of the page. */
const SAME_FRACTION = 0.01
/** "Nearly all" strokes of a page. */
const MOST = 0.9
/** The parts of a page that say where its strokes belong. */
const STRUCTURE = ['sections', 'constructionLayers', 'pdfLayout']

const scratch = new Float64Array(1)
const words = new Uint32Array(scratch.buffer)

const stable = (value) => {
  if (Array.isArray(value)) return `[${value.map((item) => stable(item === undefined ? null : item)).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).filter((key) => value[key] !== undefined).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

const isPage = (ink) => Boolean(ink) && typeof ink === 'object' && !Array.isArray(ink)
const strokesOf = (ink) => (isPage(ink) && Array.isArray(ink.strokes) ? ink.strokes : [])
const readable = (stroke) => Boolean(stroke) && typeof stroke === 'object' && Array.isArray(stroke.points) && stroke.points.every((point) => point && typeof point === 'object')

/**
 * What a stroke is without its place: number of points, pressure, time and tilt of each, and its other fields. On the board
 * (`drawn`) a stroke has more fields than in the file (defaults filled in): there only the look counts.
 */
const signature = (stroke, drawn = false) => {
  let a = 0x811c9dc5
  let b = 0x01000193
  for (const point of stroke.points) {
    for (const key of POINT_KEYS) {
      const value = point[key]
      const absent = typeof value !== 'number' || !Number.isFinite(value)
      scratch[0] = absent ? 0 : value
      a = Math.imul(a ^ words[0], 0x01000193)
      a = Math.imul(a ^ words[1], 0x01000193)
      if (absent) a = Math.imul(a ^ 0x9e3779b1, 0x01000193)
      b = Math.imul((b + words[0]) ^ (a >>> 7), 0x85ebca6b)
      b = Math.imul((b + words[1]) ^ (a >>> 11), 0xc2b2ae35)
    }
  }
  const { points: _points, id: _id, ...fields } = stroke
  const rest = drawn ? { color: stroke.color, brush: stroke.brush, width: stroke.baseWidth ?? stroke.width } : fields
  return `${stroke.points.length}:${a >>> 0}:${b >>> 0}:${stable(rest)}`
}

const finite = (value) => typeof value === 'number' && Number.isFinite(value)
/** The page box, or null when the page does not say it. */
const frameOf = (ink) => {
  if (!finite(ink?.sourceWidth) || !finite(ink?.sourceHeight) || !(ink.sourceWidth > 0) || !(ink.sourceHeight > 0)) return null
  return { w: ink.sourceWidth, h: ink.sourceHeight, ox: finite(ink.sourceOriginX) ? ink.sourceOriginX : 0, oy: finite(ink.sourceOriginY) ? ink.sourceOriginY : 0 }
}
const UNIT = { w: 1000, h: 1000, ox: 0, oy: 0 }
const sameFrame = (left, right) => left.w === right.w && left.h === right.h && left.ox === right.ox && left.oy === right.oy

/** How far apart one position can be on two pages, px: `tolerance`, and what a file rounds on each. On a tall page that is far more. */
const reachOf = (left, right, tolerance) => ({ x: tolerance + (left.w + right.w) / STEPS, y: tolerance + (left.h + right.h) / STEPS })
/** Whether two strokes with the same number of points lie on the same place of the paper. */
const samePlace = (left, leftFrame, right, rightFrame, tolerance) => {
  if (left.points.length !== right.points.length) return false
  const reach = reachOf(leftFrame, rightFrame, tolerance)
  for (let index = 0; index < left.points.length; index += 1) {
    const a = left.points[index]
    const b = right.points[index]
    if (!(Math.abs((a.x * leftFrame.w - leftFrame.ox) - (b.x * rightFrame.w - rightFrame.ox)) <= reach.x)) return false
    if (!(Math.abs((a.y * leftFrame.h - leftFrame.oy) - (b.y * rightFrame.h - rightFrame.oy)) <= reach.y)) return false
  }
  return true
}

/** Numbers a file or a board has rounded. */
const closeNumber = (a, b) => Math.abs(a - b) <= 2e-3 + 1e-4 * Math.max(Math.abs(a), Math.abs(b))
const closeValue = (a, b) => (typeof a === 'number' && typeof b === 'number' ? closeNumber(a, b) : stable(a) === stable(b))
/**
 * The same stroke written by two apps: each rounds, and fills in fields the other leaves out. What both say has to be equal, so a
 * new colour or width is another stroke.
 */
const sameWriting = (left, right) => {
  for (const key of Object.keys(left)) {
    if (key === 'points' || key === 'id' || left[key] == null || right[key] == null) continue
    if (!closeValue(left[key], right[key])) return false
  }
  return left.points.every((point, index) => POINT_KEYS.every((key) => !finite(point[key]) || !finite(right.points[index][key]) || closeNumber(point[key], right.points[index][key])))
}

const idOf = (stroke) => (typeof stroke.id === 'string' ? stroke.id : null)

/**
 * Pairs the strokes that are the same on both pages: `[index in left] = index in right`, or -1. `moved` counts strokes that
 * are the same but for their place: many of them mean that the page boxes do not say how the pages lie on each other.
 */
const pairStrokes = (left, leftFrame, leftSignatures, right, rightFrame, rightSignatures) => {
  const waiting = new Map()
  rightSignatures.forEach((key, index) => { const list = waiting.get(key); if (list) list.push(index); else waiting.set(key, [index]) })
  const pairs = new Array(left.length).fill(-1)
  const open = []
  let moved = 0
  let same = 0
  left.forEach((stroke, index) => {
    const list = waiting.get(leftSignatures[index])
    const at = list ? list.findIndex((candidate) => samePlace(stroke, leftFrame, right[candidate], rightFrame, SAME_PX)) : -1
    if (at < 0) { open.push(index); return }
    pairs[index] = list[at]
    list.splice(at, 1)
    same += 1
  })
  if (!open.length) return { pairs, moved, same }
  // The others by where they begin: one app writes a stroke with other digits and fields than the next.
  const reach = reachOf(leftFrame, rightFrame, SAME_PX)
  const size = { x: Math.max(CELL_PX, reach.x), y: Math.max(CELL_PX, reach.y) }
  const cell = (stroke, frame) => (stroke.points.length ? [Math.floor((stroke.points[0].x * frame.w - frame.ox) / size.x), Math.floor((stroke.points[0].y * frame.h - frame.oy) / size.y)] : [0, 0])
  const byStart = new Map()
  for (const list of waiting.values()) for (const index of list) {
    const key = `${right[index].points.length}:${cell(right[index], rightFrame)}`
    const there = byStart.get(key)
    if (there) there.push(index)
    else byStart.set(key, [index])
  }
  for (const index of open) {
    const stroke = left[index]
    const [x, y] = cell(stroke, leftFrame)
    let found = false
    for (let near = 0; near < 9 && !found; near += 1) {
      const there = byStart.get(`${stroke.points.length}:${[x + (near % 3) - 1, y + Math.floor(near / 3) - 1]}`)
      const at = there ? there.findIndex((candidate) => samePlace(stroke, leftFrame, right[candidate], rightFrame, SAME_PX) && sameWriting(stroke, right[candidate])) : -1
      if (at < 0) continue
      pairs[index] = there[at]
      there.splice(at, 1)
      same += 1
      found = true
    }
    if (!found && waiting.get(leftSignatures[index])?.length) moved += 1
  }
  return { pairs, moved, same }
}

/** Whether one of `list` lies where a stroke of the page `from` lies, looked up by where it begins. */
const strokesByPlace = (list, frame, from, tolerance, matches) => {
  const size = reachOf(frame, from, tolerance)
  const start = (stroke, on) => (stroke.points.length ? [Math.floor((stroke.points[0].x * on.w - on.ox) / size.x), Math.floor((stroke.points[0].y * on.h - on.oy) / size.y)] : [0, 0])
  const there = new Map()
  for (const stroke of list) {
    const key = `${stroke.points.length}:${start(stroke, frame)}`
    const cell = there.get(key)
    if (cell) cell.push(stroke)
    else there.set(key, [stroke])
  }
  return (stroke) => {
    const [x, y] = start(stroke, from)
    for (let near = 0; near < 9; near += 1) {
      const cell = there.get(`${stroke.points.length}:${[x + (near % 3) - 1, y + Math.floor(near / 3) - 1]}`)
      if (cell?.some((own) => samePlace(stroke, from, own, frame, tolerance) && (!matches || matches(stroke, own)))) return true
    }
    return false
  }
}

const conflict = (reason) => ({ kind: 'conflict', reason })
const SAME = { kind: 'same' }

/**
 * `known`: the ink page the window started from (null: it had none). `stored`: the one in the file now. `ours`: the one to
 * save. All three with plain points. Returns `same` (save `ours`), `united` with the page to write, or `conflict`.
 */
const uniteArrivedInk = (known, stored, ours, newId = () => require('node:crypto').randomUUID()) => {
  if (!isPage(stored) || !isPage(ours)) return SAME
  const [base, theirs, mine] = [strokesOf(known), strokesOf(stored), strokesOf(ours)]
  if (![base, theirs, mine].every((list) => list.every(readable))) return conflict('unreadable stroke')
  const frames = { ours: frameOf(ours), known: base.length ? frameOf(known) : null, stored: frameOf(stored) }
  // Pages without a box: only fractions to go by, so all of them have to be without one.
  if (!frames.ours && !frames.stored) Object.assign(frames, { ours: UNIT, stored: UNIT, known: base.length && frames.known ? null : UNIT })
  if (!frames.stored || !frames.ours || (base.length && !frames.known)) return conflict('page box')
  frames.known ??= frames.stored

  const inFile = pairStrokes(base, frames.known, base.map((stroke) => signature(stroke)), theirs, frames.stored, theirs.map((stroke) => signature(stroke)))
  const taken = new Set(inFile.pairs)
  const added = theirs.filter((_stroke, index) => !taken.has(index))
  const removed = base.map((_stroke, index) => index).filter((index) => inFile.pairs[index] < 0)
  // An app may write out what another leaves unsaid: no sections, or the layers this page has as well.
  const part = (ink, key) => (Array.isArray(ink?.[key]) && !ink[key].length ? 'null' : stable(ink?.[key]))
  if (STRUCTURE.some((key) => part(known, key) !== part(stored, key) && part(ours, key) !== part(stored, key))) return conflict('page structure')
  if (!added.length && !removed.length) return SAME
  // A PDF page moves its ink with the page column, which its box does not tell.
  if ((ours.pdfLayout || stored.pdfLayout) && !(sameFrame(frames.ours, frames.stored) && sameFrame(frames.known, frames.stored) && stable(ours.pdfLayout) === stable(stored.pdfLayout))) return conflict('pdf column')
  if (inFile.moved > inFile.same) return conflict('page box')

  const onPage = pairStrokes(base, frames.known, base.map((stroke) => signature(stroke, true)), mine, frames.ours, mine.map((stroke) => signature(stroke, true)))
  if (onPage.moved > onPage.same) return conflict('page box')
  const gone = new Set(removed.map((index) => onPage.pairs[index]).filter((index) => index >= 0))
  const kept = mine.filter((_stroke, index) => !gone.has(index))
  const drawnHere = new Set(onPage.pairs)
  const drawn = mine.filter((_stroke, index) => !drawnHere.has(index))
  // Already on the page: drawn here and saved while an older page was on its way, or received through a live share.
  const sizes = new Map()
  for (const own of drawn) if (idOf(own) !== null) sizes.set(idOf(own), (sizes.get(idOf(own)) ?? new Set()).add(own.points.length))
  const here = strokesByPlace(drawn, frames.ours, frames.stored, NEAR_PX)
  const fresh = added.filter((stroke) => !(idOf(stroke) !== null && sizes.get(idOf(stroke))?.has(stroke.points.length)) && !here(stroke))
  // The same strokes at the same fractions of another page box: one page, measured two ways, and nobody can say which box is right.
  // They are not new. Without this a window that names no page doubled all of a page it did have.
  if (fresh.length && !sameFrame(frames.ours, frames.stored)) {
    const stretched = strokesByPlace(drawn, UNIT, UNIT, SAME_FRACTION, sameWriting)
    if (fresh.some(stretched)) return conflict('page box')
  }
  // Nearly all of the page in the file would be new, and the window drew the same strokes (pressure, times, look) at other places:
  // a page box that is wrong in another way, not a second device.
  if (fresh.length >= 8 && fresh.length >= theirs.length * MOST) {
    const looks = new Map()
    for (const own of drawn) { const look = signature(own, true); looks.set(look, (looks.get(look) ?? 0) + 1) }
    const twins = fresh.filter((stroke) => { const look = signature(stroke, true); const left = looks.get(look) ?? 0; if (left) looks.set(look, left - 1); return left > 0 }).length
    if (twins >= fresh.length * MOST) return conflict('page box')
  }
  if (!fresh.length && !gone.size) return SAME

  // The other page can reach further (it grew there): then this one grows as well, its own strokes keep their place.
  let frame = frames.ours
  const place = (stroke, from) => (sameFrame(from, frame) ? stroke : {
    ...stroke,
    points: stroke.points.map((point) => ({
      ...point,
      x: (point.x * from.w - from.ox + frame.ox) / frame.w,
      y: (point.y * from.h - from.oy + frame.oy) / frame.h,
    })),
  })
  let placed = fresh.map((stroke) => place(stroke, frames.stored))
  const outside = (stroke) => stroke.points.some((point) => point.x < 0 || point.x > 1 || point.y < 0 || point.y > 1)
  let page = kept
  if (placed.some(outside)) {
    if (ours.sections?.length) return conflict('page structure')
    const { ours: here, stored: there } = frames
    const ox = Math.max(here.ox, there.ox)
    const oy = Math.max(here.oy, there.oy)
    frame = { ox, oy, w: ox + Math.max(here.w - here.ox, there.w - there.ox), h: oy + Math.max(here.h - here.oy, there.h - there.oy) }
    page = kept.map((stroke) => place(stroke, here))
    placed = fresh.map((stroke) => place(stroke, there))
  }
  const ids = new Set(page.map(idOf).filter(Boolean))
  for (const [index, stroke] of placed.entries()) {
    const id = idOf(stroke)
    if (id === null) continue
    if (ids.has(id)) placed[index] = { ...stroke, id: newId() }
    ids.add(idOf(placed[index]))
  }
  // The undo steps name strokes by their place in the list: they do not fit this one.
  const { inkHistory: _history, ...fields } = ours
  const box = frame === frames.ours ? {} : { sourceWidth: frame.w, sourceHeight: frame.h, sourceOriginX: frame.ox, sourceOriginY: frame.oy }
  return { kind: 'united', ink: { ...fields, ...box, strokes: [...page, ...placed] }, added: placed.length, removed: gone.size }
}

/**
 * The next text of a `.famd` for an ink save. `existing`: its text now. `markdown`: the note text, null keeps the one in the
 * file. `known`: the text of the file the window's page comes from ('' for none), or undefined when nothing has to be put
 * together. Returns `{ text }`, with `seen` (the text as if nothing had arrived) when strokes were united, or with `theirs`
 * (the version to keep apart) when they could not be.
 */
const composeInkSave = ({ existing, markdown, ink, paperStyle, known }) => {
  const { composeFamdCompanion, parseFamd, stripFamdPayload } = require('./famd.cjs')
  const body = markdown === null ? stripFamdPayload(existing || '') : markdown
  const compose = (page) => composeFamdCompanion(existing, body, page, paperStyle)
  if (known === undefined || !existing || known === existing) return { text: compose(ink) }
  const pageOf = (source, unpack) => (source ? parseFamd(source, { unpack }).payload?.ink ?? null : null)
  // Usually only the text or the statistics changed: the packed strokes are the same characters.
  const drawing = (page) => JSON.stringify([page?.strokes ?? [], page?.sourceWidth, page?.sourceHeight, page?.sourceOriginX, page?.sourceOriginY, ...STRUCTURE.map((key) => page?.[key] ?? null)])
  if (drawing(pageOf(existing, false)) === drawing(pageOf(known, false))) return { text: compose(ink) }
  const result = uniteArrivedInk(pageOf(known, true), pageOf(existing, true), ink)
  if (result.kind === 'same') return { text: compose(ink) }
  if (result.kind === 'conflict') return { text: compose(ink), theirs: existing, reason: result.reason }
  return { text: compose(result.ink), seen: compose(ink), added: result.added, removed: result.removed }
}

module.exports = { composeInkSave, uniteArrivedInk }
