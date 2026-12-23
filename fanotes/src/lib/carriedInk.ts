/**
 * The app writes the files of the open note itself (an inserted note, its undo) and then makes the board again from them.
 * What the user did on the old board since its last save is not in those files: it is carried over to the new one.
 */
export type InkFrame = { w: number; h: number; ox: number; oy: number }
type Stroke = { points: Array<{ x: number; y: number }>; color?: string }
export type CarriedInk<S extends Stroke = Stroke> = { drawn: S[]; erased: S[]; frame: InkFrame }

/** Positions are fractions of the page box; the same place on another page box. */
const place = <S extends Stroke>(stroke: S, from: InkFrame, to: InkFrame): S => ({
  ...stroke,
  points: stroke.points.map((point) => ({ ...point, x: (point.x * from.w - from.ox + to.ox) / to.w, y: (point.y * from.h - from.oy + to.oy) / to.h })),
})

/** What `now` has and lacks against `saved`, the strokes of the last save; null when nothing changed. */
export const carriedInkOf = <S extends Stroke>(saved: readonly S[], now: readonly S[], frame: InkFrame): CarriedInk<S> | null => {
  const [before, after] = [new Set(saved), new Set(now)]
  const drawn = now.filter((stroke) => !before.has(stroke))
  const erased = saved.filter((stroke) => !after.has(stroke))
  return drawn.length || erased.length ? { drawn, erased, frame: { ...frame } } : null
}

const NEAR_PX = 1.5

/** `page` with the carried changes, and the pages before each of them (one undo step for the erasures, one for each stroke). */
export const withCarriedInk = <S extends Stroke>(page: readonly S[], carried: CarriedInk<S>, frame: InkFrame): { strokes: S[]; steps: S[][] } => {
  let strokes = [...page]
  const steps: S[][] = []
  const gone = new Set<S>()
  for (const stroke of carried.erased) {
    const wanted = place(stroke, carried.frame, frame)
    const found = strokes.find((candidate) => !gone.has(candidate) && candidate.color === wanted.color && candidate.points.length === wanted.points.length
      && candidate.points.every((point, index) => Math.abs(point.x - wanted.points[index].x) * frame.w <= NEAR_PX && Math.abs(point.y - wanted.points[index].y) * frame.h <= NEAR_PX))
    if (found) gone.add(found)
  }
  if (gone.size) {
    steps.push(strokes)
    strokes = strokes.filter((stroke) => !gone.has(stroke))
  }
  for (const stroke of carried.drawn) {
    steps.push(strokes)
    strokes = [...strokes, place(stroke, carried.frame, frame)]
  }
  return { strokes, steps }
}
