/**
 * Runs pen and tablet bindings that are not the pen's held buttons:
 *  - command actions on a pen button press (barrel, upper, eraser end, button 3/4), also while hovering,
 *  - barrel press-and-hold and double press,
 *  - learned ExpressKey / ring / dial inputs (key combinations and scrolling).
 * The ink board still handles the held actions (write, erase, pan, undo, redo) on its own pointer path.
 */
import { isCommandAction, oneShotAction, runPenCommand } from './penActions'
import {
  activeProfileId,
  buildTriggerIndex,
  comboFromKeyEvent,
  hasLearnedTriggers,
  isPlainTextCombo,
  resolveControlAction,
  triggerKey,
  wheelTriggerFromEvent,
  type PenBindings,
  type TriggerEntry,
} from './penBindings'
import { isPenLearning } from './penLearn'
import { GENERIC_TABLET_ID, matchTabletNames } from './tabletCatalog'
import { tabletButtonIdentityFromPointer } from './tabletButtons'

// ---- Detected tablet ------------------------------------------------------------------------------------------

type Detected = { names: string[]; model: string | null }
let detected: Detected = { names: [], model: null }
const detectedListeners = new Set<() => void>()

export const getDetectedTablet = () => detected
export const subscribeDetectedTablet = (listener: () => void) => {
  detectedListeners.add(listener)
  return () => { detectedListeners.delete(listener) }
}
export const getDetectedModelId = () => detected.model

/** Asks the main process for connected tablet names (no device permission needed) and matches the catalogue. */
export const detectConnectedTablet = async (): Promise<Detected> => {
  try {
    const result = await window.fanotes?.tabletDetect?.()
    const names = Array.isArray(result?.names) ? result.names.filter((name) => typeof name === 'string') : []
    detected = { names, model: matchTabletNames(names)?.id ?? null }
  } catch {
    detected = { names: [], model: null }
  }
  detectedListeners.forEach((listener) => listener())
  return detected
}

// ---- Runtime --------------------------------------------------------------------------------------------------

export type PenRuntimeState = { tabletButtons: unknown; penBindings: PenBindings | undefined }

export const HOLD_MS = 550
export const DOUBLE_MS = 350
const WHEEL_GAP_MS = 70
const RECENT_PEN_MS = 700

/** Pen `buttons` bits that are controls, by bit. */
const PEN_BITS: ReadonlyArray<{ bit: number; control: string }> = [
  { bit: 2, control: 'pen-barrel' },
  { bit: 4, control: 'pen-upper' },
  { bit: 8, control: 'tablet-1' },
  { bit: 16, control: 'tablet-2' },
  { bit: 32, control: 'pen-eraser' },
]

const editableTarget = (target: EventTarget | null) => (
  target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))
)

/**
 * Starts listening. `getState` is read on every event, so settings changes apply at once.
 * Returns the function that removes the listeners.
 */
