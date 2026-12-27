import {
  classifyInkJumpAppend,
  isInkCorridorLeap,
  mapClientToPaperPoint,
  type InkPointerLike,
  type MappedInkPoint,
  type PaperSurfaceBox,
} from './inkSampleMap'
import {
  growPageFromMark,
  growWriteExtent,
  keepMarkOnPage,
  overlaySampleOntoWritePage,
  paintedStayExtent,
  PAPER_SOURCE_WIDTH,
  writePageStayExtent,
  paperCameraAfterMaxEdgeGrow,
  paperSheetLayoutShift,
  liveWriteStayPut,
  type StayPutState,
  GROW_STEP_Y,
  WRITE_CAP_HEIGHT,
  WRITE_SLACK_HEIGHT,
} from './noteCanvas'

export {
  PAGE_START_WIDTH,
  PAGE_START_HEIGHT,
  WRITE_MARGIN_X,
  WRITE_MARGIN_Y,
  GROW_STEP_X,
  GROW_STEP_Y,
  SCROLL_ROOM,
  WRITE_CAP_WIDTH,
  WRITE_CAP_HEIGHT,
  PAGE_BACKGROUND,
  growWriteExtent,
  growWriteOrigin,
  growPageFromMark,
  overlaySampleOntoWritePage,
  paintedStayExtent,
  writePageStayExtent,
  originPadDelta,
  writePageLayoutSize,
  keepMarkOnPage,
  textOriginCssPx,
  paperOriginScrollDelta,
  paperCameraAfterMaxEdgeGrow,
  paperSheetLayoutShift,
  stayPutAfterExtentGrow,
  stayPutPaperAfterOp,
  applyStayPutOp,
  liveWriteStayPut,
  nestedEditorOffsetOnWritePage,
  markdownAndInkAfterMinEdgeGrow,
  markdownAndInkAfterGrowSequence,
  markPagePosition,
  canvasScrollBounds,
  clampCanvasScroll,
  writeExtentFromContent,
  pageCanvasLayout,
  inkOverlaySize,
  markdownInkPageBox,
  mapClientToPage,
  writePageSurface,
  writeSurfaceIsPage,
  paperScrollPad,
  paperScrollBoundsFromVisualRect,
  paperMinEdgeGrows,
  PAPER_SOURCE_WIDTH,
  PAPER_SOURCE_HEIGHT,
  WRITE_SLACK_WIDTH,
  WRITE_SLACK_HEIGHT,
  PAGE_GROW_STEP_WIDTH,
  PAGE_GROW_STEP_HEIGHT,
  WRITE_MEMORY_CAP_WIDTH,
  WRITE_MEMORY_CAP_HEIGHT,
  neededWriteExtent,
  neededWriteMinPad,
  remapNormalizedAfterExtent,
  paperScrollBounds,
  clampPaperScrollOffset,
  paperSourceExtentFromContent,
  mapClientToOneCanvas,
  oneCanvasSurface,
  writeSurfaceIsPlane,
} from './noteCanvas'
export type {
  CanvasBox,
  CanvasBox as PaperContentBox,
  CanvasViewport as PaperViewportSize,
} from './noteCanvas'

export const paperPixelY = (normalizedY: number, sourceHeight: number) => normalizedY * sourceHeight

/** A missing or 0×0 first layout must not count as “the sheet grew”. */
export const paintedBoxIsUsable = (size: number) => Number.isFinite(size) && size > 1

export const layoutGrewEnough = (prevLayout: number, nextLayout: number) => (
  paintedBoxIsUsable(prevLayout)
  && Number.isFinite(nextLayout)
  && nextLayout > prevLayout + 1
)

/** Source already matches the new layout — setPageExtent remapped 0–1. */
export const layoutGrowAlreadyInSource = (prevLayout: number, nextLayout: number, source: number) => (
  layoutGrewEnough(prevLayout, nextLayout)
  && paintedBoxIsUsable(source)
  && Math.abs(source - nextLayout) <= 2
)

/** Remap 0–1 after the painted box grew. A width-only source grow that
 *  accidentally changed painted height must not rescale Y (`siblingSourceGrew`).
 *  A layout-only grow (PDF pages finishing) *must* remap so ink stays put. */
