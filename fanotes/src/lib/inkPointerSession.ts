import { isPressurelessContact } from './penDevice'

/** Longer than shape-dwell (~700ms) so a still tip does not look like a missed lift. */
export const INK_POINTER_IDLE_MS = 1600

export type InkPointerSessionSnapshot = {
  pointerId: number
  pointerType: string
  lastButtons: number
  lastPressure: number
  lastContactAt: number
  /** Pen reported pressure 0 on contact and never a real value since: pressure 0 is not hover. */
  pressureless?: boolean
  /** Where the last sample stood (client px). */
  lastX?: number
  lastY?: number
}

export type InkPointerSample = {
  pointerId: number
  pointerType?: string
  buttons: number
  pressure?: number
  clientX?: number
  clientY?: number
}

/** Tip or eraser still in contact. Hover (including Linux Wacom hover with a stuck button bit) is not. */
export const isInkTipDown = (sample: { pointerType?: string; buttons: number; pressure?: number }, pressureless = false) => {
  const buttons = Number(sample.buttons) || 0
  if ((buttons & 32) !== 0) return true
  if ((buttons & 1) === 0) return false
  if ((sample.pointerType ?? '') === 'pen' && !pressureless) {
    const pressure = sample.pressure
    if (typeof pressure === 'number' && pressure <= 0) return false
  }
  return true
}

export const inkPointerSessionFromSample = (
  sample: InkPointerSample,
  at: number,
): InkPointerSessionSnapshot => ({
  pointerId: sample.pointerId,
  pointerType: sample.pointerType || 'mouse',
  lastButtons: Number(sample.buttons) || 0,
  lastPressure: typeof sample.pressure === 'number' ? sample.pressure : 0.5,
  lastContactAt: at,
  pressureless: isPressurelessContact(sample),
  lastX: sample.clientX,
  lastY: sample.clientY,
})

export const touchInkPointerSession = (
  session: InkPointerSessionSnapshot,
  sample: InkPointerSample,
  at: number,
): InkPointerSessionSnapshot => (
  sample.pointerId !== session.pointerId
    ? session
    : {
      ...session,
      lastX: sample.clientX ?? session.lastX,
      lastY: sample.clientY ?? session.lastY,
      lastButtons: Number(sample.buttons) || 0,
      lastPressure: typeof sample.pressure === 'number' ? sample.pressure : session.lastPressure,
      pressureless: session.pressureless && !(Number(sample.pressure) > 0),
      lastContactAt: isInkTipDown({
        pointerType: sample.pointerType ?? session.pointerType,
        buttons: sample.buttons,
        pressure: sample.pressure,
      }, session.pressureless)
        ? at
        : session.lastContactAt,
    }
)

/** True lift: no tip or eraser button. Hover with a stuck button bit is not a tip-up. */
export const isInkTipUp = (sample: { buttons: number }) => {
  const buttons = Number(sample.buttons) || 0
  if ((buttons & 32) !== 0) return false
  return (buttons & 1) === 0
}

/**
 * Whether a live ink session must be hard-ended.
 * True tip-up (`buttons === 0`) ends immediately.
 * Silence after last real contact ends a missed Linux `pointerup`.
 * A same-pointer sample that is still writing — including Linux Wacom
 * `buttons === 1` with a transient `pressure === 0` — does not end.
 * Hover with a stuck button bit ends only after the idle window since
 * last real contact, so scroll/clicks recover without cutting a live stroke.
 */
export const shouldHardEndInkPointerSession = (
  session: InkPointerSessionSnapshot | null,
  now: number,
  incoming?: InkPointerSample | null,
): boolean => {
  if (!session) return false
  if (incoming && incoming.pointerId === session.pointerId) {
    if (isInkTipUp(incoming)) return true
    if (isInkTipDown({
      pointerType: incoming.pointerType ?? session.pointerType,
      buttons: incoming.buttons,
      pressure: incoming.pressure,
    }, session.pressureless)) return false
    return now - session.lastContactAt >= INK_POINTER_IDLE_MS
  }
  return now - session.lastContactAt >= INK_POINTER_IDLE_MS
}