export const installPenBindingsRuntime = (getState: () => PenRuntimeState): (() => void) => {
  const lastMask = new Map<number, number>()
  let lastPenAt = 0
  let holdTimer: number | null = null
  let holdFired = false
  let lastBarrelDownAt = 0
  let lastWheelAt = 0
  let index: Map<string, TriggerEntry> | null = null
  let indexKey: unknown = null
  let indexModel: string | null | undefined

  const profile = () => {
    const state = getState()
    return { state, id: activeProfileId(state.penBindings, detected.model) }
  }

  const act = (control: string) => {
    const { state, id } = profile()
    const action = resolveControlAction(state.tabletButtons, state.penBindings, id, control)
    if (isCommandAction(action)) runPenCommand(oneShotAction(action))
    return action
  }

  const clearHold = () => {
    if (holdTimer !== null) window.clearTimeout(holdTimer)
    holdTimer = null
  }

  const barrelDown = () => {
    const now = performance.now()
    const { state, id } = profile()
    const configured = (control: string) => {
      const action = resolveControlAction(state.tabletButtons, state.penBindings, id, control)
      return action !== 'none' && action !== 'os' ? action : null
    }
    if (configured('pen-barrel-double') && now - lastBarrelDownAt <= DOUBLE_MS + 200 && now - lastBarrelDownAt >= 0 && lastBarrelDownAt > 0) {
      runPenCommand(oneShotAction(configured('pen-barrel-double')!))
      lastBarrelDownAt = 0
    } else {
      lastBarrelDownAt = now
    }
    holdFired = false
    clearHold()
    if (configured('pen-barrel-hold')) {
      holdTimer = window.setTimeout(() => {
        holdTimer = null
        holdFired = true
        lastBarrelDownAt = 0
        const action = configured('pen-barrel-hold')
        if (action) runPenCommand(oneShotAction(action))
      }, HOLD_MS)
    }
  }

  // A non-passive window wheel listener makes every scroll wait for the main thread (precision touchpads on
  // Windows feel laggy). It is attached only while learned triggers exist; pointer and key events re-check.
  let wheelOn = false
  let wheelCheckedFor: unknown = Symbol('unchecked')
  const syncWheel = () => {
    const bindings = getState().penBindings
    if (bindings === wheelCheckedFor) return
    wheelCheckedFor = bindings
    const want = hasLearnedTriggers(bindings)
    if (want === wheelOn) return
    wheelOn = want
    if (want) window.addEventListener('wheel', onWheel, { capture: true, passive: false })
    else window.removeEventListener('wheel', onWheel, true)
  }

  const onPointer = (event: PointerEvent) => {
    syncWheel()
    const now = performance.now()
    if (event.pointerType === 'pen') {
      lastPenAt = now
      if (event.type === 'pointercancel' || event.type === 'pointerout' || event.type === 'pointerleave') {
        lastMask.delete(event.pointerId)
        clearHold()
        return
      }
      const mask = Number(event.buttons) || 0
      const before = lastMask.get(event.pointerId) ?? 0
      lastMask.set(event.pointerId, mask)
      for (const { bit, control } of PEN_BITS) {
        const down = (mask & bit) !== 0
        const wasDown = (before & bit) !== 0
        if (down === wasDown) continue
        if (down) {
          act(control)
          if (control === 'pen-barrel') barrelDown()
        } else if (control === 'pen-barrel') {
          clearHold()
        }
      }
      return
    }
    // Pad keys that Chromium reports as mouse back/forward buttons, and a stylus that arrives as a mouse.
    if (event.type !== 'pointerdown') return
    const identity = tabletButtonIdentityFromPointer(event, now - lastPenAt < RECENT_PEN_MS)
    if (identity && identity !== 'pen-tip') {
      act(identity)
      if (identity === 'pen-barrel') barrelDown()
    }
  }

  const onContextMenu = (event: MouseEvent) => {
    const pen = (event as PointerEvent).pointerType === 'pen' || performance.now() - lastPenAt < RECENT_PEN_MS
    if (!pen) return
    const { state, id } = profile()
    const action = resolveControlAction(state.tabletButtons, state.penBindings, id, 'pen-barrel')
    if (isCommandAction(action)) event.preventDefault()
  }

  const triggerIndex = () => {
    const { state, id } = profile()
    if (index && indexKey === state.penBindings && indexModel === id) return index
    index = buildTriggerIndex(state.penBindings, id, GENERIC_TABLET_ID)
    indexKey = state.penBindings
    indexModel = id
    return index
  }

  const onKeyDown = (event: KeyboardEvent) => {
    syncWheel()
    if (event.repeat || isPenLearning() || !hasLearnedTriggers(getState().penBindings)) return
    const combo = comboFromKeyEvent(event)
    if (!combo) return
    const entry = triggerIndex().get(`key:${combo}`)
    if (!entry) return
    // A plain letter the user taught is still a letter while they type.
    if (isPlainTextCombo(combo) && editableTarget(event.target)) return
    event.preventDefault()
    event.stopImmediatePropagation()
    runPenCommand(entry.action)
  }

  const onWheel = (event: WheelEvent) => {
    if (isPenLearning() || !hasLearnedTriggers(getState().penBindings)) return
    const trigger = wheelTriggerFromEvent(event)
    if (!trigger) return
    const entry = triggerIndex().get(triggerKey(trigger))
    if (!entry) return
    event.preventDefault()
    event.stopImmediatePropagation()
    const now = performance.now()
    if (now - lastWheelAt < WHEEL_GAP_MS) return
    lastWheelAt = now
    runPenCommand(entry.action)
  }

  const pointerTypes = ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'pointerout'] as const
  for (const type of pointerTypes) window.addEventListener(type, onPointer, true)
  window.addEventListener('contextmenu', onContextMenu, true)
  window.addEventListener('keydown', onKeyDown, true)
  // A passive listener never delays scrolling; it attaches the blocking one after a ring was learned.
  window.addEventListener('wheel', syncWheel, { capture: true, passive: true })
  syncWheel()
  return () => {
    for (const type of pointerTypes) window.removeEventListener(type, onPointer, true)
    window.removeEventListener('contextmenu', onContextMenu, true)
    window.removeEventListener('keydown', onKeyDown, true)
    window.removeEventListener('wheel', onWheel, true)
    window.removeEventListener('wheel', syncWheel, true)
    clearHold()
  }
}