export const liveGrowScale = (
  prevLayout: number,
  nextLayout: number,
  prevSource = 0,
  nextSource = 0,
  siblingSourceGrew = false,
) => {
  if (!layoutGrewEnough(prevLayout, nextLayout) || !paintedBoxIsUsable(nextLayout)) return 1
  const sourceGrew = Number.isFinite(prevSource) && prevSource > 0 && Number.isFinite(nextSource) && nextSource > prevSource
  if (!sourceGrew && siblingSourceGrew) return 1
  return prevLayout / nextLayout
}

/** CSS width factor: 1 = A4 column, >1 grows to the right. */
export const inkWidthExtentFactor = (sourceWidth: number) => (
  Math.max(PAPER_SOURCE_WIDTH, sourceWidth) / PAPER_SOURCE_WIDTH
)

/** Painted height uses the A4 column, not the grown client width. */
export const inkColumnWidthPx = (clientWidthPx: number, sourceWidth: number) => {
  const extent = inkWidthExtentFactor(sourceWidth)
  return Math.max(1, clientWidthPx) / extent
}

export const inkPaintedHeightPx = (columnWidthPx: number, sourceHeight: number) => {
  const height = Number.isFinite(sourceHeight) && sourceHeight > 0 ? sourceHeight : WRITE_SLACK_HEIGHT
  const raw = Math.max(1, columnWidthPx) * (height / PAPER_SOURCE_WIDTH)
  return Math.ceil(raw / 4) * 4
}

export const inkExtentStyleValues = (
  sourceHeight: number,
  sourceWidth: number,
  clientWidthPx = PAPER_SOURCE_WIDTH,
) => {
  const widthExtent = inkWidthExtentFactor(sourceWidth)
  const columnPx = inkColumnWidthPx(clientWidthPx, sourceWidth)
  const paintedHeightPx = inkPaintedHeightPx(columnPx, sourceHeight)
  return {
    widthExtent,
    columnPx,
    paintedHeightPx,
    extentRatio: paintedHeightPx / columnPx,
  }
}

/** Class that pins the A4 left edge — only after the sheet actually grew right. */
export const INK_WIDTH_ANCHOR_CLASS = 'has-ink-width'
export const HAS_INK_EXTENT_CLASS = 'has-ink-extent'

export const inkWidthNeedsAnchor = (widthExtent: number) => (
  Number.isFinite(widthExtent) && widthExtent > 1 + 1e-6
)

/** Same left inset as `margin-left: auto` on an A4-width sheet. */
export const a4ColumnOriginLeftPx = (containerWidthPx: number, paperWidthPx: number) => (
  (Math.max(0, containerWidthPx) - Math.max(0, paperWidthPx)) / 2
)

/** Left inset after ink-extent styles. Ungrown width must match A4 auto. */
export const inkExtentOriginLeftPx = (
  containerWidthPx: number,
  paperWidthPx: number,
  widthExtent: number,
) => {
  if (!inkWidthNeedsAnchor(widthExtent)) return a4ColumnOriginLeftPx(containerWidthPx, paperWidthPx)
  return Math.max(32, (containerWidthPx - paperWidthPx) / 2)
}

const paintedAxis = (prevSize: number, nextSize: number, scale: number) => (
  scale === 1 && paintedBoxIsUsable(prevSize) ? prevSize : nextSize
)

export const applyLiveHandwritingGrow = (
  point: { x: number; y: number },
  prev: { sourceW: number; sourceH: number; layoutW: number; layoutH: number },
  next: { sourceW: number; sourceH: number; layoutW: number; layoutH: number },
) => {
  const scaleX = liveGrowScale(prev.layoutW, next.layoutW, prev.sourceW, next.sourceW, next.sourceH > prev.sourceH)
  const scaleY = liveGrowScale(prev.layoutH, next.layoutH, prev.sourceH, next.sourceH, next.sourceW > prev.sourceW)
  const x = point.x * scaleX
  const y = point.y * scaleY
  const paintW = paintedAxis(prev.layoutW, next.layoutW, scaleX)
  const paintH = paintedAxis(prev.layoutH, next.layoutH, scaleY)
  return {
    x,
    y,
    pixelX: paperPixelY(point.x, paintedBoxIsUsable(prev.layoutW) ? prev.layoutW : paintW),
    pixelY: paperPixelY(point.y, paintedBoxIsUsable(prev.layoutH) ? prev.layoutH : paintH),
    nextPixelX: x * paintW,
    nextPixelY: y * paintH,
    remapped: scaleX !== 1 || scaleY !== 1,
  }
}

