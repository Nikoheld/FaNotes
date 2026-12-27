import type { WorksheetPlacement } from '../types'

/**
 * Geometry for pictures that float on the sheet. A placement is stored in the
 * worksheet JSON as fractions of the paper width (`--paper-width`), so it does
 * not depend on zoom, window size or how long the text above it is:
 *   x, width: left edge and width as a fraction of the paper width
 *   y:        top edge in paper widths from the top of the sheet
 * The height follows from the picture's own aspect (height / width).
 */
export const SHEET_IMAGE_MIN_WIDTH = 0.08
export const SHEET_IMAGE_MAX_WIDTH = 1
/** Widest a fresh picture starts, so it never covers the whole page. */
export const SHEET_IMAGE_START_WIDTH = 0.85
/** Lowest top edge in paper widths; matches the main-process validator. */
export const SHEET_IMAGE_MAX_Y = 2000
const MIN_ASPECT = 0.02
const MAX_ASPECT = 50

const finite = (value: unknown, fallback: number) => (typeof value === 'number' && Number.isFinite(value) ? value : fallback)

export const clampSheetAspect = (value: unknown): number => Math.min(MAX_ASPECT, Math.max(MIN_ASPECT, finite(value, 0.75)))

/** Keeps a placement on the sheet: inside the width, never above the top edge. */
export const clampSheetPlacement = (placement: WorksheetPlacement): WorksheetPlacement => {
  const width = Math.min(SHEET_IMAGE_MAX_WIDTH, Math.max(SHEET_IMAGE_MIN_WIDTH, finite(placement.width, 0.5)))
  return {
    width,
    x: Math.min(1 - width, Math.max(0, finite(placement.x, 0))),
    y: Math.min(SHEET_IMAGE_MAX_Y, Math.max(0, finite(placement.y, 0))),
  }
}

/** Fired on the paper when its origin grew to the left or top (the first stroke near an edge): placed pictures follow. */
export const SHEET_ORIGIN_GROW_EVENT = 'fanotes:sheet-origin-grow'

/**
 * A placed picture after the paper's origin moved by `pad` px (layout px at zoom 1). x and y are fractions of the
 * paper width token (`--paper-width`), measured from the paper's top-left corner, so a left or top pad would slide
 * the picture along with the new corner. Shifting it by the pad keeps it on the paper pixel it was on, the rule
 * that already holds for ink and text boxes. A right or bottom grow keeps the corner: nothing to do. Null when
 * nothing moves.
 */
export const sheetImageAfterOriginPad = (
  placement: WorksheetPlacement,
  pad: { x?: number; y?: number },
  unitPx: number,
): WorksheetPlacement | null => {
  const padX = Math.max(0, Number.isFinite(pad.x) ? Number(pad.x) : 0)
  const padY = Math.max(0, Number.isFinite(pad.y) ? Number(pad.y) : 0)
  if (!(unitPx > 0) || (padX === 0 && padY === 0)) return null
  const moved = clampSheetPlacement({ ...placement, x: placement.x + padX / unitPx, y: placement.y + padY / unitPx })
  return { ...placement, x: moved.x, y: moved.y }
}

/** Whether a placed picture can move right by all of `padX`: past the end of the writing column it would be pushed. */
export const sheetImageFollowsPad = (placement: WorksheetPlacement, padX: number, unitPx: number): boolean => (
  unitPx > 0 && placement.x + padX / unitPx + placement.width <= 1 + 1e-6
)

/** Asked on the paper before it grows to the left; every worksheet layer answers, also one folded away in a section. */
export const SHEET_LEFT_GROW_ASK_EVENT = 'fanotes:sheet-left-grow-ask'
export type SheetLeftGrowAsk = { padX: number; unitPx: number; answers: Map<string, boolean> }

/**
 * Whether the paper may grow by `padX` on the left: only when every picture can follow by all of it, or it would slide
 * against its ink. `data-worksheet-count` (App) is the number of worksheets the note names: one that does not answer
 * (still loading, unreadable) is at an unknown place, and the paper stays.
 */
export const sheetMayGrowLeft = (paper: HTMLElement, padX: number): boolean => {
  const answers: SheetLeftGrowAsk['answers'] = new Map()
  const expected = Number(paper.dataset.worksheetCount ?? 0)
  if (expected === 0 && !paper.classList.contains('has-worksheet')) return true
  paper.dispatchEvent(new CustomEvent<SheetLeftGrowAsk>(SHEET_LEFT_GROW_ASK_EVENT, { detail: { padX, unitPx: sheetPictureUnitPx(paper), answers } }))
  return answers.size >= expected && [...answers.values()].every(Boolean)
}

/** The bottom edge of a placed picture in paper widths. */
export const sheetImageBottom = (placement: WorksheetPlacement, aspect: number) => placement.y + placement.width * clampSheetAspect(aspect)

/** Placement of a new picture centred on a point (paper units), never upscaled past its natural size. */
export const placementAround = (
  centre: { x: number; y: number },
  natural: { width: number; height: number },
  paperWidthPx: number,
): { placement: WorksheetPlacement; aspect: number } => {
  const aspect = clampSheetAspect(natural.height / Math.max(1, natural.width))
  const naturalFraction = natural.width / Math.max(1, paperWidthPx)
  const width = Math.min(SHEET_IMAGE_START_WIDTH, Math.max(SHEET_IMAGE_MIN_WIDTH, naturalFraction))
  const placement = clampSheetPlacement({ width, x: centre.x - width / 2, y: Math.max(0.02, centre.y - (width * aspect) / 2) })
  return { placement, aspect }
}

