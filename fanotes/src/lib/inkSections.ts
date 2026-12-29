/**
 * Collapsible handwriting sections.
 *
 * A section is a horizontal band on the ink sheet: a header (the title, typed
 * or written by hand) followed by a body that reaches down to the next section's
 * header — or, for the last section, to the end of the page. A subsection is
 * the same kind of band, nested one level inside a section. Collapsing a
 * section lifts its body ink off the sheet and pulls everything below up by
 * the body's height; expanding puts it back. Subsections of a collapsed
 * section are parked inside that hidden body and come back still collapsed
 * if they were collapsed. Ink stays a flat 0–1 stroke list the whole time, so
 * painting, erasing, selection and saving never learn about sections: they
 * only see the current layout.
 *
 * Section edges are `StrokePoint`s. The board remaps every tracked point when
 * the sheet grows, pads or rescales, and by being points the edges ride along.
 * Hidden body ink is stored normalised to its own box (width × height in sheet
 * px at collapse time) so a later sheet resize cannot make it stale. A
 * section's `left` and `width` are the band's left and right edges. Changing
 * either edge copies that pair onto every section. It does not move strokes
 * and does not change the page. Writing that falls outside the band stays
 * where it is. Merging keeps the topmost chosen band and removes every band
 * down through the lowest chosen one, so that one band covers them. The
 * writing is not moved.
 */
import type { StrokePoint } from '../../../src/types'
import { readSectionEdges } from '../../electron/sectionEdges.mjs'
import { WRITE_MARGIN_X } from './noteCanvas'

/** Height of the title band in sheet px (≈ 17 mm on the A4 column). */
export const SECTION_HEADER_PX = 72
/** A subsection header is shorter so it reads as nested inside its section. */
export const SUBSECTION_HEADER_PX = 48
/** Room kept below the lowest stroke of a body so the pen never runs into the next header. */
export const SECTION_BODY_MARGIN_PX = WRITE_MARGIN_X
/** A body never becomes shorter than this when a header is inserted right above another one. */
export const SECTION_MIN_BODY_PX = 144
/**
 * Shortest body the height bar can be dragged to (sheet px). The insert height above is only where a new body
 * starts: the user can make it shorter, down to the ink in it, and an empty body down to this, which still leaves
 * room to grab the bar (16 px tall, drawn just above the edge) below the header.
 */
export const SECTION_RESIZE_MIN_BODY_PX = 32
/** Shortest body kept when a subsection is inserted against the next header. */
export const SUBSECTION_MIN_BODY_PX = 96
/** Narrowest band, as a fraction of the sheet (`width` minus `left`). */
export const SUBSECTION_WIDTH_MIN = 0.28
export const SUBSECTION_WIDTH_MAX = 1
/** Typed title length. Longer text is cut; blank text is the same as no title. */
export const SECTION_TITLE_MAX = 120

export type SectionStroke = { points: StrokePoint[] }

export type HiddenSectionInk<S extends SectionStroke> = {
  /** Sheet px the hidden strokes are normalised against. */
  widthPx: number
  heightPx: number
  /** Body ink, x 0–1 of `widthPx`, y 0–1 of `heightPx` measured from the body top. */
  strokes: S[]
  /**
   * Subsections that lived in this body. Their edges are 0–1 of this box,
   * not of the sheet, so a resize while the parent is collapsed leaves them alone.
   */
  sections: InkSection<S>[]
  /**
   * Pictures placed on the sheet (worksheet ids) whose top edge was inside this
   * body when it folded: they fold away with it and come back on expand. `y` is
   * the picture's top edge, 0–1 of `heightPx` from the body top. Only the place
   * is kept here; the picture itself stays a worksheet of the note.
   */
  pictures?: HiddenSectionPicture[]
  /**
   * Text boxes placed on the sheet (note text field ids) whose top edge was inside this body when it folded, kept
   * like `pictures`: `y` is the box's top edge, 0–1 of `heightPx` from the body top. The box itself, with its text,
   * stays in the note's text fields; only its place while folded is kept here. Older builds ignore the key and show
   * the box at the place it had before the fold.
   */
  textFields?: HiddenSectionTextField[]
  /** The box as it was read, while nobody has unfolded it: `SectionLeftover.key` of what was in it and could not be read. */
  leftoverKey?: string
}

/**
 * Stored handwriting of a section that this app cannot show: `hidden` of an open section or with a box that has no size, or
 * the strokes and bands of a folded body that could not be read. Written back as it was.
 */
export type SectionLeftover = { key: string; hidden: unknown; /** It lay in the readable box of a folded body. */ inBox: boolean }

/** Everything of a stored section list that is not among the sections. The next save has to write it back (`serializeSections`). */
export type SectionLeftovers = { entries: unknown[]; hidden: SectionLeftover[] }

export type HiddenSectionPicture = { id: string; y: number }
export type HiddenSectionTextField = { id: string; y: number }

export type InkSection<S extends SectionStroke = SectionStroke> = {
  id: string
  /** `null` for a section. A subsection names its section; one level only. */
  parentId: string | null
  /**
   * Left edge of the band, 0–1 of the sheet. A new band copies the edges the
   * other bands already share, or 0 when it is the first. Omitted from a save
   * when it is 0. Changing it does not move ink or the page.
   */
  left: number
  /**
   * Right edge of the band, 0–1 of the sheet. A new band copies the edges the
   * other bands already share, or 1 when it is the first. Omitted from a save
   * when it is 1. Changing it does not move ink or the page.
   */
  width: number
  /** Header top edge, 0–1 of the sheet (or of the parent body box while parked). */
  top: StrokePoint
  /** Header bottom edge = body top, 0–1 of the sheet (or of the parent body box while parked). */
  bodyTop: StrokePoint
  collapsed: boolean
  /** Typed title. Empty when the header is still the placeholder or only ink. */
  title: string
  hidden: HiddenSectionInk<S> | null
  /** What was stored in this section and could not be read (`readSections`). */
  leftover?: SectionLeftover
}

export type SheetPx = { width: number; height: number }

/** Visits every stroke the board tracks (live ink, undo/redo snapshots, gesture copies). */
export type TrackedStrokeVisitor<S extends SectionStroke> = (visit: (stroke: S) => void) => void

export const sectionPoint = (x: number, y: number): StrokePoint => ({ x, y, t: 0, pressure: 0, tiltX: 0, tiltY: 0, pointerType: 'section' })

export const strokeTop = (stroke: SectionStroke) => {
  let top = Number.POSITIVE_INFINITY
  for (const point of stroke.points) if (point.y < top) top = point.y
  return top
}

export const strokeBottom = (stroke: SectionStroke) => {
  let bottom = Number.NEGATIVE_INFINITY
  for (const point of stroke.points) if (point.y > bottom) bottom = point.y
  return bottom
}

export const sortSections = <S extends SectionStroke>(sections: readonly InkSection<S>[]) => (
  [...sections].sort((left, right) => left.top.y - right.top.y)
)