export type PendingGrowRemap = {
  prevH: number
  nextH: number
  prevW: number
  nextW: number
  prevLayoutH: number
  prevLayoutW: number
}

const axisPending = (prev: number, next: number) => (
  Number.isFinite(prev) && Number.isFinite(next) && next !== prev
)

/** Keep an unflushed axis when the other axis grows. Settled axes store prev=next. */
export const mergePendingGrow = (
  existing: PendingGrowRemap | null,
  grow: PendingGrowRemap,
  applied: { scaleX: number; scaleY: number },
): PendingGrowRemap | null => {
  const keepX = Boolean(existing && axisPending(existing.prevW, existing.nextW) && applied.scaleX === 1)
  const keepY = Boolean(existing && axisPending(existing.prevH, existing.nextH) && applied.scaleY === 1)
  const pendingX = applied.scaleX === 1 && (keepX || axisPending(grow.prevW, grow.nextW))
  const pendingY = applied.scaleY === 1 && (keepY || axisPending(grow.prevH, grow.nextH))
  const next: PendingGrowRemap = {
    prevW: pendingX ? (keepX && existing ? existing.prevW : grow.prevW) : grow.nextW,
    nextW: pendingX ? (keepX && existing ? Math.max(existing.nextW, grow.nextW) : grow.nextW) : grow.nextW,
    prevLayoutW: pendingX
      ? (keepX && existing && paintedBoxIsUsable(existing.prevLayoutW) ? existing.prevLayoutW : grow.prevLayoutW)
      : grow.prevLayoutW,
    prevH: pendingY ? (keepY && existing ? existing.prevH : grow.prevH) : grow.nextH,
    nextH: pendingY ? (keepY && existing ? Math.max(existing.nextH, grow.nextH) : grow.nextH) : grow.nextH,
    prevLayoutH: pendingY
      ? (keepY && existing && paintedBoxIsUsable(existing.prevLayoutH) ? existing.prevLayoutH : grow.prevLayoutH)
      : grow.prevLayoutH,
  }
  if (!axisPending(next.prevW, next.nextW) && !axisPending(next.prevH, next.nextH)) return null
  return next
}

/** Scale to apply once the painted box has actually grown. Unready axes stay pending. */
export const pendingGrowScale = (
  pending: PendingGrowRemap | null,
  layoutW: number,
  layoutH: number,
) => {
  const idle = { scaleX: 1, scaleY: 1, ready: false, discard: false, remaining: pending }
  if (!pending) return { ...idle, remaining: null }
  const prevUsable = paintedBoxIsUsable(pending.prevLayoutW) || paintedBoxIsUsable(pending.prevLayoutH)
  if (!prevUsable) return { scaleX: 1, scaleY: 1, ready: false, discard: true, remaining: null }
  const scaleX = axisPending(pending.prevW, pending.nextW)
    ? liveGrowScale(pending.prevLayoutW, layoutW, pending.prevW, pending.nextW)
    : 1
  const scaleY = axisPending(pending.prevH, pending.nextH)
    ? liveGrowScale(pending.prevLayoutH, layoutH, pending.prevH, pending.nextH)
    : 1
  const remaining = mergePendingGrow(pending, pending, { scaleX, scaleY })
  return { scaleX, scaleY, ready: scaleX !== 1 || scaleY !== 1, discard: false, remaining }
}

/** One remap when the painted box catches up. Pending width grow and a
 *  layout-only flush must not both scale X — that squishes left-side ink. */