export type PaperFrame = { left: number; top: number; unit: number; zoom: number }

/**
 * Where the paper's origin sits on screen and how many screen pixels one paper
 * width is. Measured with a throwaway probe that has the same width token as the
 * pictures, so it is right under CSS zoom and under a wider ink plane.
 */
export const measurePaperFrame = (paper: HTMLElement): PaperFrame => {
  const probe = paper.ownerDocument.createElement('div')
  probe.setAttribute('aria-hidden', 'true')
  probe.style.cssText = 'position:absolute;left:0;top:0;width:var(--paper-width,900px);height:0;visibility:hidden;pointer-events:none'
  paper.appendChild(probe)
  const rect = probe.getBoundingClientRect()
  const layout = probe.offsetWidth || rect.width || 1
  probe.remove()
  const unit = rect.width || layout
  return { left: rect.left, top: rect.top, unit, zoom: layout > 0 ? unit / layout : 1 }
}

/**
 * Newly pasted pictures start selected; the layer asks when it mounts. The mark lasts a few seconds, because the
 * note may reload its worksheets right after the paste and mount the layer a second time.
 */
const FRESH_MS = 4000
const fresh = new Map<string, number>()
export const markFreshSheetImage = (id: string) => { fresh.set(id, Date.now()) }
export const takeFreshSheetImage = (id: string) => {
  const at = fresh.get(id)
  if (at === undefined) return false
  if (Date.now() - at > FRESH_MS) {
    fresh.delete(id)
    return false
  }
  return true
}

/**
 * Pictures and handwriting sections. A section fold, move or resize moves the ink
 * on the sheet; a placed picture is on the same sheet, so it moves the same way:
 * the board treats each picture's top and bottom edge like a stroke for the
 * length of the edit, then tells the layers where their pictures went
 * (`moves`, top edge in paper widths) and which pictures a folded body holds
 * (`hidden`). The hidden list also stays on the paper as `data-section-hidden-pictures`
 * so a layer that mounts later (a reopened note) knows it at once.
 */
export const SHEET_SECTION_PICTURES_EVENT = 'fanotes:sheet-section-pictures'
export type SheetSectionPicturesDetail = { moves: Record<string, number>; hidden: string[] }
export type SheetPictureSpan = { id: string; top: number; bottom: number }

/** Floating pictures on this paper that are on show, as top and bottom edges in paper widths. */
export const readSheetPictures = (paper: HTMLElement): SheetPictureSpan[] => {
  const spans: SheetPictureSpan[] = []
  paper.querySelectorAll<HTMLElement>('[data-sheet-picture]').forEach((node) => {
    try {
      const value = JSON.parse(node.dataset.sheetPicture ?? '') as Partial<SheetPictureSpan>
      if (typeof value.id === 'string' && Number.isFinite(value.top) && Number.isFinite(value.bottom)) spans.push({ id: value.id, top: Number(value.top), bottom: Number(value.bottom) })
    } catch { /* a layer mid-update: skipped */ }
  })
  return spans
}

export const sectionHiddenPictures = (paper: HTMLElement | null): Set<string> => (
  new Set((paper?.dataset.sectionHiddenPictures ?? '').split(' ').filter(Boolean))
)

/** Layout px of one paper width (the unit of a placement), at zoom 1 like the ink sheet. */
export const sheetPictureUnitPx = (paper: HTMLElement) => {
  const frame = measurePaperFrame(paper)
  return frame.unit / Math.max(0.01, frame.zoom)
}

export const publishSectionPictures = (paper: HTMLElement, detail: SheetSectionPicturesDetail) => {
  const hidden = [...new Set(detail.hidden)].sort().join(' ')
  if (hidden) paper.dataset.sectionHiddenPictures = hidden
  else delete paper.dataset.sectionHiddenPictures
  paper.dispatchEvent(new CustomEvent<SheetSectionPicturesDetail>(SHEET_SECTION_PICTURES_EVENT, { detail }))
}

/**
 * Text boxes and handwriting sections, like the pictures above. The board moves a box with the ink through the note's
 * text fields and tells the text box layer which boxes a folded body holds (`hidden`); the layer hides those. The list
 * also stays on the paper as `data-section-hidden-text-fields`, so a layer that mounts later knows it at once.
 */
export const SHEET_SECTION_TEXT_FIELDS_EVENT = 'fanotes:sheet-section-text-fields'
export type SheetSectionTextFieldsDetail = { hidden: string[] }

export const sectionHiddenTextFields = (paper: HTMLElement | null): Set<string> => (
  new Set((paper?.dataset.sectionHiddenTextFields ?? '').split(' ').filter(Boolean))
)

export const publishSectionTextFields = (paper: HTMLElement, hidden: readonly string[]) => {
  const ids = [...new Set(hidden)].sort()
  const value = ids.join(' ')
  if ((paper.dataset.sectionHiddenTextFields ?? '') === value) return
  if (value) paper.dataset.sectionHiddenTextFields = value
  else delete paper.dataset.sectionHiddenTextFields
  paper.dispatchEvent(new CustomEvent<SheetSectionTextFieldsDetail>(SHEET_SECTION_TEXT_FIELDS_EVENT, { detail: { hidden: ids } }))
}