/** Index of the section whose header-or-body contains `y`; -1 above the first header. */
export const sectionIndexAt = <S extends SectionStroke>(sections: readonly InkSection<S>[], y: number) => {
  const sorted = sortSections(sections)
  let found = -1
  sorted.forEach((section, index) => { if (y >= section.top.y) found = index })
  return found < 0 ? -1 : sections.indexOf(sorted[found]!)
}

export const isInHeader = <S extends SectionStroke>(section: InkSection<S>, y: number) => y >= section.top.y && y < section.bodyTop.y

/** Next header's top, including a subsection inside this band, or `null` when nothing follows. */
export const nextSectionTop = <S extends SectionStroke>(sections: readonly InkSection<S>[], section: InkSection<S>) => {
  let next: number | null = null
  for (const other of sections) {
    if (other === section || other.top.y < section.bodyTop.y) continue
    if (next === null || other.top.y < next) next = other.top.y
  }
  return next
}

/**
 * Where this band's collapsible body ends: the next sibling, or the next
 * section. A section's own subsections sit inside the body, so they do not
 * end it.
 */
export const nextSpanTop = <S extends SectionStroke>(sections: readonly InkSection<S>[], section: InkSection<S>) => {
  const parentId = section.parentId
  let next: number | null = null
  for (const other of sections) {
    if (other === section || other.top.y < section.bodyTop.y) continue
    if (other.parentId === section.id) continue
    if (parentId === null) {
      if (other.parentId !== null) continue
    } else if (other.parentId !== null && other.parentId !== parentId) {
      continue
    }
    if (next === null || other.top.y < next) next = other.top.y
  }
  return next
}

/** Live strokes whose top lies in the section's body, including ink inside its subsections. */
export const bodyStrokes = <S extends SectionStroke>(strokes: readonly S[], sections: readonly InkSection<S>[], section: InkSection<S>) => {
  const end = nextSpanTop(sections, section) ?? Number.POSITIVE_INFINITY
  return strokes.filter((stroke) => { const top = strokeTop(stroke); return top >= section.bodyTop.y && top < end })
}

export const headerStrokeCount = <S extends SectionStroke>(strokes: readonly S[], section: InkSection<S>) => (
  strokes.reduce((count, stroke) => count + (isInHeader(section, strokeTop(stroke)) ? 1 : 0), 0)
)

/**
 * Where the body ends for a collapse, 0–1 of the sheet: the next header, or for
 * the last section the lowest body stroke plus the write margin. A last section
 * without ink has a zero-height body — collapsing it only flips the arrow.
 */
export const collapsibleBodyEnd = <S extends SectionStroke>(strokes: readonly S[], sections: readonly InkSection<S>[], section: InkSection<S>, sheet: SheetPx) => {
  const next = nextSpanTop(sections, section)
  if (next !== null) return next
  let lowest = section.bodyTop.y
  for (const stroke of bodyStrokes(strokes, sections, section)) lowest = Math.max(lowest, strokeBottom(stroke))
  for (const other of sections) {
    if (other.parentId !== section.id || other.top.y < section.bodyTop.y) continue
    lowest = Math.max(lowest, other.bodyTop.y)
  }
  return lowest === section.bodyTop.y ? section.bodyTop.y : lowest + SECTION_BODY_MARGIN_PX / sheet.height
}

/**
 * The height a page of `pageHeight` px needs after a section step: down to the lowest head on it, for one below the page is out
 * of reach. `sheetHeight`: the px the edges are fractions of. Rounded as on the tablet (InkSections.kt), so that both save the
 * same page: a hair of floating point is no px more, and a page that reaches its head stays as it is.
 */
export const pageHeightForHeads = <S extends SectionStroke>(sections: readonly InkSection<S>[], sheetHeight: number, pageHeight: number) => {
  const lowest = sections.reduce((end, section) => Math.max(end, section.bodyTop.y), 0) * sheetHeight
  return lowest > pageHeight + 1e-3 ? Math.ceil(lowest - 1e-6) : pageHeight
}

/** Index among sections only. A subsection does not take a heading slot. */
export const topLevelSectionIndex = <S extends SectionStroke>(sections: readonly InkSection<S>[], id: string) => (
  sortSections(sections).filter((section) => section.parentId === null).findIndex((section) => section.id === id)
)

/** Cuts to `SECTION_TITLE_MAX` UTF-16 units without leaving half a surrogate pair (an emoji) at the cut. */
const clipSectionTitle = (title: string) => {
  const clipped = title.slice(0, SECTION_TITLE_MAX)
  const last = clipped.charCodeAt(clipped.length - 1)
  return last >= 0xd800 && last <= 0xdbff ? clipped.slice(0, -1) : clipped
}

/** A saved or pasted title: no control characters, no surrounding space, capped. */
export const readSectionTitle = (value: unknown) => {
  if (typeof value !== 'string') return ''
  return clipSectionTitle(value.replace(/[\u0000-\u001f\u007f]/g, '').trim())
}

/** Keeps a right edge inside the limits. Anything else is the sheet's right edge. */
export const clampSectionWidth = (value: unknown) => {
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(parsed)) return 1
  return Math.min(SUBSECTION_WIDTH_MAX, Math.max(SUBSECTION_WIDTH_MIN, parsed))
}

/** Keeps a left edge on the sheet and at least the minimum span away from `right`. Anything else is the sheet's left edge. */
export const clampSectionLeft = (value: unknown, right: number) => {
  const edge = Number.isFinite(right) ? right : SUBSECTION_WIDTH_MAX
  const maxLeft = Math.max(0, edge - SUBSECTION_WIDTH_MIN)
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(parsed)) return 0
  return Math.min(maxLeft, Math.max(0, parsed))
}

/**
 * Keeps a band at least the minimum span wide by moving its right edge out (the left edge stays on its ink); when
 * that would pass the sheet's right edge the band is the last minimum span of the sheet. Android: `fitSectionEdges`.
 */
export const fitSectionRight = (left: number, requested: number) => {
  const minRight = left + SUBSECTION_WIDTH_MIN
  if (minRight >= SUBSECTION_WIDTH_MAX) return { left: SUBSECTION_WIDTH_MAX - SUBSECTION_WIDTH_MIN, width: SUBSECTION_WIDTH_MAX }
  const width = Math.max(clampSectionWidth(requested), minRight)
  // `width - MIN` is how a reload clamps the left edge: taking it here keeps a save → load → save bit-identical.
  return { left: Math.min(left, width - SUBSECTION_WIDTH_MIN), width }
}

const fitSectionLeft = (requested: number, width: number) => {
  const right = clampSectionWidth(width)
  return { left: clampSectionLeft(requested, right), width: right }
}

/**
 * Sets one band's right edge. The left edge stays unless the span would
 * become shorter than the minimum. No stroke moves and the sheet size is
 * left untouched — the note text is not part of this.
 */
export const applySectionWidth = <S extends SectionStroke>(section: InkSection<S>, width: number) => {
  const fitted = fitSectionRight(Number.isFinite(section.left) ? section.left : 0, width)
  section.left = fitted.left
  section.width = fitted.width
  return section.width
}