/** Farther than this from where the pointer rested (client px), a sample is a new contact, not the pause going on. */
const INK_RESUME_REACH_PX = 96

export type PausedInkPointer = {
  pointerId: number
  pointerType: string
  x: number
  y: number
  /** Seen hovering since (button bit still set, no pressure), or a finger did something meanwhile: the old stroke does not go on. */
  lifted: boolean
  /** The last real contact. */
  at: number
}

export const pausedInkPointer = (session: InkPointerSessionSnapshot): PausedInkPointer => ({
  pointerId: session.pointerId,
  pointerType: session.pointerType,
  x: session.lastX ?? Number.NaN,
  y: session.lastY ?? Number.NaN,
  lifted: false,
  at: session.lastContactAt,
})

/** A pen silent for longer than this has most likely left the sheet without a word: a finger works again. */
const INK_PAUSE_PALM_MS = 6000

/** The pen most likely still stands where its stroke was ended for silence. */
export const penRestsOn = (paused: PausedInkPointer | null | undefined, now: number): boolean => (
  paused?.pointerType === 'pen' && !paused.lifted && now - paused.at < INK_PAUSE_PALM_MS
)

/** A touch beside a pen that rests in silence: the hand that holds it, not a finger that writes or pans. */
export const isPalmBesidePause = (paused: PausedInkPointer | null | undefined, incoming: { pointerType?: string }, now: number): boolean => (
  incoming.pointerType === 'touch' && penRestsOn(paused, now)
)

/**
 * The silence guard ended a stroke without seeing a lift. What the next sample of that pointer says about it:
 * `resume`: the tip rested and never left, the same stroke goes on.
 * `fresh`: it writes again, but after a hover or far away: a stroke of its own.
 * `hover`: it is in the air with a stuck button bit. `gone`: a real lift. `other`: another pointer, says nothing.
 */
export const inkAfterPause = (paused: PausedInkPointer, sample: InkPointerSample): 'resume' | 'fresh' | 'hover' | 'gone' | 'other' => {
  if (sample.pointerId !== paused.pointerId) return 'other'
  if (isInkTipUp(sample)) return 'gone'
  if (!isInkTipDown({ pointerType: sample.pointerType || paused.pointerType, buttons: sample.buttons, pressure: sample.pressure })) return 'hover'
  if (paused.lifted) return 'fresh'
  return Math.hypot(Number(sample.clientX) - paused.x, Number(sample.clientY) - paused.y) <= INK_RESUME_REACH_PX ? 'resume' : 'fresh'
}

/**
 * A finish event may append a last sample only when it carries a real contact
 * position. Synthetic recoveries (`pointercancel`, missing coords) must keep
 * the last ink point — never a canvas-center fake.
 */
export const resolveInkFinishSample = (
  event: { type?: string; clientX?: number; clientY?: number } | null | undefined,
): { clientX: number; clientY: number } | null => {
  if (!event) return null
  if (event.type === 'pointercancel' || event.type === 'lostpointercapture') return null
  if (!Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return null
  return { clientX: event.clientX as number, clientY: event.clientY as number }
}

/** After a missed pen-up, a different pointer (trackpad/mouse) may start ink. */
export const shouldAllowNewInkPointer = (
  session: InkPointerSessionSnapshot | null,
  incoming: { pointerId: number; pointerType?: string },
  now: number,
): boolean => {
  if (!session) return true
  if (session.pointerId === incoming.pointerId) return false
  if (shouldHardEndInkPointerSession(session, now)) return true
  // Do not keep blocking mouse/trackpad solely because the Wacom id was never cleared.
  // Touch stays rejected while the pen session is live (palm).
  return session.pointerType === 'pen' && incoming.pointerType === 'mouse'
}

/** A touch that lands while the pen is on the sheet (and has not been silent for so long that its lift was missed). */
export const isPalmBesidePen = (
  session: InkPointerSessionSnapshot | null,
  incoming: { pointerId: number; pointerType?: string },
  now: number,
): boolean => session?.pointerType === 'pen' && incoming.pointerType === 'touch' && !shouldAllowNewInkPointer(session, incoming, now)