export const resolvePaintedLayoutGrow = (input: {
  pending: PendingGrowRemap | null
  prevLayoutW: number
  prevLayoutH: number
  nextLayoutW: number
  nextLayoutH: number
  sourceW: number
  sourceH: number
}) => {
  const nextLayoutW = writePageStayExtent(input.sourceW, input.nextLayoutW)
  const nextLayoutH = writePageStayExtent(input.sourceH, input.nextLayoutH)
  if (input.pending) {
    const flushed = pendingGrowScale(input.pending, nextLayoutW, nextLayoutH)
    return {
      scaleX: flushed.scaleX,
      scaleY: flushed.scaleY,
      pending: flushed.remaining,
      apply: flushed.ready,
      discard: flushed.discard,
    }
  }
  if (!paintedBoxIsUsable(input.prevLayoutW) || !paintedBoxIsUsable(input.prevLayoutH)) {
    return { scaleX: 1, scaleY: 1, pending: null, apply: false, discard: false }
  }
  const scaleX = layoutGrowAlreadyInSource(input.prevLayoutW, nextLayoutW, input.sourceW)
    ? 1
    : liveGrowScale(input.prevLayoutW, nextLayoutW, input.sourceW, input.sourceW, false)
  const scaleY = layoutGrowAlreadyInSource(input.prevLayoutH, nextLayoutH, input.sourceH)
    ? 1
    : liveGrowScale(input.prevLayoutH, nextLayoutH, input.sourceH, input.sourceH, false)
  return {
    scaleX,
    scaleY,
    pending: null,
    apply: scaleX !== 1 || scaleY !== 1,
    discard: false,
  }
}

/**
 * Page size the scaled 0–1 ink belongs to. The scale's denominator is the
 * sheet (`writePageStayExtent`), so the eraser must use that sheet on every
 * axis that moved. Keeping the saved page pulls distant marks together.
 */
export const inkPageForLayoutScale = (input: {
  sourceW: number
  sourceH: number
  nextLayoutW: number
  nextLayoutH: number
  scaleX: number
  scaleY: number
}) => ({
  pageWidth: input.scaleX !== 1 ? writePageStayExtent(input.sourceW, input.nextLayoutW) : input.sourceW,
  pageHeight: input.scaleY !== 1 ? writePageStayExtent(input.sourceH, input.nextLayoutH) : input.sourceH,
})

/** Redraw path when a saved page is opened onto a larger sheet. */
export const adoptPaintedInkPage = (input: {
  sourceW: number
  sourceH: number
  prevLayoutW: number
  prevLayoutH: number
  nextLayoutW: number
  nextLayoutH: number
}) => {
  const resolved = resolvePaintedLayoutGrow({
    pending: null,
    prevLayoutW: input.prevLayoutW,
    prevLayoutH: input.prevLayoutH,
    nextLayoutW: input.nextLayoutW,
    nextLayoutH: input.nextLayoutH,
    sourceW: input.sourceW,
    sourceH: input.sourceH,
  })
  const page = inkPageForLayoutScale({
    sourceW: input.sourceW,
    sourceH: input.sourceH,
    nextLayoutW: input.nextLayoutW,
    nextLayoutH: input.nextLayoutH,
    scaleX: resolved.scaleX,
    scaleY: resolved.scaleY,
  })
  return {
    scaleX: resolved.scaleX,
    scaleY: resolved.scaleY,
    apply: resolved.apply,
    pageWidth: page.pageWidth,
    pageHeight: page.pageHeight,
  }
}

/**
 * Page height at least one write step under the painted text.
 * Typing grows the sheet by a line; catching the ink up on that line
 * rescales every mark. The step is the same chunk the pen already grows by.
 * A page that already has a full step of room is returned unchanged.
 */
export const textGrowPageHeight = (paintedHeight: number, sourceHeight = 0) => {
  const painted = Number.isFinite(paintedHeight) && paintedHeight > 0 ? paintedHeight : 0
  const source = Number.isFinite(sourceHeight) && sourceHeight > 0 ? sourceHeight : 0
  if (!(painted > 0)) return Math.min(WRITE_CAP_HEIGHT, Math.round(source))
  const floor = Math.max(painted, source)
  if (floor >= WRITE_CAP_HEIGHT) return WRITE_CAP_HEIGHT
  if (source >= painted + GROW_STEP_Y - 1) return Math.min(WRITE_CAP_HEIGHT, Math.round(source))
  return Math.min(WRITE_CAP_HEIGHT, Math.round(floor + GROW_STEP_Y))
}

export type TextTypingRoomInput = {
  paintedHeight: number
  sourceHeight: number
  paintedWidth: number
  prevLayoutHeight: number
  prevLayoutWidth: number
  keyboard: boolean
  activeStroke: boolean
  pendingGrow: boolean
  pdfOrWorksheet: boolean
}

/**
 * Sheet height to pin before a keyboard catch-up scales ink. Null leaves the
 * measured sheet alone: the pen, a PDF, an active stroke, a sideways grow,
 * and a page that is already ahead of the previous sheet.
 */