const writeSectionEdges = <S extends SectionStroke>(section: InkSection<S>, left: number, width: number, changed: { value: boolean }) => {
  if (section.left !== left || section.width !== width) changed.value = true
  section.left = left
  section.width = width
  const nested = section.hidden?.sections
  if (nested) for (const child of nested) writeSectionEdges(child, left, width, changed)
}

/**
 * Copies one left edge and one right edge onto every section, including
 * bands parked inside a collapsed body. Strokes and the page stay put.
 * `width` is the right edge. Passing only one side keeps the other side of
 * `id` and stops at the minimum span.
 */
export const applySharedSectionEdges = <S extends SectionStroke>(
  sections: readonly InkSection<S>[],
  id: string,
  patch: { left?: number; width?: number },
) => {
  const sample = sections.find((section) => section.id === id)
  if (!sample) return { left: 0, width: 1, changed: false }
  let left = Number.isFinite(sample.left) ? sample.left : 0
  let width = clampSectionWidth(sample.width)
  if (patch.width !== undefined) {
    const fitted = fitSectionRight(left, patch.width)
    left = fitted.left
    width = fitted.width
  }
  if (patch.left !== undefined) {
    const fitted = fitSectionLeft(patch.left, width)
    left = fitted.left
    width = fitted.width
  }
  const changed = { value: false }
  for (const section of sections) writeSectionEdges(section, left, width, changed)
  return { left, width, changed: changed.value }
}

export type SectionMergePlan = {
  /** The topmost chosen band. It stays, and its body then covers the removed bands. */
  keeperId: string
  /** Bands whose headers lie below the keeper and above the end of the lowest chosen band. */
  removeIds: string[]
}

/**
 * Plans a merge of the named bands. The topmost one stays. Every band from
 * just under it through the end of the lowest named band is removed, including
 * a band that was not named, so the keeper covers the whole run. Strokes and
 * the page are not touched. Fewer than two live bands returns `null`.
 * A collapsed band stays in the plan; the caller opens it before dropping it
 * so its hidden ink is not thrown away with the band.
 */
export const planMergeSections = <S extends SectionStroke>(
  sections: readonly InkSection<S>[],
  ids: readonly string[],
): SectionMergePlan | null => {
  const wanted = new Set(ids)
  const selected = sections.filter((section) => wanted.has(section.id))
  if (selected.length < 2) return null
  let keeper = selected[0]!
  let lowest = selected[0]!
  for (const section of selected) {
    if (section.top.y < keeper.top.y) keeper = section
    if (section.top.y >= lowest.top.y) lowest = section
  }
  if (keeper === lowest) return null
  const end = nextSpanTop(sections, lowest) ?? Number.POSITIVE_INFINITY
  const removeIds = sections
    .filter((section) => section !== keeper && section.top.y > keeper.top.y && section.top.y < end)
    .map((section) => section.id)
  return removeIds.length ? { keeperId: keeper.id, removeIds } : null
}

/** Drops merged bands. Children of a dropped band go too. Section objects that stay are not copied and no stroke is moved. */
export const sectionsAfterMerge = <S extends SectionStroke>(
  sections: readonly InkSection<S>[],
  removeIds: readonly string[],
) => {
  const drop = new Set(removeIds)
  let grew = true
  while (grew) {
    grew = false
    for (const section of sections) {
      if (drop.has(section.id) || !section.parentId || !drop.has(section.parentId)) continue
      drop.add(section.id)
      grew = true
    }
  }
  return sections.filter((section) => !drop.has(section.id))
}

/**
 * Moves every tracked stroke whose top is at or below `boundary` by `delta`
 * (both 0–1 of the sheet) and every section edge at or below it. Points are
 * mutated in place exactly once even when live ink and history snapshots share
 * them, so undo after the move lands where the ink is now.
 */
export const shiftFrom = <S extends SectionStroke>(
  boundary: number,
  delta: number,
  sections: readonly InkSection<S>[],
  forEachTrackedStroke: TrackedStrokeVisitor<S>,
  skip: { strokes?: ReadonlySet<S>; edges?: ReadonlySet<StrokePoint> } = {},
) => {
  if (delta === 0) return
  const seen = new Set<StrokePoint>()
  forEachTrackedStroke((stroke) => {
    if (skip.strokes?.has(stroke) || strokeTop(stroke) < boundary) return
    for (const point of stroke.points) {
      if (seen.has(point)) continue
      seen.add(point)
      point.y += delta
    }
  })
  for (const section of sections) {
    for (const edge of [section.top, section.bodyTop]) {
      if (seen.has(edge) || skip.edges?.has(edge) || edge.y < boundary) continue
      seen.add(edge)
      edge.y += delta
    }
  }
}

export type InsertSectionPlan<S extends SectionStroke> = {
  /** The new section, on the sheet as it is before the grow. Track it before growing so its edges ride along. */
  section: InkSection<S>
  /** Sheet px the page has to grow by before the shift is applied. */
  growPx: number
}

/**
 * Plans a header at `y` (0–1 of the current sheet). The page grows by the header
 * height — plus whatever keeps the new body from being squeezed to nothing
 * against a header right below — and everything from `y` down moves by that.
 * Returns `null` when `y` lands inside an existing header.
 */
export const planInsertSection = <S extends SectionStroke>(
  sections: readonly InkSection<S>[],
  y: number,
  sheet: SheetPx,
  id: string,
  options?: { nested?: boolean },
): InsertSectionPlan<S> | null => {
  if (sections.some((section) => isInHeader(section, y))) return null
  const nested = options?.nested === true
  let parentId: string | null = null
  let headerPx = SECTION_HEADER_PX
  let minBodyPx = SECTION_MIN_BODY_PX
  if (nested) {
    const index = sectionIndexAt(sections, y)
    const host = index < 0 ? null : sections[index]
    if (!host) return null
    parentId = host.parentId ?? host.id
    const parent = sections.find((section) => section.id === parentId) ?? null
    if (!parent || parent.parentId !== null || parent.collapsed) return null
    if (y < parent.bodyTop.y) return null
    const spanEnd = nextSpanTop(sections, parent)
    if (spanEnd !== null && y >= spanEnd) return null
    headerPx = SUBSECTION_HEADER_PX
    minBodyPx = SUBSECTION_MIN_BODY_PX
  }
  const yPx = y * sheet.height
  let growPx = headerPx
  let nextPx: number | null = null
  for (const section of sections) {
    const topPx = section.top.y * sheet.height
    if (topPx >= yPx && (nextPx === null || topPx < nextPx)) nextPx = topPx
  }
  if (nextPx !== null) {
    const bodyPx = nextPx - yPx
    if (bodyPx < minBodyPx) growPx += minBodyPx - bodyPx
  }
  const adopted = (parentId ? sections.find((section) => section.id === parentId) : undefined) ?? sections[0]
  const width = adopted ? clampSectionWidth(adopted.width) : 1
  const left = adopted ? clampSectionLeft(adopted.left, width) : 0
  return {
    growPx,
    section: {
      id,
      parentId,
      left,
      width,
      top: sectionPoint(0, y),
      bodyTop: sectionPoint(0, y + headerPx / sheet.height),
      collapsed: false,
      title: '',
      hidden: null,
    },
  }
}

