/**
 * Splits the strokes of a page into horizontal bands at gaps no stroke crosses, so a large page can be grouped and read one
 * band at a time (no single long task, no quadratic cost over the whole page). A gap only counts when it is wider than
 * most of a letter, so a detached i-dot or umlaut never ends up alone in a band of its own.
 */

type BandStroke = { points: ReadonlyArray<{ y: number }> }

const median = (values: number[]) => {
  if (!values.length) return 0
  const sorted = [...values].sort((first, second) => first - second)
  return sorted[Math.floor(sorted.length / 2)]
}

/**
 * `indexes` are positions in `strokes` (ascending). Returns bands of ascending indexes in page order, each with at most
 * `maxStrokes` strokes unless one gap-free stretch is larger (it then stays whole).
 */
export const recognitionBands = (
  strokes: ReadonlyArray<BandStroke>,
  indexes: readonly number[],
  sourceHeight: number,
  maxStrokes: number,
): number[][] => {
  if (indexes.length <= maxStrokes) return indexes.length ? [indexes.slice()] : []
  const extents = indexes.map((index) => {
    let top = Infinity
    let bottom = -Infinity
    for (const point of strokes[index].points) {
      if (point.y < top) top = point.y
      if (point.y > bottom) bottom = point.y
    }
    return { index, top: top * sourceHeight, bottom: bottom * sourceHeight }
  })
  const letterHeight = median(extents.map((extent) => extent.bottom - extent.top).filter((height) => height > 0))
  const tolerance = Math.max(2, letterHeight * 0.75)
  const byTop = [...extents].sort((first, second) => first.top - second.top || first.index - second.index)
  const stretches: number[][] = []
  let current: number[] = []
  let reach = -Infinity
  for (const extent of byTop) {
    if (current.length && extent.top > reach + tolerance) {
      stretches.push(current)
      current = []
      reach = -Infinity
    }
    current.push(extent.index)
    if (extent.bottom > reach) reach = extent.bottom
  }
  if (current.length) stretches.push(current)
  const bands: number[][] = []
  let open: number[] = []
  for (const stretch of stretches) {
    if (open.length && open.length + stretch.length > maxStrokes) {
      bands.push(open.sort((first, second) => first - second))
      open = []
    }
    open.push(...stretch)
  }
  if (open.length) bands.push(open.sort((first, second) => first - second))
  return bands
}

/** A page of at most this many strokes goes to the classic recognizer in one call, exactly as before. */
export const CLASSIC_CHUNK_THRESHOLD = 160
export const CLASSIC_CHUNK_STROKES = 80

/** The strokes of each band of a page for the classic glyph recognizer, in page order. One band when the page is small. */
export const classicBands = <T extends BandStroke>(strokes: T[], sourceHeight: number, maxStrokes = CLASSIC_CHUNK_STROKES): T[][] => {
  if (strokes.length <= CLASSIC_CHUNK_THRESHOLD) return [strokes]
  const all = strokes.map((_, index) => index)
  return recognitionBands(strokes, all, sourceHeight, maxStrokes).map((band) => band.map((index) => strokes[index]))
}
