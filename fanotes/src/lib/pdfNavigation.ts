/**
 * Small pure helpers of the PDF viewer chrome: the zoom presets of the zoom
 * menu and the "back to where I was" history of page jumps (outline, thumbnail,
 * go to page, search result), like Alt+Left in a browser or Acrobat.
 */

export const PDF_ZOOM_PRESETS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3] as const

/** Presets the view can reach, ascending. */
export const pdfZoomPresetsWithin = (min: number, max: number): number[] => (
  PDF_ZOOM_PRESETS.filter((value) => value >= min - 1e-6 && value <= max + 1e-6)
)

export type PdfJumpHistory = { back: number[]; forward: number[] }

export const PDF_JUMP_HISTORY_MAX = 30
export const EMPTY_PDF_JUMP_HISTORY: PdfJumpHistory = { back: [], forward: [] }

const pushCapped = (list: number[], page: number) => {
  const next = list[list.length - 1] === page ? list : [...list, page]
  return next.length > PDF_JUMP_HISTORY_MAX ? next.slice(next.length - PDF_JUMP_HISTORY_MAX) : next
}

/** A jump from `from` to `to`; moving to a neighbouring page is reading, not a jump. */
export const recordPdfJump = (history: PdfJumpHistory, from: number, to: number): PdfJumpHistory => {
  if (!Number.isFinite(from) || !Number.isFinite(to) || Math.abs(to - from) <= 1) return history
  return { back: pushCapped(history.back, from), forward: [] }
}

export const stepPdfJumpBack = (history: PdfJumpHistory, current: number): { history: PdfJumpHistory; page: number } | null => {
  const page = history.back[history.back.length - 1]
  if (page === undefined) return null
  return { page, history: { back: history.back.slice(0, -1), forward: pushCapped(history.forward, current) } }
}

export const stepPdfJumpForward = (history: PdfJumpHistory, current: number): { history: PdfJumpHistory; page: number } | null => {
  const page = history.forward[history.forward.length - 1]
  if (page === undefined) return null
  return { page, history: { back: pushCapped(history.back, current), forward: history.forward.slice(0, -1) } }
}
