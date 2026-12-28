import { placeStroke, type PageFrame } from '../../electron/inkStrokeMatch.mjs'
import { boundsOfInkIndexes } from './inkSelect'

/**
 * Ink copied with Ctrl+C or Ctrl+X. The strokes stay in the window; the system clipboard only gets a mark that names them,
 * so whatever is copied later (text, a picture, in any program) takes their place as usual.
 */
export const INK_CLIP_TYPE = 'application/x-fanotes-ink'

type ClipPoint = { x: number; y: number }
export type ClipStroke = { points: ClipPoint[]; baseWidth: number; figureLineWidth?: number; construction?: boolean; layerId?: string }

type InkClip = { id: string; strokes: readonly ClipStroke[]; page: PageFrame; last: { board: object; x: number; y: number; times: number } | null }

let clip: InkClip | null = null
let count = 0

/** Keeps the strokes and gives the mark for the system clipboard. */
export const holdInkClip = (strokes: readonly ClipStroke[], page: PageFrame): string => {
  count += 1
  clip = { id: `${Date.now().toString(36)}-${count}`, strokes: strokes.slice(), page: { ...page }, last: null }
  return clip.id
}

/** How far each further paste at the same place stands off the one before (as "Duplizieren" does). */
const STEP = 0.03

/**
 * The copied strokes for this page, at the size they were written in, around the middle of what is seen of it. They stay on the
 * page; what is too wide for it is made smaller, thickness included. Null when the mark names other strokes or none.
 */
export const inkClipOnPage = <T extends ClipStroke>(
  id: string,
  page: PageFrame,
  centre: ClipPoint,
  { board, layerUsable }: { board: object; layerUsable: (id: string | undefined) => boolean },
): T[] | null => {
  if (!clip || !id || clip.id !== id || !clip.strokes.length) return null
  const placed = clip.strokes.map((stroke) => placeStroke(stroke as T, clip!.page, page))
  const box = boundsOfInkIndexes(placed, placed.map((_, index) => index))
  if (!box) return null
  const scale = Math.min(1, 1 / Math.max(1e-6, box.width))
  const width = box.width * scale
  const height = box.height * scale
  const same = clip.last && clip.last.board === board && Math.hypot(clip.last.x - centre.x, clip.last.y - centre.y) < 0.002
  const times = same ? clip.last!.times + 1 : 0
  clip.last = { board, x: centre.x, y: centre.y, times }
  const within = (value: number, size: number) => Math.max(0, Math.min(Math.max(0, 1 - size), value))
  const left = within(centre.x - width / 2 + times * STEP, width)
  const top = within(centre.y - height / 2 + times * STEP, height)
  return placed.map((stroke) => {
    const next: T = {
      ...stroke,
      baseWidth: stroke.baseWidth * scale,
      points: stroke.points.map((point) => ({ ...point, x: left + (point.x - box.x) * scale, y: top + (point.y - box.y) * scale })),
    }
    if (stroke.figureLineWidth !== undefined) next.figureLineWidth = stroke.figureLineWidth * scale
    // A helper line whose layer is not on this page, or is locked or hidden here, comes as an ordinary line.
    if (stroke.construction && !layerUsable(stroke.layerId)) { delete next.construction; delete next.layerId }
    return next
  })
}

/**
 * The places of the selected strokes after an undo or redo that only changed those (moved, turned, resized, painted): the
 * same places. Null when the step added, removed or changed anything else.
 */
export const selectionAfterStep = <T extends object>(now: readonly T[], next: readonly T[], selected: readonly number[]): number[] | null => {
  if (!selected.length || now.length !== next.length) return null
  const held = new Set(selected)
  return now.every((stroke, index) => held.has(index) || stroke === next[index]) ? [...selected] : null
}
