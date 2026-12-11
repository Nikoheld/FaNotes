/**
 * Word-gap evidence for the ink line recognizer.
 *
 * The line model sometimes reads two clearly separated words as one ("Klassenratambonnerstag"),
 * mostly for print, digits and other writing far from its training data. The rendered line image
 * shows the gap plainly: a run of empty columns much wider than the gaps between letters. Such a
 * gap gets a space in the model output at its centre frame before decoding, so the beam search
 * (and its language model) still chooses the words, but no longer glues them together.
 *
 * Gaps next to a small mark (period, comma, colon, quote, hyphen) are left alone: handwriting often
 * puts punctuation far from its word.
 */

/** Columns of the 64 px model image per output frame. */
const FRAME_STRIDE = 4
/** A word gap is at least this fraction of the ink height (ascender to descender)... */
const MIN_GAP_OF_HEIGHT = 0.18
/** ...and this many times the median gap of the line, capped at this fraction of the height. */
const GAP_OF_MEDIAN = 2.2
const MAX_GAP_OF_HEIGHT = 0.4
/** Ink runs lower than this fraction of the ink height count as punctuation. */
const MARK_OF_HEIGHT = 0.3
/** Logit margin by which the space leads its frame (the language model can still overrule it). */
const SPACE_MARGIN = 0.5

type Run = { start: number; end: number; top: number; bottom: number }

/** Ink runs (maximal ranges of columns with ink) of a row-major image where 1 is paper and 0 ink. */
export const inkColumnRuns = (pixels: ArrayLike<number>, width: number, height: number): Run[] => {
  const runs: Run[] = []
  let current: Run | null = null
  for (let x = 0; x < width; x += 1) {
    let top = -1
    let bottom = -1
    for (let y = 0; y < height; y += 1) {
      if (pixels[y * width + x] < 0.5) {
        if (top < 0) top = y
        bottom = y
      }
    }
    if (top < 0) {
      if (current) runs.push(current)
      current = null
      continue
    }
    if (!current) current = { start: x, end: x + 1, top, bottom }
    else {
      current.end = x + 1
      current.top = Math.min(current.top, top)
      current.bottom = Math.max(current.bottom, bottom)
    }
  }
  if (current) runs.push(current)
  return runs
}

/** Image columns `[start, end)` of the gaps that separate words. */
export const wordGapColumns = (pixels: ArrayLike<number>, width: number, height: number) => {
  const runs = inkColumnRuns(pixels, width, height)
  if (runs.length < 2) return [] as Array<[number, number]>
  const top = Math.min(...runs.map((run) => run.top))
  const bottom = Math.max(...runs.map((run) => run.bottom))
  const inkHeight = Math.max(1, bottom - top + 1)
  const gaps = runs.slice(1).map((run, index) => run.start - runs[index].end)
  const sorted = [...gaps].sort((a, b) => a - b)
  const median = sorted[Math.floor(sorted.length / 2)]
  const threshold = Math.max(
    MIN_GAP_OF_HEIGHT * inkHeight,
    Math.min(MAX_GAP_OF_HEIGHT * inkHeight, GAP_OF_MEDIAN * median),
  )
  const small = (run: Run) => run.bottom - run.top + 1 < MARK_OF_HEIGHT * inkHeight
  const out: Array<[number, number]> = []
  gaps.forEach((gap, index) => {
    if (gap < threshold) return
    if (small(runs[index]) || small(runs[index + 1])) return
    out.push([runs[index].end, runs[index + 1].start])
  })
  return out
}

/**
 * Returns `logits` (frames × classes) with a space made the most likely class at the centre frame
 * of every word gap. `spaceClass` is the space's class index (alphabet index + 1, blank is 0).
 * The input is not modified.
 */
export const withWordGapSpaces = (
  logits: Float32Array,
  frames: number,
  classes: number,
  spaceClass: number,
  image: { pixels: ArrayLike<number>; width: number; height: number },
): Float32Array => {
  if (spaceClass <= 0 || spaceClass >= classes || frames <= 0) return logits
  const gaps = wordGapColumns(image.pixels, image.width, image.height)
  if (!gaps.length) return logits
  const out = Float32Array.from(logits)
  for (const [start, end] of gaps) {
    const frame = Math.min(frames - 1, Math.floor((start + end) / 2 / FRAME_STRIDE))
    const row = frame * classes
    let best = -Infinity
    for (let index = 0; index < classes; index += 1) best = Math.max(best, out[row + index])
    out[row + spaceClass] = Math.max(out[row + spaceClass], best + SPACE_MARGIN)
  }
  return out
}
