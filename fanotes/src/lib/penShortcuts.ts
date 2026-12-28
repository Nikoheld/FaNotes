/** Small pure helpers behind the pen keyboard shortcuts (colour cycling, width steps, eraser return). */

import { PEN_STORED_MIN, penShownStep, penWidthShown, penWidthStored } from './penWidthScale'

/** Stored width limits; the numbers the person sees come from penWidthScale.ts. */
export const PEN_WIDTH_MIN = PEN_STORED_MIN
export const PEN_WIDTH_MAX = 18
export const PEN_WIDTH_STEP = 0.5
/** Finest slider step in the shown scale (below the shown 2 the pen moves in tenths). */
export const PEN_WIDTH_FINE_STEP = 0.1

/** Next (direction 1) or previous (-1) colour in the palette, wrapping; an unknown colour starts at the first/last entry. */
export const cycleInkColor = (choices: readonly string[], current: string, direction: 1 | -1): string => {
  if (!choices.length) return current
  const index = choices.findIndex((color) => color.toLowerCase() === current.toLowerCase())
  if (index < 0) return direction > 0 ? choices[0] : choices[choices.length - 1]
  return choices[(index + direction + choices.length) % choices.length]
}

/**
 * One keyboard step thinner (-1) or thicker (1) than the stored `width`, kept inside the slider range.
 * The step is taken on the shown number (tenths below 2, halves above) and stored again.
 */
export const stepPenWidth = (width: number, direction: 1 | -1): number => {
  const shown = penWidthShown(width)
  const step = penShownStep(shown, direction)
  const next = Math.round((shown + direction * step) / step) * step
  const clamped = Math.min(penWidthShown(PEN_WIDTH_MAX), Math.max(penWidthShown(PEN_WIDTH_MIN), Math.round(next * 10) / 10))
  return penWidthStored(clamped)
}

const BRUSH_WIDTH_MAX = 42
const ERASER_SIZE_MAX = 72
/** Keys 1, 2, 3 with the eraser: small, medium (its default) and large. */
export const ERASER_SIZE_PRESETS: readonly number[] = [12, 24, 48]

/** Keys 1, 2, 3 with a brush: half, once and twice the width it starts with. */
export const brushWidthPresets = (defaultWidth: number): readonly number[] =>
  [0.5, 1, 2].map((factor) => Math.min(BRUSH_WIDTH_MAX, Math.round(defaultWidth * factor * 10) / 10))

/** One keyboard step for a brush: like the pen up to 10, in twos for the wide ones (a highlighter is 22 wide). */
export const stepBrushWidth = (width: number, direction: 1 | -1): number => (
  width < 10 || (width === 10 && direction < 0)
    ? stepPenWidth(width, direction)
    : Math.min(BRUSH_WIDTH_MAX, Math.max(10, Math.round(width) + direction * 2))
)

/** One keyboard step for the eraser: ones up to 10, then fours. */
export const stepEraserSize = (size: number, direction: 1 | -1): number => (
  size < 10 || (size === 10 && direction < 0)
    ? Math.max(1, Math.round(size) + direction)
    : Math.min(ERASER_SIZE_MAX, Math.max(10, Math.round(size) + direction * 4))
)