/**
 * Applies a planned insert on the grown sheet: everything from the new header
 * down (the new section's own edges excepted) moves by the grow. `sections`
 * must already contain the new section.
 */
export const insertSection = <S extends SectionStroke>(
  plan: InsertSectionPlan<S>,
  sections: readonly InkSection<S>[],
  sheet: SheetPx,
  forEachTrackedStroke: TrackedStrokeVisitor<S>,
) => {
  const { section } = plan
  shiftFrom(section.top.y, plan.growPx / sheet.height, sections, forEachTrackedStroke, { edges: new Set([section.top, section.bodyTop]) })
  if (section.parentId !== null) return
  // A section inserted through an existing body takes the subsections that
  // landed inside it, so they collapse and expand with their new parent.
  const spanEnd = nextSpanTop(sections, section)
  for (const other of sections) {
    if (other === section || other.parentId === null || other.top.y < section.bodyTop.y) continue
    if (spanEnd !== null && other.top.y >= spanEnd) continue
    other.parentId = section.id
  }
}

export type CollapsePlan<S extends SectionStroke> = {
  section: InkSection<S>
  hiddenStrokes: S[]
  /** Body height in sheet px; the page shrinks by this after the shift. */
  hiddenPx: number
  bodyEnd: number
}

export const planCollapse = <S extends SectionStroke>(strokes: readonly S[], sections: readonly InkSection<S>[], section: InkSection<S>, sheet: SheetPx): CollapsePlan<S> | null => {
  if (section.collapsed) return null
  const bodyEnd = collapsibleBodyEnd(strokes, sections, section, sheet)
  return {
    section,
    hiddenStrokes: bodyStrokes(strokes, sections, section),
    hiddenPx: Math.max(0, (bodyEnd - section.bodyTop.y) * sheet.height),
    bodyEnd,
  }
}

/**
 * Executes a collapse on the current sheet: body strokes are lifted into the
 * section (normalised to the body box), everything from the body end down moves
 * up. Returns the live strokes without the hidden ones. The caller shrinks the
 * page by `plan.hiddenPx` afterwards.
 */
export const collapseSection = <S extends SectionStroke>(
  plan: CollapsePlan<S>,
  strokes: readonly S[],
  sections: readonly InkSection<S>[],
  sheet: SheetPx,
  forEachTrackedStroke: TrackedStrokeVisitor<S>,
  cloneStroke: (stroke: S, points: StrokePoint[]) => S,
): S[] => {
  const { section, hiddenStrokes, hiddenPx, bodyEnd } = plan
  const hiddenSet = new Set(hiddenStrokes)
  const box = { widthPx: sheet.width, heightPx: Math.max(1, hiddenPx) }
  const bodyTopPx = section.bodyTop.y * sheet.height
  const live = sections as InkSection<S>[]
  const parked: InkSection<S>[] = []
  for (let index = live.length - 1; index >= 0; index -= 1) {
    const other = live[index]!
    if (other.parentId !== section.id || other.top.y < section.bodyTop.y || other.top.y >= bodyEnd) continue
    parked.push(other)
    live.splice(index, 1)
  }
  parked.reverse()
  for (const child of parked) {
    child.top = sectionPoint(0, (child.top.y * sheet.height - bodyTopPx) / box.heightPx)
    child.bodyTop = sectionPoint(0, (child.bodyTop.y * sheet.height - bodyTopPx) / box.heightPx)
  }
  section.hidden = {
    ...box,
    strokes: hiddenStrokes.map((stroke) => cloneStroke(stroke, stroke.points.map((point) => ({
      ...point,
      x: point.x,
      y: (point.y * sheet.height - bodyTopPx) / box.heightPx,
    })))),
    sections: parked,
  }
  section.collapsed = true
  // Edges sitting exactly on the body end (the next header) land exactly on this
  // body top, not a floating-point hair away: the expand shifts from that edge.
  const seam = sections.flatMap((other) => [other.top, other.bodyTop]).filter((edge) => edge !== section.bodyTop && edge.y === bodyEnd)
  shiftFrom(bodyEnd, -hiddenPx / sheet.height, sections, forEachTrackedStroke, { strokes: hiddenSet })
  for (const edge of seam) edge.y = section.bodyTop.y
  return strokes.filter((stroke) => !hiddenSet.has(stroke))
}

/**
 * Executes an expand on a sheet that the caller has already grown by
 * `section.hidden.heightPx`: everything from the body top down moves by that
 * height and the hidden ink returns to the body. Returns the live strokes with
 * the restored ones appended.
 */
export const expandSection = <S extends SectionStroke>(
  strokes: readonly S[],
  sections: readonly InkSection<S>[],
  section: InkSection<S>,
  sheet: SheetPx,
  forEachTrackedStroke: TrackedStrokeVisitor<S>,
  cloneStroke: (stroke: S, points: StrokePoint[]) => S,
): S[] => {
  const hidden = section.hidden
  const parked = hidden?.sections ?? []
  section.collapsed = false
  section.hidden = null
  if (!hidden) return [...strokes]
  // The body top itself sits on the boundary and stays; everything else from there down moves.
  shiftFrom(section.bodyTop.y, hidden.heightPx / sheet.height, sections, forEachTrackedStroke, { edges: new Set([section.bodyTop]) })
  const bodyTopPx = section.bodyTop.y * sheet.height
  const restored = hidden.strokes.map((stroke) => cloneStroke(stroke, stroke.points.map((point) => ({
    ...point,
    x: point.x * hidden.widthPx / sheet.width,
    y: (bodyTopPx + point.y * hidden.heightPx) / sheet.height,
  }))))
  const live = sections as InkSection<S>[]
  for (const child of parked) {
    const fromBox = (y: number) => (hidden.heightPx > 0 ? (bodyTopPx + y * hidden.heightPx) / sheet.height : section.bodyTop.y)
    child.top = sectionPoint(0, fromBox(child.top.y))
    child.bodyTop = sectionPoint(0, fromBox(child.bodyTop.y))
    live.push(child)
  }
  return [...strokes, ...restored]
}

/**
 * Paper inserted on the left (`padX` sheet px) while sections are collapsed. Their hidden ink is x 0–1 of the sheet
 * width at the fold (`widthPx`), so an expand after the pad put it back `padX` too far left. Widening the hidden box
 * by the pad and moving its strokes right keeps the stored format and the ink on its paper. Mutates in place, like
 * the other section edits; returns whether anything moved. Android: `keepHiddenSectionInkOnPage` (InkSections.kt).
 */
export const keepHiddenSectionInkOnPage = <S extends SectionStroke>(sections: readonly InkSection<S>[], padX: number): boolean => {
  if (!(padX > 0) || !Number.isFinite(padX)) return false
  let moved = false
  const visit = (list: readonly InkSection<S>[]) => {
    for (const section of list) {
      const hidden = section.hidden
      if (!hidden || !(hidden.widthPx > 0)) continue
      const width = hidden.widthPx + padX
      for (const stroke of hidden.strokes) {
        for (const point of stroke.points) {
          if (Number.isFinite(point.x)) point.x = (point.x * hidden.widthPx + padX) / width
        }
      }
      hidden.widthPx = width
      moved = true
      visit(hidden.sections)
    }
  }
  visit(sections)
  return moved
}

