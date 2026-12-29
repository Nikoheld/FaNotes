import { keepGesture, type CarriedInk, type KeptGesture } from './carriedInk'

/**
 * Another note takes the place of the open one. Until its first picture is painted the old note is on the screen, also while its
 * board is gone already: a stroke belongs to the page that was seen when the pen came down. It is taken here, off every board,
 * and handed over with its place on the old page.
 */
export type LeavingSheet<Item, Page> = {
  /** The part of the window where this sheet is written on. */
  area: { left: number; top: number; right: number; bottom: number }
  /** This press would have begun a plain stroke on it. */
  takes: (event: PointerEvent) => boolean
  /** The stroke as this board would have made it; null for one without a usable point. */
  stroke: (gesture: KeptGesture) => Item | null
  /** Its page without any strokes, for a note that has none yet. */
  page: () => Page
  /**
   * Puts the stroke on the page this board has, also when the board is gone: what it gives back then writes that page the way the
   * board's last save did. Null: this board cannot say what the page is (not read yet, taken over by another one). `marksFollow`:
   * the host knows the places of the note's boxes and links, should this page be saved as large as it had grown on the screen.
   */
  join: (stroke: Item, marksFollow: boolean) => LateSave | null
}
/**
 * `save` never fails: a page that cannot be written is handed on by the board, as after its last save. `handOn`: does that now,
 * while a save hangs. `gone`: the board is no longer there.
 */
export type LateSave = { save: () => Promise<void>; handOn: () => void; gone: () => boolean }
export type Leaving = {
  /** The old note was on the screen when this press was made, and the press is on it. */
  owns: (event: PointerEvent) => boolean
  /** One of these strokes is under the pen. */
  penDown: () => boolean
  /** The new note's first picture is on the screen. */
  seen: () => boolean
  /** Nothing can come for the old note any more. */
  over: () => boolean
  /** The new note is in the document: its next frame is the first one that shows it. */
  changed: () => void
  /** Ends the strokes still under the pen as they are (the app closes). */
  finish: () => void
}

const CONTROLS = 'button, a, input, select, textarea, [role="button"]'
/** A press can be handed out long after it was made, while the window was busy with the change. */
const LATE_PRESS_MS = 3000

export const watchLeavingSheet = <Item, Page>({ sheet, area, onStroke, onRefused }: {
  /** Null: the old note took no strokes. They are kept from the new one all the same: nobody saw that page yet. */
  sheet: LeavingSheet<Item, Page> | null
  /** Asked at a press: laying out a long note for it at every change would hold that up. */
  area: () => LeavingSheet<Item, Page>['area'] | null
  onStroke: (stroke: Item | null) => void
  /** A press on an old note that has no board which could take it. */
  onRefused: (event: PointerEvent) => void
}): Leaving => {
  let paintedAt: number | null = null
  let changed = false
  let over = false
  const open = new Map<KeptGesture, () => void>()
  const owns = (event: PointerEvent) => {
    if (paintedAt !== null && event.timeStamp >= paintedAt) return false
    const place = area()
    return place !== null && event.clientX >= place.left && event.clientX <= place.right && event.clientY >= place.top && event.clientY <= place.bottom
  }
  const press = (event: PointerEvent) => {
    if (!(event.target instanceof Element) || !owns(event)) return
    // What lies over the notes is no note. A control in the page is one of the old note only as long as that is in the document.
    if (event.target.closest('[role="dialog"], [role="menu"], .toast') || (!changed && event.target.closest(CONTROLS))) return
    event.stopImmediatePropagation()
    if (event.cancelable && event.pointerType !== 'touch') event.preventDefault()
    if (!sheet) onRefused(event)
    if (!sheet || open.size || !sheet.takes(event)) return
    const end = () => {
      if (!open.delete(gesture)) return
      gesture.stop()
      onStroke(sheet.stroke(gesture))
    }
    const gesture = keepGesture(event, end)
    open.set(gesture, end)
  }
  window.addEventListener('pointerdown', press, true)
  const painted = () => {
    if (paintedAt !== null) return
    paintedAt = performance.now()
    window.setTimeout(() => { over = true; window.removeEventListener('pointerdown', press, true) }, LATE_PRESS_MS)
  }
  return {
    owns,
    penDown: () => open.size > 0,
    seen: () => paintedAt !== null,
    over: () => over && !open.size,
    changed: () => {
      if (changed) return
      changed = true
      // The task after the frame's callbacks comes once that frame is painted. A hidden window has no frames.
      const channel = new MessageChannel()
      channel.port1.onmessage = () => { channel.port1.close(); painted() }
      requestAnimationFrame(() => channel.port2.postMessage(0))
      const unseen = () => { if (paintedAt === null) { if (document.hidden) painted(); else window.setTimeout(unseen, 1000) } }
      window.setTimeout(unseen, 1000)
    },
    finish: () => { for (const end of [...open.values()]) end() },
  }
}

type Drawing = { strokes: unknown[]; sourceWidth: number; sourceHeight: number; sourceOriginX?: number; sourceOriginY?: number; updatedAt: string; sections?: unknown[] }
/** A stored page with strokes that no board has put on it yet, for the recovery of unsaved work. */
export const pageWithStrokes = <S extends { points: Array<{ x: number; y: number }> }>(json: string, ink: CarriedInk<S>, join: (page: readonly S[], ink: CarriedInk<S>, frame: { w: number; h: number; ox: number; oy: number }, fixed: boolean) => { strokes: S[] }, { pdf, now }: { pdf: boolean; now: string }) => {
  const drawing = JSON.parse(json) as Drawing
  const frame = { w: drawing.sourceWidth, h: drawing.sourceHeight, ox: drawing.sourceOriginX ?? 0, oy: drawing.sourceOriginY ?? 0 }
  let { strokes } = join(drawing.strokes as S[], ink, frame, pdf)
  // The sheet had grown under the pen, and its page was not saved like that.
  // The bands of a page are places on it as well: there the stroke goes to the end of the page instead.
  const reach = pdf ? 1 : strokes.reduce((most, stroke) => stroke.points.reduce((low, point) => Math.max(low, point.y), most), 1)
  const lowest = Math.ceil(frame.h * reach) / frame.h
  if (lowest > 1 && drawing.sections?.length) strokes = join(drawing.strokes as S[], ink, frame, true).strokes
  else if (lowest > 1) strokes = strokes.map((stroke) => ({ ...stroke, points: stroke.points.map((point) => ({ ...point, y: point.y / lowest })) }))
  return JSON.stringify({ ...drawing, sourceHeight: drawing.sections?.length ? frame.h : frame.h * lowest, strokes, updatedAt: now, inkHistory: undefined })
}