export const textTypingRoomHeight = (input: TextTypingRoomInput) => {
  if (!input.keyboard || input.activeStroke || input.pendingGrow || input.pdfOrWorksheet) return null
  if (!layoutGrewEnough(input.prevLayoutHeight, input.paintedHeight)) return null
  if (layoutGrewEnough(input.prevLayoutWidth, input.paintedWidth)) return null
  if (!(input.sourceHeight + 2 < input.paintedHeight)) return null
  if (input.sourceHeight > input.prevLayoutHeight + 2) return null
  const room = textGrowPageHeight(input.paintedHeight, input.sourceHeight)
  if (!(room > input.paintedHeight + 1)) return null
  return room
}

/** Absorb target. Keyboard typing keeps one write step under the text.
 *  A width-only grow, the pen, and a sheet that already matches the page
 *  stay on the painted box — extra slack there jumps the page. */
export const textAbsorbTargetHeight = (
  paintedHeight: number,
  sourceHeight: number,
  reserveRoom: boolean,
) => {
  const source = Number.isFinite(sourceHeight) && sourceHeight > 0 ? sourceHeight : 0
  const painted = Math.round(paintedStayExtent(source, paintedHeight))
  if (!reserveRoom || !(painted > source + 1)) return Math.max(Math.round(source), painted)
  return textGrowPageHeight(painted, source)
}

export type MinEdgeGrow = boolean | 'left'

/**
 * Where the page may grow against its origin. Not at all on a PDF. Only to the left while the sheet is painted lower
 * than its page (a note with a placed picture is as high as its text column makes it): there the paper added on top
 * moved the ink by its painted share and the typed text by all of it, and they stood apart from then on.
 */
export const minEdgeGrowOf = (
  sheet: { offsetHeight: number; classList: { contains: (name: string) => boolean } } | null | undefined,
  pageHeight: number,
): MinEdgeGrow => {
  if (!sheet) return true
  if (sheet.classList.contains('is-pdf-note')) return false
  return sheet.offsetHeight > 1 && sheet.offsetHeight + 1 < pageHeight ? 'left' : true
}

/**
 * Grow the write page around a pen mark given in the current page box (0–1 of
 * the sheet as laid out now, every pad already part of it).
 *
 * `growPageFromMark` subtracts the pads already applied (`originX/Y`) from the
 * pad it wants. That holds for a mark measured from the first page's corner,
 * not for a live mark: once the page had grown up or left, the pen had to go
 * past the edge by all earlier pads before the page grew again, and ink in
 * between landed outside the sheet, where no canvas paints it.
 */
export const growPageAroundLiveMark = (
  page: { width: number; height: number },
  mark: { x?: number; y?: number },
  painted: { width?: number; height?: number },
  minEdge: MinEdgeGrow = true,
  mayGrowLeft?: (padX: number) => boolean,
): ReturnType<typeof growPageFromMark> => {
  const box = { width: page.width, height: page.height, originX: 0, originY: 0 }
  // No pad above or left of the page (a PDF: its pages do not move with the
  // ink's origin, so a pad slid the whole document under the pen). A mark in
  // the near half never grows the far edge, so lifting it there keeps only
  // the bottom/right growth.
  const far = (value: number | undefined) => (value === undefined || !Number.isFinite(value) ? value : Math.max(value, 0.5))
  const y = minEdge === true ? mark.y : far(mark.y)
  const grown = growPageFromMark(box, { x: minEdge === false ? far(mark.x) : mark.x, y }, painted)
  // Asked only for a mark that would grow the left side. All of the pad or none.
  if (grown.padX > 0 && mayGrowLeft && !mayGrowLeft(grown.padX)) return growPageFromMark(box, { x: far(mark.x), y }, painted)
  return grown
}

export type WritePageExtent = {
  width: number
  height: number
  padX?: number
  padY?: number
}

/**
 * Live markdown append path. `last` must be the pre-grow snapshot — not the
 * live stroke point after setPageExtent already ran keepMarkOnPage on it.
 */