/**
 * A page grow on the x axis (a left pad, or a different painted width) re-normalises every stroke so the ink
 * stays on its paper pixel: x' = (x * prev + pad) / next. The band edges are fractions of the same sheet, so they
 * take the same map, or the bands slide with the new sheet while the ink and text boxes stay put (the first pen
 * stroke near the left edge moved the section to the left). An edge stored exactly at the sheet's edge (left 0,
 * right 1) is the untouched full width and stays on the sheet's edge, so a full-width band reaches the paper's edge on
 * every window; only a narrowed edge follows the ink. Bands parked in a collapsed body share the edges.
 * Mutates in place; returns whether anything moved. Android: `keepSectionEdgesOnPage` (InkSections.kt).
 */
export const keepSectionEdgesOnPage = <S extends SectionStroke>(
  sections: readonly InkSection<S>[],
  map: { prev: number; next: number; pad: number },
): boolean => {
  if (!(map.prev > 0) || !(map.next > 0) || !Number.isFinite(map.pad)) return false
  let moved = false
  const remap = (value: number) => (value * map.prev + map.pad) / map.next
  const visit = (list: readonly InkSection<S>[]) => {
    for (const section of list) {
      const left = Number.isFinite(section.left) ? section.left : 0
      const right = Number.isFinite(section.width) ? section.width : 1
      // A narrow band can end up under the minimum span of a wider sheet: the left edge stays on its ink and the
      // right edge is pushed out to the minimum, which is what a reload of the saved edges would show anyway.
      const fitted = fitSectionRight(left === 0 ? 0 : Math.max(0, remap(left)), right === 1 ? 1 : remap(right))
      const nextLeft = fitted.left
      const nextRight = fitted.width
      if (Math.abs(nextLeft - left) > 1e-9 || Math.abs(nextRight - right) > 1e-9) moved = true
      section.left = nextLeft
      section.width = nextRight
      if (section.hidden) visit(section.hidden.sections)
    }
  }
  visit(sections)
  return moved
}

export type RoomPlan<S extends SectionStroke> = {
  /** Sheet px the page grows by; everything from the next header down moves by it. */
  growPx: number
  /** The section right below; after the grow its `top` is the shift boundary. */
  next: InkSection<S>
}

/**
 * After a stroke lands in an expanded section that has another section below,
 * the body grows so the pen keeps a write margin before the next header.
 */
export const planBodyRoom = <S extends SectionStroke>(stroke: S, sections: readonly InkSection<S>[], sheet: SheetPx): RoomPlan<S> | null => {
  const top = strokeTop(stroke)
  const index = sectionIndexAt(sections, top)
  if (index < 0) return null
  const section = sections[index]!
  if (section.collapsed || top < section.bodyTop.y) return null
  const nextTop = nextSectionTop(sections, section)
  if (nextTop === null) return null
  const next = sections.find((other) => other !== section && other.top.y === nextTop)
  if (!next) return null
  const bottomPx = strokeBottom(stroke) * sheet.height
  const endPx = nextTop * sheet.height
  const growPx = Math.ceil(bottomPx + SECTION_BODY_MARGIN_PX - endPx)
  return growPx > 0 ? { growPx, next } : null
}

/** Applies a room plan on the grown sheet. */
export const growBodyRoom = <S extends SectionStroke>(
  plan: RoomPlan<S>,
  sections: readonly InkSection<S>[],
  sheet: SheetPx,
  forEachTrackedStroke: TrackedStrokeVisitor<S>,
) => {
  shiftFrom(plan.next.top.y, plan.growPx / sheet.height, sections, forEachTrackedStroke)
}

export type ResizePlan<S extends SectionStroke> = {
  /** Sheet px the body gets taller (positive) or shorter (negative). Everything from the next header down moves by it. */
  deltaPx: number
  /** The header right below the body; its `top` is the shift boundary. */
  next: InkSection<S>
}

/**
 * Sheet px a body can shrink to at least: the lowest ink (or picture stand-in)
 * in the body plus the write margin, never below `SECTION_RESIZE_MIN_BODY_PX`,
 * and never above the height the body has now (a body that is already short is
 * not forced taller). Ink that starts in the header and reaches into the body
 * counts too, so a shrink never runs the next header into it.
 */
export const minBodyHeightPx = <S extends SectionStroke>(strokes: readonly S[], sections: readonly InkSection<S>[], section: InkSection<S>, sheet: SheetPx) => {
  const next = nextSectionTop(sections, section)
  if (next === null) return 0
  const start = section.bodyTop.y
  let lowest = start
  for (const stroke of strokes) {
    const top = strokeTop(stroke)
    if (top >= section.top.y && top < next) lowest = Math.max(lowest, strokeBottom(stroke))
  }
  const contentPx = lowest > start ? (lowest - start) * sheet.height + SECTION_BODY_MARGIN_PX : 0
  return Math.min((next - start) * sheet.height, Math.max(contentPx, SECTION_RESIZE_MIN_BODY_PX))
}

/**
 * Plans moving the bottom edge of an expanded body (the next header's top) to
 * `endY`, 0–1 of the sheet. A drag below the lowest ink gives room; a drag up
 * stops at the ink. Returns `null` when nothing changes.
 */
export const planBodyResize = <S extends SectionStroke>(
  strokes: readonly S[],
  sections: readonly InkSection<S>[],
  section: InkSection<S>,
  endY: number,
  sheet: SheetPx,
  maxGrowPx = Number.POSITIVE_INFINITY,
  /** `minBodyHeightPx` for these strokes and sections, when the caller already has it (a drag asks on every move). */
  knownMinBodyPx?: number,
): ResizePlan<S> | null => {
  if (section.collapsed) return null
  const nextTop = nextSectionTop(sections, section)
  if (nextTop === null) return null
  const next = sections.find((other) => other !== section && other.top.y === nextTop)
  if (!next) return null
  const bodyPx = (nextTop - section.bodyTop.y) * sheet.height
  const wantedPx = (endY - section.bodyTop.y) * sheet.height
  const targetPx = Math.min(bodyPx + Math.max(0, maxGrowPx), Math.max(knownMinBodyPx ?? minBodyHeightPx(strokes, sections, section, sheet), wantedPx))
  const deltaPx = Math.round(targetPx - bodyPx)
  return deltaPx === 0 ? null : { deltaPx, next }
}

/**
 * Applies a resize plan. A taller body expects the sheet to be grown by
 * `deltaPx` first (the remap keeps every tracked point on its paper pixel);
 * a shorter body is applied on the old sheet, and the caller shrinks it after.
 * Ink and headers above the next header stay put; everything below moves.
 */
export const applyBodyResize = <S extends SectionStroke>(
  plan: ResizePlan<S>,
  sections: readonly InkSection<S>[],
  sheet: SheetPx,
  forEachTrackedStroke: TrackedStrokeVisitor<S>,
) => {
  shiftFrom(plan.next.top.y, plan.deltaPx / sheet.height, sections, forEachTrackedStroke)
  // A head raised to the top of the page is exactly there, not a rounding away from it.
  if (plan.deltaPx < 0 && plan.next.top.y < 1e-9) plan.next.top.y = 0
}

