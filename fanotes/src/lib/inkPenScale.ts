import { isStampStroke, type StampLike } from './inkStamp'

/**
 * How much the pen width follows a resize. An even scale (no Shift: both axes the same factor) scales the pen with the
 * ink, as a picture of the writing would: a word made half as big keeps its look instead of turning into a bold one. A
 * free stretch (Shift) keeps the pen width (a stretched word is neither fatter nor thinner). The mode is the one the drag
 * started in, so there is no jump between the two while the pen moves.
 */
export const penWidthFactor = (even: boolean, scaleX: number, scaleY: number) => {
  if (!even) return 1
  const factor = Math.sqrt(Math.abs(scaleX * scaleY))
  return Number.isFinite(factor) && factor > 0 ? factor : 1
}

const MIN_PEN_WIDTH = 0.1
const MAX_PEN_WIDTH_AFTER_SCALE = 80

/** The stroke with its pen width scaled by `penWidthFactor` (stamps and construction lines keep theirs: they size themselves). */
export const withScaledPenWidth = <T extends StampLike & { baseWidth?: number; construction?: boolean }>(stroke: T, even: boolean | undefined, scaleX: number, scaleY: number): T => {
  if (!even || stroke.construction === true || isStampStroke(stroke)) return stroke
  const width = stroke.baseWidth
  if (typeof width !== 'number' || !(width > 0)) return stroke
  const factor = penWidthFactor(true, scaleX, scaleY)
  if (Math.abs(factor - 1) < 1e-9) return stroke
  const next = Math.min(Math.max(width, MAX_PEN_WIDTH_AFTER_SCALE), Math.max(Math.min(width, MIN_PEN_WIDTH), width * factor))
  return { ...stroke, baseWidth: next }
}