export const continueStrokeAfterExtentGrow = (
  last: { x: number; y: number } | null | undefined,
  current: { x: number; y: number },
  prev: WritePageExtent,
  next: WritePageExtent,
  existingCount: number,
) => {
  const padX = Math.max(0, next.padX ?? 0)
  const padY = Math.max(0, next.padY ?? 0)
  const remap = (point: { x: number; y: number }) => ({
    x: keepMarkOnPage(point.x, prev.width, next.width, padX),
    y: keepMarkOnPage(point.y, prev.height, next.height, padY),
  })
  const remappedLast = last ? { ...last, ...remap(last) } : null
  const remappedCurrent = { ...current, ...remap(current) }
  return {
    last: remappedLast,
    current: remappedCurrent,
    action: classifyInkJumpAppend(remappedLast, remappedCurrent, existingCount),
  }
}

/**
 * Pointer mapping still uses the pre-grow box while an active stroke defers
 * ResizeObserver. Samples in that stale 0–1 space must be lifted into the
 * logical page before the jump filter, or the next near-top move is skipped.
 */
export type PendingStaleLayoutMap = {
  prevW: number
  prevH: number
  nextW: number
  nextH: number
  padX: number
  padY: number
}

export const layoutIsStaleAfterGrow = (
  mapped: { width: number; height: number },
  pending: PendingStaleLayoutMap | null | undefined,
) => {
  if (!pending) return false
  return mapped.width + 1 < pending.nextW || mapped.height + 1 < pending.nextH
}

export const remapSampleThroughStaleLayout = <T extends { x: number; y: number }>(
  sample: T,
  pending: PendingStaleLayoutMap | null | undefined,
  mapped: { width: number; height: number },
): T => {
  if (!pending || !layoutIsStaleAfterGrow(mapped, pending)) return sample
  return {
    ...sample,
    x: keepMarkOnPage(sample.x, pending.prevW, pending.nextW, pending.padX),
    y: keepMarkOnPage(sample.y, pending.prevH, pending.nextH, pending.padY),
  }
}

export type LiveWriteStrokeInput<T extends { x: number; y: number }> = {
  last: T | null | undefined
  current: T
  page: { width: number; height: number; originX?: number; originY?: number }
  painted: { width: number; height: number }
  existingCount: number
  pendingStale?: PendingStaleLayoutMap | null
  stayPut?: StayPutState
  /** See minEdgeGrowOf. */
  minEdgeGrow?: MinEdgeGrow
  /** Whether the sheet may get this much paper on the left (sheetMayGrowLeft). */
  mayGrowLeft?: (padX: number) => boolean
}

/**
 * One live markdown paint sample: grow around the pen, remap 0–1 through the
 * current logical page (including a still-stale mapping box), then jump-filter.
 */
export const continueLiveWriteStroke = <T extends { x: number; y: number }>(
  input: LiveWriteStrokeInput<T>,
) => {
  const pendingIn = input.pendingStale ?? null
  const writePainted = {
    width: writePageStayExtent(input.page.width, input.painted.width),
    height: writePageStayExtent(input.page.height, input.painted.height),
  }
  const lifted = overlaySampleOntoWritePage(input.current, input.page, input.painted)
  const current = remapSampleThroughStaleLayout(lifted, pendingIn, input.painted)
  const grown = growPageAroundLiveMark(input.page, current, writePainted, input.minEdgeGrow ?? true, input.mayGrowLeft)
  const grew = grown.height > input.page.height
    || grown.width > input.page.width
    || grown.padX > 0
    || grown.padY > 0
  const prev = {
    width: writePainted.width,
    height: writePainted.height,
  }
  const next = {
    width: Math.max(prev.width, grown.width),
    height: Math.max(prev.height, grown.height),
    padX: grown.padX,
    padY: grown.padY,
  }
  let last = input.last ?? null
  let nextPoint = current
  let action: ReturnType<typeof classifyInkJumpAppend>
  let pendingStale = pendingIn
  if (grew) {
    const continued = continueStrokeAfterExtentGrow(last, current, prev, next, input.existingCount)
    last = continued.last as T | null
    nextPoint = { ...current, ...continued.current }
    action = continued.action
    pendingStale = {
      prevW: pendingIn?.prevW ?? prev.width,
      prevH: pendingIn?.prevH ?? prev.height,
      nextW: next.width,
      nextH: next.height,
      padX: (pendingIn?.padX ?? 0) + grown.padX,
      padY: (pendingIn?.padY ?? 0) + grown.padY,
    }
  } else {
    action = classifyInkJumpAppend(last, current, input.existingCount)
  }
  if (pendingStale && !layoutIsStaleAfterGrow(input.painted, pendingStale)) pendingStale = null
  const stayPutStart: StayPutState = input.stayPut ?? {
    paperX: 0,
    paperY: 0,
    camX: 0,
    camY: 0,
    width: input.page.width,
    height: input.page.height,
    originX: Math.max(0, input.page.originX ?? 0),
    originY: Math.max(0, input.page.originY ?? 0),
    editorX: 0,
    editorY: 0,
  }
  const stayPut = liveWriteStayPut(stayPutStart, {
    grown: {
      width: next.width,
      height: next.height,
      padX: grown.padX,
      padY: grown.padY,
    },
    painted: input.painted,
  })
  return {
    last,
    current: nextPoint,
    action,
    grown,
    grew,
    prev,
    next,
    pendingStale,
    stayPut,
  }
}

