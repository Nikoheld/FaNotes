import { keepGesture, roomFor, type CarriedInk, type KeptGesture } from './carriedInk'
import { keepHiddenSectionInkOnPage, keepSectionEdgesOnPage, type InkSection } from './inkSections'
import { inkAfterPause, inkPointerSessionFromSample, pausedInkPointer, shouldHardEndInkPointerSession, touchInkPointerSession } from './inkPointerSession'
import { DRAWING_CHROME_SELECTOR, drawingChromeFromHit } from './overlayInteract'

type Area = { left: number; top: number; right: number; bottom: number }
/** The sheet as it stood in one frame: scrolled on, the next frame has another one. */
export type SeenSheet<Item> = {
  /** The part of the window where it is written on: the desk around the sheet too, which an open board makes the sheet larger for. */
  area: Area
  /** The stroke as this board would have made it; null for one without a usable point. */
  stroke: (gesture: KeptGesture) => Item | null
}
/**
 * What the board would do with a press. `ink`: begin a plain stroke. `pan`: move the sheet. `none`: something that changes the
 * strokes of its page, or nothing at all: the page that comes is not touched by it either. `pass`: it is none of the board's.
 */
export type LeavingPress = 'ink' | 'pan' | 'none' | 'pass'

/**
 * Another note takes the place of the open one. Until its first picture is painted the old note is on the screen, also while its
 * board is gone already: a stroke belongs to the page that was seen when the pen came down. It is taken here, off every board,
 * and handed over with its place on the old page.
 */
export type LeavingSheet<Item, Page> = {
  /** Null once the board has no sheet any more. */
  look: () => SeenSheet<Item> | null
  takes: (event: PointerEvent) => LeavingPress
  pan: (dx: number, dy: number) => void
  /** Its page without any strokes, for a note that has none yet. */
  page: () => Page
  /**
   * Puts the stroke on the page this board has, also when the board is gone: what it gives back then writes that page the way the
   * board's last save did. Null: this board cannot say what the page is (not read yet, taken over by another one). `marksFollow`:
   * the host knows the places of the note's boxes and links, should this page be saved as large as it had grown on the screen.
   * `mayGrow`: and it can move them, should the page grow for this stroke.
   */
  join: (stroke: Item, marksFollow: boolean, mayGrow: boolean) => LateSave | null
}
/**
 * `save` never fails: a page that cannot be written is handed on by the board, as after its last save. `handOn`: does that now,
 * while a save hangs. `gone`: the board is no longer there. `grown`: its page grew for the stroke, without a sheet on the screen.
 */
export type LateSave = { save: () => Promise<void>; handOn: () => void; gone: () => boolean; grown?: { from: { width: number; height: number }; to: { width: number; height: number; padX: number; padY: number } } }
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

/** What can lie over a note. In pen mode the controls in its text lie under the sheet: `coversOf` sees that. */
const OVER_NOTES = `${DRAWING_CHROME_SELECTOR}, [role="alertdialog"], [role="menu"], [role="listbox"], [class*="backdrop"], .toast`
/** The places in `area` where something else lies on top of the note. */
const coversOf = (area: Area): Area[] => [...document.querySelectorAll(OVER_NOTES)].flatMap((element) => {
  const { left, top, right, bottom } = element.getBoundingClientRect()
  const part = { left: Math.max(left, area.left), top: Math.max(top, area.top), right: Math.min(right, area.right), bottom: Math.min(bottom, area.bottom) }
  if (part.right <= part.left || part.bottom <= part.top) return []
  const hit = document.elementFromPoint((part.left + part.right) / 2, (part.top + part.bottom) / 2)
  return hit && element.contains(hit) ? [part] : []
})
const inside = ({ clientX, clientY }: PointerEvent, area: Area) => clientX >= area.left && clientX <= area.right && clientY >= area.top && clientY <= area.bottom
/** A press can be handed out long after it was made, while the window was busy with the change. */
const LATE_PRESS_MS = 3000
/** How often it is asked whether a pen that says nothing is still there, as on a board. */
const SILENCE_MS = 280