/**
 * The highest place (smallest y, 0–1 of the sheet) a header can move up to
 * without covering anything: the body above keeps its ink and its minimum
 * height, and the top header stops a write margin below the ink above it.
 * Equals the current top when there is no room.
 */
export const sectionRaiseLimit = <S extends SectionStroke>(strokes: readonly S[], sections: readonly InkSection<S>[], section: InkSection<S>, sheet: SheetPx) => {
  const top = section.top.y
  let above: InkSection<S> | null = null
  for (const other of sections) {
    if (other.top.y < top && (!above || other.top.y > above.top.y)) above = other
  }
  if (above) {
    if (above.collapsed) return top
    return Math.min(top, above.bodyTop.y + minBodyHeightPx(strokes, sections, above, sheet) / sheet.height)
  }
  let lowest: number | null = null
  for (const stroke of strokes) {
    if (strokeTop(stroke) < top) lowest = Math.max(lowest ?? 0, strokeBottom(stroke))
  }
  return Math.min(top, lowest === null ? 0 : lowest + SECTION_BODY_MARGIN_PX / sheet.height)
}

/**
 * Plans moving a header up to `topY` into the free room above it. The header
 * and everything below it move together; apply it with `applyBodyResize` and
 * shrink the page afterwards. Returns `null` when there is nothing to move.
 */
export const planSectionRaise = <S extends SectionStroke>(
  strokes: readonly S[],
  sections: readonly InkSection<S>[],
  section: InkSection<S>,
  topY: number,
  sheet: SheetPx,
  /** `sectionRaiseLimit` when the caller already has it (a drag asks on every move). */
  knownLimit?: number,
): ResizePlan<S> | null => {
  const limit = knownLimit ?? sectionRaiseLimit(strokes, sections, section, sheet)
  const targetY = Math.max(limit, topY)
  const topPx = section.top.y * sheet.height
  // Whole px, but the last step ends exactly at the top of the page and never above it.
  const deltaPx = targetY <= 0 ? -topPx : Math.max(-topPx, Math.round(targetY * sheet.height - topPx))
  return deltaPx < 0 ? { deltaPx, next: section } : null
}

export type SectionSpan = { start: number; end: number }

const siblingBands = <S extends SectionStroke>(sections: readonly InkSection<S>[], parentId: string | null) => (
  sortSections(sections).filter((section) => section.parentId === parentId)
)

/**
 * The band this section occupies among its siblings. A section that has
 * another below it runs up to that header. The last one runs through its ink
 * and the write margin, not through the empty page under it.
 */
export const sectionBlockSpan = <S extends SectionStroke>(
  strokes: readonly S[],
  sections: readonly InkSection<S>[],
  section: InkSection<S>,
  sheet: SheetPx,
  nextTop: number | null,
): SectionSpan => {
  const start = section.top.y
  const end = nextTop === null
    ? Math.max(section.bodyTop.y, collapsibleBodyEnd(strokes, sections, section, sheet))
    : nextTop
  return { start, end: Math.max(end, section.bodyTop.y) }
}

/** Where `sectionId` sits among its siblings, and the span of each sibling. */
export const sectionMoveLayout = <S extends SectionStroke>(
  strokes: readonly S[],
  sections: readonly InkSection<S>[],
  sectionId: string,
  sheet: SheetPx,
) => {
  const section = sections.find((entry) => entry.id === sectionId)
  if (!section) return null
  const siblings = siblingBands(sections, section.parentId)
  const fromIndex = siblings.findIndex((entry) => entry.id === sectionId)
  if (fromIndex < 0) return null
  const spans = siblings.map((entry, index) => sectionBlockSpan(
    strokes,
    sections,
    entry,
    sheet,
    index + 1 < siblings.length ? siblings[index + 1]!.top.y : null,
  ))
  return { fromIndex, spans }
}

/**
 * Final sibling index while dragging. `y` is 0–1 of the sheet. Siblings whose
 * middle is above the pointer count as already passed.
 */
export const sectionDropIndex = (spans: readonly SectionSpan[], fromIndex: number, y: number) => {
  let index = 0
  for (let cursor = 0; cursor < spans.length; cursor += 1) {
    if (cursor === fromIndex) continue
    const span = spans[cursor]!
    if (y > (span.start + span.end) / 2) index += 1
  }
  return index
}

/** Sheet fraction where the moved band will start, or `null` when the order would not change. */
export const sectionReorderMark = (spans: readonly SectionSpan[], fromIndex: number, toIndex: number) => {
  if (toIndex === fromIndex || toIndex < 0 || toIndex >= spans.length) return null
  return toIndex < fromIndex ? spans[toIndex]!.start : spans[toIndex]!.end
}

export type SectionDrag<S extends SectionStroke> =
  | { kind: 'reorder'; toIndex: number }
  | { kind: 'raise'; plan: ResizePlan<S> }

/**
 * What dropping a dragged header does. `pointerY` is the pointer and `topY`
 * where the header's top would land (both 0–1 of the sheet). Dropped into the
 * free room above it, the section moves there. Dragged further up, past the
 * middle of a sibling, it swaps places with it. Downwards it only reorders.
 */
export const planSectionDrag = <S extends SectionStroke>(
  strokes: readonly S[],
  sections: readonly InkSection<S>[],
  sectionId: string,
  pointerY: number,
  topY: number,
  sheet: SheetPx,
  knownLimit?: number,
): SectionDrag<S> | null => {
  const section = sections.find((entry) => entry.id === sectionId)
  const layout = sectionMoveLayout(strokes, sections, sectionId, sheet)
  if (!section || !layout) return null
  const toIndex = sectionDropIndex(layout.spans, layout.fromIndex, pointerY)
  if (toIndex > layout.fromIndex) return { kind: 'reorder', toIndex }
  const limit = knownLimit ?? sectionRaiseLimit(strokes, sections, section, sheet)
  const plan = planSectionRaise(strokes, sections, section, topY, sheet, limit)
  // A header height of overshoot still means "as far up as it goes".
  const slack = section.bodyTop.y - section.top.y
  if (toIndex < layout.fromIndex && (!plan || topY < limit - slack)) return { kind: 'reorder', toIndex }
  return plan ? { kind: 'raise', plan } : null
}

const shiftOwnedPoints = (points: readonly StrokePoint[], delta: number, seen: Set<StrokePoint>) => {
  if (delta === 0) return
  for (const point of points) {
    if (seen.has(point)) continue
    seen.add(point)
    point.y += delta
  }
}

/**
 * Moves a section to `toIndex` among its siblings (0 is the top). The header,
 * the body ink, and any subsections move together. Ink above the group, and
 * the empty page below the last band, stay put. The sheet size does not change.
 * Returns false when the section is missing, alone, or already there.
 */