export const growLiveInkAndMapNext = (
  lastPoint: MappedInkPoint,
  prevHeight: number,
  nextHeight: number,
  event: InkPointerLike,
  surfaceAfterLayout: PaperSurfaceBox | null,
  rotation = 0,
  prevLayoutH = prevHeight,
  nextLayoutH = nextHeight,
  prevWidth = 1,
  nextWidth = 1,
  prevLayoutW = prevWidth,
  nextLayoutW = nextWidth,
) => {
  const last = {
    ...lastPoint,
    ...applyLiveHandwritingGrow(
      lastPoint,
      { sourceW: prevWidth, sourceH: prevHeight, layoutW: prevLayoutW, layoutH: prevLayoutH },
      { sourceW: nextWidth, sourceH: nextHeight, layoutW: nextLayoutW, layoutH: nextLayoutH },
    ),
  }
  const mapped = mapClientToPaperPoint(event, surfaceAfterLayout, rotation)
  if (!mapped) return { last, next: null, jumped: false }
  const jumped = isInkCorridorLeap(last, mapped)
  return {
    last,
    next: jumped ? last : mapped,
    jumped,
  }
}

/**
 * PDF overlays can already be taller than A4 source. Markdown write-page grow
 * uses growPageFromMark, which must not consult CSS fill.
 */
export const neededSourceExtentAgainstPainted = (
  wantedExtent: number,
  currentSource: number,
  painted: number,
) => {
  if (!paintedBoxIsUsable(painted)) return wantedExtent
  if (Number.isFinite(wantedExtent) && wantedExtent <= painted) return currentSource
  return wantedExtent
}

export const nextWriteExtent = (
  normalized: number | undefined,
  source: number,
  slack: number,
  step: number,
  painted = 0,
) => (
  neededSourceExtentAgainstPainted(
    growWriteExtent(normalized, source, slack, step),
    source,
    painted,
  )
)

/**
 * Bitmap scale so `penWidth` (settings: px) stays CSS pixels on the painted
 * overlay. Using sourceWidth here made a 3.5px pen a hairline once the overlay
 * was wider than A4 or shorter than a tall PDF in source space.
 */
export const inkStrokePaintScale = (bitmapWidth: number, layoutWidth: number) => {
  const layout = layoutWidth > 1 ? layoutWidth : bitmapWidth
  if (!(bitmapWidth > 0) || !(layout > 0)) return 1
  return bitmapWidth / layout
}

/** CSS-pixel stroke width at zoom 1. Independent of source extent. */
export const inkStrokeCssPixels = (baseWidth: number, bitmapWidth: number, layoutWidth: number) => (
  Math.max(0, baseWidth) * inkStrokePaintScale(bitmapWidth, layoutWidth)
)

/** Cap for window.devicePixelRatio contribution on the ink overlay. */
export const INK_MAX_DPR = 4
/** Match sheet zoom through 600% so a 500% camera is not a 3× bitmap stretched by CSS. */
export const INK_MAX_VIEW_QUALITY_ZOOM = 6
export const INK_MIN_INLINE_QUALITY = 1.75
export const INK_MAX_CANVAS_EDGE = 16_384
export const INK_MAX_CANVAS_PIXELS = 48_000_000
/** Tall PDF/worksheet overlays: keep HiDPI on the visible window. */
export const INK_MAX_CANVAS_PIXELS_TALL = 40_000_000
export const INK_TALL_LAYOUT_HEIGHT = 1_800
/**
 * Minimum density a normal ink window must keep, as a fraction of screen pixels.
 * The painter does not pre-multiply by this. Doing that on every slice taller
 * than 1800px (a normal PDF window) left the pen short of a device pixel as
 * soon as the sheet was zoomed. Only the edge and pixel budgets may go lower.
 */