export const watchLeavingSheet = <Item, Page>({ sheet, view, onStroke, onRefused, onStopped }: {
  /** Null: the old note took no strokes. They are kept from the new one all the same: nobody saw that page yet. */
  sheet: LeavingSheet<Item, Page> | null
  /** Where the old note was, for one without a sheet. */
  view: () => Area | null
  onStroke: (stroke: Item | null) => void
  /** A press on an old note that has no board which could take it. False: it is none that writes. */
  onRefused: (event: PointerEvent) => boolean
  /** The last possible stroke has been handed on. The host can forget this sheet. */
  onStopped: () => void
}): Leaving => {
  let paintedAt: number | null = null
  let changed = false
  let over = false
  /** The last frames that showed the old note, and what lay over it. After the change its elements are gone or show the new one. */
  const frames: Array<{ at: number; area: Area; covers: Area[]; seen: SeenSheet<Item> | null }> = []
  const look = () => {
    const seen = sheet?.look()
    if (!seen) return
    frames.push({ at: performance.now(), area: seen.area, covers: coversOf(seen.area), seen })
    if (frames.length > 3) frames.shift()
  }
  const until = performance.now() + LATE_PRESS_MS
  const follow = () => { if (!changed && performance.now() < until) { look(); requestAnimationFrame(follow) } }
  if (sheet) follow()
  const frameOf = (event: PointerEvent) => {
    if (sheet) return frames.reduce((last, frame) => (frame.at <= event.timeStamp ? frame : last), frames[0])
    // Without a sheet the place is asked only now: laying out a long note for it at every change would hold that up.
    const area = view()
    return area ? { at: 0, area, covers: coversOf(area), seen: null } : undefined
  }
  /** What the press met on the screen: the old note, something over it, or neither. */
  const metBy = (event: PointerEvent): 'note' | 'cover' | null => {
    const frame = paintedAt !== null && event.timeStamp >= paintedAt ? undefined : frameOf(event)
    if (!frame || !inside(event, frame.area)) return null
    return frame.covers.some((cover) => inside(event, cover)) ? 'cover' : 'note'
  }

  /** The stroke under the pen: only one at a time, as on a board. */
  let open: { gesture: KeptGesture; end: () => void } | null = null
  /** Stops listening for the pointer that writes, pans or rests. */
  let letGo: () => void = () => undefined
  const write = (first: PointerEvent[], seen: SeenSheet<Item>) => {
    const down = first[0]
    let session = inkPointerSessionFromSample(down, performance.now())
    let last = down
    // A lift that never comes must not hold the note, nor bring what is drawn next onto it: the same rules as on a board.
    const gesture = keepGesture(down, () => end(), (move) => {
      const now = performance.now()
      if (shouldHardEndInkPointerSession(session, now, move)) return true
      session = touchInkPointerSession(session, move, now)
      last = move
      return false
    })
    const silence = window.setInterval(() => {
      if (!shouldHardEndInkPointerSession(session, performance.now())) return
      end()
      // The tip can also have rested on the sheet: what it writes on without a new press goes on from there.
      const paused = pausedInkPointer(session)
      const goesOn = (event: PointerEvent) => {
        const says = inkAfterPause(paused, event)
        if (says === 'other') return
        letGo()
        if (event.type === 'pointermove' && (says === 'resume' || says === 'fresh')) write([last, event], seen)
      }
      const types = ['pointermove', 'pointerup', 'pointercancel'] as const
      for (const type of types) window.addEventListener(type, goesOn, true)
      letGo = () => { for (const type of types) window.removeEventListener(type, goesOn, true); letGo = () => undefined }
    }, SILENCE_MS)
    const end = () => {
      if (open?.gesture !== gesture) return
      open = null
      window.clearInterval(silence)
      gesture.stop()
      onStroke(seen.stroke(gesture))
    }
    for (const event of first.slice(1)) gesture.events.push({ event, coalesced: [...(event.getCoalescedEvents?.() ?? [])] })
    open = { gesture, end }
  }
  const pan = ({ pointerId, clientX, clientY }: PointerEvent) => {
    let [x, y] = [clientX, clientY]
    const move = (event: PointerEvent) => {
      if (event.pointerId !== pointerId) return
      if (!event.buttons || event.type !== 'pointermove') { letGo(); return }
      sheet?.pan(event.clientX - x, event.clientY - y)
      ;[x, y] = [event.clientX, event.clientY]
    }
    const types = ['pointermove', 'pointerup', 'pointercancel'] as const
    for (const type of types) window.addEventListener(type, move, true)
    letGo = () => { for (const type of types) window.removeEventListener(type, move, true); letGo = () => undefined }
  }
  const settle = () => { letGo(); open?.end() }
  const press = (event: PointerEvent) => {
    // The hand beside a pen that writes.
    const palm = event.pointerType === 'touch' && open?.gesture.events[0].event.pointerType === 'pen'
    // Any other press says that the stroke before it is over, wherever it is made.
    if (!palm) settle()
    const met = over ? null : metBy(event)
    // What lay over the note gets its press. Should it be gone by now, the page that came is not written on instead.
    if (!palm && (!met || (met === 'cover' && !(event.target instanceof Element && event.target.closest('.unified-paper') && !drawingChromeFromHit(event.target))))) return
    const does = palm || met === 'cover' ? 'none' : sheet ? sheet.takes(event) : onRefused(event) ? 'none' : 'pass'
    if (does === 'pass') return
    event.stopImmediatePropagation()
    if (event.cancelable) event.preventDefault()
    const seen = does === 'ink' ? frameOf(event)?.seen : null
    if (seen) write([event], seen)
    if (does === 'pan') pan(event)
  }
  const stop = () => {
    if (open) { window.setTimeout(stop, SILENCE_MS); return }
    letGo()
    window.removeEventListener('pointerdown', press, true)
    window.removeEventListener('blur', settle)
    onStopped()
  }
  window.addEventListener('pointerdown', press, true)
  window.addEventListener('blur', settle)
  const painted = () => {
    if (paintedAt !== null) return
    paintedAt = performance.now()
    window.setTimeout(() => { over = true; stop() }, LATE_PRESS_MS)
  }
  return {
    owns: (event) => metBy(event) === 'note',
    penDown: () => open !== null,
    seen: () => paintedAt !== null,
    over: () => over && !open,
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
    finish: settle,
  }
}

