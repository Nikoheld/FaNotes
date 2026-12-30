/**
 * The app writes the files of the open note itself (an inserted note, its undo) and then makes the board again from them.
 * Pen strokes drawn on the old board after its last save are not in those files: they are carried over to the new one.
 * Nothing else is: the board takes no eraser, lasso, move, undo or redo in that time.
 */
/** The sheet as it is laid out (px) and the px of it that lie left of and above the text (the origin pad). */
export type InkFrame = { w: number; h: number; ox: number; oy: number }
type Stroke = { points: Array<{ x: number; y: number }> }
/** `stored`: the frame is that of the stored page, not of the sheet as it was laid out: the stroke can come back long after, on a sheet of another width.
 * `mayErase`: written over handwriting it can be a scribble that erases it. `beside`: it lies off a page that cannot grow for it. */
export type CarriedInk<S extends Stroke = Stroke> = Array<{ stroke: S; frame: InkFrame; stored?: boolean; mayErase?: boolean; beside?: boolean }>

/** When the last pen stroke began (`event.timeStamp`), on whichever board. An undo pressed before it must not take it back. */
export const lastPenStroke = { at: 0 }

/**
 * A step of an inserted note is being written and laid out: the sheet changes its height, once or more, under what is drawn.
 * `drawn`: the strokes made since it began, and until its page is measured. A page still too low for its sheet is shown
 * stretched: these stand where they were seen, all others where they are stored.
 */
export const insertStep = { running: false, unmeasured: false, lasso: false, drawn: new Set<{ points: Array<{ t?: number; pressure?: number }> }>() }

/** A pen or mouse stroke that no board can take yet, as it came: the board that takes it later replays it. */
export type KeptGesture = { pointerId: number; events: Array<{ event: PointerEvent; coalesced: PointerEvent[] }>; stop: () => void; ended: boolean }

/** Keeps the stroke that begins with `down`, until it is lifted or `stop` is called. `lifted`: a move that shows that the lift was missed. */
export const keepGesture = (down: PointerEvent, ended?: () => void, lifted?: (move: PointerEvent) => boolean): KeptGesture => {
  // A browser empties an event's coalesced samples once it was dispatched.
  const snapshot = (event: PointerEvent) => ({ event, coalesced: [...(event.getCoalescedEvents?.() ?? [])] })
  const types = ['pointermove', 'pointerup', 'pointercancel'] as const
  const keep = (event: PointerEvent) => {
    if (gesture.ended || event.pointerId !== down.pointerId) return
    const missed = event.type === 'pointermove' && lifted?.(event)
    if (!missed) gesture.events.push(snapshot(event))
    if (event.type === 'pointermove' && !missed) return
    gesture.ended = true
    ended?.()
  }
  const gesture: KeptGesture = { pointerId: down.pointerId, events: [snapshot(down)], ended: false, stop: () => { for (const type of types) window.removeEventListener(type, keep, true) } }
  for (const type of types) window.addEventListener(type, keep, true)
  return gesture
}

/**
 * Strokes made while the note on the screen is not the one a board would write them into: they are kept off the boards, in
 * the order they were made, and the board that comes takes them. `where`: the part of the window where the note lies; a function is asked at the pen's contact,
 * and with null from it the contact belongs to the board on the screen.
 */
export const keepStrokes = (where: DOMRect | null | ((event: PointerEvent) => DOMRect | null)): { gestures: KeptGesture[]; stop: () => void } => {
  const gestures: KeptGesture[] = []
  const keepOff = (event: PointerEvent) => {
    if (!(event.target instanceof Element)) return
    const view = typeof where === 'function' ? where(event) : where
    if (!view && typeof where === 'function') return
    const stroke = view !== null && (event.pointerType === 'pen' || (event.pointerType === 'mouse' && event.button === 0)) && gestures.length < 500 && gestures.every((gesture) => gesture.ended)
      && event.clientX >= view.left && event.clientX <= view.right && event.clientY >= view.top && event.clientY <= view.bottom && !event.target.closest('button, a, input, select, textarea, [role="button"], [role="dialog"], [role="menu"]')
    if (stroke || event.target.closest('.unified-paper')) event.stopImmediatePropagation()
    if (!stroke) return
    event.preventDefault()
    gestures.push(keepGesture(event))
  }
  window.addEventListener('pointerdown', keepOff, true)
  return { gestures, stop: () => window.removeEventListener('pointerdown', keepOff, true) }
}

/** The stroke as it stands now, with the sheet it stands on: both can change before the board goes. */
export const carriedStroke = <S extends Stroke>(stroke: S, frame: InkFrame): CarriedInk<S>[number] => ({
  stroke: { ...stroke, points: stroke.points.map((point) => ({ ...point })) }, frame: { ...frame },
})

/** Positions are fractions of the sheet; the same place on another sheet. `fixed`: a sheet that got shorter and cannot grow: what was on its end stays on it. */
const place = <S extends Stroke>({ stroke, frame: from }: CarriedInk<S>[number], to: InkFrame, fixed: boolean): S => {
  const points = stroke.points.map((point) => ({ ...point, x: (point.x * from.w - from.ox + to.ox) / to.w, y: (point.y * from.h - from.oy + to.oy) / to.h }))
  const below = fixed && points.every((point) => point.y > 1) ? points.reduce((lowest, point) => Math.max(lowest, point.y), 1) - 1 : 0
  if (below) for (const point of points) point.y -= below
  return { ...stroke, points }
}

/** `page` with the carried strokes, and the page before each of them (its undo step). `erase`: the page without what this scribble erases. */
export const withCarriedInk = <S extends Stroke>(page: readonly S[], carried: CarriedInk<S>, frame: InkFrame, fixed = false, stored = frame, erase?: (page: S[], scribble: S) => S[] | null): { strokes: S[]; steps: S[][] } => {
  let strokes = [...page]
  const steps: S[][] = []
  for (const item of carried) {
    steps.push(strokes)
    const stroke = place(item, item.stored ? stored : frame, fixed)
    strokes = (item.mayErase && erase?.(strokes, stroke)) || [...strokes, stroke]
  }
  return { strokes, steps }
}

/** The box of these strokes, in fractions of the sheet. */
export const boxOfStrokes = (strokes: readonly Stroke[]) => {
  const box = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity }
  for (const { points } of strokes) for (const { x, y } of points) {
    box.left = Math.min(box.left, x); box.top = Math.min(box.top, y)
    box.right = Math.max(box.right, x); box.bottom = Math.max(box.bottom, y)
  }
  return box
}
/** The page (px) that has room for these strokes where they are, null when they are on it. `margin`: the free paper after them. */
export const roomFor = (strokes: readonly Stroke[], { w, h }: { w: number; h: number }, margin = { x: 0, y: 0 }) => {
  const { left, top, right, bottom } = boxOfStrokes(strokes)
  const [padX, padY] = [left < 0 ? Math.ceil(-left * w) : 0, top < 0 ? Math.ceil(-top * h) : 0]
  const [width, height] = [(right > 1 ? Math.ceil(right * w - 1e-6) + margin.x : w) + padX, (bottom > 1 ? Math.ceil(bottom * h - 1e-6) + margin.y : h) + padY]
  return padX || padY || width > w || height > h ? { w: width, h: height, padX, padY } : null
}
