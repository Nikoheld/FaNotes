/** Small pure helpers behind the pen keyboard shortcuts (colour cycling, width steps, eraser return). */

export const PEN_WIDTH_MIN = 1
export const PEN_WIDTH_MAX = 18
export const PEN_WIDTH_STEP = 0.5

/** Next (direction 1) or previous (-1) colour in the palette, wrapping; an unknown colour starts at the first/last entry. */
export const cycleInkColor = (choices: readonly string[], current: string, direction: 1 | -1): string => {
  if (!choices.length) return current
  const index = choices.findIndex((color) => color.toLowerCase() === current.toLowerCase())
  if (index < 0) return direction > 0 ? choices[0] : choices[choices.length - 1]
  return choices[(index + direction + choices.length) % choices.length]
}

/** One keyboard step thinner (-1) or thicker (1) than `width`, kept inside the slider range. */
export const stepPenWidth = (width: number, direction: 1 | -1): number => {
  const next = Math.round((width + direction * PEN_WIDTH_STEP) / PEN_WIDTH_STEP) * PEN_WIDTH_STEP
  return Math.min(PEN_WIDTH_MAX, Math.max(PEN_WIDTH_MIN, next))
}