export const reorderSection = <S extends SectionStroke>(
  strokes: readonly S[],
  sections: readonly InkSection<S>[],
  sectionId: string,
  toIndex: number,
  sheet: SheetPx,
  forEachTrackedStroke: TrackedStrokeVisitor<S>,
) => {
  const layout = sectionMoveLayout(strokes, sections, sectionId, sheet)
  if (!layout || layout.spans.length < 2) return false
  const target = Math.max(0, Math.min(layout.spans.length - 1, Math.round(toIndex)))
  if (target === layout.fromIndex) return false
  const { spans, fromIndex } = layout
  for (let index = 0; index < spans.length; index += 1) {
    const span = spans[index]!
    if (!(span.end > span.start)) return false
    if (index > 0 && span.start < spans[index - 1]!.end - 1e-6) return false
  }
  const section = sections.find((entry) => entry.id === sectionId)!
  const siblings = siblingBands(sections, section.parentId)
  const order = siblings.map((_, index) => index)
  const [moved] = order.splice(fromIndex, 1)
  order.splice(target, 0, moved!)
  let cursor = spans[0]!.start
  const deltas = spans.map(() => 0)
  for (const index of order) {
    deltas[index] = cursor - spans[index]!.start
    cursor += spans[index]!.end - spans[index]!.start
  }
  const seen = new Set<StrokePoint>()
  const deltaAt = (y: number) => {
    for (let index = 0; index < spans.length; index += 1) {
      const span = spans[index]!
      if (y >= span.start && y < span.end) return deltas[index]!
    }
    return 0
  }
  forEachTrackedStroke((stroke) => {
    shiftOwnedPoints(stroke.points, deltaAt(strokeTop(stroke)), seen)
  })
  for (let index = 0; index < siblings.length; index += 1) {
    const delta = deltas[index]!
    if (delta === 0) continue
    const span = spans[index]!
    const root = siblings[index]!
    for (const entry of sections) {
      if (entry !== root && (entry.top.y < span.start || entry.top.y >= span.end)) continue
      shiftOwnedPoints([entry.top, entry.bodyTop], delta, seen)
    }
  }
  return true
}

export type SerializedSection = {
  id: string
  top: number
  bodyTop: number
  collapsed: boolean
  parentId?: string
  /** Omitted when the band starts at the sheet's left edge, so older drawings stay valid. */
  left?: number
  width?: number
  /** Omitted when the band has no typed title, so older drawings stay valid. */
  title?: string
  hidden: { widthPx: number; heightPx: number; strokes: unknown[]; sections?: SerializedSection[]; pictures?: HiddenSectionPicture[]; textFields?: HiddenSectionTextField[] } | null
}

const readHiddenPlaces = (value: unknown, idPattern: RegExp): { id: string; y: number }[] => {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const places: { id: string; y: number }[] = []
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') continue
    const { id, y } = entry as { id?: unknown; y?: unknown }
    if (typeof id !== 'string' || !idPattern.test(id) || seen.has(id)) continue
    if (typeof y !== 'number' || !Number.isFinite(y)) continue
    seen.add(id)
    places.push({ id, y: Math.min(1, Math.max(0, y)) })
  }
  return places
}

/** Picture places of a folded body as saved; anything malformed is dropped (the picture then simply shows). */
export const readHiddenPictures = (value: unknown): HiddenSectionPicture[] => readHiddenPlaces(value, /^[a-zA-Z0-9_-]{1,96}$/u)

/** Text box places of a folded body as saved (ids as `noteTextField.ts` allows them); a malformed one is dropped and its box simply shows. */
export const readHiddenTextFields = (value: unknown): HiddenSectionTextField[] => readHiddenPlaces(value, /^[a-zA-Z0-9._-]{1,96}$/u)

/** Worksheet ids of every picture folded away in these sections, nested subsections included. */
export const hiddenSectionPictureIds = <S extends SectionStroke>(sections: readonly InkSection<S>[]): string[] => {
  const ids: string[] = []
  const walk = (list: readonly InkSection<S>[]) => {
    for (const section of list) {
      if (!section.hidden) continue
      for (const picture of section.hidden.pictures ?? []) ids.push(picture.id)
      walk(section.hidden.sections)
    }
  }
  walk(sections)
  return ids
}

/** Ids of every text box folded away in these sections, nested subsections included. */
export const hiddenSectionTextFieldIds = <S extends SectionStroke>(sections: readonly InkSection<S>[]): string[] => {
  const ids: string[] = []
  const walk = (list: readonly InkSection<S>[]) => {
    for (const section of list) {
      if (!section.hidden) continue
      for (const field of section.hidden.textFields ?? []) ids.push(field.id)
      walk(section.hidden.sections)
    }
  }
  walk(sections)
  return ids
}

const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])
/** Something else where a list belongs: nobody reads it, it is kept as one entry of that list. */
const misplaced = (value: unknown): unknown[] => (value === null || value === undefined || Array.isArray(value) ? [] : [value])

/** The leftover of a section still has its place there: it was not folded or unfolded since it was read. */
const leftoverInPlace = <S extends SectionStroke>(section: InkSection<S>) => (
  section.leftover && (section.leftover.inBox ? section.hidden?.leftoverKey === section.leftover.key : section.hidden === null) ? section.leftover : null
)

const serializeOne = <S extends SectionStroke>(section: InkSection<S>): SerializedSection => {
  // As every reader takes them: older versions leave out a section whose head is above the page.
  const edges = readSectionEdges(section.top.y, section.bodyTop.y) ?? { top: section.top.y, bodyTop: section.bodyTop.y }
  const leftover = leftoverInPlace(section)
  const unread = leftover?.inBox && isObject(leftover.hidden) ? leftover.hidden : null
  const nested = section.hidden ? [...sortSections(section.hidden.sections).map(serializeOne), ...listOf(unread?.sections) as SerializedSection[]] : []
  return {
  id: section.id,
  ...edges,
  collapsed: section.collapsed,
  ...(section.parentId ? { parentId: section.parentId } : {}),
  ...(section.left ? { left: section.left } : {}),
  ...(section.width !== 1 ? { width: section.width } : {}),
  ...(section.title.trim() ? { title: clipSectionTitle(section.title.trim()) } : {}),
  hidden: section.hidden ? {
    widthPx: section.hidden.widthPx,
    heightPx: section.hidden.heightPx,
    strokes: unread ? [...section.hidden.strokes, ...listOf(unread.strokes)] : section.hidden.strokes,
    ...(nested.length ? { sections: nested } : {}),
    ...(section.hidden.pictures?.length ? { pictures: section.hidden.pictures.map(({ id, y }) => ({ id, y })) } : {}),
    ...(section.hidden.textFields?.length ? { textFields: section.hidden.textFields.map(({ id, y }) => ({ id, y })) } : {}),
  } : (leftover ? leftover.hidden as SerializedSection['hidden'] : null),
  }
}

/**
 * The sections as they are stored. `leftovers`: what `readSections` could not read, written back as it was. What was in a section
 * that has been folded, unfolded or removed since gets an entry of its own without edges, which every reader keeps the same way.
 */
