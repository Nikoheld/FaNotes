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

const { NEAR_PX, coveringFrame, frameOf, idOf, offPage, pairStrokes, placeStroke, reachOf, sameFrame, samePlace, sameWriting, signature, stable } = require('./inkStrokeMatch.mjs')

/** Beside the rounding of both, in thousandths of the page. */
const SAME_FRACTION = 0.01
/** "Nearly all" strokes of a page. */
const MOST = 0.9
/** The parts of a page that say where its strokes belong. */
const STRUCTURE = ['sections', 'constructionLayers', 'pdfLayout']

const isPage = (ink) => Boolean(ink) && typeof ink === 'object' && !Array.isArray(ink)
const strokesOf = (ink) => (isPage(ink) && Array.isArray(ink.strokes) ? ink.strokes : [])
const readable = (stroke) => Boolean(stroke) && typeof stroke === 'object' && Array.isArray(stroke.points) && stroke.points.every((point) => point && typeof point === 'object')

const UNIT = { w: 1000, h: 1000, ox: 0, oy: 0 }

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
const uniteArrivedInk = (known, stored, ours, newId = () => require('node:crypto').randomUUID(), { apart = false } = {}) => {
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
  // Another file than the page came from: a stroke at another place there is no guess to make, one that is not there was never erased in it.
  if (apart && inFile.moved) return conflict('moved stroke')
  const removed = apart ? [] : base.map((_stroke, index) => index).filter((index) => inFile.pairs[index] < 0)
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
  let placed = fresh.map((stroke) => placeStroke(stroke, frames.stored, frame))
  let page = kept
  if (placed.some(offPage)) {
    if (ours.sections?.length) return conflict('page structure')
    frame = coveringFrame(frames.ours, frames.stored)
    page = kept.map((stroke) => placeStroke(stroke, frames.ours, frame))
    placed = fresh.map((stroke) => placeStroke(stroke, frames.stored, frame))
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
 * together. `apart`: that page came from another file, or is known no more (ink-versions.cjs): nothing counts as erased in this one,
 * and with another text it may be another note. Returns `{ text }`, with `seen` (the text as if nothing had arrived) when strokes
 * were united, or with `theirs` (the version to keep apart) when they could not be.
 */
const composeInkSave = ({ existing, markdown, ink, paperStyle, known, apart = false }) => {
  const { composeFamdCompanion, parseFamd, stripFamdPayload } = require('./famd.cjs')
  const body = markdown === null ? stripFamdPayload(existing || '') : markdown
  const compose = (page) => composeFamdCompanion(existing, body, page, paperStyle)
  if (known === undefined || !existing || known === existing) return { text: compose(ink) }
  const pageOf = (source, unpack) => (source ? parseFamd(source, { unpack }).payload?.ink ?? null : null)
  // Usually only the text or the statistics changed: the packed strokes are the same characters.
  const drawing = (page) => JSON.stringify([page?.strokes ?? [], page?.sourceWidth, page?.sourceHeight, page?.sourceOriginX, page?.sourceOriginY, ...STRUCTURE.map((key) => page?.[key] ?? null)])
  if (drawing(pageOf(existing, false)) === drawing(pageOf(known, false))) return { text: compose(ink) }
  const lines = (text) => stripFamdPayload(text).replace(/^\uFEFF/u, '').replace(/\r\n/gu, '\n').trim()
  if (apart && lines(existing) && lines(existing) !== lines(body) && lines(existing) !== lines(known)) return { text: compose(ink), theirs: existing, reason: 'another text' }
  const result = uniteArrivedInk(pageOf(known, true), pageOf(existing, true), ink, undefined, { apart })
  if (result.kind === 'same') return { text: compose(ink) }
  if (result.kind === 'conflict') return { text: compose(ink), theirs: existing, reason: result.reason }
  return { text: compose(result.ink), seen: compose(ink), added: result.added, removed: result.removed }
}

/** Whether a stroke lies on the same spot of both pages. Also true when nobody can say. */
const strokesOnOneSpot = (one, other) => {
  const [left, right] = [strokesOf(one), strokesOf(other)]
  if (!left.length || !right.length) return false
  const [here, there] = [frameOf(one), frameOf(other)]
  if (!here || !there || ![...left, ...right].every(readable)) return true
  return pairStrokes(left, here, left.map((stroke) => signature(stroke)), right, there, right.map((stroke) => signature(stroke))).same > 0
}

module.exports = { composeInkSave, strokesOnOneSpot, uniteArrivedInk }