type Band = { top?: unknown; bodyTop?: unknown }
type Drawing = { strokes: unknown[]; sourceWidth: number; sourceHeight: number; sourceOriginX?: number; sourceOriginY?: number; updatedAt: string; sections?: Band[]; pdfLayout?: { column: number; left?: number } }
/** A stored page with strokes that no board has put on it yet, for the recovery of unsaved work. It grows for them, and all the rest stays where it is. */
export const pageWithStrokes = <S extends { points: Array<{ x: number; y: number }> }>(json: string, ink: CarriedInk<S>, join: (page: readonly S[], ink: CarriedInk<S>, frame: { w: number; h: number; ox: number; oy: number }) => { strokes: S[] }, { now }: { now: string }) => {
  const drawing = JSON.parse(json) as Drawing
  const [w, h, ox, oy] = [drawing.sourceWidth, drawing.sourceHeight, drawing.sourceOriginX ?? 0, drawing.sourceOriginY ?? 0]
  const page = new Set(drawing.strokes as S[])
  let { strokes } = join(drawing.strokes as S[], ink, { w, h, ox, oy })
  const room = roomFor(strokes.filter((stroke) => !page.has(stroke)), { w, h })
  const more: Partial<Drawing> = {}
  if (room) {
    const across = { prev: w, next: room.w, pad: room.padX }
    const y = (value: number) => (value * h + room.padY) / room.h
    strokes = strokes.map((stroke) => ({ ...stroke, points: stroke.points.map((point) => ({ ...point, x: (point.x * w + room.padX) / room.w, y: y(point.y) })) }))
    Object.assign(more, { sourceWidth: room.w, sourceHeight: room.h }, room.padX ? { sourceOriginX: ox + room.padX } : {}, room.padY ? { sourceOriginY: oy + room.padY } : {})
    // The pages of a PDF stand in the middle of their sheet, unless it says otherwise.
    if (drawing.pdfLayout && room.w !== w) more.pdfLayout = { ...drawing.pdfLayout, left: (drawing.pdfLayout.left ?? (w - drawing.pdfLayout.column) / 2) + room.padX }
    if (Array.isArray(drawing.sections)) {
      more.sections = drawing.sections.map((band) => (band && typeof band.top === 'number' && typeof band.bodyTop === 'number' ? { ...band, top: y(band.top), bodyTop: y(band.bodyTop) } : band))
      const bands = more.sections.filter((band) => typeof band?.top === 'number') as unknown as InkSection[]
      if (room.w !== w) keepSectionEdgesOnPage(bands, across)
      if (room.padX) keepHiddenSectionInkOnPage(bands, room.padX)
    }
  }
  return JSON.stringify({ ...drawing, ...more, strokes, updatedAt: now, inkHistory: undefined })
}