export const serializeSections = <S extends SectionStroke>(sections: readonly InkSection<S>[], leftovers?: SectionLeftovers | null): SerializedSection[] => {
  const written = sortSections(sections).map(serializeOne)
  if (!leftovers) return written
  const inPlace = new Set<string>()
  const walk = (list: readonly InkSection<S>[]) => {
    for (const section of list) {
      const leftover = leftoverInPlace(section)
      if (leftover) inPlace.add(leftover.key)
      if (section.hidden) walk(section.hidden.sections)
    }
  }
  walk(sections)
  const apart = leftovers.hidden.filter((leftover) => !inPlace.has(leftover.key)).map(({ hidden }) => ({ hidden }))
  return [...written, ...leftovers.entries, ...apart] as SerializedSection[]
}

type ReadList<S extends SectionStroke> = { read: { section: InkSection<S>; hadParent: boolean; raw: unknown }[]; rejected: unknown[] }

/** `leftovers`: takes what cannot be read. Without it that is only left out (a view that saves nothing). */
const readSectionList = <S extends SectionStroke>(value: unknown, parseStrokes: (raw: unknown) => S[], allowNested: boolean, leftovers: SectionLeftovers | null): ReadList<S> => {
  const sections: ReadList<S>['read'] = []
  const rejected: unknown[] = []
  for (const entry of listOf(value)) {
    const raw = entry as Partial<SerializedSection>
    const edges = isObject(entry) ? readSectionEdges(raw.top, raw.bodyTop) : null
    if (!edges) { rejected.push(entry); continue }
    const { top, bodyTop } = edges
    const id = typeof raw.id === 'string' && raw.id.length <= 64 ? raw.id : `section-${sections.length + 1}`
    const hadParent = typeof raw.parentId === 'string' && raw.parentId.length > 0
    const parentId = hadParent && raw.parentId!.length <= 64 && raw.parentId !== id ? raw.parentId! : null
    const width = clampSectionWidth(raw.width)
    const left = clampSectionLeft(raw.left, width)
    let hidden: HiddenSectionInk<S> | null = null
    let leftover: SectionLeftover | null = null
    const keep = (value: unknown, inBox: boolean) => {
      if (!leftovers) return
      leftover = { key: `${leftovers.hidden.length}`, hidden: value, inBox }
      leftovers.hidden.push(leftover)
      if (inBox && hidden) hidden.leftoverKey = leftover.key
    }
    if (raw.collapsed === true && isObject(raw.hidden)) {
      const widthPx = Number(raw.hidden.widthPx)
      const heightPx = Number(raw.hidden.heightPx)
      if (Number.isFinite(widthPx) && widthPx > 0 && Number.isFinite(heightPx) && heightPx > 0) {
        const nested: ReadList<S> = allowNested ? readSectionList(raw.hidden.sections, parseStrokes, false, leftovers) : { read: [], rejected: [...listOf(raw.hidden.sections)] }
        nested.rejected.push(...misplaced(raw.hidden.sections))
        const stored = listOf(raw.hidden.strokes)
        // One by one, so that a stroke nobody can read is known. A view parses them at once.
        const parsed = leftovers ? stored.map((stroke) => parseStrokes([stroke])) : [parseStrokes(raw.hidden.strokes)]
        const unread = leftovers ? [...stored.filter((_stroke, index) => !parsed[index]!.length), ...misplaced(raw.hidden.strokes)] : []
        const pictures = readHiddenPictures(raw.hidden.pictures)
        const textFields = readHiddenTextFields(raw.hidden.textFields)
        hidden = {
          ...(pictures.length ? { pictures } : {}),
          ...(textFields.length ? { textFields } : {}),
          widthPx,
          heightPx,
          strokes: parsed.flat(),
          sections: nested.read.map((entry) => {
            entry.section.parentId = id
            entry.section.width = clampSectionWidth(entry.section.width)
            entry.section.left = clampSectionLeft(entry.section.left, entry.section.width)
            return entry.section
          }),
        }
        if (unread.length || nested.rejected.length) keep({ widthPx, heightPx, strokes: unread, ...(nested.rejected.length ? { sections: nested.rejected } : {}) }, true)
      }
    }
    if (!hidden && raw.hidden !== null && raw.hidden !== undefined) keep(raw.hidden, false)
    sections.push({
      hadParent,
      raw: entry,
      section: {
        id,
        parentId,
        left,
        width,
        top: sectionPoint(0, top),
        bodyTop: sectionPoint(0, bodyTop),
        collapsed: raw.collapsed === true,
        title: readSectionTitle(raw.title),
        hidden,
        ...(leftover ? { leftover } : {}),
      },
    })
  }
  return { read: sections, rejected }
}

const readStored = <S extends SectionStroke>(value: unknown, parseStrokes: (raw: unknown) => S[], leftovers: SectionLeftovers | null): InkSection<S>[] => {
  const { read, rejected } = readSectionList(value, parseStrokes, true, leftovers)
  const topLevel = new Set(read.filter((entry) => entry.section.parentId === null && !entry.hadParent).map((entry) => entry.section.id))
  // A subsection whose section is not there is not shown.
  const shown = read.filter((entry) => (entry.section.parentId === null ? !entry.hadParent : topLevel.has(entry.section.parentId)))
  if (leftovers) {
    const apart = read.filter((entry) => !shown.includes(entry))
    // Such an entry is kept whole, with everything in it.
    const inside = new Set<string>()
    const walk = (section: InkSection<S>) => { if (section.leftover) inside.add(section.leftover.key); section.hidden?.sections.forEach(walk) }
    apart.forEach((entry) => walk(entry.section))
    leftovers.hidden = leftovers.hidden.filter((leftover) => !inside.has(leftover.key))
    leftovers.entries.push(...rejected, ...apart.map((entry) => entry.raw))
  }
  return sortSections(shown.map((entry) => entry.section))
}

/**
 * Rebuilds sections from a saved document; `parseStrokes` sanitises hidden ink. For a view that never writes the page back: who
 * does takes `readSections`.
 */
export const deserializeSections = <S extends SectionStroke>(value: unknown, parseStrokes: (raw: unknown) => S[]): InkSection<S>[] => readStored(value, parseStrokes, null)

/** Whether handwriting is among it (a list of strokes that is not empty, at any depth). */
export const leftoversHoldInk = (leftovers: SectionLeftovers | null): boolean => {
  const inked = (value: unknown, depth = 0): boolean => {
    if (depth > 8) return true
    if (Array.isArray(value)) return value.some((entry) => inked(entry, depth + 1))
    return isObject(value) && (listOf(value.strokes).length > 0 || inked(value.hidden, depth + 1) || inked(value.sections, depth + 1))
  }
  return Boolean(leftovers) && (inked(leftovers!.entries) || leftovers!.hidden.some((leftover) => inked(leftover.hidden)))
}

/** The sections of a page that will be saved again, and everything stored with them that this app cannot show. */
export const readSections = <S extends SectionStroke>(value: unknown, parseStrokes: (raw: unknown) => S[]): { sections: InkSection<S>[]; leftovers: SectionLeftovers | null } => {
  const leftovers: SectionLeftovers = { entries: [], hidden: [] }
  const sections = readStored(value, parseStrokes, leftovers)
  return { sections, leftovers: leftovers.entries.length || leftovers.hidden.length ? leftovers : null }
}