export const INK_TALL_SCALE_FLOOR = 0.85

/** Sheet-zoom boost used on the ink backing. Not multiplied with the inline floor. */
export const inkViewQualityZoom = (viewZoom: number) => (
  Math.max(1, Math.min(INK_MAX_VIEW_QUALITY_ZOOM, Number(viewZoom) > 1.02 ? Number(viewZoom) : 1))
)

/**
 * Backing-store size for the ink canvases. Higher when zoomed in so CSS scale
 * stays sharp instead of a fat, pixelated upscale. Pass the **visible** layout
 * window at 500% — a full A4 at 5× DPR 2 does not fit the pixel budget.
 */
export const inkOverlayPixelSize = (
  layoutWidth: number,
  layoutHeight: number,
  viewZoom: number,
  inlineMode: boolean,
  devicePixelRatio = 1,
) => {
  const screenDpr = Math.min(Math.max(devicePixelRatio || 1, 1), INK_MAX_DPR)
  const zoomBoost = inkViewQualityZoom(viewZoom)
  const baseBoost = inlineMode ? INK_MIN_INLINE_QUALITY : 1
  const quality = Math.max(baseBoost, zoomBoost)
  let scale = screenDpr * quality
  let width = Math.max(1, Math.round(Math.max(1, layoutWidth) * scale))
  let height = Math.max(1, Math.round(Math.max(1, layoutHeight) * scale))
  const edge = Math.max(width, height)
  if (edge > INK_MAX_CANVAS_EDGE) {
    const factor = INK_MAX_CANVAS_EDGE / edge
    width = Math.max(1, Math.round(width * factor))
    height = Math.max(1, Math.round(height * factor))
    scale *= factor
  }
  const pixelBudget = layoutHeight > INK_TALL_LAYOUT_HEIGHT ? INK_MAX_CANVAS_PIXELS_TALL : INK_MAX_CANVAS_PIXELS
  const pixels = width * height
  if (pixels > pixelBudget) {
    const factor = Math.sqrt(pixelBudget / pixels)
    width = Math.max(1, Math.round(width * factor))
    height = Math.max(1, Math.round(height * factor))
    scale *= factor
  }
  return { width, height, scale }
}

/**
 * Tablet-board A4 box. Must not size the inline overlay — a tall PDF
 * (`sourceHeight` ≫ A4) collapses this to a strip, so the pen misses the page
 * or paints a hairline.
 */
export const a4AspectBoardSize = (
  availableWidth: number,
  availableHeight: number,
  sourceWidth: number,
  sourceHeight: number,
) => {
  const ratio = Math.max(0.05, sourceWidth) / Math.max(1, sourceHeight)
  const width = Math.min(Math.max(1, availableWidth), Math.max(1, availableHeight) * ratio)
  return { width, height: width / ratio }
}

export const clearInkExtentStyles = (paper: {
  classList?: { remove: (...names: string[]) => void }
  style?: { removeProperty: (name: string) => void }
  closest?: (selector: string) => {
    style?: { removeProperty: (name: string) => void }
    querySelector?: (selector: string) => { style?: { removeProperty: (name: string) => void } } | null
  } | null
} | null) => {
  if (!paper) return
  paper.classList?.remove(HAS_INK_EXTENT_CLASS, INK_WIDTH_ANCHOR_CLASS)
  paper.style?.removeProperty('--ink-extent-ratio')
  paper.style?.removeProperty('--ink-width-extent')
  paper.style?.removeProperty('--ink-page-width')
  paper.style?.removeProperty('--ink-page-height')
  paper.style?.removeProperty('--ink-sheet-height')
  paper.style?.removeProperty('--text-origin-x')
  paper.style?.removeProperty('--text-origin-y')
  const plane = paper.closest?.('.paper-sheet-plane')
  plane?.style?.removeProperty('--paper-scroll-room')
  plane?.style?.removeProperty('--text-origin-x')
  plane?.style?.removeProperty('--text-origin-y')
  plane?.querySelector?.('.paper-ruling')?.style?.removeProperty('background-position')
}
